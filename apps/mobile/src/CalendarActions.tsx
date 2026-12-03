import React,{useEffect,useRef,useState} from "react";
import {Text, TextInput,View} from "react-native";
import {Sheet,s} from "./FeedChrome";
import {ApiError,request,type Profile} from "./agentApi";
import type {Route} from "./liveData";
import {addDays,atMinute,dayOf,isDue,itemName,labels,sayMoment,sayTime,type CalendarItem,type CalendarRange} from "./calendarData";
import {CalendarButton,type Selection} from "./CalendarButton";

function destination(item:CalendarItem):Route|undefined {
  if(isDue(item))return {screen:"Ticket",id:item.ticket.id,desk:item.ticket.desk};
  if(item.kind==="alert")return {screen:"Alert",id:item.alert_id};
  if(item.kind==="incident")return {screen:"Incident",id:item.incident_id,desk:item.desk};
  if(item.kind!=="reminder" || !item.accessible)return;
  const t=item.target;
  if(t.type==="ticket")return {screen:"Ticket",id:t.id,desk:t.desk};
  if(t.type==="alert" || t.type==="incident")return {screen:t.type==="alert"?"Alert":"Incident",id:t.id};
  return t.thread_id?{screen:"Thread",channel:t.channel_id,id:t.thread_id}:{screen:"Channel",id:t.channel_id,name:item.title};
}

