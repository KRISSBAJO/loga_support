import React from "react";
import {Pressable,StyleSheet,Text,View} from "react-native";
import {LaterList} from "./ThreadTools";
import {type Actions,ui} from "./WorkspaceFeeds";
import type {ShiftPage,ShiftRoute} from "./shiftData";

function Row({title,value,detail,press}:{title:string;value?:number;detail?:string;press:()=>void}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={[title,value,detail].filter(x=>x!==undefined).join(", ")} onPress={press} style={s.row}>
    <View style={s.copy}><Text style={s.title}>{title}</Text>{detail && <Text style={ui.meta}>{detail}</Text>}</View>
    {value!==undefined && <Text style={s.value}>{value}</Text>}<Text accessible={false} style={ui.meta}>›</Text>
  </Pressable>;
}
export function ShiftDesk({data,route,desk,...actions}:{data:ShiftPage;route:ShiftRoute;desk:string}&Actions){
  const {open}=actions;
  if(data.kind==="overview"){
    const {report:r}=data,t=r.totals;
    return <View style={ui.section}>
      <Row title="Shift handoff" detail="Escalations, coverage and upcoming deadlines" press={()=>open({screen:"Shift handoff"})}/>
      <Text style={s.label}>On this desk</Text><View style={s.list}>
        <Row title="Unassigned" value={r.open_now.unassigned} press={()=>open({screen:"Inbox",view:"unassigned"})}/>
        <Row title="Overdue responses" value={r.open_now.overdue} press={()=>open({screen:"Shift records",list:"overdue"})}/>
        <Row title="Active incidents" value={data.incidents} press={()=>open({screen:"Shift records",list:"incidents"})}/>
      </View><Text style={s.label}>Queue load</Text>{!data.queues.length && <Text style={ui.meta}>No queues on this desk.</Text>}<View style={s.list}>{data.queues.map(q=><View key={q.id}>
        <Row title={q.name} value={q.open_count} detail="Open requests" press={()=>open({screen:"Inbox",view:"team",teamId:q.id})}/>
        {q.open_count>0 && <Row title={"Overdue in "+q.name} press={()=>open({screen:"Shift records",list:"overdue",team:q.id,name:q.name})}/>}
      </View>)}</View>
      <Text style={s.label}>Response performance</Text><Text style={ui.meta}>{r.range.from} – {r.range.to} · {r.range.timezone}</Text>
      <Text style={ui.copy}>{t.first_replies?Math.round(100*t.first_replies_on_time/t.first_replies)+"% of first replies on time":"No first replies in this period"}</Text>
      {t.first_reply_median_minutes!=null && <Text style={ui.copy}>Median first response · {t.first_reply_median_minutes} working minutes</Text>}
      {data.target!=null && <Text style={ui.meta}>Default response target · {data.target} working minutes</Text>}
      <Row title="Missed response targets" value={t.response_missed} press={()=>open({screen:"Shift records",list:"missed",from:r.range.from,to:r.range.to})}/>
    </View>;
  }
  if(data.kind==="handoff")return <View style={ui.section}>
    <Text style={s.label}>Open escalations</Text>
    {!data.alerts.length && <Text style={ui.meta}>No open escalations.</Text>}
    {data.alerts.map(a=><Row key={a.id} title={a.title} detail={[a.severity,a.owner_name??"Unassigned"].join(" · ")} press={()=>open({screen:"Alert",id:a.id})}/>)}
    {data.alertLimit && <Text style={ui.meta}>Includes the 100 highest-ranked open alerts.</Text>}
    <Text style={s.label}>Incidents and leads</Text>{!data.incidents.total && <Text style={ui.meta}>No active incidents.</Text>}
    {data.incidents.rows.map(i=><Row key={i.id} title={i.title!} detail={i.lead??"No lead"} press={()=>open({screen:"Incident",id:i.id,desk})}/>)}
    <Text style={s.label}>On call now</Text>{!data.coverage.length && <Text style={ui.meta}>No coverage scheduled.</Text>}
    {data.coverage.map(c=><Text style={ui.copy} key={c.id}>{c.name} · {c.on_call?.name??"Uncovered"}{c.until?" · until "+new Date(c.until).toLocaleString():""}</Text>)}
    <Row title="Overdue or due within an hour" value={data.due.total} press={()=>open({screen:"Shift records",list:"soon"})}/>
    {data.due.rows.slice(0,5).map(t=><Row key={t.id} title={t.subject!} detail={t.due?new Date(t.due).toLocaleString():t.reference} press={()=>open({screen:"Ticket",id:t.id,desk})}/>)}
    <Text style={s.label}>My reminders</Text><LaterList {...actions} items={data.reminders}/>
  </View>;
  if(data.kind!=="shiftRecords"||route.screen!=="Shift records")return null;
  return <View style={ui.section}><Text style={s.label}>{route.name?route.name+" · ":""}{({incidents:"Active incidents",overdue:"Overdue responses",soon:"Due within an hour, including overdue",missed:"Missed response targets"})[route.list]}</Text>
    {!data.records.rows.length&&<Text style={ui.meta}>No matching records.</Text>}
    {data.records.total>data.records.rows.length&&<Text style={ui.meta}>Showing {data.records.rows.length} of {data.records.total}</Text>}
    {data.records.rows.map(t=><Row key={t.event_id??t.id} title={t.subject??t.title??t.id} detail={t.reference??t.lead} press={()=>open(route.list==="incidents"?{screen:"Incident",id:t.id,desk}:{screen:"Ticket",id:t.id,desk})}/>)}
    {data.records.next_cursor && <Row title="Older results" press={()=>open({...route,cursor:data.records.next_cursor!})}/>}
  </View>;
}
const s=StyleSheet.create({row:{flexDirection:"row",alignItems:"center",minHeight:52,paddingVertical:10,gap:12,borderBottomWidth:StyleSheet.hairlineWidth,borderColor:"#DED8DF"},
  copy:{flex:1,gap:4},list:{backgroundColor:"white",borderRadius:14,borderWidth:StyleSheet.hairlineWidth,borderColor:"#DED8DF",paddingHorizontal:14},label:{fontSize:18,fontWeight:"500",color:"#302732",marginTop:12},
  title:{fontSize:16,color:"#302732"},value:{fontSize:18,fontVariant:["tabular-nums"],color:"#604772"}});
