import { composerFor, changeDraft, type Composer, type Audience } from "./drafts";
import { Brand } from "./Brand";
import React, { useEffect, useRef, useState } from "react";
import { AppState, BackHandler, Image, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { ApiError, request, type Profile } from "./agentApi";
import { PageHeading, serif, styles as editorial } from "./Editorial";
import { HomeScreen } from "./HomeScreen";
import { agentClient, loadPage, plain, type PageData, type Route, type Tab } from "./liveData";

const icons = { Home: require("./home.png"), Inbox: require("./inbox.png"), Channels: require("./channels.png"), Activity: require("./activity.png"), Account: require("./account.png") };
type Props = { origin: string; profile: Profile; expire: () => void; account: React.ReactNode };
type Person = { id: string; display_name: string };
function Button({ label, press, disabled = false }: { label: string; press: () => void; disabled?: boolean }) {
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={press} style={[s.button, disabled && {opacity:0.5}]}><Text style={s.buttonLabel}>{label}</Text></Pressable>;
}

export function LiveDesk(props: Props) {
  const draftStore = useRef(new Map<string, Composer>()).current;
  const [stack, setStack] = useState<Route[]>([{ screen: "Home" }]);
  const route = stack[stack.length - 1];
  const back = () => setStack(old => old.length > 1 ? old.slice(0,-1) : old);
  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      if (stack.length < 2) return false;
      back(); return true;
    });
    return () => subscription.remove();
  }, [stack.length]);
  const select = (screen: Tab) => setStack([{screen}]);
  return <KeyboardAvoidingView style={{flex:1}} behavior={Platform.OS === "ios" ? "padding" : undefined}>
    <View style={s.brand}><Brand /><Text style={editorial.detail}>{props.profile.workspace.name}</Text></View>
    {stack.length > 1 && <Button label={"‹ " + stack[stack.length - 2].screen} press={back}/>}
    {route.screen === "Account" ? <ScrollView contentContainerStyle={s.page}>{props.account}</ScrollView> :
      <Page draftStore={draftStore} key={JSON.stringify(route)} {...props} route={route} open={target => setStack(old => [...old,target])} select={select}/>}
    <View style={s.nav}>{(Object.keys(icons) as Tab[]).map(tab => <Pressable accessibilityRole="tab" accessibilityState={{selected:stack[0].screen === tab}} key={tab} onPress={() => select(tab)} style={[s.tab,stack[0].screen === tab && s.selected]}><Image source={icons[tab]} style={s.icon}/><Text style={s.small}>{tab}</Text></Pressable>)}</View>
  </KeyboardAvoidingView>;
}

