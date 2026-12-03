import {IconButton,Sheet} from "./FeedChrome";
import React,{useState} from "react";
import {Text,View} from "react-native";
import {Action,Field,ui,type Actions} from "./WorkspaceFeeds";
import type {Route} from "./liveData";

export type Reminder={id:string;accessible:boolean;note:string|null;due_at:string|null;ticket_id:string|null;ticket_desk:string;subject:string;thread_id:string|null;post_id:string;channel_name:string;alert_id:string|null;alert_title:string;incident_id:string|null;incident_title:string};
export const later=(hours:number)=>new Date(Date.now()+hours*3600000).toISOString();
export function LaterList({items,run,open,writable,busy}:{items:Reminder[]}&Actions){
  return <View style={ui.section}>{!items.length&&<Text style={ui.copy}>No saved reminders.</Text>}{items.map(r=>{
    let target:Route|undefined;
    if(r.accessible){
      if(r.ticket_id)target={screen:"Ticket",id:r.ticket_id,desk:r.ticket_desk};
      else if(r.thread_id)target={screen:"Thread",id:r.thread_id,channel:r.channel_name,focus:r.post_id};
      else if(r.alert_id)target={screen:"Alert",id:r.alert_id};
      else if(r.incident_id)target={screen:"Incident",id:r.incident_id};
    }
    return <View style={ui.line} key={r.id}><Text style={ui.main}>{target?(r.subject||r.channel_name||r.alert_title||r.incident_title):"Item unavailable"}</Text>
      {target&&!!r.note&&<Text style={ui.copy}>{r.note}</Text>}<Text style={ui.meta}>{r.due_at?new Date(r.due_at).toLocaleString():"Saved for later"}</Text><View style={ui.actions}>
      {target&&<Action label={"Open "+target.screen.toLowerCase()} press={()=>target&&open(target)}/>}
      {writable&&<><Action disabled={busy} label="Snooze 1 hour" press={()=>run(async c=>{await c.mutate("PATCH","reminders/"+r.id,{due_at:later(1)});})}/><Action disabled={busy} label="Mark done" press={()=>run(async c=>{await c.mutate("PATCH","reminders/"+r.id,{done:true});})}/></>}
    </View></View>;
  })}</View>;
}
type Summary={sections:{heading:string;points:{text:string;unverified:boolean;sources:number[]}[]}[];sources:{n:number;id:string;excerpt:string}[]};
export function ThreadTools({id,channel,knowledge,run,open,busy}:{id:string;channel:string;knowledge:boolean}&Pick<Actions,"run"|"open"|"busy">){
  const [expanded,expand]=useState(false),[summary,setSummary]=useState<Summary>(),[note,setNote]=useState(""),[status,setStatus]=useState("");
  return <><IconButton icon="more" label="Thread options" press={()=>expand(true)}/>
    <Sheet title="Thread options" visible={expanded} close={()=>expand(false)}><Field label="Reminder note (optional)" max={300} value={note} change={setNote}/>
      <View style={ui.actions}>{[0,1,24].map(h=><Action key={h} disabled={busy} label={h===0?"Save for later":h===1?"In one hour":"In 24 hours"} press={()=>run(async c=>{await c.post("reminders",{post_id:id,note:note.trim()||null,due_at:h?later(h):null});setStatus("Saved to reminders.");})}/>)}</View>
      <Action disabled={busy} label="Summarize thread" press={()=>run(async c=>setSummary(await c.post("posts/"+id+"/catch-up",{}) as Summary))}/>
      {summary&&<><Text style={ui.main}>AI summary</Text>{summary.sections.map(s=><View key={s.heading}><Text style={ui.meta}>{s.heading}</Text>{s.points.map((p,i)=><Text key={i} style={ui.copy}>{p.text}{p.unverified?" · Unverified":""}{p.sources.length?" ["+p.sources.join(", ")+"]":""}</Text>)}</View>)}{summary.sources.map(src=><Action key={src.n} label={src.n+". "+src.excerpt} press={()=>open({screen:"Thread",id,channel,focus:src.id})}/>)}</>}
      {knowledge&&<Action disabled={busy} label="Create draft article" press={()=>run(async c=>{await c.post("posts/"+id+"/article",{});setStatus("Article draft created for review.");})}/>}
      {!!status&&<Text accessibilityLiveRegion="polite" style={ui.meta}>{status}</Text>}
    </Sheet>
  </>;
}
