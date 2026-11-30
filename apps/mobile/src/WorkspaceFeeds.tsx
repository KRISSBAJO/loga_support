import {Avatar, FeedHeader, IconButton, Sheet, Tabs, s as feed} from "./FeedChrome";
import React, {useState} from "react";
import {Pressable, StyleSheet, Text, TextInput, View} from "react-native";
import {activityDestination, type Activity, type ActivityFilter, type Channel, type Route, type agentClient} from "./liveData";

export type Actions = {
  open:(r:Route)=>void;
  run:(work:(client:ReturnType<typeof agentClient>)=>Promise<void>)=>void;
  writable:boolean;
  busy:boolean;
};
export const ui=StyleSheet.create({
  section:{gap:12,paddingVertical:6},
  group:{padding:16,gap:12,borderWidth:StyleSheet.hairlineWidth,borderColor:"#ded8df",borderRadius:14,backgroundColor:"white"},
  line:{paddingVertical:13,borderBottomWidth:StyleSheet.hairlineWidth,borderColor:"#ded8df",gap:5},
  actions:{flexDirection:"row",flexWrap:"wrap",alignItems:"center",gap:8},
  main:{fontSize:17,fontWeight:"600",color:"#302732"},
  copy:{fontSize:15,lineHeight:21,color:"#514852"},
  meta:{fontSize:13,color:"#685e6b"},
  action:{minHeight:42,paddingHorizontal:10,justifyContent:"center",borderRadius:10},
  active:{backgroundColor:"#eee6f6"},
  label:{fontSize:14,fontWeight:"600",color:"#65477c"},
  field:{backgroundColor:"white",borderWidth:1,borderColor:"#d8d1da",borderRadius:12,paddingHorizontal:14,paddingVertical:11,fontSize:16,color:"#302732"}
});
export function Action({label,press,selected,disabled=false}:{label:string;press:()=>void;selected?:boolean;disabled?:boolean}){
  return <Pressable accessibilityRole="button" accessibilityState={{selected,disabled}} disabled={disabled} onPress={press} style={[ui.action,selected&&ui.active,disabled&&{opacity:0.45}]}><Text style={ui.label}>{label}</Text></Pressable>;
}
export function Field({label,value,change,max=250}:{label:string;value:string;change:(v:string)=>void;max?:number}){
  return <TextInput style={ui.field} accessibilityLabel={label} placeholder={label} value={value} onChangeText={change} maxLength={max}/>;
}
const filters:Record<ActivityFilter,string>={all:"All",unread:"Unread",mentions:"Mentions",assigned:"Assigned"};
export function ActivityFeed({items,filter,next,open,run,writable,busy,unread}:{items:Activity[];filter:ActivityFilter;next?:string|null;unread:number}&Actions){
  const [menu,setMenu]=useState<string>();
  const selected=items.find(item=>item.id===menu);
  const mutate=(work:Parameters<Actions["run"]>[0])=>run(async client=>{await work(client);setMenu(undefined);});
  return <View>
    <FeedHeader title="Activity"><IconButton label="Activity options" icon="more" press={()=>setMenu("feed")}/></FeedHeader>
    <Tabs items={filters} value={filter} select={f=>open({screen:"Activity",filter:f})}/>
    {!items.length&&<Text style={feed.empty}>{filter==="unread"?"You’re all caught up.":"No activity in this view."}</Text>}
    {items.map(item=>{
      const target=activityDestination(item),w=item.accessible?item.where:null;
      const title=w?.type==="channel"?"# "+w.channel_name:w?.type==="ticket"?w.subject:w?.title;
      const actor=w?item.actors[0]:undefined;
      const event=({mention:"mentioned you",reply:"replied",assigned:"assigned an item",escalation:"escalated an item",reminder:"Reminder"} as Record<string,string>)[item.kind]??item.kind;
      const when=new Date(item.updated_at);
      const time=when.toDateString()===new Date().toDateString()?when.toLocaleTimeString(undefined,{hour:"numeric",minute:"2-digit"}):when.toLocaleDateString(undefined,{month:"short",day:"numeric"});
      return <View style={feed.feedRow} key={item.id}>
        <Avatar name={actor??"Activity"}/>
        <Pressable accessibilityRole="button" accessibilityLabel={(item.read?"Read":"Unread")+", "+(title??"Unavailable")} disabled={!target} style={feed.content} onPress={()=>target&&open(target)}>
          <View style={feed.between}><Text style={feed.time} numberOfLines={1}>{w?[actor,event].filter(Boolean).join(" "):"Access changed"}</Text>{!item.read&&<View style={feed.marker}/>}</View>
          <Text style={feed.title} numberOfLines={2}>{title??"Conversation unavailable"}</Text>
          {!!w&&!!(item.note||item.excerpt)&&<Text style={feed.detail} numberOfLines={2}>{item.note||item.excerpt}</Text>}
          <Text style={feed.time}>{time}{w&&item.events>1?" · "+item.events+" updates":""}</Text>
        </Pressable>
        {writable&&<IconButton label="Actions for activity item" icon="more" press={()=>setMenu(item.id)}/>}
      </View>;
    })}
    {next&&<Action label="Older activity" press={()=>open({screen:"Activity",filter,cursor:next})}/>}
    <Sheet title={selected?"Activity item":"Activity options"} visible={!!menu} close={()=>setMenu(undefined)}>
      {menu==="feed"?<>
        <Action label="Saved reminders" press={()=>{setMenu(undefined);open({screen:"Reminders"});}}/>
        {writable&&unread>0&&<Action label="Mark all as read" disabled={busy} press={()=>mutate(async c=>{await c.post("activity/read",{all:true});})}/>}
      </>:selected&&<>
        <Action label={selected.read?"Mark unread":"Mark read"} disabled={busy} press={()=>mutate(async c=>{await c.post("activity/read",{ids:[selected.id],unread:selected.read});})}/>
        {selected.accessible&&<Action label="Snooze for one hour" disabled={busy} press={()=>mutate(async c=>{await c.post("activity/"+selected.id+"/snooze",{until:new Date(Date.now()+3600000).toISOString()});})}/>}
      </>}
    </Sheet>
  </View>;
}
export function ChannelList({channels,archived,messageSearch,open,run,writable,busy}:{channels:Channel[];archived:boolean;messageSearch:React.ReactNode}&Actions){
  const [query,search]=useState(""),[creating,create]=useState(false),[name,setName]=useState(""),[topic,setTopic]=useState(""),[privateChannel,privacy]=useState(false);
  const [searching,setSearching]=useState(false);
  const matches=channels.filter(c=>Boolean(c.archived_at)===archived && (c.name+" "+(c.topic??"")).toLowerCase().includes(query.trim().toLowerCase()));
  return <View style={ui.section}>
    <FeedHeader title="Channels"><IconButton icon="search" label="Search channel messages" press={()=>setSearching(true)}/>{writable&&<IconButton icon="add" label="Create channel" press={()=>create(true)}/>}</FeedHeader>
    <Field label="Find a channel" value={query} change={search}/>
    <Tabs items={{active:"Active",archived:"Archived"}} value={archived?"archived":"active"} select={key=>open({screen:"Channels",archived:key==="archived"})}/>
    <Sheet title="Search messages" visible={searching} close={()=>setSearching(false)}>{messageSearch}</Sheet>
    <Sheet title="New channel" visible={creating} close={()=>create(false)}>
    {creating&&<View style={ui.group}><Field label="Channel name" value={name} change={setName} max={80}/><Field label="Topic (optional)" value={topic} change={setTopic}/>
      <View style={ui.actions}><Action label="Workspace" selected={!privateChannel} press={()=>privacy(false)}/><Action label="Private" selected={privateChannel} press={()=>privacy(true)}/></View>
      <Action label="Create channel" disabled={busy||!name.trim()} press={()=>run(async c=>{const channel=await c.post("channels",{name:name.trim(),topic:topic.trim(),visibility:privateChannel?"private":"workspace"}) as Channel;open({screen:"Channel",id:channel.id,name:channel.name});})}/>
    </View>}
    </Sheet>
    {!matches.length&&<Text style={ui.copy}>{query?"No matching channels.":archived?"No archived channels.":"No channels yet."}</Text>}
    {matches.map(c=><Pressable accessibilityRole="button" key={c.id} style={feed.feedRow} onPress={()=>open({screen:"Channel",id:c.id,name:c.name})}>
      <View style={feed.channelMark}><Text style={feed.hash}>#</Text></View>
      <View style={feed.content}><Text style={feed.title}>{c.name}</Text><Text numberOfLines={1} style={feed.detail}>{c.topic||((c.visibility==="private"?"Private":"Workspace")+" · "+c.member_count+" members")}</Text></View>
      {c.unread>0&&<Text accessibilityLabel={c.unread+" unread"} style={feed.count}>{c.unread}</Text>}
    </Pressable>)}
  </View>;
}
