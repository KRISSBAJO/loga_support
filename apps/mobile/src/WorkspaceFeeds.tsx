import {channelLabel} from "./channelLabel";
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
  submit:{minHeight:48,borderRadius:24,alignItems:"center",justifyContent:"center",backgroundColor:"#252329",paddingHorizontal:14},
  submitText:{fontSize:16,fontWeight:"600",color:"white"},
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
export function SubmitAction({label,disabled,press}:{label:string;disabled:boolean;press:()=>void}) {
  return <Pressable accessibilityRole="button" accessibilityState={{disabled}} disabled={disabled} onPress={press}
    style={[ui.submit,disabled && {backgroundColor:"#706D75"}]}><Text style={ui.submitText}>{label}</Text></Pressable>;
}
export function Field({label,value,change,max=250,multiline=false}:{label:string;value:string;change:(v:string)=>void;max?:number;multiline?:boolean}){
  return <TextInput multiline={multiline} textAlignVertical={multiline?"top":"center"} style={[ui.field,multiline && {minHeight:120}]} accessibilityLabel={label} placeholder={label} value={value} onChangeText={change} maxLength={max}/>;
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
    {!items.length && filter!=="all" && <Action label="View all activity" press={()=>open({screen:"Activity",filter:"all"})}/>}
    {items.map(item=>{
      const target=activityDestination(item),w=item.accessible?item.where:null;
      const title=w?.type==="channel"?(w.direct?"":"# ")+w.channel_name:w?.type==="ticket"?w.subject:w?.title;
      const actor=w?item.actors[0]:undefined;
      const event=w?.type==="channel" && w.direct ? "sent you "+(item.events>1?item.events+" messages":"a message") : ({mention:"mentioned you",reply:"replied",assigned:"assigned an item",escalation:"escalated an item",reminder:"Reminder"} as Record<string,string>)[item.kind]??item.kind;
      const when=new Date(item.updated_at);
      const time=when.toDateString()===new Date().toDateString()?when.toLocaleTimeString(undefined,{hour:"numeric",minute:"2-digit"}):when.toLocaleDateString(undefined,{month:"short",day:"numeric"});
      return <View style={feed.feedRow} key={item.id}>
        <Avatar name={actor??"Activity"}/>
        <Pressable accessibilityRole="button" accessibilityLabel={(item.read?"Read":"Unread")+", "+(title??"Unavailable")} disabled={!target} style={feed.content} onPress={()=>target&&open(target)}>
          <View style={feed.between}><Text style={feed.time} numberOfLines={1}>{w?[w?.type==="channel" && w.direct ? actor||w.channel_name : actor,event].filter(Boolean).join(" "):"Access changed"}</Text>{!item.read&&<View style={feed.marker}/>}</View>
          <Text style={[feed.title,item.read && {fontWeight:"400"}]} numberOfLines={2}>{title??"Conversation unavailable"}</Text>
          {!!w&&!!(item.note||item.excerpt)&&<Text style={feed.detail} numberOfLines={2}>{item.note||item.excerpt}</Text>}
          <Text style={feed.time}>{time}{w&&item.events>1?" · "+item.events+" updates":""}</Text>
        </Pressable>
        {writable&&<IconButton label={"Actions for "+(title??"activity item")} icon="more" press={()=>setMenu(item.id)}/>}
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
export function ChannelList({channels,archived,direct,messageSearch,self,open,run,writable,busy}:{channels:Channel[];archived:boolean;messageSearch:React.ReactNode;self:string;direct:boolean}&Actions){
  const [query,search]=useState(""),[creating,create]=useState(false),[name,setName]=useState(""),[topic,setTopic]=useState(""),[privateChannel,privacy]=useState(false);
  const [searching,setSearching]=useState(false);
  const [people,setPeople]=useState<{id:string;display_name:string}[]>();
  const [members,setMembers]=useState<string[]>([]), [personQuery,setPersonQuery]=useState("");
  const matches=channels.filter(c=>(c.kind==="direct")===direct && Boolean(c.archived_at)===archived && (channelLabel(c)+" "+(c.topic??"")).toLowerCase().includes(query.trim().toLowerCase()));
  return <View style={ui.section}>
    <FeedHeader title="Channels"><IconButton icon="search" label="Search channel messages" press={()=>setSearching(true)}/>{writable&&!direct&&<IconButton icon="add" label="Create channel" press={()=>create(true)}/>}</FeedHeader>
    <Field label={direct?"Find a conversation":"Find a channel"} value={query} change={search}/>
    <Tabs items={{active:"Channels",direct:"Direct messages",archived:"Archived"}} value={archived?"archived":direct?"direct":"active"} select={key=>{
      open({screen:"Channels",archived:key==="archived",direct:key==="direct"});
    }}/>
    {direct&&writable&&<Action label="New message" disabled={busy} press={()=>run(async c=>{
      const result=await c.read<{members:{id:string;display_name:string}[]}>("members");
      setMembers([]);setPersonQuery("");setPeople(result.members.filter(person=>person.id!==self));
    })}/>}
    <Sheet title="New message" visible={!!people} close={()=>setPeople(undefined)} footer={<SubmitAction label="Open conversation" disabled={busy||!members.length} press={()=>run(async c=>{
      const channel=await c.post("direct",{member_ids:members}) as Channel;
      setPeople(undefined);open({screen:"Channel",id:channel.id,name:channelLabel(channel)});
    })}/>}>
      <Field label="Find a teammate" value={personQuery} change={setPersonQuery}/>
      <Text style={ui.meta}>{members.length} of 7 people selected</Text>
      {people?.filter(person=>person.display_name.toLowerCase().includes(personQuery.trim().toLowerCase())).map(person=>{
        const selected=members.includes(person.id);
        return <Action key={person.id} label={person.display_name} selected={selected} disabled={busy||(!selected&&members.length>=7)} press={()=>setMembers(ids=>selected?ids.filter(id=>id!==person.id):[...ids,person.id])}/>;
      })}
    </Sheet>
    <Sheet title="Search messages" visible={searching} close={()=>setSearching(false)}>{messageSearch}</Sheet>
    <Sheet title="New channel" visible={creating} close={()=>{if(!busy)create(false);}} footer={<SubmitAction label="Create channel" disabled={busy||!name.trim()} press={()=>run(async c=>{const channel=await c.post("channels",{name:name.trim(),topic:topic.trim(),visibility:privateChannel?"private":"workspace"}) as Channel;create(false);open({screen:"Channel",id:channel.id,name:channelLabel(channel)});})}/>}>
    {creating&&<View style={ui.group}><Field label="Channel name" value={name} change={setName} max={80}/><Field label="Topic (optional)" value={topic} change={setTopic}/>
      <Text style={ui.meta}>Who can access this channel?</Text><View style={ui.actions}><Action label="Workspace" selected={!privateChannel} press={()=>privacy(false)}/><Action label="Private" selected={privateChannel} press={()=>privacy(true)}/></View>
    </View>}
    </Sheet>
    {!matches.length&&<Text style={ui.copy}>{query?"No matching channels.":archived?"No archived channels.":direct?"No direct messages yet.":"No channels yet."}</Text>}
    {matches.map(c=><Pressable accessibilityRole="button" key={c.id} style={feed.feedRow} onPress={()=>open({screen:"Channel",id:c.id,name:channelLabel(c)})}>
      <View style={feed.channelMark}><Text style={feed.hash}>#</Text></View>
      <View style={feed.content}><Text style={feed.title}>{channelLabel(c)}</Text><Text numberOfLines={1} style={feed.detail}>{c.topic||((c.visibility==="private"?"Private":"Workspace")+" · "+c.member_count+" members")}</Text></View>
      {c.unread>0&&<Text accessibilityLabel={c.unread+" unread"} style={feed.count}>{c.unread}</Text>}
    </Pressable>)}
  </View>;
}
