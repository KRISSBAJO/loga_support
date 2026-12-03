import React,{useState} from "react";
import {Text,View} from "react-native";
import {Action,Field,SubmitAction,ui,type Actions} from "./WorkspaceFeeds";

type ChannelHit={id:string;title:string;snippet:string;open:{kind:string;channel_id:string;thread_id:string;post_id:string}};
export function ChannelSearch({open,run,busy}:{ }&Pick<Actions,"open"|"run"|"busy">){
  const [term,search]=useState(""),[hits,setHits]=useState<ChannelHit[]>();
  return <View>
    <View style={ui.section}><Field label="Search messages across channels" value={term} change={v=>{search(v);setHits(undefined);}} max={200}/>
      <SubmitAction label="Search messages" disabled={busy||term.trim().length<2} press={()=>run(async c=>{
        const result=await c.read<{results:ChannelHit[]}>("workspace-search?type=channels&q="+encodeURIComponent(term.trim()));
        setHits(result.results.filter(h=>h.open?.kind==="thread"));
      })}/>
      {hits?.length===0&&<Text style={ui.meta}>No matching messages.</Text>}
      {hits?.map(h=><Action key={h.id} label={h.title+" · "+(h.snippet??"").replace(/[‹›]/g,"")} press={()=>open({screen:"Thread",id:h.open.thread_id,channel:h.title,focus:h.open.post_id})}/>)}
    </View>
  </View>;
}
