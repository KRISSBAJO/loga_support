import React,{useEffect,useRef,useState} from "react";
import {AppState,Pressable,StyleSheet,Text,TextInput,View} from "react-native";
import {request} from "./agentApi";
import {QueueTag} from "./QueueTag";
import {Avatar} from "./FeedChrome";
import {presenceLabel,type OwnerChoice,type Viewer} from "./ticketHandoff";

export function OwnerPicker({people,owner,choose,disabled}:{people:OwnerChoice[];owner:string|null;choose:(id:string|null)=>void;disabled:boolean}) {
  const [search,setSearch]=useState(""),[selected,select]=useState(owner);
  const term=search.trim().toLowerCase();
  const visible=people.filter(p=>[p.display_name,p.responsibilities,...(p.queues??[])].some(value=>value?.toLowerCase().includes(term)));
  return <View style={{gap:12}}>
    {people.length>4 && <TextInput accessibilityLabel="Search teammates" placeholder="Search name, queue or responsibility" value={search} onChangeText={setSearch} style={styles.search}/>}
    {visible.map(p=><Pressable key={p.id} accessibilityRole="radio" accessibilityState={{checked:selected===p.id,disabled}} disabled={disabled} onPress={()=>select(p.id)} style={styles.person}>
      <Avatar name={p.display_name}/>
      <View style={{flex:1,gap:4}}><Text style={styles.name}>{p.display_name}</Text>
        {owner===p.id && <Text style={styles.meta}>Current owner</Text>}
        {!!p.away_until && <Text style={styles.away}>Away until {p.away_until}</Text>}
        {!!p.responsibilities && <Text style={styles.meta}>{p.responsibilities}</Text>}
        <View style={styles.tags}>{(p.queue_tags??p.queues?.map(name=>({name,color:"slate"}))??[]).map(q=><QueueTag key={q.name} {...q}/>)}</View>
      </View><View accessible={false} style={[styles.radio,p.id===selected && styles.checked]}/></Pressable>)}
    {!visible.length && <Text style={styles.meta}>No matching teammates.</Text>}
    {owner && <Pressable accessibilityRole="radio" accessibilityState={{checked:selected===null}} disabled={disabled} onPress={()=>select(null)} style={styles.person}><Text style={[styles.name,{flex:1}]}>Leave unassigned</Text><View style={[styles.radio,selected===null&&styles.checked]}/></Pressable>}
    <Pressable accessibilityRole="button" disabled={disabled||selected===owner} accessibilityState={{disabled:disabled||selected===owner}} onPress={()=>choose(selected)} style={[styles.save,(disabled||selected===owner)&&{opacity:0.45}]}><Text style={styles.saveLabel}>{disabled?"Please wait…":"Save owner"}</Text></Pressable>
  </View>;
}

export function useTicketPresence(origin:string,desk:string,id:string|undefined,self:string,typing:boolean) {
  const [label,setLabel]=useState("");
  const state=useRef(typing);state.current=typing;
  const notify=useRef<()=>void>(()=>{});
  useEffect(()=>{
    setLabel("");if(!id)return;
    let closed=false,active=AppState.currentState!=="background" && AppState.currentState!=="inactive",pending=false,dirty=false;
    let timeout:ReturnType<typeof setTimeout>|undefined;
    const send=async()=>{
      if(pending){dirty=true;return;}
      pending=true;
      const c=new AbortController();
      const limit=setTimeout(()=>c.abort(),6500);
      const status=closed||!active?"left":state.current?"typing":"viewing";
      try{
        const result=await request<{viewers:Viewer[]}>(origin,"agent/tickets/"+id+"/presence",c.signal,{method:"POST",headers:{"Content-Type":"application/json","x-desk":desk},body:JSON.stringify({state:status})});
        if(!closed && active && status!=="left"){
          setLabel(presenceLabel(result?.viewers??[],self));
          clearTimeout(timeout);timeout=setTimeout(()=>setLabel(""),30000);
        }
      }catch{if(!closed)setLabel("");}
      finally{clearTimeout(limit);pending=false;if(dirty){dirty=false;void send();}}
    };
    notify.current=()=>{if(active)void send();};
    void send();
    const timer=setInterval(()=>{if(active)void send();},8000);
    const sub=AppState.addEventListener("change",next=>{
      const foreground=next==="active";if(foreground===active)return;
      active=foreground;if(!active)setLabel("");void send();
    });
    return ()=>{closed=true;sub.remove();clearTimeout(timeout);clearInterval(timer);notify.current=()=>{};void send();};
  },[origin,desk,id,self]);
  const previous=useRef(typing);
  useEffect(()=>{if(previous.current!==typing){previous.current=typing;notify.current();}},[typing]);
  return label;
}

const styles=StyleSheet.create({
  search:{minHeight:46,borderRadius:12,backgroundColor:"#F4F1F5",paddingHorizontal:14,fontSize:15},
  person:{flexDirection:"row",alignItems:"center",gap:12,paddingVertical:12,minHeight:52,borderBottomWidth:StyleSheet.hairlineWidth,borderColor:"#E1DBE4"},
  name:{fontSize:17,fontWeight:"600",color:"#2A252D"},meta:{fontSize:14,color:"#665F69"},away:{fontSize:13,color:"#81551B"},
  tags:{flexDirection:"row",gap:5,flexWrap:"wrap"},radio:{width:19,height:19,borderRadius:10,borderWidth:1,borderColor:"#A89FAA"},checked:{borderWidth:6,borderColor:"#725686"},
  save:{minHeight:48,alignItems:"center",justifyContent:"center",backgroundColor:"#332D38",borderRadius:13},saveLabel:{fontSize:16,fontWeight:"600",color:"white"}
});
