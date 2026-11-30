import React,{useState} from "react";
import {Text,View} from "react-native";
import {Action,Field,ui,type Actions} from "./WorkspaceFeeds";

export type SharedRecord = {id:string; type:"ticket"|"incident"; title:string};
type Hit = {title:string;open:{kind:string;ticket_id?:string;incident_id?:string}};
export function RecordPicker({value,choose,run,busy}:{value?:SharedRecord;choose:(r?:SharedRecord)=>void}&Pick<Actions,"run"|"busy">){
  const [expanded,expand]=useState(false),[term,setTerm]=useState(""),[kind,setKind]=useState<"requests"|"incidents">("requests"),[hits,setHits]=useState<Hit[]>();
  if(value)return <Action label={"Remove link: "+value.title} press={()=>choose(undefined)}/>;
  return <View><Action label={expanded?"Close record picker":"Link a request or incident"} press={()=>expand(!expanded)}/>
    {expanded&&<View style={ui.group}><View style={ui.actions}>{(["requests","incidents"] as const).map(k=><Action key={k} label={k==="requests"?"Requests":"Incidents"} selected={kind===k} disabled={busy} press={()=>{setKind(k);setHits(undefined);}}/>)}</View>
      <Field label="Search by title or reference" value={term} change={v=>{setTerm(v);setHits(undefined);}} max={200}/>
      <Action label="Search records" disabled={busy||term.trim().length<2} press={()=>run(async c=>{const result=await c.read<{results:Hit[]}>("workspace-search?type="+kind+"&q="+encodeURIComponent(term.trim()));setHits(result.results);})}/>
      {hits?.length===0&&<Text style={ui.meta}>No matching records.</Text>}
      {hits?.map(h=>{const id=h.open.ticket_id??h.open.incident_id;if(!id)return null;return <Action key={id} label={h.title} press={()=>{choose({id,title:h.title,type:h.open.ticket_id?"ticket":"incident"});expand(false);}}/>;})}
    </View>}
  </View>;
}
