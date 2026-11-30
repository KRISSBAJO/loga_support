import {ResponseList, ResponseRecord} from "./ResponseDesk";
import {ReplyTools, TicketContext, Tool, scanLabel} from "./TicketWork";
import { QueueTag } from "./QueueTag";
import {FeedHeader,Sheet,s as feed} from "./FeedChrome";
import {ChannelSearch} from "./ChannelSearch";
import {LaterList,ThreadTools} from "./ThreadTools";
import { useWorkspaceStream } from "./useWorkspaceStream";
import { RecordPicker, type SharedRecord } from "./RecordPicker";
import { ActivityFeed, ChannelList, Action, ui } from "./WorkspaceFeeds";
import { ChannelSettings, ChannelPost } from "./ChannelControls";
import { listenForPush } from "./mobilePush";
import { NotificationBell } from "./NotificationBell";
import { InboxQueue } from "./InboxQueue";
import { composerFor, changeFiles, changeDraft, type Composer, type Audience } from "./drafts";
import { BottomNav } from "./BottomNav";
import { Brand } from "./Brand";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { AppState, BackHandler, KeyboardAvoidingView, Modal, Linking, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { ApiError, request, type Profile } from "./agentApi";
import { PageHeading, serif, styles as editorial } from "./Editorial";
import { HomeScreen, HomeSkeleton } from "./HomeScreen";
import { hitRoute, activityDestination, agentClient, loadPage, plain, type InboxCounts, type TeamQueue, type PageData, type Route, type Tab } from "./liveData";

type Props = { origin: string; profile: Profile; expire: () => void; account: React.ReactNode };
type Person = { id: string; display_name: string };
function Button({ label, press, disabled = false }: { label: string; press: () => void; disabled?: boolean }) {
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={press} style={[s.button, disabled && {opacity:0.5}]}><Text style={s.buttonLabel}>{label}</Text></Pressable>;
}

function MenuRow({label,press,disabled=false}:{label:string;press:()=>void;disabled?:boolean}) {
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={press} style={[s.menuRow,disabled && {opacity:0.45}]}><Text style={s.menuText}>{label}</Text><Text style={s.detailChevron}>›</Text></Pressable>;
}

export function LiveDesk(props: Props) {
  const [activeDesk,setActiveDesk]=useState(props.profile.desk);
  const draftStore = useRef(new Map<string, Composer>()).current;
  const [stack, setStack] = useState<Route[]>([{ screen: "Home" }]);
  useEffect(() => {
    const controller = new AbortController();
    void listenForPush(props.origin,{...props.profile,desk:activeDesk},controller.signal,target=>{
      setStack([{screen:"Home"},target]);
    }).catch(() => { /* Activity stays available when native notifications are unavailable. */ });
    return () => controller.abort();
  },[props.origin,props.profile,activeDesk]);
  const route = stack[stack.length - 1];
  const [streamRevision,setStreamRevision] = useState(0);
  const currentScreen = useRef(route.screen);
  currentScreen.current = route.screen;
  const [unread, setUnread] = useState(0);
  const [badgeRevision, setBadgeRevision] = useState(0);
  const refreshBadge = useCallback(() => setBadgeRevision(value => value + 1), []);
  const onSignal=useCallback((event:string)=>{
    const screen=currentScreen.current;
    if(event==="activity")refreshBadge();
    if(screen==="Home"||((screen==="Inbox"||screen==="Ticket"||screen==="Saved view")&&event==="changed")||(event==="activity"&&screen==="Activity")||(event==="channels"&&["Channel","Channels","Thread"].includes(screen))||(event==="alerts"&&["Alert","Alerts","Incident","Incidents"].includes(screen)))setStreamRevision(n=>n+1);
  },[refreshBadge]);
  useWorkspaceStream(props.origin,activeDesk,onSignal);
  useEffect(() => {
    let stopped = false;
    let requestInFlight: AbortController | undefined;
    const poll = async () => {
      if (stopped || requestInFlight || AppState.currentState === "background" || AppState.currentState === "inactive") return;
      const controller = new AbortController();
      requestInFlight = controller;
      try {
        const count = await agentClient(props.origin, activeDesk, controller.signal).read<{unread:number}>("activity/unread");
        if (!stopped) {
          setUnread(count.unread);
          if (Platform.OS === "ios") {
            const notifications = await import("expo-notifications");
            if (!stopped) await notifications.setBadgeCountAsync(count.unread);
          }
        }
      } catch { /* The next foreground refresh retries the badge. */ }
      finally { requestInFlight = undefined; }
    };
    void poll();
    const timer = setInterval(poll, 20000);
    const sub = AppState.addEventListener("change", state => { if (state === "active") void poll(); });
    return () => { stopped = true; clearInterval(timer); sub.remove(); requestInFlight?.abort(); };
  }, [props.origin,activeDesk,route,badgeRevision]);
  const bell = <NotificationBell unread={unread} open={()=>setStack(old => old[old.length-1].screen === "Activity" ? old : [...old,{screen:"Activity"}])}/>;
  const back = () => setStack(old => old.length > 1 ? old.slice(0,-1) : old);
  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      if (stack.length < 2) return false;
      back(); return true;
    });
    return () => subscription.remove();
  }, [stack.length]);
  const select = (screen: Tab) => setStack([{screen}]);
  return <KeyboardAvoidingView style={[{flex:1},route.screen === "Ticket" && {backgroundColor:"white"}]} behavior={Platform.OS === "ios" ? "padding" : undefined}>
    {route.screen === "Ticket" ? <View style={s.ticketNav}>
      <Pressable accessibilityRole="button" accessibilityLabel={"Back to "+stack[stack.length-2].screen} onPress={back} style={s.backLink}>
        <View style={s.backChevron}/><Text style={s.backText}>{stack[stack.length-2].screen}</Text>
      </Pressable><Brand/>{bell}
    </View> : <>
      <View style={s.brand}><Brand />{route.screen==="Home" && (props.profile.desks?.length??0)>1 && <View style={s.actions}>
        {props.profile.desks!.map(d=><Pressable accessibilityRole="button" accessibilityState={{selected:d===activeDesk}} key={d} onPress={()=>{setActiveDesk(d);setStack([{screen:"Home"}]);}} style={s.close}><Text style={d===activeDesk?s.backText:s.meta}>{d==="employee"?"Employee":"Customer"}</Text></Pressable>)}
      </View>}{bell}</View>
      {stack.length > 1 && <Pressable accessibilityRole="button" accessibilityLabel={"Back to "+stack[stack.length-2].screen} onPress={back} style={[s.backLink,{alignSelf:"flex-start",paddingHorizontal:20,minHeight:44}]}><View style={s.backChevron}/><Text style={s.backText}>{stack[stack.length-2].screen}</Text></Pressable>}
    </>}
    {route.screen === "Account" ? <ScrollView contentContainerStyle={s.page}>{props.account}</ScrollView> :
      <Page streamRevision={streamRevision} refreshBadge={refreshBadge} unread={unread} draftStore={draftStore} key={JSON.stringify([activeDesk,route])} {...props} profile={{...props.profile,desk:activeDesk}} route={route} open={target => setStack(old => target.screen==="Alerts" && route.screen==="Alerts" ? [...old.slice(0,-1),target] : (target.screen==="Activity" || target.screen==="Channels") && target.screen===route.screen && !target.cursor ? [...old.slice(0,-1),target] : target.screen === "Inbox" && route.screen === "Inbox" && !target.cursor ? [{...target}] : [...old,target])} select={select}/>}
    {route.screen !== "Ticket" && <BottomNav active={stack[0].screen} select={select}/>}
  </KeyboardAvoidingView>;
}