function Page({origin,profile,route,open,select,expire,draftStore}: Props & {draftStore:Map<string,Composer>;route:Route;open:(route:Route)=>void;select:(tab:Tab)=>void}) {
  const [data,setData] = useState<PageData>();
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const [writable,setWritable] = useState(false);
  const [epoch,refresh] = useState(0);
  const [query,setQuery] = useState(route.screen === "Inbox" ? route.query ?? "" : "");
  const desk = route.screen === "Ticket" ? route.desk : profile.desk;
  const conversation = JSON.stringify([desk, route.screen, "id" in route ? route.id : null]);
  const composer = composerFor(draftStore, conversation);
  const [, redraw] = useState(0);
  const { audience, parent } = composer;
  const setAudience = (value: Audience) => { composer.audience = value; redraw(n => n + 1); };
  const setParent = (value?: string) => { composer.parent = value; redraw(n => n + 1); };
  const [members,setMembers] = useState<Person[]>();
  const [confirm,setConfirm] = useState(false);
  const [offline,setOffline] = useState(false);
  const key = audience + (parent ?? "");
  const draft = composer.drafts[key]?.text ?? "";
  const setDraft = (text: string) => {
    changeDraft(composer, key, text);
    setConfirm(false);
    redraw(n => n + 1);
  };
  const action = useRef<AbortController | null>(null);
  const marked = useRef("");
  const scroll = useRef<React.ElementRef<typeof ScrollView>>(null);
  const focused = useRef(false);
  const expiration = useRef(expire);
  expiration.current = expire;

  useEffect(() => () => action.current?.abort(), []);
  function failed(reason:unknown) {
    if (reason instanceof ApiError && reason.status === 401) { expiration.current(); return; }
    if (!(reason instanceof ApiError)) {
      setOffline(true);
      setConfirm(false);
      setError("Connection interrupted. Your draft stays here while you reconnect.");
      return;
    }
    if ([403, 404].includes(reason.status)) draftStore.delete(conversation);
    setData(undefined);
    setMembers(undefined);
    setError(reason instanceof Error ? reason.message : "Connection interrupted.");
  }
  useEffect(() => {
    let stopped = false;
    let pending: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout>;
    const visible = () => AppState.currentState !== "background" && AppState.currentState !== "inactive" && (typeof document === "undefined" || !document.hidden);
    async function poll() {
      if (stopped || !visible() || pending) return;
      const current = new AbortController(); pending = current;
      const client = agentClient(origin,desk,current.signal);
      try {
        const me = await request<Profile>(origin,"staff/me",current.signal);
        if (me?.membership_id !== profile.membership_id) { if (!current.signal.aborted) expiration.current(); return; }
        const result = await loadPage(client,route);
        if (current.signal.aborted) return;
        setData(result); setOffline(false); setError(""); setWritable(me.permissions.includes("requests.work") && !me.demo && !me.billing.paused);
        // Only acknowledge content actually displayed by this reader.
        const readTarget = route.screen === "Ticket" ? {ticket_id:route.id} : route.screen === "Thread" ? {thread_id:route.id} : undefined;
        const newest = result.kind === "posts" && result.posts[0]?.id;
        const stamp = route.screen === "Channel" ? newest : readTarget && route.screen;
        if (stamp && marked.current !== stamp && !me.demo && !me.billing.paused) {
          if (readTarget) await client.post("activity/read",readTarget);
          else if (route.screen === "Channel") await client.post("channels/"+route.id+"/read",{post_id:newest});
          marked.current = stamp;
        }
      } catch(reason) { if (!current.signal.aborted) failed(reason); }
      finally { if (pending === current) pending = undefined; if (!stopped && visible() && !current.signal.aborted) timer=setTimeout(poll,route.screen === "Thread" || route.screen === "Channel" ? 6000 : 20000); }
    }
    function visibility() {
      clearTimeout(timer);
      if (visible()) { void poll(); }
      else { pending?.abort(); pending=undefined; setData(undefined); setMembers(undefined); }
    }
    const disconnected = () => {
      pending?.abort();
      pending = undefined;
      failed(new TypeError("Offline"));
    };
    const connected = () => { clearTimeout(timer); void poll(); };
    if (Platform.OS === "web" && typeof window !== "undefined") {
      window.addEventListener("offline", disconnected);
      window.addEventListener("online", connected);
    }
    void poll();
    const sub = AppState.addEventListener("change",visibility);
    if (typeof document !== "undefined") document.addEventListener("visibilitychange",visibility);
    return () => {stopped=true;if(Platform.OS==="web" && typeof window!=="undefined"){window.removeEventListener("offline",disconnected);window.removeEventListener("online",connected);}clearTimeout(timer);pending?.abort();sub.remove();if(typeof document!=="undefined")document.removeEventListener("visibilitychange",visibility);};
  },[origin,desk,route,epoch,profile.membership_id]);
  async function perform(work:(client:ReturnType<typeof agentClient>)=>Promise<void>) {
    if(action.current)return;
    const controller=new AbortController();action.current=controller;setBusy(true);
    try {await work(agentClient(origin,desk,controller.signal));}
    catch(reason){if(!controller.signal.aborted){ if(!(reason instanceof ApiError) || [401,403,404].includes(reason.status)) failed(reason); else setError(reason instanceof Error ? reason.message : "Request failed."); }}
    finally{ if(!controller.signal.aborted)setBusy(false);action.current=null; }
  }
  function send() {
    if(!draft.trim() || !writable || offline)return;
    if(route.screen==="Ticket" && audience==="public" && !confirm){setConfirm(true);return;}
    void perform(async client=>{
      if(route.screen==="Ticket")await client.post("tickets/"+route.id+"/messages",{body:draft.trim(),visibility:audience,...(parent && audience==="internal"?{reply_to_id:parent}:{})},composer.drafts[key]?.sendKey);
      else if(route.screen==="Channel")await client.post("channels/"+route.id+"/posts",{body:draft.trim()});
      else if(route.screen==="Thread" && data?.kind==="posts") {
        const first=data.posts[0]; if(!first.channel_id)throw new Error("Channel unavailable.");
        await client.post("channels/"+first.channel_id+"/posts",{body:draft.trim(),parent_id:route.id});
      } else return;
      setDraft("");setParent(undefined);setMembers(undefined);refresh(n=>n+1);
    });
  }
  const showEditor = writable && ((data?.kind==="ticket" && data.ticket.status!=="closed") || (data?.kind==="posts" && !data.archived));
  const openTicket = (id:string)=>open({screen:"Ticket",id,desk});
  return <ScrollView ref={scroll} contentContainerStyle={s.page} keyboardShouldPersistTaps="handled">
    {route.screen !== "Home" && <PageHeading title={route.screen==="Channel"?route.name:route.screen==="Thread"?"Thread":route.screen==="Ticket"?"Conversation":route.screen}/>}
    {!!error && <><Text accessibilityRole="alert">{error}</Text><Button label="Refresh" press={()=>refresh(n=>n+1)}/></>}
    {!data && !error && <Text>Loading workspace…</Text>}
    {data?.kind==="queue" && (route.screen==="Home" ? <HomeScreen unread={data.unread} tickets={data.tickets.filter(t=>t.waiting_on==="team").map(t=>({id:t.id,subject:t.subject,contact:t.customer_name,team:t.team_name??"Unassigned",messages:[],reference:t.reference}))} openTab={select} openTicket={openTicket} openInbox={()=>select("Inbox")} openActivity={()=>select("Activity")}/> :
    <><TextInput accessibilityLabel="Filter this page of assigned tickets" placeholder="Filter this page of assigned tickets" style={s.field} value={query} onChangeText={setQuery}/>{!data.tickets.length && <Text>No requests assigned to you.</Text>}{data.tickets.filter(t=>[t.subject,t.reference,t.customer_name].join(" ").toLowerCase().includes(query.trim().toLowerCase())).map(t=><Pressable accessibilityRole="button" key={t.id} style={s.row} onPress={()=>openTicket(t.id)}><Text style={s.meta}>{t.reference} · {t.team_name}</Text><Text style={s.title}>{t.subject}</Text><Text>{t.customer_name}</Text></Pressable>)}{data.next_cursor && <Button label="Next page" press={()=>open({screen:"Inbox",cursor:data.next_cursor!,query})}/>}</>)}
    {data?.kind==="ticket" && <><Text style={s.meta}>{data.ticket.reference} · {data.ticket.customer_name}</Text><Text style={s.lead}>{data.ticket.subject}</Text>{data.ticket.messages.map(m=><View key={m.id} onLayout={e=>{if(route.screen==="Ticket" && route.focus===m.id && !focused.current){focused.current=true;scroll.current?.scrollTo({y:e.nativeEvent.layout.y,animated:false});}}} style={[s.card,m.visibility==="internal" && s.note]}><Text style={s.meta}>{m.author_name} · {m.visibility==="internal"?"Team only":"Customer conversation"}</Text>{m.reply_to_id && <Text style={s.meta}>Thread reply</Text>}<Text>{m.redacted?"Message removed":plain(m.body??"")}</Text>{showEditor && m.visibility==="internal" && <Button label="Reply in thread" press={()=>{setParent(m.reply_to_id??m.id);setAudience("internal");setConfirm(false);scroll.current?.scrollToEnd();}}/>}</View>)}</>}
    {data?.kind==="channels" && <>{!data.channels.length && <Text>No channels available.</Text>}{data.channels.map(c=><Pressable accessibilityRole="button" key={c.id} style={s.row} onPress={()=>open({screen:"Channel",id:c.id,name:c.name})}><Text style={s.title}># {c.name}</Text><Text>{c.topic}</Text>{!!c.unread && <Text style={s.meta}>{c.unread} unread</Text>}</Pressable>)}</>}
    {data?.kind==="posts" && <>{!data.posts.length && <Text>No posts yet.</Text>}{data.posts.map(p=><View key={p.id} style={s.card}><Text style={s.meta}>{p.author_name}</Text><Text>{p.deleted?"Post removed":plain(p.body??"")}</Text>{p.record && (p.record.visible && p.record.type==="ticket" ? <Button label={p.record.subject??p.record.reference??"Shared request"} press={()=>open({screen:"Ticket",id:p.record!.id,desk:p.record!.desk??desk})}/> : <Text>{p.record.visible?"Shared incident":"Shared record unavailable"}</Text>)}{route.screen==="Channel" && <Button label={p.reply_count?p.reply_count+" replies":"Open thread"} press={()=>open({screen:"Thread",id:p.id,channel:route.name})}/>}</View>)}</>}
    {data?.kind==="activity" && <>{!data.items.length && <Text>You’re all caught up.</Text>}{data.items.map(item=>{
      const w=item.accessible?item.where:null;
      return <Pressable accessibilityRole="button" disabled={!w} key={item.id} style={s.row} onPress={()=>{if(w?.type==="ticket")open({screen:"Ticket",id:w.ticket_id,desk:w.desk,focus:w.message_id??undefined});else if(w?.type==="channel")open({screen:"Thread",id:w.thread_id,channel:w.channel_name});}}><Text style={s.meta}>{item.read?"Read":"Unread"} · {item.kind}</Text><Text style={s.title}>{w?.type==="ticket"?w.subject:w?.type==="channel"?"# "+w.channel_name:"No longer available"}</Text>{w && <><Text>{item.excerpt}</Text><Text style={s.meta}>{item.actors.join(", ")} · {item.events} {item.events===1?"update":"updates"}</Text></>}</Pressable>;
    })}</>}
    {showEditor && <View style={[s.card,audience==="internal"&&s.note]}>
      {route.screen==="Ticket" && <View style={s.actions}>{(["internal","public"] as const).map(v=><Button key={v} disabled={busy || (v===audience && !parent)} label={v==="internal"?"Internal note":"Customer reply"} press={()=>{setParent(undefined);setAudience(v);setConfirm(false);setMembers(undefined);}}/>)}</View>}
      <Text style={s.meta}>{route.screen==="Ticket" && audience==="public" && data?.kind==="ticket"?"Email to "+data.ticket.customer_name:parent?"Thread reply · Team only":"Team only"}</Text>
      <TextInput accessibilityLabel="Message" multiline editable={!busy} maxLength={route.screen==="Ticket"?20000:10000} style={s.field} placeholder="Write a message" value={draft} onChangeText={setDraft}/>
      {audience==="internal" && <Button label="Mention a teammate" disabled={busy} press={()=>void perform(async client=>{const result=await client.read<{members:Person[]}>("members");setMembers(result.members);})}/>}
      {members?.map(m=><Button disabled={busy} key={m.id} label={"@"+m.display_name} press={()=>{setDraft(draft+" @["+m.display_name+"](member:"+m.id+") ");setMembers(undefined);}}/>)}
      <Button disabled={busy||offline||!draft.trim()} label={audience==="public"?(confirm?"Confirm and email customer":"Review customer reply"):route.screen==="Ticket"?"Add internal note":"Post to team"} press={send}/>
    </View>}
  </ScrollView>;
}

const s=StyleSheet.create({
 page:{padding:18,gap:13,paddingBottom:32},brand:{padding:16,borderBottomWidth:StyleSheet.hairlineWidth,borderColor:"#D5CBD2",flexDirection:"row",justifyContent:"space-between"},wordmark:{fontWeight:"700",fontSize:18,color:"#342333"},nav:{flexDirection:"row",padding:6,borderTopWidth:StyleSheet.hairlineWidth,borderColor:"#D5CBD2"},tab:{flex:1,minHeight:50,alignItems:"center",justifyContent:"center",gap:4,borderRadius:12},selected:{backgroundColor:"#EBDFF6"},icon:{width:20,height:20},small:{fontSize:11},row:{gap:5,paddingVertical:14,borderBottomWidth:StyleSheet.hairlineWidth,borderColor:"#D5CBD2"},meta:{fontSize:13,color:"#635364"},title:{fontWeight:"600",fontSize:17,color:"#342333"},lead:{fontFamily:serif,fontSize:30,color:"#342333"},card:{padding:15,gap:9,borderRadius:14,backgroundColor:"#FFFCFA",borderWidth:1,borderColor:"#E2D9DC"},note:{backgroundColor:"#F4ECE0"},field:{minHeight:46,padding:12,borderRadius:10,borderWidth:1,borderColor:"#CDBFCC",backgroundColor:"white"},actions:{flexDirection:"row",flexWrap:"wrap",gap:6},button:{minHeight:44,paddingHorizontal:13,justifyContent:"center",alignSelf:"flex-start",borderRadius:12,backgroundColor:"#EADDF2"},buttonLabel:{fontWeight:"600",color:"#48364B"}
});
