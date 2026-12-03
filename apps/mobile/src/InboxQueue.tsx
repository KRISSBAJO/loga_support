import {RelayLoading} from "./RelayLoading";
import { Sheet } from "./FeedChrome";
import { QueueTag } from "./QueueTag";
import React, { useState } from "react";
import { Image, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import type { InboxView, PageData } from "./liveData";
import { serif } from "./Editorial";

type Queue = InboxView;
type Props = {
  view: Queue;
  data: Extract<PageData, {kind: "queue"}>;
  query: string;
  setQuery: (value: string) => void;
  teamId?: string;
  openViews: () => void;
  saveView?:(name:string,filters:Record<string,string>)=>Promise<void>;
  busy:boolean;
  overdue?:(id:string,name:string)=>void;
  switchQueue: (view: Queue, teamId?:string) => void;
  openTicket: (id: string) => void;
  searchWorkspace: (query:string) => void;
  nextPage: () => void;
};

const labels = {mine:"Assigned to me",all:"All open",unassigned:"Unassigned",waiting_on_customer:"Waiting on customer"} as const;

export function InboxQueue({view, teamId, openViews, saveView,busy, overdue, data, query, setQuery, switchQueue, openTicket, searchWorkspace, nextPage}: Props) {
  const [focused, setFocused] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [saving,setSaving]=useState(false),[viewName,setViewName]=useState(""),[late,setLate]=useState(false),[saveError,setSaveError]=useState("");
  const term = query.trim().toLowerCase();
  const matches = data.tickets.filter(t => [t.reference,t.subject,t.customer_name].join(" ").toLowerCase().includes(term));
  const {counts} = data;
  const team = counts.teams.find(t=>t.id===teamId);
  const title = view==="team" ? team?.name ?? "Team queue" : labels[view];
  const count = view==="team" ? team?.open_count : counts[view==="all"?"all_open":view];
  function choice(label:string, select:()=>void, selected=false) {
    return <Pressable key={label} accessibilityRole="button" accessibilityState={{selected}} onPress={()=>{setChoosing(false);select();}} style={[s.option,selected && s.chosen]}><Text style={s.name}>{label}</Text>{selected && <Text style={s.meta}>Selected</Text>}</Pressable>;
  }
  return <View style={s.page}>
    <View style={s.tools}><Pressable accessibilityRole="button" accessibilityLabel="Choose inbox queue" accessibilityState={{expanded:choosing}} style={s.picker} onPress={()=>setChoosing(true)}>
      <Text style={s.label}>{title}</Text><Text style={s.count}>{count}</Text><View style={s.down}/></Pressable>
      <Pressable accessibilityRole="button" onPress={openViews} style={s.option}><Text style={s.label}>Saved views</Text></Pressable></View>
    {team && overdue && view==="team" && choice("Overdue in "+team.name,()=>overdue(team.id,team.name))}
    {saveView && <Pressable accessibilityRole="button" style={s.option} onPress={()=>{setViewName(title);setLate(false);setSaveError("");setSaving(true);}}><Text style={s.label}>Save current filter</Text></Pressable>}
    <Sheet title="Save personal view" visible={saving} close={()=>{if(!busy)setSaving(false);}}>
      <Text style={s.meta}>{title}{term?" · "+query.trim():""}</Text>
      <TextInput accessibilityLabel="View name" placeholder="View name" value={viewName} maxLength={80} onChangeText={setViewName} style={s.search}/>
      <Pressable accessibilityRole="checkbox" accessibilityState={{checked:late}} style={s.option} onPress={()=>setLate(!late)}><Text>Overdue only</Text><Text>{late?"On":"Off"}</Text></Pressable>
      <Pressable accessibilityRole="button" disabled={busy||!viewName.trim()||term.length>100} style={s.picker} onPress={async ()=>{
        const filters:Record<string,string>={status:"open"};
        if(view==="team" && teamId)filters.team_id=teamId;
        if(view==="mine"||view==="unassigned")filters.assignee=view==="mine"?"me":"unassigned";
        if(view==="waiting_on_customer")filters.waiting_on="customer";
        if(term)filters.text=query.trim();
        if(late)filters.due="overdue";
        try {await saveView?.(viewName.trim(),filters);} catch(e){setSaveError(e instanceof Error?e.message:"Could not save the view.");}
      }}>{busy?<RelayLoading size="inline" label="Saving view"/>:<Text style={s.label}>Save personal view</Text>}</Pressable>
      {!!saveError && <Text accessibilityRole="alert">{saveError}</Text>}
      {term.length>100 && <Text>Shorten the search to 100 characters to save.</Text>}
    </Sheet>
    <Sheet title="Choose a queue" visible={choosing} close={()=>setChoosing(false)}>
      {(Object.keys(labels) as (keyof typeof labels)[]).map(k=>choice(labels[k]+"  "+counts[k==="all"?"all_open":k],()=>switchQueue(k),view===k))}
      <Text style={s.meta}>Team queues</Text>
      {counts.teams.map(t=>choice(t.name+"  "+t.open_count,()=>switchQueue("team",t.id),view==="team" && t.id===teamId))}
    </Sheet>
    <View style={[s.search, focused && s.focused]}>
      <View accessible={false} style={s.lens}><View style={s.handle}/></View>
      <TextInput accessibilityLabel="Filter loaded requests by subject, customer or reference"
        placeholder="Filter this page" placeholderTextColor="#746B77" value={query} onChangeText={setQuery}
        onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        autoCorrect={false} autoCapitalize="none" returnKeyType="search" onSubmitEditing={()=>{if(term.length>=2) searchWorkspace(query.trim());}} style={s.input}/>
      {!!query && <Pressable accessibilityRole="button" accessibilityLabel="Clear filter" onPress={()=>setQuery("")} style={s.clear}>
        <Text style={s.cross}>×</Text></Pressable>}
    </View>
    {term.length >= 2 && choice("Search all requests",()=>searchWorkspace(query.trim()))}
    {!matches.length && <View style={s.empty}>
      <View style={s.seal}><Image accessible={false} source={require("./inbox.png")} style={s.sealIcon}/></View>
      <Text style={s.title}>{term ? "No matching requests" : "No requests in this queue"}</Text>
      <Text style={s.hint}>{term ? "Try a subject, customer name or ticket reference." : view === "mine" ? "Pick up a request from Unassigned to see it here." : "Requests appear here when they match this queue."}</Text>
    </View>}
    {!term && !matches.length && view==="mine" && choice("Open unassigned requests",()=>switchQueue("unassigned"))}
    {matches.map(t => <Pressable key={t.id} accessibilityRole="button" accessibilityLabel={[t.subject,t.reference,t.customer_name,t.team_name,t.priority,t.next_response_due_at?"Response due "+new Date(t.next_response_due_at).toLocaleString():null].filter(Boolean).join(", ")} accessibilityHint="Opens the request conversation" onPress={()=>openTicket(t.id)}
      style={({pressed})=>[s.row, pressed && s.pressed]}>
      <View style={s.copy}><Text style={s.meta}>{t.reference}</Text>
        <Text style={s.subject}>{t.subject}</Text><Text style={s.name}>{t.customer_name}</Text><QueueTag name={t.team_name} color={t.team_color}/></View>
      <Text accessible={false} style={s.arrow}>›</Text>
    </Pressable>)}
    {!!data.next_cursor && <Pressable accessibilityRole="button" onPress={nextPage} style={s.next}>
      <Text style={s.label}>Next page →</Text></Pressable>}
  </View>;
}
const s = StyleSheet.create({
  tools:{flexDirection:"row",justifyContent:"space-between",alignItems:"center",flexWrap:"wrap"}, option:{minHeight:46,flexDirection:"row",alignItems:"center",justifyContent:"space-between",paddingHorizontal:12,gap:8,borderRadius:12},chosen:{backgroundColor:"#F1EDF5"},picker:{flexDirection:"row",gap:10,alignItems:"center",minHeight:44,paddingHorizontal:14,borderRadius:22,backgroundColor:"#F2EFF4",maxWidth:"100%"},count:{fontSize:13,fontWeight:"600",color:"#66516F"},down:{width:7,height:7,borderBottomWidth:1.5,borderRightWidth:1.5,borderColor:"#605B64",transform:[{rotate:"45deg"}]},
  page:{gap:14}, tabs:{flexDirection:"row",padding:4,borderRadius:18,backgroundColor:"#EEE9ED"},
  tab:{flex:1,flexDirection:"row",alignItems:"center",justifyContent:"center",gap:7,minHeight:44,paddingHorizontal:5,borderRadius:15},
  activeTab:{backgroundColor:"#382B3C"}, icon:{width:18,height:18,tintColor:"#655A69"},activeIcon:{tintColor:"#DECAFF"},
  label:{fontWeight:"600",fontSize:14,color:"#514654",flexShrink:1},activeLabel:{color:"#FFFFFF"},pressed:{opacity:0.75},
  search:{flexDirection:"row",alignItems:"center",paddingLeft:17,gap:13,minHeight:48,borderRadius:16,borderWidth:1,borderColor:"#DBD3DD",backgroundColor:"white"},
  focused:{borderColor:"#946DB5"},lens:{width:15,height:15,borderWidth:2,borderColor:"#986AC0",borderRadius:8},
  handle:{position:"absolute",height:2,width:7,backgroundColor:"#986AC0",right:-5,bottom:-2,transform:[{rotate:"45deg"}]},
  input:{flex:1,minHeight:46,color:"#352B39",fontSize:16},clear:{minWidth:44,minHeight:44,alignItems:"center",justifyContent:"center"},cross:{fontSize:23,color:"#66586B"},
  empty:{alignItems:"center",paddingHorizontal:20,paddingVertical:32,gap:9},seal:{height:52,width:52,borderRadius:18,backgroundColor:"#EEE6F8",alignItems:"center",justifyContent:"center",marginBottom:6},
  sealIcon:{width:25,height:25,tintColor:"#74558B"},title:{fontFamily:serif,fontSize:24,color:"#352B39",textAlign:"center"},
  hint:{fontSize:14,lineHeight:21,textAlign:"center",color:"#695E6C",maxWidth:260},row:{flexDirection:"row",alignItems:"center",paddingVertical:12,borderBottomWidth:StyleSheet.hairlineWidth,borderColor:"#DAD3DB"},
  copy:{flex:1,gap:5},meta:{fontSize:12,color:"#75647C"},subject:{fontSize:17,fontWeight:"600",color:"#362938"},name:{color:"#605663"},arrow:{color:"#816C89",fontSize:23},next:{minHeight:44,justifyContent:"center",alignItems:"center"}
});
