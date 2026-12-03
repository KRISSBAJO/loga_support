import React,{useState} from "react";
import {Linking,Text,TextInput,View} from "react-native";
import {Action,SubmitAction,ui,type Actions} from "./WorkspaceFeeds";
import {ApiError} from "./agentApi";
import {channelNames,callLine,type Calls,type Customer,type Person,type ReplyBy} from "./customerChannels";

function Identity({person,title}:{person:Person;title:string}){
  return <View style={{flex:1,gap:4}}><Text style={ui.meta}>{title}</Text><Text style={ui.label}>{person.name||"Customer"}</Text>
    {!!person.email && <Text selectable>{person.email}</Text>}{!!person.phone && <Text selectable>{person.phone}</Text>}
    <Text style={ui.meta}>{person.requests} requests</Text></View>;
}
export function CustomerContact({person,manage,desk,exclude,open,run,busy}:{person:Customer;manage:boolean;desk:string;exclude?:string}&Actions){
  const [editing,edit]=useState(false),[email,setEmail]=useState(""),[phone,setPhone]=useState("");
  const [other,choose]=useState<Person>(),[result,notice]=useState("");
  const start=()=>{setEmail(person.email??"");setPhone(person.phone??"");edit(true);notice("");};
  if(other && manage)return <View style={ui.group}>
    <Text accessibilityRole="header" style={ui.label}>Merge customers?</Text>
    <View style={{flexDirection:"row",gap:12}}><Identity person={person} title="Keep this profile"/><Identity person={other} title="Move into it"/></View>
    <Text>Requests and contact history move to the first profile. This cannot be undone.</Text>
    <SubmitAction label="Confirm merge" disabled={busy} press={()=>run(async c=>{
      const response=await c.post("customers/"+person.id+"/merge",{other_id:other.id}) as {moved_requests:number};
      choose(undefined);edit(false);notice("Merged · "+response.moved_requests+" requests moved.");
    })}/><Action label="Cancel" disabled={busy} press={()=>choose(undefined)}/>
  </View>;
  if(editing && manage)return <View style={ui.group}>
    <Text accessibilityRole="header" style={ui.label}>Contact details</Text>
    <Text>Email</Text><TextInput accessibilityLabel="Customer email" style={ui.field} autoCapitalize="none" keyboardType="email-address" value={email} onChangeText={setEmail}/>
    <Text>Phone with country code</Text><TextInput accessibilityLabel="Phone with country code" style={ui.field} keyboardType="phone-pad" value={phone} onChangeText={setPhone}/>
    {!!result && <Text accessibilityRole="alert">{result}</Text>}
    <SubmitAction label="Save contact details" disabled={busy} press={()=>run(async c=>{
      const fields:{email?:string|null;phone?:string|null}={};
      if(email.trim()!==(person.email??""))fields.email=email.trim()||null;
      if(phone.trim()!==(person.phone??""))fields.phone=phone.trim()||null;
      if(fields.phone && !fields.phone.startsWith("+")){notice("Include the country code, starting with +.");return;}
      try{if(Object.keys(fields).length)await c.mutate("PATCH","customers/"+person.id,fields);edit(false);notice("Contact details saved.");}
      catch(e){if(e instanceof ApiError && e.code==="customer_exists" && e.details?.other){choose(e.details.other);return;}throw e;}
    })}/><Action label="Cancel" disabled={busy} press={()=>{edit(false);notice("");}}/>
  </View>;
  return <View style={ui.section}><View style={ui.group}><Identity person={person} title="Customer profile"/>
    {!!person.channels.length && <><Text style={ui.meta}>Has written by</Text><View style={ui.actions}>{person.channels.map(ch=><Text key={ch} style={ui.action}>{channelNames[ch]??ch}</Text>)}</View></>}
    {person.accounts.map((a,i)=><Text key={i}>{channelNames[a.channel]??a.channel}{a.handle?" · "+a.handle:""}</Text>)}
    {manage && <Action label="Edit contact details" press={start}/>}
    {!!result && <Text accessibilityLiveRegion="polite">{result}</Text>}</View>
    {!!person.recent_requests.filter(t=>t.id!==exclude).length && <View style={ui.group}><Text style={ui.label}>Other requests</Text>
    {person.recent_requests.filter(t=>t.id!==exclude).map(t=><Action key={t.id} label={t.reference+" · "+t.subject} press={()=>open({screen:"Ticket",id:t.id,desk})}/>)}</View>}
    {!!person.possible_matches.length && <View style={ui.group}><Text style={ui.label}>May be the same person</Text>{person.possible_matches.map(m=><View key={m.id} style={ui.section}>
      <Identity person={m} title={m.reason==="email"?"Same email address":"Similar name"}/>
      {manage && !person.employee && <Action label="Review merge" press={()=>choose(m)}/>}</View>)}</View>}
  </View>;
}
export function ReplyChoice({routing,id,run,busy,writable,onChange}:{routing:ReplyBy;id:string;onChange:(value:ReplyBy)=>void}&Actions){
  const [expanded,toggle]=useState(false);
  if(!writable||!routing.can_choose)return null;
  return <View><Action label={routing.next==="email"?"Reply by email":routing.next==="help_center"?"Reply destination":"Reply on "+(channelNames[routing.next]??routing.next)} disabled={busy} press={()=>toggle(!expanded)}/>
    {expanded && <View style={ui.actions}>{[null,...routing.options].map(ch=><Action key={ch??"auto"} label={ch?(channelNames[ch]??ch):"Automatic"} selected={routing.reply_by===ch} disabled={busy} press={()=>run(async c=>{
      const updated=await c.mutate("PUT","tickets/"+id+"/reply-by",{reply_by:ch}) as ReplyBy;
      toggle(false);onChange(updated);
    })}/>)}</View>}</View>;
}
export function PhoneCalls({value,id,origin,writable,run,busy}:{value:Calls|null|undefined;id:string;origin:string}&Actions){
  const [ringing,setRinging]=useState("");
  if(value===null)return <Text>Call history unavailable. Pull to refresh.</Text>;
  if(!value || (!value.calls.length && !value.can_call))return null;
  return <View style={ui.group}><Text accessibilityRole="header" style={ui.label}>Phone calls</Text>
    {value.calls.map(c=><View key={c.id} style={ui.section}><Text>{callLine(c)}</Text><Text style={ui.meta}>{new Date(c.created_at).toLocaleString()}</Text>
      {c.has_recording && <><Text style={ui.meta}>Playback uses your signed-in desk browser.</Text><Action label="Open voicemail in browser" press={()=>run(async()=>{
        await Linking.openURL(origin+"/v1/agent/calls/"+encodeURIComponent(c.id)+"/recording");
      })}/></>}</View>)}
    {value.can_call && writable && <><Text style={ui.meta}>Your phone rings first. Answer to connect to the customer.</Text><Action label="Call the customer" disabled={busy||value.calls.some(c=>c.status==="ringing")} press={()=>run(async c=>{
      const result=await c.post("tickets/"+id+"/calls",{}) as {ringing:string};
      setRinging("Your phone ("+result.ringing+") is ringing. Answer it to be connected.");
    })}/></>}
    {!value.can_call && !!value.why_not && <Text>{value.why_not}</Text>}
    {!!ringing && <Text accessibilityLiveRegion="polite">{ringing}</Text>}
  </View>;
}
