import {channelLabel} from "./channelLabel";
import {Avatar, IconButton, Sheet, s as feed} from "./FeedChrome";
import React,{useState} from "react";
import {Pressable,Text,View} from "react-native";
import {Action,Field,SubmitAction,ui,type Actions} from "./WorkspaceFeeds";
import {plain,type Channel,type Post} from "./liveData";
import type {Profile} from "./agentApi";

export function ChannelSettings({channel,profile,run,open,writable,busy}:{channel:Channel;profile:Profile}&Actions){
  const [expanded,expand]=useState(false),[editing,edit]=useState(false),[name,setName]=useState(channelLabel(channel)),[topic,setTopic]=useState(channel.topic??""),[visibility,setVisibility]=useState(channel.visibility);
  const [people,setPeople]=useState<{id:string;display_name:string}[]>(),[query,search]=useState(""),[confirm,setConfirm]=useState("");
  const manage=writable&&channel.kind!=="direct"&&(channel.my_role==="owner"||profile.role==="admin"),path="channels/"+channel.id;
  function guard(label:string,work:()=>void){if(confirm===label){setConfirm("");work();}else setConfirm(label);}
  function member(id:string,change:object){run(async c=>{await c.post(path+"/members",{membership_id:id,...change});});}
  return <><IconButton icon="more" label="Channel details" press={()=>expand(true)}/>
    <Sheet title="Channel details" visible={expanded} close={()=>expand(false)}>
      {!!channel.topic&&<Text style={ui.copy}>{channel.topic}</Text>}
      {channel.kind!=="direct"&&!channel.my_role&&!channel.archived_at&&writable&&<Action label="Join channel" press={()=>run(async c=>{await c.post(path+"/join",{});})} disabled={busy}/>}
      <Text style={ui.meta}>{channel.visibility==="private"?"Private channel":"Workspace channel"} · {channel.member_count} members</Text>
      {channel.my_role&&writable&&<><Text style={ui.main}>Notify me</Text><View style={ui.actions}>{(["all","mentions","none"] as const).map(n=><Action key={n} label={{all:"All activity",mentions:"Mentions",none:"Mute"}[n]} selected={channel.my_notify===n} disabled={busy} press={()=>run(async c=>{await c.mutate("PUT",path+"/notify",{notify:n});})}/>)}</View></>}
      <Text style={ui.main}>Members</Text>
      {channel.members?.map(m=><View key={m.id}><Text style={ui.copy}>{m.display_name} · {m.role}</Text>{manage && m.id!==profile.membership_id&&<View style={ui.actions}>
        <Action disabled={busy} label={confirm==="role"+m.id?"Confirm role change":m.role==="owner"?"Make member":"Make owner"} press={()=>guard("role"+m.id,()=>member(m.id,{role:m.role==="owner"?"member":"owner"}))}/>
        <Action disabled={busy} label={confirm==="remove"+m.id?"Confirm removal":"Remove"} press={()=>guard("remove"+m.id,()=>member(m.id,{remove:true}))}/>
      </View>}</View>)}
      {manage&&<><Action label={people?"Close member picker":"Add members"} disabled={busy} press={()=>people?setPeople(undefined):run(async c=>setPeople((await c.read<{members:{id:string;display_name:string}[]}>("members")).members))}/>
      {people&&<><Field label="Find a teammate" value={query} change={search}/>{people.filter(p=>!channel.members?.some(m=>m.id===p.id)&&p.display_name.toLowerCase().includes(query.toLowerCase())).map(p=><Action disabled={busy} key={p.id} label={"Add "+p.display_name} press={()=>member(p.id,{})}/>)}</>}
      <Action label={editing?"Cancel edits":"Edit channel"} press={()=>{setName(channelLabel(channel));setTopic(channel.topic??"");setVisibility(channel.visibility);edit(!editing);}}/>
      {editing&&<><Field label="Channel name" max={80} value={name} change={setName}/><Field label="Topic" value={topic} change={setTopic}/><View style={ui.actions}>{(["workspace","private"] as const).map(v=><Action key={v} label={v==="private"?"Private":"Workspace"} selected={visibility===v} press={()=>setVisibility(v)}/>)}</View>
        <SubmitAction disabled={busy||!name.trim()} label={visibility!==channel.visibility&&confirm!=="visibility"?"Review visibility change":"Save changes"} press={()=>{const save=()=>run(async c=>{await c.mutate("PATCH",path,{name:name.trim(),topic:topic.trim(),visibility});edit(false);});if(visibility!==channel.visibility)guard("visibility",save);else save();}}/></>}
      <Action disabled={busy} label={(confirm==="archive"?"Confirm: ":"")+(channel.archived_at?"Restore channel":"Archive channel")} press={()=>guard("archive",()=>run(async c=>{await c.mutate("PATCH",path,{archived:!channel.archived_at});}))}/>
      </>}
      {channel.kind!=="direct"&&channel.my_role&&writable&&<Action disabled={busy} label={confirm==="leave"?"Confirm leaving":"Leave channel"} press={()=>guard("leave",()=>run(async c=>{await c.post(path+"/leave",{});open({screen:"Channels"});}))}/>}
    </Sheet>
  </>;
}
export function ChannelPost({post:p,channel,profile,thread,open,run,busy,writable,onPosition}:{post:Post;channel:Channel;profile:Profile;thread:boolean;onPosition:(y:number)=>void}&Actions){
  const [menu,show]=useState(false),[editing,edit]=useState(false),[body,setBody]=useState(""),[removing,remove]=useState(false);
  const path="posts/"+p.id, own=p.author_id===profile.membership_id;
  const canAct=writable&&!p.deleted&&!channel.archived_at;
  const [choosingReaction,chooseReaction]=useState(false);
  const reactions=p.reactions??[];
  function toggle(emoji:string) {
    const on=!reactions.some(r=>r.emoji===emoji && r.mine);
    run(async client=>{await client.post(path+"/reactions",{emoji,on});chooseReaction(false);});
  }
  const date=new Date(p.created_at);
  const time=date.toDateString()===new Date().toDateString()?date.toLocaleTimeString(undefined,{hour:"numeric",minute:"2-digit"}):date.toLocaleDateString(undefined,{month:"short",day:"numeric"});
  return <View style={feed.feedRow} onLayout={e=>onPosition(e.nativeEvent.layout.y)}>
    <Avatar name={p.author_name||"System"}/><View style={feed.content}>
    <View style={feed.between}><Text style={feed.title}>{p.author_name||"System"}</Text><Text style={feed.time}>{time}</Text></View>
    {(p.edited_at||p.pinned_at)&&<Text style={feed.time}>{[p.pinned_at&&"Pinned",p.edited_at&&"Edited"].filter(Boolean).join(" · ")}</Text>}
    {editing?<><Field multiline label="Edit message" value={body} change={setBody} max={10000}/><View style={ui.actions}><Action label="Cancel" press={()=>edit(false)}/><SubmitAction label="Save message" disabled={busy||!body.trim()} press={()=>run(async c=>{await c.mutate("PATCH",path,{body:body.trim()});edit(false);})}/></View></>:<Text selectable style={ui.copy}>{p.deleted?"Post removed":plain(p.body??"")}</Text>}
    {p.record && (p.record.visible?<Action label={p.record.subject??p.record.reference??"Open shared "+p.record.type} press={()=>{const r=p.record!;open(r.type==="ticket"?{screen:"Ticket",id:r.id,desk:r.desk??profile.desk}:{screen:"Incident",id:r.id,desk:r.desk});}}/>:<Text style={ui.meta}>Shared record unavailable</Text>)}
    {!p.deleted && <View style={ui.actions}>{reactions.map(r=><Pressable key={r.emoji} accessibilityRole="button" accessibilityState={{selected:r.mine,disabled:busy||!canAct}} accessibilityLabel={r.emoji+", "+r.count+" reactions, "+r.people.join(", ")} disabled={busy||!canAct} onPress={()=>toggle(r.emoji)} style={[ui.action,r.mine&&ui.active]}><Text>{r.emoji} {r.count}</Text></Pressable>)}</View>}
    {canAct&&<Sheet title="Add a reaction" visible={choosingReaction} close={()=>chooseReaction(false)}><View style={ui.actions}>{["👍","❤️","🎉","👀","✅","🙏"].map(emoji=><Action key={emoji} label={emoji} disabled={busy} selected={reactions.some(r=>r.emoji===emoji&&r.mine)} press={()=>toggle(emoji)}/>)}</View></Sheet>}
    <View style={ui.actions}>{canAct&&<Action label="React" disabled={busy} press={()=>chooseReaction(true)}/>} {!thread&&<Action label={p.reply_count?p.reply_count+" replies":"Open thread"} press={()=>open({screen:"Thread",id:p.id,channel:channelLabel(channel)})}/>}
    </View></View>
    {canAct&&<IconButton icon="more" label={"Actions for "+(p.author_name||"system")+" message"} press={()=>{show(true);remove(false);}}/>}
    <Sheet title="Message actions" visible={menu&&canAct} close={()=>show(false)}>
      {channel.my_role&&<Action disabled={busy} label={p.pinned_at?"Unpin":"Pin"} press={()=>run(async c=>{await c.post(path+"/pin",{pinned:!p.pinned_at});show(false);})}/>}
      {!p.parent_id&&<Action disabled={busy} label={p.following?"Unfollow thread":"Follow thread"} press={()=>run(async c=>{await c.post(path+"/follow",{following:!p.following});show(false);})}/>}
      {own&&p.record&&<Action disabled={busy} label={p.record.type==="ticket"?"Unlink request":"Unlink incident"} press={()=>run(async c=>{await c.mutate("PATCH",path,p.record!.type==="ticket"?{ticket_id:null}:{incident_id:null});show(false);})}/>}
      {own&&<Action label="Edit" press={()=>{setBody(p.body??"");edit(true);show(false);}}/>}
      {(own||channel.my_role==="owner"||profile.role==="admin")&&<Action disabled={busy} label={removing?"Confirm deletion":"Delete post"} press={()=>{if(!removing){remove(true);return;}run(async c=>{await c.mutate("DELETE",path);show(false);});}}/>}
    </Sheet>
  </View>;
}
