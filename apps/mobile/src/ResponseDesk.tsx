import React, {useState} from "react";
import {Pressable, ScrollView, StyleSheet, Text, View} from "react-native";
import type {Profile} from "./agentApi";
import {Sheet} from "./FeedChrome";
import {alertStates, type AlertState, type RecordDetail, type Route, type SearchHit} from "./liveData";
import {Action, Field, SubmitAction, ui, type Actions} from "./WorkspaceFeeds";

type ListRoute = Extract<Route,{screen:"Alerts"|"Incidents"}>;
type Schedule = {id:string;name:string;on_call:{id:string;name:string}|null};
type Member = {id:string;display_name:string};

function age(stamp?:string) {
  if (!stamp) return "";
  const minutes=Math.max(0,Math.floor((Date.now()-Date.parse(stamp))/60000));
  if (minutes<1) return "Just now";
  if (minutes<60) return minutes+"m ago";
  if (minutes<1440) return Math.floor(minutes/60)+"h ago";
  return Math.floor(minutes/1440)+"d ago";
}

function status(row:RecordDetail) {
  if (row.status==="firing" && row.suppressed) return "Suppressed";
  if (row.status==="firing" && row.acknowledged_at) return "Acknowledged";
  return row.status.charAt(0).toUpperCase()+row.status.slice(1);
}

export function ResponseList({rows,route,open}:{rows:RecordDetail[];route:ListRoute}&Actions) {
  const alerts=route.screen==="Alerts";
  return <View style={ui.section}>
    {alerts && <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filters}>
      {(Object.keys(alertStates) as AlertState[]).map(state=><Action key={state} label={alertStates[state]} selected={state===(route.state??"open")} press={()=>open({screen:"Alerts",state})}/>)}
    </ScrollView>}
    {!rows.length && <Text style={styles.empty}>{alerts?"No alerts match this filter.":"No incidents on this desk."}</Text>}
    {!!rows.length && <View style={styles.list}>{rows.map(row=><Pressable key={row.id} accessibilityRole="button" style={styles.row}
      onPress={()=>open({screen:alerts?"Alert":"Incident",id:row.id})}>
      <View style={styles.line}><Text style={row.severity==="critical"?styles.critical:ui.meta}>{[row.severity,status(row)].filter(Boolean).join(" · ")}</Text><Text style={ui.meta}>{age(row.fired_at)}</Text></View>
      <Text style={styles.subject}>{row.title}</Text>
      <Text style={ui.meta}>{alerts?[row.service,row.owner_name??"No owner"].filter(Boolean).join(" · "):row.lead_name??"No lead"}</Text>
    </Pressable>)}</View>}
  </View>;
}