function Page({origin,profile,route,open,select,expire,draftStore,unread,refreshBadge,streamRevision}: Props & {streamRevision:number;refreshBadge:()=>void;unread:number;draftStore:Map<string,Composer>;route:Route;open:(route:Route)=>void;select:(tab:Tab)=>void}) {
  const [data,setData] = useState<PageData>();
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const [writable,setWritable] = useState(false);
  const [epoch,refresh] = useState(0);
  const [query,setQuery] = useState(route.screen === "Inbox" ? route.query ?? "" : "");
  const [linked,setLinked] = useState<SharedRecord>();
  const [composing,compose] = useState(false);
  const [pins,showPins] = useState(false);
  const [panel, setPanel] = useState<"details" | "queue" | "priority" | "assign" | "resolve" | "write">();
  const [queues,setQueues] = useState<TeamQueue[]>([]);
  const [owners, setOwners] = useState<Person[]>([]);
  const [reason, setReason] = useState("");
  const desk = route.screen === "Ticket" || route.screen === "Customer history" || route.screen === "Incident" ? route.desk ?? profile.desk : profile.desk;
  const conversation = JSON.stringify([desk, route.screen, "id" in route ? route.id : null]);
  const composer = composerFor(draftStore, conversation);
  const [, redraw] = useState(0);
  const { audience, parent } = composer;
  const setAudience = (value: Audience) => { composer.audience = value; redraw(n => n + 1); };
  const setParent = (value?: string) => { composer.parent = value; redraw(n => n + 1); };
  const [members,setMembers] = useState<Person[]>();
  const [confirm,setConfirm] = useState(false);
  const [offline,setOffline] = useState(false);
  const [pulling,setPulling] = useState(false);
  const key = audience + (parent ?? "");
  const draft = composer.drafts[key]?.text ?? "";
  const files = composer.files?.[key] ?? [];
  const blocked = files.some(f=>f.scan_status!=="clean");
  const ai = !!(profile.ai?.available && profile.ai?.enabled);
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
        const me = await request<Profile>(origin,"staff/me",current.signal,{headers:{"x-desk":desk}});
        if (me?.membership_id !== profile.membership_id) { if (!current.signal.aborted) expiration.current(); return; }
        const result = await loadPage(client,route,me);
        if (current.signal.aborted) return;
        const permission = route.screen==="Alert" || route.screen==="Incident" ? "incidents.manage" : "requests.work";
        setData(result); setOffline(false); setError(""); setWritable((route.screen==="Activity" || route.screen==="Reminders" || me.permissions.includes(permission)) && !me.demo && !me.support && !me.billing.paused);
        // Only acknowledge content actually displayed by this reader.
        const readTarget = route.screen === "Ticket" ? {ticket_id:route.id} : route.screen === "Thread" ? {thread_id:route.id} : undefined;
        const newest = result.kind === "posts" && result.posts[0]?.id;
        let stamp = route.screen==="Channel" && (route.cursor || (result.kind==="posts" && !result.channel.my_role)) ? false : newest;
        if ((route.screen==="Alert" || route.screen==="Incident") && route.activityId && !me.demo && !me.billing.paused && marked.current!==route.activityId) {
          await client.post("activity/read",{ids:[route.activityId]}); marked.current=route.activityId; refreshBadge();
        }
        if (route.screen === "Thread" && result.kind === "posts") stamp = result.posts[result.posts.length - 1]?.id;
        if (result.kind === "ticket") {
          const messages = result.ticket.messages;
          stamp = messages[messages.length - 1]?.id ?? result.ticket.id;
        }
        if (stamp && marked.current !== stamp && !me.demo && !me.billing.paused) {
          if (readTarget) await client.post("activity/read",readTarget);
          else if (route.screen === "Channel") await client.post("channels/"+route.id+"/read",{post_id:newest});
          marked.current = stamp;
          if (!current.signal.aborted) refreshBadge();
        }
      } catch(reason) { if (!current.signal.aborted) failed(reason); }
      finally { setPulling(false); if (pending === current) pending = undefined; if (!stopped && visible() && !current.signal.aborted) timer=setTimeout(poll,route.screen === "Thread" || route.screen === "Channel" ? 6000 : 20000); }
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
  },[origin,desk,route,epoch,profile.membership_id,streamRevision]);
  async function perform(work:(client:ReturnType<typeof agentClient>)=>Promise<void>) {
    if(action.current)return;
    const controller=new AbortController();action.current=controller;setBusy(true);
    try {await work(agentClient(origin,desk,controller.signal));}
    catch(reason){if(!controller.signal.aborted){ if(!(reason instanceof ApiError) || [401,403,404].includes(reason.status)) failed(reason); else setError(reason instanceof Error ? reason.message : "Request failed."); }}
    finally{ if(!controller.signal.aborted)setBusy(false);action.current=null; }
  }
  const controls = {open,writable:writable&&!offline,busy,run:(work:(c:ReturnType<typeof agentClient>)=>Promise<void>)=>void perform(async client=>{
    await work(client);
    refresh(n=>n+1);
    refreshBadge();
  })};
  function send() {
    if(!draft.trim() || !writable || offline || blocked)return;
    const recordLink = linked ? {[linked.type==="ticket"?"ticket_id":"incident_id"]:linked.id} : {};
    if(route.screen==="Ticket" && audience==="public" && !confirm){setConfirm(true);return;}
    void perform(async client=>{
      if(route.screen==="Ticket")await client.post("tickets/"+route.id+"/messages",{body:draft.trim(),visibility:audience,attachment_ids:files.map(f=>f.id),...(parent && audience==="internal"?{reply_to_id:parent}:{})},composer.drafts[key]?.sendKey);
      else if(route.screen==="Channel")await client.post("channels/"+route.id+"/posts",{body:draft.trim(),...recordLink});
      else if(route.screen==="Thread" && data?.kind==="posts") {
        const first=data.posts[0]; if(!first.channel_id)throw new Error("Channel unavailable.");
        await client.post("channels/"+first.channel_id+"/posts",{body:draft.trim(),parent_id:route.id,...recordLink});
      } else return;
      changeFiles(composer,key,[]);setLinked(undefined);compose(false);setPanel(undefined);setDraft("");setParent(undefined);setMembers(undefined);refresh(n=>n+1);
    });
  }
  function updateTicket(operation: "assign" | "resolve" | "priority", body: object) {
    if (route.screen !== "Ticket" || !writable || offline || data?.kind !== "ticket" || data.ticket.status !== "open") return;
    void perform(async client => {
      await client.post("tickets/" + route.id + "/" + operation, body);
      setData(undefined);
      setPanel(undefined);
      setReason("");
      refresh(n => n + 1);
    });
  }
  const showEditor = writable && ((data?.kind==="ticket" && data.ticket.status!=="closed") || (data?.kind==="posts" && !data.archived));
  const openTicket = (id:string)=>open({screen:"Ticket",id,desk});
  function dismiss() { if (!busy) { setPanel(undefined); setConfirm(false); setMembers(undefined); } }
  function write(mode: Audience) { setParent(undefined); setAudience(mode); setConfirm(false); setMembers(undefined); setPanel("write"); }
  const canEmail = data?.kind === "ticket" && !!data.ticket.customer_email && data.ticket.customer_email_notifications && !data.ticket.customer_email_undeliverable;
  const ComposerButton = MenuRow;
  const editor = <View style={route.screen==="Ticket" ? s.sheetBody : ui.group}>
      <Text style={s.meta}>{route.screen==="Ticket" && audience==="public" && data?.kind==="ticket"?(canEmail ? "To: "+data.ticket.customer_email : "Visible in the customer portal. No email will be sent."):parent?"Thread reply · Team only":"Team only"}</Text>
      {confirm && route.screen==="Ticket" ? <View style={s.review}><Text style={s.bodyText}>{draft.trim()}</Text><MenuRow label="Edit reply" disabled={busy} press={()=>setConfirm(false)}/></View> : <TextInput accessibilityLabel="Message" multiline editable={!busy} maxLength={route.screen==="Ticket"?20000:10000} style={s.field} placeholder="Write a message" value={draft} onChangeText={setDraft}/>}
      {route.screen==="Ticket" && !confirm && <ReplyTools key={key} id={route.id} origin={origin} desk={desk} ai={ai} publicReply={audience==="public"} files={files} busy={busy||offline}
        run={fn=>void perform(fn)} signal={()=>action.current!.signal} insert={text=>setDraft([composer.drafts[key]?.text,text].filter(Boolean).join("\n\n").slice(0,20000))}
        onFiles={next=>{changeFiles(composer,key,next);setConfirm(false);redraw(n=>n+1);}}/>}
      {confirm && route.screen==="Ticket" && files.map(f=><Text key={f.id}>{f.filename} · {scanLabel(f)}</Text>)}
      {audience==="internal" && <ComposerButton label="Mention a teammate" disabled={busy} press={()=>void perform(async client=>{const result=await client.read<{members:Person[]}>("members");setMembers(result.members);})}/>}
      {members?.map(m=><ComposerButton disabled={busy} key={m.id} label={"@"+m.display_name} press={()=>{setDraft(draft+" @["+m.display_name+"](member:"+m.id+") ");setMembers(undefined);}}/>)}
      <ComposerButton disabled={busy||offline||blocked||!draft.trim()} label={audience==="public"?(confirm?(canEmail?"Send reply and email":"Post customer reply"):"Review customer reply"):route.screen==="Ticket"?"Add internal note":"Post to team"} press={send}/>
    </View>;
  function focusMessage(id: string, y: number) {
    if ((route.screen === "Thread" || route.screen === "Ticket") && route.focus === id && !focused.current && scroll.current) {
      focused.current = true;
      scroll.current.scrollTo({y, animated:false});
    }
  }
  return <View style={{flex:1}}><ScrollView ref={scroll} contentContainerStyle={route.screen==="Ticket" ? s.readingPage : s.page} keyboardShouldPersistTaps="handled"
    refreshControl={["Home","Inbox","Saved view"].includes(route.screen) ? <RefreshControl refreshing={pulling} tintColor="#8B6AA5" colors={["#6C4A86"]} onRefresh={()=>{setPulling(true);refresh(n=>n+1);refreshBadge();}}/> : undefined}>
    {!["Home","Ticket","Channels","Activity","Channel","Thread"].includes(route.screen) && <PageHeading title={route.screen==="Channel"?(data?.kind==="posts"?data.channel.name:route.name):route.screen==="Thread"?"Thread":route.screen}/>}
    {!!error && <><Text accessibilityRole="alert">{error}</Text><Button label="Refresh" press={()=>refresh(n=>n+1)}/></>}
    {!data && !error && (route.screen==="Home" ? <HomeSkeleton/> : <Text>Loading workspace…</Text>)}
    {data?.kind === "search" && route.screen === "Customer history" && <>

      {!data.tickets.length && <Text>No matching tickets.</Text>}
      {data.tickets.map(ticket => <Pressable key={ticket.id} accessibilityRole="button" style={s.row} onPress={() => openTicket(ticket.id)}>
        <Text style={s.meta}>{ticket.reference} · {ticket.status}</Text><Text style={s.title}>{ticket.subject}</Text><Text>{ticket.customer_name}</Text><QueueTag name={ticket.team_name} color={ticket.team_color}/>
      </Pressable>)}
      {data.next_cursor && <Button label="Next page" press={() => open({...route, cursor: data.next_cursor!})}/>}
    </>}
    {data?.kind==="home" && route.screen==="Home" && <HomeScreen summary={data.summary} canAct={controls.writable} busy={busy}
      search={query => open({screen:"Search", query})}
      openTicket={(id,ticketDesk)=>open({screen:"Ticket",id,desk:ticketDesk??desk})}
      openQueue={(id,teamId)=>void perform(async client=>{
        const target=teamId ?? (await client.read<{team_id:string|null}>("tickets/"+id)).team_id;
        if (target) open({screen:"Inbox",view:"team",teamId:target});
        else setError("This request no longer has a queue. Refresh Home.");
      })}
      openInbox={view=>view==="mine"?select("Inbox"):open({screen:"Inbox",view})}
      openActivity={()=>select("Activity")}
      openActivityItem={item=>{const target=activityDestination(item);if(target)open(target);else select("Activity");}}
      openAlert={id=>open({screen:"Alert",id})}
      openAlerts={()=>open({screen:"Alerts"})}
      openChannel={(id,name)=>open({screen:"Channel",id,name})}
      acknowledge={id=>controls.run(async client=>{await client.post("alerts/"+id+"/acknowledge",{});})}
      take={id=>controls.run(async client=>{await client.post("tickets/"+id+"/assign",{assignee_id:profile.membership_id});})}
      resume={()=>controls.run(async()=>{await request(origin,"staff/notifications/settings",new AbortController().signal,{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({dnd_minutes:0})});})}/>}
    {data?.kind==="article" && <View style={s.message}><Text style={s.title}>{data.article.title}</Text><Text style={s.meta}>{data.article.status}</Text><Text selectable>{data.article.body}</Text></View>}
    {data?.kind==="workspaceSearch" && route.screen==="Search" && <View style={s.sheetBody}>
      <Text style={s.meta}>Results for {route.query}</Text>
      {!data.results.length && <Text>No matching records.</Text>}
      {["requests","conversations","channels","incidents","alerts","articles","files"].map(type=>{
        const hits=data.results.filter(h=>h.type===type);
        if(!hits.length) return null;
        return <View key={type}><Text style={s.menuText}>{type==="conversations"?"Replies and notes":type[0].toUpperCase()+type.slice(1)} · {data.counts[type]??hits.length}</Text>
          {hits.map(h=><Pressable key={h.id} accessibilityRole="button" style={s.row} onPress={()=>open(hitRoute(h))}><Text style={s.menuText}>{h.title}</Text>
            {!!h.context && <Text style={s.meta}>{h.context}</Text>}{!!h.snippet && <Text numberOfLines={2}>{h.snippet.replace(/[«»]/g,"")}</Text>}</Pressable>)}
          {!route.type && data.counts[type]>hits.length && <Tool label={"More "+type} press={()=>open({...route,type})}/>}
        </View>;
      })}
    </View>}
    {data?.kind==="views" && <View>{data.views.length===0 && <Text style={s.meta}>No saved views for this desk yet.</Text>}
      {data.views.map(v=><MenuRow key={v.id} label={v.name+" · "+(v.shared?"Shared":"Personal")} press={()=>open({screen:"Saved view",id:v.id})}/>)}</View>}
    {data?.kind==="view" && <View><Text style={s.title}>{data.view.name}</Text><Text style={s.meta}>{data.rows.length} of {data.total} results</Text>
      {data.rows.map(row=><MenuRow key={row.id} label={[row.reference,row.subject ?? row.title ?? row.id].filter(Boolean).join(" · ")} press={()=>{
        if(data.view.record==="requests") open({screen:"Ticket",id:row.id,desk:row.desk??desk});
        else open({screen:data.view.record==="alerts"?"Alert":"Incident",id:row.id,desk:row.desk??desk});
      }}/>)}</View>}
    {data?.kind==="queue" && <InboxQueue view={route.screen==="Inbox" ? route.view ?? "mine" : "mine"} data={data} query={query} setQuery={setQuery}
      teamId={route.screen==="Inbox"?route.teamId:undefined} openViews={()=>open({screen:"Saved views"})}
      searchWorkspace={q=>open({screen:"Search",query:q})} openTicket={openTicket} switchQueue={(view,teamId)=>open({screen:"Inbox",view,teamId})}
      nextPage={()=>open({screen:"Inbox",view:route.screen==="Inbox"?route.view:undefined,teamId:route.screen==="Inbox"?route.teamId:undefined,cursor:data.next_cursor!,query})}/>}
    {data?.kind==="ticket" && <>
      <View style={s.ticketHeader}>
        <View style={s.referenceLine}><Text style={s.reference}>{data.ticket.reference}</Text>
          <Text style={s.status}>{data.ticket.status}</Text></View>
        <Text accessibilityRole="header" style={s.subject}>{data.ticket.subject}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Open ticket details and actions" onPress={()=>setPanel("details")} style={s.detailsLink}>
          <QueueTag name={data.ticket.team_name} color={data.ticket.team_color}/><Text style={[s.detailLabel,{flexShrink:1}]}>{data.ticket.assignee_name ?? "Unassigned"}</Text>
          <Text style={s.backText}>Details ›</Text>
        </Pressable>
      </View>
      {data.ticket.messages.map(m=><View key={m.id} onLayout={e=>focusMessage(m.id,e.nativeEvent.layout.y)} style={[s.message,m.visibility==="internal" && s.privateMessage]}>
        <View style={s.byline}><Text style={s.author}>{m.author_name || "System"}</Text>
          {m.visibility==="internal" && <Text style={s.privateLabel}>Private note</Text>}</View>
        {m.reply_to_id && <Text style={s.meta}>Thread reply</Text>}
        <Text selectable style={s.bodyText}>{m.redacted?"Message removed":plain(m.body??"")}</Text>
        {m.attachments?.map(f=><Tool key={f.id} label={f.filename+" · "+scanLabel(f)} disabled={busy||f.scan_status!=="clean"} press={()=>void perform(async client=>{
          const link=await client.read<{url:string}>("attachments/"+f.id+"/link");
          if (!link.url.startsWith("https://")) throw new ApiError(422,"The download address must use HTTPS.");
          await Linking.openURL(link.url);
        })}/>)}
        {m.visibility==="public" && m.delivery && <Text style={s.meta}>Email: {m.delivery.status}</Text>}
        {showEditor && m.visibility==="internal" && <Pressable accessibilityRole="button" style={s.threadLink} onPress={()=>{setParent(m.reply_to_id??m.id);setAudience("internal");setConfirm(false);setPanel("write");}}><Text style={s.backText}>Reply in thread</Text></Pressable>}
      </View>)}
    </>}
    {data?.kind==="channels" && route.screen==="Channels" && <ChannelList {...controls} channels={data.channels} archived={!!route.archived} messageSearch={<ChannelSearch {...controls}/>}/>}
    {data?.kind==="posts" && <>
      <FeedHeader title={route.screen==="Thread"?"Thread":data.channel.name}>
        {route.screen==="Thread" && controls.writable && <ThreadTools {...controls} id={data.posts[0]?.id??route.id} channel={data.channel.name} knowledge={profile.permissions.includes("knowledge.write")}/>}
        {route.screen==="Channel" && <ChannelSettings {...controls} channel={data.channel} profile={profile}/>}
      </FeedHeader>
      {route.screen==="Thread"&&<Text style={feed.time}># {data.channel.name}</Text>}
      {route.screen==="Channel" && data.pinned.length>0 && <Action label={pins?"Show all posts":"Pinned posts ("+data.pinned.length+")"} selected={pins} press={()=>showPins(!pins)}/>}
      {(pins && data.pinned.length ? data.pinned : data.posts).map(p=><ChannelPost {...controls} key={p.id} post={p} channel={data.channel} profile={profile} thread={route.screen==="Thread"} onPosition={y=>focusMessage(p.id,y)}/>)}
      {!data.posts.length&&<Text style={ui.copy}>No posts yet.</Text>}
      {route.screen==="Channel"&&data.next&&!pins&&<Action label="Older posts" press={()=>open({...route,cursor:data.next!})}/>}
    </>}
    {data?.kind==="activity" && <View style={ui.actions}><Action label="Alerts inbox" press={()=>open({screen:"Alerts"})}/><Action label="Incidents" press={()=>open({screen:"Incidents"})}/></View>}
    {data?.kind==="activity" && route.screen==="Activity" && <ActivityFeed {...controls} items={data.items} unread={unread} filter={route.filter??"all"} next={data.next}/>}
    {data?.kind==="reminders" && <LaterList {...controls} items={data.items}/>}
    {data?.kind==="responseList" && (route.screen==="Alerts" || route.screen==="Incidents") && <ResponseList {...controls} route={route} rows={data.rows}/>}
    {data?.kind==="record" && (route.screen==="Alert" || route.screen==="Incident") && <ResponseRecord {...controls} error={error} detail={data.detail} screen={route.screen} desk={desk} profile={profile}/>}

  </ScrollView>
  {showEditor&&data?.kind==="posts"&&<View style={{paddingHorizontal:18,paddingVertical:8,backgroundColor:"white",borderTopWidth:StyleSheet.hairlineWidth,borderColor:"#dedade"}}>
    <Pressable accessibilityRole="button" onPress={()=>compose(true)} style={[ui.field,{borderRadius:22,justifyContent:"center",minHeight:44}]}><Text style={feed.detail}>{route.screen==="Thread"?"Reply to thread…":"Message #"+data.channel.name+"…"}</Text></Pressable>
    <Sheet title={route.screen==="Thread"?"Reply to thread":"New post"} visible={composing} close={()=>compose(false)}>
      {editor}<RecordPicker value={linked} choose={setLinked} run={controls.run} busy={busy}/>
      {!!error&&<Text accessibilityRole="alert" style={feed.detail}>{error}</Text>}
    </Sheet>
  </View>}
  {route.screen==="Ticket" && data?.kind==="ticket" && <>
    {showEditor && <View style={s.dock}>
      <Pressable accessibilityRole="button" style={s.noteAction} onPress={()=>write("internal")}><Text style={s.noteText}>Private note</Text></Pressable>
      <Pressable accessibilityRole="button" style={s.replyAction} onPress={()=>write("public")}><Text style={s.replyText}>Reply to customer</Text></Pressable>
    </View>}
    <Modal visible={!!panel} animationType="slide" transparent onRequestClose={dismiss}>
      <KeyboardAvoidingView style={s.overlay} behavior={Platform.OS==="ios"?"padding":undefined}>
        <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={dismiss}/>
        <View accessibilityViewIsModal style={s.sheet}>
          <View style={s.sheetHeading}><Text accessibilityRole="header" style={s.sheetTitle}>{panel==="write"?(audience==="internal"?"Private note":"Customer reply"):panel==="queue"?"Move to queue":panel==="priority"?"Change priority":panel==="assign"?"Change owner":panel==="resolve"?"Resolve ticket":"Ticket details"}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Close" disabled={busy} onPress={dismiss} style={s.close}><Text style={s.closeText}>×</Text></Pressable>
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.sheetBody}>
          {!!error && <Text accessibilityRole="alert">{error}</Text>}
          {panel==="write" ? (showEditor && editor) : <>
        <Text style={s.meta}>{data.ticket.status.toUpperCase()} · {data.ticket.team_name ?? "No team"}</Text>
        <Text style={s.title}>{data.ticket.assignee_name ?? "Unassigned"}</Text>
        <Text style={s.meta}>Priority: {data.ticket.priority ?? "Unknown"}{data.ticket.next_response_due_at ? " · Response due "+new Date(data.ticket.next_response_due_at).toLocaleString() : ""}</Text>
        {panel==="details" && <TicketContext ticket={data.ticket} ai={ai} canWork={controls.writable} busy={busy} run={controls.run} portal={profile.employee_portal_url}/>}
        {!!data.ticket.resolution_reason && <Text>{data.ticket.resolution_reason}</Text>}
        {panel === "details" && <View style={s.menuList}>
          <MenuRow label="Customer history" press={()=>open({screen:"Customer history",contactId:data.ticket.contact_id,desk})}/>
          {writable && data.ticket.status === "open" && <>
            <MenuRow label={"Queue: "+(data.ticket.team_name ?? "None")} disabled={busy || offline} press={()=>void perform(async client=>{
              const counts=await client.read<InboxCounts>("inbox-counts"); setQueues(counts.teams); setPanel("queue");
            })}/>
            <MenuRow label="Change priority" disabled={busy || offline} press={()=>setPanel("priority")}/>
            <MenuRow label={"Owner: "+(data.ticket.assignee_name ?? "Unassigned")} disabled={busy || offline} press={()=>void perform(async client=>{
              const result=await client.read<{members:Person[]}>("members");
              setOwners(result.members); setPanel("assign");
            })}/>
            <MenuRow label="Resolve ticket" disabled={busy || offline} press={()=>setPanel("resolve")}/>
          </>}
        </View>}
        {writable && data.ticket.status==="open" && panel==="queue" && queues.map(q=><MenuRow key={q.id} label={q.name+" · "+q.open_count+" open"} disabled={busy||offline||q.id===data.ticket.team_id} press={()=>updateTicket("assign",{team_id:q.id})}/>)}
        {writable && data.ticket.status==="open" && panel==="priority" && ["low","normal","high","urgent"].map(priority=><MenuRow key={priority} label={priority[0].toUpperCase()+priority.slice(1)} disabled={busy||offline||priority===data.ticket.priority} press={()=>updateTicket("priority",{priority})}/>)}
        {writable && data.ticket.status === "open" && (panel==="assign" || panel==="resolve") && <>
          {panel === "assign" ? <>
            <Text style={s.meta}>Assign to</Text>
            {owners.map(m=><MenuRow key={m.id} disabled={busy || offline || m.id===data.ticket.assignee_id}
              label={m.display_name + (m.id===profile.membership_id ? " (you)" : "")}
              press={()=>updateTicket("assign",{assignee_id:m.id})}/>)}
            <MenuRow label="Unassign" disabled={busy || offline || !data.ticket.assignee_id} press={()=>updateTicket("assign",{assignee_id:null})}/>
          </> : <>
            <TextInput accessibilityLabel="Resolution reason" placeholder="How was this resolved?" multiline maxLength={500}
              editable={!busy} style={s.field} value={reason} onChangeText={setReason}/>
            <Button label="Confirm resolution" disabled={!reason.trim() || busy || offline}
              press={()=>updateTicket("resolve",{resolution_reason:reason.trim()})}/>
          </>}
          
        </>}
          </>}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  </>}
  </View>;
}

