import {RelayLoading} from "./RelayLoading";
import React,{useEffect,useRef,useState} from "react";
import {Pressable, RefreshControl, ScrollView, StyleSheet, Text, View} from "react-native";
import {ApiError,type Profile} from "./agentApi";
import {agentClient,type Route} from "./liveData";
import {Sheet,Tabs} from "./FeedChrome";
import {QueueTag} from "./QueueTag";
import {serif} from "./Editorial";
import {CalendarSubscription} from "./CalendarSubscription";
import {CalendarActions} from "./CalendarActions";
import {addDays,addMonths,effectiveTurns,dayEnd,dayItems,dayOf,daysBetween,dayStart,firstOfMonth,isDue,itemName,labels,mondayOf,pressure,sayDay,sayMoment,sayTime,type CalendarHistoryDay,type CalendarItem,type CalendarRange,type CalendarOnCall} from "./calendarData";

import {CalendarButton,type Selection} from "./CalendarButton";
type Mode="Agenda"|"Week"|"Month";
export function MobileCalendar({origin,profile,open,expire}:{origin:string;profile:Profile;open:(route:Route)=>void;expire:()=>void}) {
  const [mode,setMode]=useState<Mode>("Agenda");
  const [chosen,choose]=useState<string>();
  const [personal,setPersonal]=useState<string>();
  const [deskZone,setDeskZone]=useState("UTC");
  const [useDesk,setUseDesk]=useState(false);
  const zone=useDesk ? deskZone : personal || deskZone;
  const today=dayOf(Date.now(),zone), day=chosen ?? today;
  const start=mode==="Month"?mondayOf(firstOfMonth(day)):mondayOf(day);
  const days=daysBetween(start,mode==="Month"?42:7);
  const [result,setResult]=useState<{key:string;range:CalendarRange;history:CalendarHistoryDay[];}>();
  const [revision,refresh]=useState(0), [loading,setLoading]=useState(true), [error,setError]=useState("");
  const [kind,setKind]=useState(""), [mine,setMine]=useState(false), [queue,setQueue]=useState(""), [filters,setFilters]=useState(false);
  const [selection,select]=useState<Selection>(),[notice,setNotice]=useState(""),[hour,setHour]=useState("");
  const key=[profile.workspace.slug,profile.membership_id,profile.desk,zone,start,days.length].join("|");
  const expireRef=useRef(expire); expireRef.current=expire;
  useEffect(()=>{
    const c=new AbortController(),client=agentClient(origin,profile.desk,c.signal);
    const params=new URLSearchParams({from:new Date(dayStart(start,zone)).toISOString(),to:new Date(dayStart(addDays(start,days.length),zone)).toISOString()});
    setLoading(true);setError("");
    void Promise.all([client.read<CalendarRange>("calendar?"+params),mode==="Month"?client.read<{days:CalendarHistoryDay[]}>("calendar/history?"+params):Promise.resolve({days:[]})])
      .then(([range,history])=>{
        if(c.signal.aborted)return;
        setPersonal(range.me.timezone ?? range.timezone);setDeskZone(range.timezone);
        setResult({key,range,history:history.days});
      }).catch((e:unknown)=>{if(c.signal.aborted)return;setResult(undefined); if(e instanceof ApiError && e.status===401)expireRef.current();else setError(e instanceof Error?e.message:"Could not load Calendar.");})
      .finally(()=>{if(!c.signal.aborted)setLoading(false);});
    return ()=>c.abort();
  },[origin,key,revision,mode,profile.desk,start,zone,days.length]);
  const current=result?.key===key?result:undefined,range=current?.range;
  const items=(range?.items??[]).filter(i=>(!kind || i.kind===kind) && (!queue || isDue(i) && i.ticket.queue?.id===queue) && (!mine || (isDue(i)?i.ticket.mine:i.kind==="reminder" || i.kind==="away" && i.person.id===range?.me.id)));
  const rows=dayItems(items,day,zone,today).filter(i=>!hour || i.kind==="reply_due" && sayTime(i.at,zone).startsWith(hour));
  const turns=(kind || queue ? [] : effectiveTurns(range?.on_call??[])).filter(t=>Date.parse(t.from)<dayEnd(day,zone) && Date.parse(t.to)>dayStart(day,zone) && (!mine || t.membership_id===range?.me.id));
  const peaks=pressure(items,start,zone);
  const pick=(value:string)=>{choose(value);setHour("");};
  const step=(n:number)=>pick(mode==="Month"?addMonths(day,n):addDays(day,7*n));
  const meCount=rows.filter(i=>isDue(i)&&i.ticket.mine).length;
  if(loading && !range && !error)return <RelayLoading size="page"/>;
  return <ScrollView style={{flex:1,backgroundColor:"white"}} contentContainerStyle={styles.page} refreshControl={<RefreshControl refreshing={loading && !!range} onRefresh={()=>refresh(v=>v+1)}/>}>
    <View style={styles.line}><Text accessibilityRole="header" style={styles.title}>Calendar</Text><CalendarButton label={mine||queue||kind?"Filters •":"Filters"} press={()=>setFilters(true)}/></View>
    <Tabs items={{Agenda:"Agenda",Week:"Week",Month:"Month"}} value={mode} select={m=>{setMode(m);setHour("");}}/>
    <View style={styles.line}><Text style={styles.month}>{sayDay(day,{month:"long",year:"numeric"})}</Text><View style={styles.wrap}><CalendarButton label="‹" press={()=>step(-1)}/><CalendarButton label="Today" press={()=>{choose(undefined);setHour("");}}/><CalendarButton label="›" press={()=>step(1)}/></View></View>
    <Text style={styles.meta}>{zone}</Text>
    {personal && deskZone!==personal && <CalendarButton label={useDesk?"Show my time":"Show desk time"} press={()=>setUseDesk(v=>!v)}/>}
    <View style={styles.grid}>{["Mon","Tue","Wed","Thu","Fri","Sat","Sun"].map(w=><Text key={w} style={styles.weekday}>{w}</Text>)}
    {days.map(d=>{
      const due=items.filter(i=>isDue(i) && dayOf(Date.parse(i.at),zone)===d).length;
      const hist=mode==="Month" && d<today?current?.history.find(h=>h.day===d):undefined;
      const weight=hist?hist.received:due;
      return <Pressable key={d} accessibilityRole="button" accessibilityState={{selected:d===day}} accessibilityLabel={sayDay(d,{dateStyle:"full"})+", "+due+" due"} onPress={()=>pick(d)} style={styles.cell}>
        <View style={[styles.date,mode==="Month" && weight>0 && {backgroundColor:hist?.missed?"#F6DFDB":weight>3?"#D7C2EA":"#EEE5F6"},day===d && styles.active]}><Text style={[styles.digit,day===d && {color:"white"}]}>{Number(d.slice(-2))}</Text></View>
        {mode!=="Month" && <Text style={styles.meta}>{due||"·"}</Text>}</Pressable>;
    })}</View>
    {mode==="Month" && <Text style={styles.meta}>Past activity by desk date · rose for missed targets · lilac for load</Text>}
    {mode==="Week" && <View style={styles.group}><Text style={styles.heading}>Busiest reply hours</Text>{peaks.length?peaks.slice(0,3).map(([slot,count])=><CalendarButton key={slot} label={sayDay(slot.slice(0,10),{weekday:"short"})+" "+slot.slice(-2)+":00  ·  "+count+" due"} press={()=>{choose(slot.slice(0,10));setHour(slot.slice(-2));}}/>):<Text style={styles.meta}>No replies due this week.</Text>}</View>}
    <View style={styles.line}><Text style={styles.heading}>{mine && day===today?"My day":sayDay(day,{weekday:"long",month:"short",day:"numeric"})}</Text>
    <CalendarButton label={mine?"Show team":"My day"} active={mine} press={()=>{setMine(!mine);choose(undefined);setHour("");}}/></View>
    {hour && <CalendarButton label={"Clear "+hour+":00 filter"} press={()=>setHour("")}/>}
    {!!error && <><Text accessibilityRole="alert">{error}</Text><CalendarButton label="Try again" press={()=>refresh(v=>v+1)}/></>}
    {!!notice && <Text accessibilityLiveRegion="polite" style={styles.feedback}>{notice}</Text>}
    {range && <><Text style={styles.meta}>{rows.filter(isDue).length} deadlines · {meCount} assigned to you</Text>
    {turns.map(t=><Pressable key={[t.schedule_id,t.from,t.membership_id,t.cover_id].join("/")} accessibilityRole="button" onPress={()=>select({turn:t})} style={styles.cover}><Text style={styles.strong}>{t.schedule_name} · {t.cover?"Cover":"On call"}</Text><Text>{t.name} · {sayMoment(t.from,zone)} – {sayMoment(t.to,zone)}</Text></Pressable>)}
    {rows.map(i=><Pressable key={i.id} accessibilityRole="button" onPress={()=>select({item:i})} style={styles.row}><View style={styles.time}><Text style={styles.strong}>{"at" in i?sayTime(i.at,zone):"All day"}</Text>{isDue(i)&&i.late&&<Text style={styles.late}>Late</Text>}</View><View style={{flex:1,gap:4}}><Text style={styles.meta}>{labels[i.kind]}{isDue(i)?" · "+i.ticket.reference:""}</Text><Text style={styles.name}>{itemName(i)}</Text>{isDue(i)&&<View style={{gap:4}}>{!!i.ticket.customer_name && <Text style={styles.meta}>{i.ticket.customer_name}</Text>}<QueueTag name={i.ticket.queue?.name} color={i.ticket.queue?.color}/></View>}</View><Text style={styles.meta}>›</Text></Pressable>)}
    {!rows.length&&<Text style={styles.meta}>No matching work for this day.</Text>}</>}
    {range && !profile.demo && !profile.support && <CalendarSubscription key={profile.membership_id+origin} origin={origin}/>}
    <Sheet title="Calendar filters" visible={filters} close={()=>setFilters(false)}><CalendarButton label="Only mine" active={mine} press={()=>setMine(!mine)}/><Text style={styles.heading}>Show</Text><CalendarButton label="All work" active={!kind} press={()=>setKind("")}/>{Object.entries(labels).map(([k,label])=><CalendarButton key={k} label={label} active={kind===k} press={()=>setKind(k)}/>)}<Text style={styles.heading}>Queue</Text><CalendarButton label="All queues" active={!queue} press={()=>setQueue("")}/>{range?.queues.map(q=><CalendarButton key={q.id} label={q.name} active={queue===q.id} press={()=>setQueue(q.id)}/>)}<CalendarButton label="Done" press={()=>setFilters(false)}/></Sheet>
    {selection && range && <CalendarActions selection={selection} range={range} zone={zone} day={day} origin={origin} profile={profile} open={open} close={()=>select(undefined)} expire={expire} saved={msg=>{select(undefined);setNotice(msg);refresh(v=>v+1);}}/>}
  </ScrollView>;
}
const styles=StyleSheet.create({
  page:{paddingHorizontal:18,paddingTop:4,paddingBottom:40,gap:12},line:{flexDirection:"row",alignItems:"center",justifyContent:"space-between",gap:6,flexWrap:"wrap"},wrap:{flexDirection:"row",gap:4},
  title:{fontFamily:serif,fontSize:36,color:"#272229"},month:{fontSize:19,fontWeight:"600"},heading:{fontFamily:serif,fontSize:23,color:"#302935"},group:{gap:6,paddingVertical:8},
  grid:{flexDirection:"row",flexWrap:"wrap"},weekday:{width:"14.285%",textAlign:"center",color:"#67616D",fontSize:12},cell:{width:"14.285%",minHeight:44,alignItems:"center",justifyContent:"center"},
  date:{width:32,height:32,borderRadius:16,alignItems:"center",justifyContent:"center"},digit:{color:"#302A35",fontWeight:"600"},active:{backgroundColor:"#554065"},button:{minHeight:44,paddingHorizontal:12,alignItems:"center",justifyContent:"center",borderRadius:13,backgroundColor:"#F4F1F5"},buttonText:{color:"#4A3958",fontWeight:"600"},
  meta:{fontSize:13,color:"#655F69"},feedback:{color:"#245D48"},strong:{fontSize:14,fontWeight:"600",color:"#302A35"},cover:{padding:14,gap:4,borderRadius:14,backgroundColor:"#EDF4F1"},row:{flexDirection:"row",alignItems:"center",gap:12,paddingVertical:13,borderTopWidth:StyleSheet.hairlineWidth,borderColor:"#DFDBE0"},time:{width:47,gap:4},late:{color:"#A33834",fontSize:12,fontWeight:"600"},name:{fontSize:17,color:"#302A35"}
});