export function CalendarActions({selection,range,origin,profile,zone,day,open,close,expire,saved}:{
  selection:Selection;range:CalendarRange;origin:string;profile:Profile;zone:string;day:string;open:(r:Route)=>void;close:()=>void;expire:()=>void;saved:(msg:string)=>void;
}){
  const item="item" in selection?selection.item:undefined,turn="turn" in selection?selection.turn:undefined;
  const target=item && destination(item);
  const writable=!profile.demo&&!profile.support&&!profile.billing.paused;
  const cover=writable && profile.permissions.includes("developer.manage") && !!turn && Date.parse(turn.to)>Date.now();
  const assign=writable && profile.permissions.includes("requests.work") && !!item && isDue(item);
  const [person,setPerson]=useState(""),[editing,edit]=useState(false);
  const [date,setDate]=useState(day),[time,setTime]=useState("09:00"),[end,setEnd]=useState("17:00");
  const [busy,setBusy]=useState(false),[error,setError]=useState("");
  const pending=useRef<AbortController|null>(null);
  useEffect(()=>()=>pending.current?.abort(),[]);
  const stamp=item && "at" in item?item.at:turn?.from ?? (item && "from" in item?item.from:undefined);
  const instant=(clock:string)=>{
    if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(clock))throw Error("Enter a date as YYYY-MM-DD and a time as HH:MM.");
    const [h,m]=clock.split(":").map(Number),ms=atMinute(date,h*60+m,zone);
    if(!Number.isFinite(ms)||dayOf(ms,zone)!==date||sayTime(ms,zone)!==clock)throw Error("Choose a valid date and local time.");
    return ms;
  };
  async function save(){
    if(pending.current)return;
    const c=new AbortController();pending.current=c;setBusy(true);setError("");
    try{
      let path:string,method:string,body:object|undefined,msg:string;
      if(item && isDue(item) && assign && person){
        path="agent/tickets/"+item.ticket.id+"/assign";method="POST";body={assignee_id:person};msg="Request handed to "+range.people.find(p=>p.id===person)?.name+".";
      }else if(item?.kind==="reminder" && writable && item.accessible){
        const due=instant(time);if(due<=Date.now())throw Error("Choose a future reminder time.");
        path="agent/reminders/"+item.reminder_id;method="PATCH";body={due_at:new Date(due).toISOString()};msg="Reminder moved to "+sayMoment(due,zone)+".";
      }else if(turn && cover){
        path="admin/oncall/schedules/"+turn.schedule_id+"/overrides";
        if(turn.cover && turn.cover_id){path+="/"+turn.cover_id;method="DELETE";msg="Cover removed.";}
        else{
          const from=instant(time),to=instant(end);
          if(!person || to<=from || to<=Date.now())throw Error("Choose a person and a cover period ending after the start and in the future.");
          method="POST";body={membership_id:person,starts_at:new Date(from).toISOString(),ends_at:new Date(to).toISOString()};msg="Cover saved for "+turn.schedule_name+".";
        }
      }else return;
      await request(origin,path,c.signal,{method,headers:{"Content-Type":"application/json","x-desk":profile.desk},body:body && JSON.stringify(body)});
      if(!c.signal.aborted)saved(msg);
    }catch(e){if(!c.signal.aborted){if(e instanceof ApiError&&e.status===401)expire();else setError(e instanceof Error?e.message:"Could not save this change.");}}
    finally{pending.current=null;if(!c.signal.aborted)setBusy(false);}
  }
  const action=assign?"Hand off request":cover?(turn?.cover?"Remove cover":"Add cover"):"Move reminder";
  const showAction=assign || cover || item?.kind==="reminder" && item.accessible && writable;
  const needsPerson=assign || cover && !turn?.cover;
  const dates=editing && !assign && !turn?.cover;
  return <Sheet visible title={item?labels[item.kind]:turn?.schedule_name??"Coverage"} close={()=>{if(!busy)close();}}
    footer={editing?<CalendarButton active label={action} pending={busy?"Saving":undefined} disabled={busy||!!needsPerson&&!person} press={()=>void save()}/>:undefined}>
    <Text style={s.title}>{item?itemName(item):turn?.name}</Text>
    {stamp && <Text style={s.detail}>{sayMoment(stamp,zone)} · {zone}</Text>}
    {stamp && zone!==range.timezone && <Text style={s.detail}>{sayMoment(stamp,range.timezone)} · desk time</Text>}
    {turn && <Text style={s.detail}>{turn.cover?"Cover":"Scheduled"} until {sayMoment(turn.to,zone)}</Text>}
    {item && isDue(item) && <Text style={s.detail}>{item.ticket.reference} · {item.ticket.queue?.name??"No queue"} · {item.ticket.assignee?.name??"Unassigned"}</Text>}
    {item?.kind==="planned_work" && <Text>{item.reason} · until {sayMoment(item.to,zone)}</Text>}
    {item?.kind==="away" && <Text>Away until {item.until}</Text>}
    {item?.kind==="incident" && <Text>{item.status} · {item.lead_name??"No lead"}</Text>}
    {item?.kind==="alert" && <Text>{item.severity} · {item.status}</Text>}
    {!!target && !editing && <CalendarButton active label={target.screen==="Ticket"?"Open conversation":"Open "+target.screen.toLowerCase()} press={()=>{close();open(target);}}/>}
    {!!showAction && !editing && <CalendarButton label={action} press={()=>edit(true)}/>}
    {editing && needsPerson && <View style={{gap:5}}><Text style={s.title}>Choose a teammate</Text>{range.people.map(p=><CalendarButton key={p.id} label={p.name+(range.items.some(i=>i.kind==="away"&&i.person.id===p.id)?" · Away":"")} active={p.id===person} press={()=>setPerson(p.id)}/>)}</View>}
    {dates && <><CalendarButton label="Tomorrow at 09:00" press={()=>{setDate(addDays(dayOf(Date.now(),zone),1));setTime("09:00");}}/>
    {[[date,setDate,"Date (YYYY-MM-DD)"],[time,setTime,"Time (HH:MM)"],...(turn?[[end,setEnd,"End time (HH:MM)"]]:[])] .map(([value,setter,label])=><View key={String(label)}><Text>{String(label)}</Text><TextInput accessibilityLabel={String(label)} style={{minHeight:46,borderBottomWidth:1,borderColor:"#BFB7C5",fontSize:18}} value={String(value)} onChangeText={setter as (s:string)=>void} autoCapitalize="none"/></View>)}</>}
    {!!error && <Text accessibilityRole="alert" style={{color:"#963C37"}}>{error}</Text>}
  </Sheet>;
}
