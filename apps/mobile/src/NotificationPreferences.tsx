import {RelayLoading} from "./RelayLoading";
import React, {useEffect,useRef,useState} from "react";
import {Switch,Text,View} from "react-native";
import {request} from "./agentApi";
import {Action,Field,ui} from "./WorkspaceFeeds";

type Settings={my_timezone:string|null;clock:string;quiet_from:string|null;quiet_to:string|null;timezone:string;urgent_breaks_quiet:boolean;dnd_now:boolean;dnd_until:string|null};
type Delivery={route:string;status:string;reason:string|null;device_label?:string};
type Notice={id:string;title:string;opened_at:string|null;deliveries:Delivery[]};
function describe(d:Delivery) {
  return [d.device_label??d.route,d.status==="sent"?"Accepted by provider":d.status,d.reason].filter(Boolean).join(" · ");
}
export function NotificationPreferences({origin,readOnly}:{origin:string;readOnly:boolean}) {
  const [settings,setSettings]=useState<Settings>(),[from,setFrom]=useState(""),[to,setTo]=useState("");
  const [error,setError]=useState(""),[busy,setBusy]=useState(false),[revision,reload]=useState(0);
  const [recent,setRecent]=useState<Notice[]>(),[test,setTest]=useState<Delivery[]>();
  const [zone,setZone]=useState("");
  const deviceZone=Intl.DateTimeFormat().resolvedOptions().timeZone;
  const action=useRef<AbortController|null>(null);
  useEffect(()=>{
    const controller=new AbortController();
    request<Settings>(origin,"staff/notifications/settings",controller.signal).then(s=>{
      if(!s||controller.signal.aborted)return;
      setSettings(s);setZone(s.my_timezone??"");setFrom(s.quiet_from??"");setTo(s.quiet_to??"");setError("");
    }).catch(e=>{if(!controller.signal.aborted)setError(e.message);});
    return ()=>{controller.abort();action.current?.abort();};
  },[origin,revision]);
  async function run(work:(signal:AbortSignal)=>Promise<void>) {
    if(action.current)return;
    const c=new AbortController();action.current=c;setBusy(true);setError("");
    try {await work(c.signal);} catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:"Request failed.");}
    finally {action.current=null;if(!c.signal.aborted)setBusy(false);}
  }
  function save(changes:Partial<Settings>&{dnd_minutes?:number}) {
    void run(async signal=>{
      const s=await request<Settings>(origin,"staff/notifications/settings",signal,{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify(changes)});
      if(s&&!signal.aborted){
        setSettings(s);
        if("my_timezone" in changes)setZone(s.my_timezone??"");
        if("quiet_from" in changes){setFrom(s.quiet_from??"");setTo(s.quiet_to??"");}
      }
    });
  }
  const validTime=(v:string)=>/^([01]\d|2[0-3]):[0-5]\d$/.test(v);
  const valid=(!from&&!to)||(validTime(from)&&validTime(to)&&from!==to);
  const locked=busy||readOnly;
  return <View style={ui.section}>
    {!!error && <Text accessibilityRole="alert">{error}</Text>}
    {!settings && !error && <RelayLoading/>}
    {!settings && !!error && <Action label="Reload notification settings" press={()=>reload(n=>n+1)}/>}
    {settings && <><View style={ui.group}><Text style={ui.main}>Your time zone</Text>
      <Text style={ui.meta}>Calendar, quiet hours and morning summary · {settings.clock}</Text>
      <Field label="Time zone, e.g. America/Chicago" value={zone} change={setZone} max={64}/>
      <View style={ui.actions}><Action label="Save time zone" disabled={locked||!zone.trim()||zone.trim()===settings.my_timezone} press={()=>save({my_timezone:zone.trim()})}/>
      <Action label={"Use device · "+deviceZone} disabled={locked||settings.my_timezone===deviceZone} press={()=>save({my_timezone:deviceZone})}/>
      <Action label="Use desk time" disabled={locked||!settings.my_timezone} press={()=>save({my_timezone:null})}/></View>
    </View><View style={ui.group}><Text style={ui.main}>Quiet hours</Text><Text style={ui.meta}>Your clock · {settings.clock}</Text>
      <Field label="Start (HH:MM)" value={from} change={setFrom} max={5}/><Field label="End (HH:MM)" value={to} change={setTo} max={5}/>
      <View style={ui.actions}><Action label="Save hours" disabled={locked||!valid} press={()=>save({quiet_from:from||null,quiet_to:to||null})}/>
      <Action label="Clear hours" disabled={locked} press={()=>save({quiet_from:null,quiet_to:null})}/></View>
      <View style={{flexDirection:"row",alignItems:"center",justifyContent:"space-between"}}><Text style={ui.copy}>Allow urgent escalations</Text><Switch accessibilityLabel="Allow urgent escalations" value={settings.urgent_breaks_quiet} disabled={locked} onValueChange={v=>save({urgent_breaks_quiet:v})}/></View>
    </View><View style={ui.group}><Text style={ui.main}>Do not disturb</Text>
      <Text style={ui.meta}>{settings.dnd_now&&settings.dnd_until?"Paused until "+new Date(settings.dnd_until).toLocaleString():"Available"}</Text>
      <View style={ui.actions}>{(settings.dnd_now?[0]:[60,480]).map(n=><Action key={n} label={n?"Pause "+n/60+"h":"Resume"} disabled={locked} press={()=>save({dnd_minutes:n})}/>)}</View>
    </View></>}
    <View style={ui.group}><Text style={ui.main}>Delivery</Text><Text style={ui.meta}>A test reaches your registered devices even during quiet hours.</Text>
      <Action label="Send test notification" disabled={locked} press={()=>void run(async signal=>{
        const result=await request<{deliveries:Delivery[]}>(origin,"staff/notifications/test",signal,{method:"POST"});setTest(result?.deliveries??[]);
      })}/>
      {test?.length===0 && <Text style={ui.meta}>No registered devices received the test.</Text>}
      {test?.map((d,i)=><Text key={i} style={ui.copy}>{describe(d)}</Text>)}
      <Action label="Recent deliveries" disabled={busy} press={()=>void run(async signal=>{const page=await request<{notifications:Notice[]}>(origin,"staff/notifications",signal);setRecent(page?.notifications??[]);})}/>
      {recent?.length===0 && <Text style={ui.meta}>No deliveries yet.</Text>}
      {recent?.map(n=><View style={ui.line} key={n.id}><Text style={ui.main}>{n.title}</Text>
        {n.deliveries.map((d,i)=><Text style={ui.meta} key={i}>{describe(d)}</Text>)}
        <Text style={ui.copy}>{n.opened_at?"Opened "+new Date(n.opened_at).toLocaleString():"No opening recorded"}</Text></View>)}
    </View>
  </View>;
}