const s=StyleSheet.create({
 review:{gap:10,paddingVertical:12},readingPage:{paddingHorizontal:24,paddingTop:20,paddingBottom:40,gap:19},ticketNav:{flexDirection:"row",alignItems:"center",justifyContent:"space-between",paddingHorizontal:20,minHeight:50},
 backLink:{flexDirection:"row",gap:8,alignItems:"center",minHeight:44},backChevron:{width:9,height:9,borderColor:"#61536C",borderLeftWidth:2,borderBottomWidth:2,transform:[{rotate:"45deg"}]},backText:{color:"#48484B",fontSize:15,fontWeight:"600"},
 ticketHeader:{gap:12,paddingTop:8,paddingBottom:14,borderBottomWidth:StyleSheet.hairlineWidth,borderColor:"#D9D1DA"},referenceLine:{flexDirection:"row",alignItems:"center",gap:12},reference:{fontSize:12,letterSpacing:1,color:"#6A616B",fontWeight:"600"},status:{fontSize:12,textTransform:"capitalize",color:"#595959",fontWeight:"500"},
 subject:{fontFamily:serif,color:"#212124",fontSize:30,lineHeight:35},detailsLink:{flexDirection:"row",alignItems:"center",justifyContent:"space-between",gap:9,minHeight:44},detailLabel:{fontSize:14,color:"#5D535F"},detailChevron:{fontSize:20,color:"#806C86"},
 message:{gap:12,paddingVertical:12},privateMessage:{borderLeftWidth:2,borderColor:"#B69AC9",paddingLeft:13},byline:{flexDirection:"row",alignItems:"center",flexWrap:"wrap",gap:10},author:{fontSize:15,fontWeight:"700",color:"#222225"},privateLabel:{fontSize:12,color:"#705480"},bodyText:{fontSize:16,lineHeight:26,color:"#333336"},threadLink:{minHeight:44,justifyContent:"center"},
 dock:{flexDirection:"row",alignItems:"center",justifyContent:"space-between",gap:12,paddingVertical:10,paddingHorizontal:20,borderTopWidth:StyleSheet.hairlineWidth,borderColor:"#DED7DF",backgroundColor:"#FFFFFF"},noteAction:{minHeight:46,justifyContent:"center",paddingHorizontal:7},noteText:{fontSize:15,color:"#48484B",fontWeight:"600"},replyAction:{minHeight:46,justifyContent:"center",alignItems:"center",paddingHorizontal:22,backgroundColor:"#242426",borderRadius:24},replyText:{fontSize:15,fontWeight:"600",color:"white"},
 overlay:{flex:1,justifyContent:"flex-end",backgroundColor:"rgba(36,28,39,0.32)"},sheet:{maxHeight:"85%",paddingHorizontal:22,paddingTop:8,paddingBottom:32,backgroundColor:"#FFFFFF",borderTopLeftRadius:24,borderTopRightRadius:24},sheetHeading:{flexDirection:"row",alignItems:"center",justifyContent:"space-between"},sheetTitle:{fontFamily:serif,fontSize:25,color:"#352B38"},close:{minWidth:44,minHeight:44,alignItems:"center",justifyContent:"center"},closeText:{fontSize:25,color:"#746676"},sheetBody:{gap:10,paddingVertical:7},menuList:{gap:0},menuRow:{minHeight:48,flexDirection:"row",alignItems:"center",justifyContent:"space-between",borderBottomWidth:StyleSheet.hairlineWidth,borderColor:"#DDD5DE"},menuText:{fontSize:16,fontWeight:"500",color:"#3C3140"},
 page:{padding:18,gap:13,paddingBottom:32},brand:{alignItems:"center",paddingHorizontal:16,paddingVertical:6,borderBottomWidth:StyleSheet.hairlineWidth,borderColor:"#D5CBD2",flexDirection:"row",justifyContent:"space-between"},wordmark:{fontWeight:"700",fontSize:18,color:"#342333"},row:{gap:5,paddingVertical:14,borderBottomWidth:StyleSheet.hairlineWidth,borderColor:"#D5CBD2"},meta:{fontSize:13,color:"#635364"},title:{fontWeight:"600",fontSize:17,color:"#342333"},lead:{fontFamily:serif,fontSize:30,color:"#342333"},card:{padding:15,gap:9,borderRadius:14,backgroundColor:"#FFFCFA",borderWidth:1,borderColor:"#E2D9DC"},note:{backgroundColor:"#F4ECE0"},field:{minHeight:46,padding:12,borderRadius:10,borderWidth:1,borderColor:"#CDBFCC",backgroundColor:"white"},actions:{flexDirection:"row",flexWrap:"wrap",gap:6},button:{minHeight:44,paddingHorizontal:13,justifyContent:"center",alignSelf:"flex-start",borderRadius:12,backgroundColor:"#EADDF2"},buttonLabel:{fontWeight:"600",color:"#48364B"}
});