type Panel = "assign"|"close"|"incident"|"link"|"update"|null;
export function ResponseRecord({detail:r,screen,desk,profile,error,open,run,writable,busy}:{
  detail:RecordDetail;screen:"Alert"|"Incident";desk:string;profile:Profile;error:string
}&Actions) {
  const alert=screen==="Alert";
  const path=(alert?"alerts/":"incidents/")+r.id;
  const [panel,setPanel]=useState<Panel>(null);
  const [members,setMembers]=useState<Member[]>([]);
  const [coverage,setCoverage]=useState<Schedule[]>([]);
  const [term,setTerm]=useState("");
  const [hits,setHits]=useState<SearchHit[]>();
  const [body,setBody]=useState("");
  const [audience,setAudience]=useState<"customers"|"team">("team");
  const [stage,setStage]=useState("");
  const [review,setReview]=useState(false);
  const [title,setTitle]=useState(r.title);
  const channel=r.channel;
  const publicAllowed=!r.lead_id || profile.role==="admin" || r.lead_id===profile.membership_id;
  function assign() {
    run(async client=>{
      const [people,rota]=await Promise.all([client.read<{members:Member[]}>("members"),client.read<{schedules:Schedule[]}>("oncall")]);
      setMembers(people.members);setCoverage(rota.schedules);setTerm("");setPanel("assign");
    });
  }
  function choose(id:string|null) {
    run(async client=>{await client.mutate("PUT",path+(alert?"/owner":"/lead"),{membership_id:id});setPanel(null);});
  }
  function update() {
    run(async client=>{
      await client.post(path+"/updates",{body:body.trim(),audience,kind:"update",...(stage?{status:stage}:{})});
      setPanel(null);setReview(false);setBody("");setAudience("team");setStage("");
    });
  }
  return <View style={ui.section}>
    <Text style={ui.meta}>{[r.severity,status(r),r.service,age(r.fired_at)].filter(Boolean).join(" · ")}</Text>
    <Text accessibilityRole="header" style={styles.title}>{r.title}</Text>
    {!!r.summary && <Text style={ui.copy}>{r.summary}</Text>}
    <View style={styles.line}><Text style={ui.copy}>{alert?"Owner":"Lead"} · {(alert?r.owner_name:r.lead_name)??"Unassigned"}</Text>
      {writable && <Action label={alert?"Change owner":"Change lead"} disabled={busy} press={assign}/>}</View>
    <View style={ui.actions}>
      {alert && writable && r.status==="firing" && <>
        <Action selected={!r.acknowledged_at} disabled={busy} label={r.acknowledged_at?"Undo acknowledgement":"Acknowledge"} press={()=>run(async c=>{await c.post(path+"/acknowledge",{acknowledged:!r.acknowledged_at});})}/>
        <Action label="Close alert" disabled={busy} press={()=>setPanel("close")}/>
      </>}
      {alert && (r.incident_id?<Action label="View incident" press={()=>open({screen:"Incident",id:r.incident_id!})}/>:writable && <Action label="Create incident" disabled={busy} press={()=>setPanel("incident")}/>)}
      {alert && r.post_id && <Action label="Open alert thread" press={()=>open({screen:"Thread",id:r.post_id!,channel:r.channel_name??"Channel"})}/>}
      {!alert && (channel?<Action label={"# "+channel.name} press={()=>open({screen:"Channel",...channel})}/>:writable && <Action label="Open incident channel" disabled={busy} press={()=>run(async c=>{
        const ch=await c.post(path+"/channel",{}) as {id:string;name:string};open({screen:"Channel",...ch});
      })}/>)}
    </View>
    {!alert && <><Text style={styles.heading}>Affected requests</Text>
      {r.linked?.map(t=><Action key={t.id} label={t.reference+" · "+t.subject} press={()=>open({screen:"Ticket",id:t.id,desk})}/>)}
      {!r.linked?.length && <Text style={ui.meta}>No requests linked.</Text>}
      {writable && <Action label="Link a request" disabled={busy} press={()=>{setTerm("");setHits(undefined);setPanel("link");}}/>}
      {r.linked_alerts?.map(a=><Action key={a.id} label={a.title} press={()=>open({screen:"Alert",id:a.id})}/>)}</>}
    <View style={styles.line}><Text style={styles.heading}>Timeline</Text>{!alert && writable && <Action label="Post update" press={()=>{setReview(false);setPanel("update");}}/>}</View>
    {r.history?.map(h=><View key={h.id} style={ui.line}><Text style={ui.copy}>{h.kind}{h.actor?" · "+h.actor:""}</Text><Text style={ui.meta}>{new Date(h.occurred_at).toLocaleString()}</Text></View>)}
    {r.updates?.map(u=><View key={u.id} style={ui.line}><Text style={ui.meta}>{[u.author,u.audience,new Date(u.created_at).toLocaleString()].filter(Boolean).join(" · ")}</Text><Text style={ui.copy}>{u.body}</Text></View>)}
    <Sheet title={panel==="assign"?(alert?"Choose owner":"Choose lead"):panel==="link"?"Link a request":panel==="incident"?"Create incident":panel==="close"?"Close this alert?":"Timeline update"} visible={panel!==null} close={()=>{if(!busy)setPanel(null);}} footer={panel==="update" ? (<SubmitAction label={audience==="team"?"Post team update":review?"Send customer update":"Review customer update"} disabled={busy||!writable||!body.trim()||(audience==="customers"&&!publicAllowed)}
          press={()=>audience==="customers"&&!review?setReview(true):update()}/>) : undefined}>
      {!!error && <Text accessibilityRole="alert" style={ui.copy}>{error}</Text>}
      {panel==="assign" && <><Text style={styles.heading}>On call now</Text>
        {!coverage.length && <Text style={ui.meta}>No schedules configured.</Text>}
        {coverage.map(c=><Text key={c.id} style={ui.copy}>{c.name} · {c.on_call?.name??"No coverage"}</Text>)}
        <Field label="Find a responder" value={term} change={setTerm}/>{members.filter(m=>m.display_name.toLowerCase().includes(term.toLowerCase())).map(m=><Action key={m.id} label={m.display_name} disabled={busy||!writable} press={()=>choose(m.id)}/>)}
        <Action label="Leave unassigned" disabled={busy||!writable} press={()=>choose(null)}/></>}
      {panel==="close" && <><Text style={ui.copy}>{r.title}</Text><SubmitAction label="Close alert" disabled={busy||!writable} press={()=>run(async c=>{await c.post(path+"/close",{});setPanel(null);})}/></>}
      {panel==="incident" && <><Field label="Incident title" value={title} change={setTitle} max={200}/><SubmitAction label="Create incident" disabled={busy||!writable||!title.trim()} press={()=>run(async c=>{
        const incident=await c.post(path+"/incident",{title:title.trim()}) as {id:string};setPanel(null);open({screen:"Incident",id:incident.id,desk});
      })}/></>}
      {panel==="link" && <><Field label="Request title or reference" value={term} change={v=>{setTerm(v);setHits(undefined);}}/><Action label="Search requests" disabled={busy||term.trim().length<2}
        press={()=>run(async c=>setHits((await c.read<{results:SearchHit[]}>("workspace-search?type=requests&q="+encodeURIComponent(term.trim()))).results))}/>
        {hits?.length===0 && <Text style={ui.meta}>No matching requests.</Text>}
        {hits?.map(h=>h.open.kind==="request" && <Action key={h.id} label={"Link "+h.title} disabled={busy||!writable||r.linked?.some(t=>t.id===h.id)} press={()=>run(async c=>{
          if(h.open.kind==="request") await c.mutate("PUT",path+"/tickets/"+h.open.ticket_id,{});setPanel(null);
        })}/>)}</>}
      {panel==="update" && <>{!review && <><Text style={ui.main}>Audience</Text>
        <View style={ui.actions}><Action label="Team only" selected={audience==="team"} press={()=>setAudience("team")}/>{publicAllowed && <Action label="Customers" selected={audience==="customers"} press={()=>setAudience("customers")}/>}</View>
        <Text style={ui.meta}>{audience==="team"?"Only your team can read this update.":"This update goes to the linked open requests."}</Text>
        <Field multiline label="Write an incident update" value={body} change={setBody} max={5000}/>
        <Text style={ui.meta}>Incident status</Text><View style={ui.actions}>{["","investigating","identified","monitoring","resolved"].map(v=><Action key={v} label={v||"Keep current"} selected={stage===v} press={()=>setStage(v)}/>)}</View></>}
        {review && <><Text style={ui.copy}>{body}</Text><Text style={ui.meta}>Send to {r.open_requests??0} linked open requests{stage?" · "+stage:""}</Text><Action label="Edit update" press={()=>setReview(false)}/></>}
      </>}
    </Sheet>
  </View>;
}
const styles=StyleSheet.create({
  list:{backgroundColor:"white",borderRadius:16,paddingHorizontal:16},row:{paddingVertical:16,gap:6,borderBottomWidth:StyleSheet.hairlineWidth,borderColor:"#ded8df"},
  filters:{gap:3},line:{flexDirection:"row",alignItems:"center",justifyContent:"space-between",gap:10},subject:{fontSize:17,color:"#302732",fontWeight:"500"},
  title:{fontFamily:"Georgia",fontSize:28,color:"#302732"},heading:{fontSize:17,fontWeight:"600",color:"#302732"},empty:{paddingVertical:28,color:"#685e6b"},critical:{fontSize:13,color:"#963c32"}
});
