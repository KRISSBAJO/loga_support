import { serif } from "./Editorial";
import {channelLabel} from "./channelLabel";
import { QueueTag } from "./QueueTag";
import React from "react";
import { Animated, Easing, Image, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import type { Activity } from "./liveData";
import type { Ticket as PreviewTicket } from "./preview";

// Home: the day at a glance. What is on fire, whether I am on call, how much
// is waiting, the one thing to do next, what people said to me, and why my
// phone is quiet. Everything on it comes from one call (GET /v1/agent/home)
// and opens the real thing with one tap.

export type Due = "overdue" | "soon" | "later" | null;
export type HomeTicket = {
  priority?: string;
  id: string;
  reference: string;
  subject: string;
  desk: string;
  customer_name: string;
  team_name: string | null;
  team_id?: string | null;
  team_color?: string | null;
  next_response_due_at: string | null;
  due: Due;
};
export type HomeAlert = { id: string; title: string; severity: "critical" | "high" | "warning" | "info"; service: string | null; fired_at: string; escalated: boolean; app_name: string };
export type HomeSummary = {
  partial?: {mineMore:boolean;unassignedMore:boolean};
  me: { membership_id: string; display_name: string; first_name: string };
  workspace: { name: string; timezone: string };
  counts: { mine: number; waiting: number; unassigned: number; due_soon: number; unread: number; alerts: number };
  next: HomeTicket[];
  unassigned: HomeTicket[];
  alerts: HomeAlert[];
  on_call: { me: { schedule_id: string; schedule_name: string; until: string }[]; others: { schedule_id: string; schedule_name: string; name: string | null; until: string }[] };
  activity: Activity[];
  channels: { id: string; name: string; label?:string;kind?:string; visibility: "workspace" | "private"; unread: number }[];
  quiet: { dnd_now: boolean; dnd_until: string | null; quiet_now: boolean; quiet_to: string | null };
};

type Props = {
  openCalendar?:()=>void;
  openShift?:()=>void;
  summary: HomeSummary;
  /** Whether this person may change things now: not offline, not a demo, not paused. */
  canAct: boolean;
  busy: boolean;
  search: (query: string) => void;
  openTicket: (id: string, desk?: string) => void;
  openQueue?: (ticketId:string, teamId?:string|null) => void;
  openInbox: (view: "mine" | "unassigned") => void;
  openActivity: () => void;
  openReports?: () => void;
  openActivityItem: (item: Activity) => void;
  openAlert: (id: string) => void;
  openAlerts?: () => void;
  openChannel: (id: string, name: string) => void;
  acknowledge?: (alertId: string) => void;
  take?: (ticketId: string) => void;
  resume?: () => void;
};

// ---- Words and times ----------------------------------------------------------------------

const minutes = (ms: number) => Math.max(1, Math.round(Math.abs(ms) / 60_000));
function span(ms: number): string {
  const m = minutes(ms);
  if (m < 60) return `${m} min`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h`;
  return `${Math.round(h / 24)} d`;
}
const clock = (date: Date) => date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
function day(date: Date, now: Date): string {
  const days = Math.round((new Date(date).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days > 1 && days < 7) return date.toLocaleDateString([], { weekday: "long" });
  return date.toLocaleDateString([], { day: "numeric", month: "short" });
}
/** "Overdue by 10 min", "Due in 20 min", "Due 3:40 pm", "Due tomorrow". */
export function dueLabel(ticket: Pick<HomeTicket, "due" | "next_response_due_at">, now = Date.now()): string | null {
  if (!ticket.next_response_due_at || !ticket.due) return null;
  const at = new Date(ticket.next_response_due_at);
  const gap = at.getTime() - now;
  if (ticket.due === "overdue") return `Overdue by ${span(gap)}`;
  if (ticket.due === "soon") return `Due in ${span(gap)}`;
  const when = day(at, new Date(now));
  return when === "today" ? `Due ${clock(at)}` : `Due ${when}`;
}
/** "Monday 09:00", "today 18:00". */
export function untilLabel(iso: string, now = Date.now()): string {
  const at = new Date(iso);
  return `${day(at, new Date(now))} ${clock(at)}`;
}
export function greeting(hour: number): string {
  return hour < 5 ? "Still up" : hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
}
/** One line saying what someone did, with no more than the place it happened. */
export function activityLine(item: Pick<Activity, "kind" | "actors" | "events" | "where" | "note">): string {
  const who = item.actors.length > 1 ? `${item.actors[0]} and ${item.actors.length - 1} more` : (item.actors[0] ?? "Someone");
  const where = item.where;
  if(where?.type==="channel" && where.direct) return (item.actors[0] || where.channel_name || who)+" sent you "+(item.events>1?item.events+" messages":"a message");
  const place = !where ? "something you can no longer open" : where.type === "channel" ? `#${where.channel_name}` : where.type === "ticket" ? where.subject : where.title;
  switch (item.kind) {
    case "mention":
      return `${who} mentioned you ${where?.type === "channel" ? "in" : "on"} ${place}`;
    case "reply":
      return `${who} ${item.events > 1 ? `sent ${item.events} replies` : "replied"} ${where?.type === "channel" ? "in" : "on"} ${place}`;
    case "assigned":
      return `${who} gave you ${place}`;
    case "escalation":
      return `Needs someone now: ${place}`;
    case "reminder":
      return `Reminder: ${place}`;
    default:
      return place;
  }
}
const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((word) => word[0]).join("").toUpperCase() || "·";

// ---- Small pieces -------------------------------------------------------------------------

/** A press that gives a little: the card sinks slightly under the finger. */
function Tap({ children, onPress, label, style, disabled, fill }: { children: React.ReactNode; onPress: () => void; label?: string; style?: object | object[]; disabled?: boolean; fill?: boolean }) {
  const scale = React.useRef(new Animated.Value(1)).current;
  const to = (value: number) => Animated.spring(scale, { toValue: value, useNativeDriver: Platform.OS !== "web", speed: 40, bounciness: 4 }).start();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress} onPressIn={() => to(0.975)} onPressOut={() => to(1)} style={fill ? s.fill : undefined}>
      <Animated.View style={[style, { transform: [{ scale }] }, disabled && { opacity: 0.5 }]}>{children}</Animated.View>
    </Pressable>
  );
}

function Avatar({ name, tone = "plum" }: { name: string; tone?: "plum" | "sand" }) {
  return (
    <View accessible={false} style={[s.avatar, tone === "sand" && s.avatarSand]}>
      <Text style={s.avatarText}>{initials(name)}</Text>
    </View>
  );
}

const DUE_TONE = { overdue: { bg: "#FBE4E1", ink: "#9B2C20" }, soon: { bg: "#FBEBCF", ink: "#8A5A0B" }, later: { bg: "#EFEAF2", ink: "#5B4E63" } } as const;
function SectionHead({ title, action, onAction }: { title: string; action?: string; onAction?: () => void }) {
  return (
    <View style={s.sectionHead}>
      <Text accessibilityRole="header" style={s.sectionTitle}>
        {title}
      </Text>
      {action && onAction && (
        <Pressable accessibilityRole="button" onPress={onAction} hitSlop={10} style={s.sectionLink}>
          <Text style={s.sectionLinkText}>{action}</Text>
        </Pressable>
      )}
    </View>
  );
}

/** A dot that breathes: something is live. */
function Pulse({ color }: { color: string }) {
  const ring = React.useRef(new Animated.Value(0)).current;
  React.useEffect(() => {
    const loop = Animated.loop(Animated.timing(ring, { toValue: 1, duration: 1800, easing: Easing.out(Easing.quad), useNativeDriver: Platform.OS !== "web" }));
    loop.start();
    return () => loop.stop();
  }, [ring]);
  return (
    <View accessible={false} style={s.pulseBox}>
      <Animated.View style={[s.pulseRing, { backgroundColor: color, opacity: ring.interpolate({ inputRange: [0, 1], outputRange: [0.45, 0] }), transform: [{ scale: ring.interpolate({ inputRange: [0, 1], outputRange: [1, 2.6] }) }] }]} />
      <View style={[s.pulseDot, { backgroundColor: color }]} />
    </View>
  );
}

// ---- The page ----------------------------------------------------------------------------

export function HomeScreen(props: Props) {
  const { summary, canAct, busy } = props;
  const [query, setQuery] = React.useState("");
  const [hint, setHint] = React.useState(false);
  const [filter, setFilter] = React.useState<"mine" | "due" | "unassigned">("mine");
  const input = React.useRef<React.ElementRef<typeof TextInput>>(null);
  const now = new Date();

  function submitSearch() {
    const text = query.trim();
    if (text.length >= 2) return props.search(text);
    setHint(text.length > 0);
    input.current?.focus();
  }

  const { counts } = summary;
  const filters = [
    { key: "mine", label: "Assigned", count: counts.mine, more: summary.partial?.mineMore },
    { key: "due", label: "Due soon", count: counts.due_soon, more: summary.partial?.mineMore },
    { key: "unassigned", label: "Unassigned", count: counts.unassigned, more: summary.partial?.unassignedMore },
  ] as const;
  const tickets = filter === "unassigned" ? summary.unassigned : filter === "due"
    ? summary.next.filter(ticket => ticket.due === "overdue" || ticket.due === "soon")
    : summary.next;
  const partial = filter === "unassigned" ? summary.partial?.unassignedMore : summary.partial?.mineMore;
  const empty = filter === "unassigned" ? "No unassigned requests." : filter === "due"
    ? "Nothing overdue or due in the next hour." : "No assigned requests waiting on your reply.";
  const pausedUntil = summary.quiet.dnd_now && summary.quiet.dnd_until ? `Notifications are paused until ${clock(new Date(summary.quiet.dnd_until))}` : null;
  const quietUntil = !pausedUntil && summary.quiet.quiet_now ? `Quiet hours${summary.quiet.quiet_to ? ` until ${summary.quiet.quiet_to}` : ""}` : null;

  return (
    <View style={s.page}>
      <View>
        <Text accessibilityRole="header" style={s.hello}>My work</Text>
        <Text style={s.subhello}>{summary.workspace.name} · {now.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })}</Text>
      </View>

      <View style={s.shortcuts}>
        {[
          { label: "Shift", action: props.openShift, icon: null },
          { label: "Calendar", action: props.openCalendar, icon: null },
          { label: "My inbox", action: () => props.openInbox("mine"), icon: require("./inbox.png") },
          { label: "Alerts", action: props.openAlerts, icon: require("./notification-bell.png") },
          { label: "Reports", action: props.openReports, icon: null },
        ].map(({ label, action, icon }) => action && (
          <Pressable key={label} accessibilityRole="button" accessibilityLabel={label}
            onPress={action} style={({ pressed }) => [s.shortcut, pressed && { opacity: 0.65 }]}>
            <View style={[s.shortcutCircle, label === "Shift" && s.shiftCircle]}>
              {label === "Calendar" ? <View style={{borderWidth:1.5,borderColor:"#514955",borderRadius:3,width:19,height:18,alignItems:"center",justifyContent:"center",borderTopWidth:4}}><Text style={{fontSize:9,fontWeight:"700"}}>{new Date().getDate()}</Text></View> : icon ? <Image accessible={false} source={icon} style={s.shortcutIcon} /> :
                label === "Reports" ? <View accessible={false} style={{flexDirection:"row",alignItems:"flex-end",gap:2,height:18}}>
                  {[8,15,11].map(height=><View key={height} style={{height,width:4,borderRadius:1,backgroundColor:"#514955"}}/>)}
                </View> : <View style={s.clockFace}><View style={s.clockHands} /></View>}
            </View>
            <Text style={s.shortcutLabel}>{label}</Text>
          </Pressable>
        ))}
      </View>
        <View style={s.search}>
        <Pressable accessibilityRole="button" accessibilityLabel="Search tickets" onPress={submitSearch} style={s.searchButton}>
          <View accessible={false} style={s.glass}>
            <View style={s.glassHandle} />
          </View>
        </Pressable>
        <TextInput
          ref={input}
          accessibilityLabel="Search workspace"
          placeholder="Search your workspace"
          placeholderTextColor="#8A8190"
          value={query}
          onChangeText={(value) => {
            setQuery(value);
            setHint(false);
          }}
          style={s.searchInput}
          clearButtonMode="while-editing"
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          maxLength={200}
          onSubmitEditing={submitSearch}
        />
      </View>
      {hint && (
        <Text accessibilityRole="alert" style={s.muted}>
          Enter at least two characters.
        </Text>
      )}

      {/* On call. */}
      {summary.on_call.me.length > 0 && (
        <View style={s.onCall}>
          <View style={s.coverHeader}>
            <View style={s.coverPill}>
              <View style={s.signalHalo}><View style={s.coverDot}/></View>
              <Text accessibilityRole="header" style={s.coverLabel}>On call now</Text>
            </View>
            {props.openShift && <Pressable accessibilityRole="button" onPress={props.openShift} style={s.shiftLink}>
              <Text style={s.shiftLinkText}>View shift  ›</Text>
            </Pressable>}
          </View>
          {[...summary.on_call.me].sort((a,b)=>Date.parse(a.until)-Date.parse(b.until)).map((turn,index,turns)=>{
            const minutesLeft=Math.max(0,Math.ceil((Date.parse(turn.until)-Date.now())/60000));
            const hours=Math.floor(minutesLeft/60);
            const remaining=minutesLeft===0?"Ending now":minutesLeft<60?minutesLeft+"m left":hours<24?
              [hours+"h",minutesLeft%60?minutesLeft%60+"m":""].filter(Boolean).join(" ")+" left":Math.floor(hours/24)+"d left";
            return <View key={turn.schedule_id} style={s.coverRow} accessible accessibilityLabel={turn.schedule_name+", until "+untilLabel(turn.until)+", "+remaining}>
              <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={s.timeline}><View style={[s.track,index===0 && s.firstTrack,index===turns.length-1 && s.lastTrack]}/><View style={[s.stop,index===0 && s.firstStop]}/></View>
              <View style={s.coverName}>
                <Text style={s.onCallTitle}>{turn.schedule_name}</Text>
                <Text style={s.onCallDetail}>Until {untilLabel(turn.until)}</Text>
              </View>
              <Text style={[s.timeLeft,minutesLeft<120 && s.endingSoon]}>{remaining}</Text>
            </View>;
          })}
        </View>
      )}
      {summary.on_call.me.length === 0 && summary.on_call.others.filter((turn) => turn.name).length > 0 && (
        <View style={s.onCallQuiet}>
          <View style={s.onCallQuietDot} />
          <Text style={s.onCallQuietText} numberOfLines={2}>
            {summary.on_call.others
              .filter((turn) => turn.name)
              .slice(0, 2)
              .map((turn) => `${turn.name} is on call for ${turn.schedule_name}`)
              .join(" · ")}
          </Text>
        </View>
      )}

      {/* On fire: only when something is. */}
      {summary.alerts.map((alert) => (
        <View key={alert.id} style={s.alert}>
          <View style={s.alertBar} />
          <View style={s.alertBody}>
            <View style={s.alertTop}>
              <Pulse color="#C2382B" />
              <Text style={s.alertKicker}>
                {alert.severity.toUpperCase()} · FIRING {span(Date.now() - new Date(alert.fired_at).getTime()).toUpperCase()}
              </Text>
            </View>
            <Text style={s.alertTitle}>{alert.title}</Text>
            <Text style={s.alertMeta}>
              {alert.app_name}
              {alert.service ? ` · ${alert.service}` : ""}
              {alert.escalated ? " · escalated" : ""} · nobody is on it yet
            </Text>
            <View style={s.alertActions}>
              {props.acknowledge && (
                <Tap label={`Acknowledge ${alert.title}`} disabled={!canAct || busy} onPress={() => props.acknowledge!(alert.id)} style={s.alertPrimary}>
                  <Text style={s.alertPrimaryText}>Acknowledge</Text>
                </Tap>
              )}
              <Tap label={`Open ${alert.title}`} onPress={() => props.openAlert(alert.id)} style={s.alertSecondary}>
                <Text style={s.alertSecondaryText}>Open</Text>
              </Tap>
            </View>
          </View>
        </View>
      ))}
      {props.openAlerts && summary.alerts.length>0 && <Tap label="View alerts inbox" onPress={props.openAlerts} style={s.alertSecondary}><Text style={s.alertSecondaryText}>View alerts inbox</Text></Tap>}
      {counts.alerts > summary.alerts.length && (
        <Text style={s.muted}>
          and {counts.alerts - summary.alerts.length} more firing with nobody on {counts.alerts - summary.alerts.length === 1 ? "it" : "them"}.
        </Text>
      )}

      {/* What people said to me. */}
      {summary.activity.length > 0 && (
        <View>
          <SectionHead title="For you" action={counts.unread > summary.activity.length ? `All ${counts.unread}` : "Activity"} onAction={props.openActivity} />
          <View style={s.card}>
            {summary.activity.map((item, position) => (
              <Tap key={item.id} onPress={() => props.openActivityItem(item)} style={[s.line, position > 0 && s.lineRule]}>
                <Avatar name={item.actors[0] ?? "!"} tone="sand" />
                <View style={s.grow}>
                  <Text style={s.lineTitle} numberOfLines={2}>
                    {activityLine(item)}
                  </Text>
                  {!!item.excerpt && (
                    <Text style={s.lineBody} numberOfLines={1}>
                      {item.excerpt}
                    </Text>
                  )}
                </View>
                <Text style={s.lineTime}>{span(Date.now() - new Date(item.updated_at).getTime())}</Text>
              </Tap>
            ))}
          </View>
        </View>
      )}

      {/* Where the talk is. */}
      {summary.channels.length > 0 && (
        <View>
          <SectionHead title="Channels" />
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.channels} style={s.bleed}>
            {summary.channels.map((channel) => (
              <Tap key={channel.id} label={`${channelLabel(channel)}, ${channel.unread} unread`} onPress={() => props.openChannel(channel.id, channelLabel(channel))} style={s.channel}>
                <Text style={s.channelHash}>{channel.visibility === "private" ? "•" : "#"}</Text>
                <Text style={s.channelName} numberOfLines={1}>
                  {channelLabel(channel)}
                </Text>
                <View style={s.count}>
                  <Text style={s.countText}>{channel.unread > 99 ? "99+" : channel.unread}</Text>
                </View>
              </Tap>
            ))}
          </ScrollView>
        </View>
      )}

      <View>
        <View style={s.filters} accessibilityRole="tablist">
          {filters.map(item => (
            <Pressable key={item.key} accessibilityRole="tab" accessibilityState={{ selected: filter === item.key }}
              onPress={() => setFilter(item.key)} style={[s.filter, filter === item.key && s.activeFilter]}>
              <Text style={[s.filterText, filter === item.key && s.selectedText]}>{item.label} {item.count}{item.more ? "+" : ""}</Text>
            </Pressable>
          ))}
        </View>
        <SectionHead title={filter === "mine" ? "Needs attention" : filter === "due" ? "Upcoming and overdue" : "Needs an owner"}
          action={filter==="due"?"Assigned inbox":"View all"} onAction={() => props.openInbox(filter === "unassigned" ? "unassigned" : "mine")} />
        <View style={s.card}>
          {tickets.length === 0 && <Text style={s.empty}>{partial ? "No matching requests in this preview. Open Inbox for the full queue." : empty}</Text>}
          {tickets.map((ticket,index)=>(
            <View key={ticket.id} style={[s.ticketRow,index>0 && s.lineRule]}>
              <Pressable accessibilityRole="button" accessibilityLabel={[ticket.subject,ticket.customer_name,dueLabel(ticket)].filter(Boolean).join(", ")}
                onPress={()=>props.openTicket(ticket.id,ticket.desk)} style={s.ticketLink}>
                <View style={s.grow}>
                  <Text style={s.lineTitle}>{ticket.subject}</Text>
                  <Text style={s.lineBody}>{ticket.customer_name}</Text>
                </View>
                <View accessible={false} style={s.rowChevron}/>
              </Pressable>
              <View style={s.ticketMeta}>
                <QueueTag name={ticket.team_name} color={ticket.team_color} onPress={props.openQueue?()=>props.openQueue!(ticket.id,ticket.team_id):undefined}/>
                {ticket.priority==="urgent" && <Text style={s.urgent}>Urgent</Text>}
                {ticket.due && <Text style={[s.deadline,{color:DUE_TONE[ticket.due].ink}]}>{dueLabel(ticket)}</Text>}
                {filter==="unassigned" && props.take && <Tap label={"Take "+ticket.subject} disabled={!canAct||busy} onPress={()=>props.take!(ticket.id)} style={s.take}><Text style={s.takeText}>Take</Text></Tap>}
              </View>
            </View>
          ))}        </View>
      </View>

      {/* Why the phone is silent. */}
      {(pausedUntil || quietUntil) && (
        <View style={s.quiet}>
          <View style={s.moon} accessible={false}>
            <View style={s.moonCut} />
          </View>
          <Text style={s.quietText}>{pausedUntil ?? quietUntil}.</Text>
          {pausedUntil && props.resume && (
            <Pressable accessibilityRole="button" disabled={!canAct || busy} onPress={props.resume} hitSlop={10}>
              <Text style={s.quietAction}>Resume</Text>
            </Pressable>
          )}
        </View>
      )}
    </View>
  );
}

/** What is shown while the first load is on its way: the page's own shape, breathing. */
/** The demo's sample tickets, shaped as a home summary, so the same screen is shown before anyone signs in. */
export function previewSummary(tickets: PreviewTicket[], unread: boolean): HomeSummary {
  const waiting = tickets.filter((ticket) => ticket.messages.filter((message) => message.audience === "Customer").at(-1)?.author !== "You");
  const inMinutes = (count: number) => new Date(Date.now() + count * 60_000).toISOString();
  const dues: [string, Due][] = [[inMinutes(25), "soon"], [inMinutes(180), "later"], [inMinutes(60 * 20), "later"]];
  return {
    me: { membership_id: "preview", display_name: "You", first_name: "" },
    workspace: { name: "Demo workspace", timezone: "UTC" },
    counts: { mine: tickets.length, waiting: waiting.length, unassigned: 0, due_soon: waiting.length ? 1 : 0, unread: unread ? 1 : 0, alerts: 0 },
    next: waiting.map((ticket, position) => ({
      id: ticket.id,
      reference: ticket.reference ?? `#${ticket.id}`,
      subject: ticket.subject,
      desk: "customer",
      customer_name: ticket.contact,
      team_name: ticket.team,
      next_response_due_at: (dues[position] ?? dues[2]!)[0],
      due: (dues[position] ?? dues[2]!)[1],
    })),
    unassigned: [],
    alerts: [],
    on_call: { me: [], others: [] },
    activity: [],
    channels: [],
    quiet: { dnd_now: false, dnd_until: null, quiet_now: false, quiet_to: null },
  };
}

const sans = Platform.select({ ios: "System", android: "sans-serif", web: "system-ui, sans-serif" });
const INK = "#2B2030";
const SOFT = "#6F6474";
const LINE = "#ECE6EE";
const lift = { shadowColor: "#3B2A45", shadowOffset: { width: 0, height: 6 }, shadowRadius: 16, shadowOpacity: 0.06, elevation: 2 };

const s = StyleSheet.create({
  shortcuts: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  shortcut: { flex: 1, minHeight: 48, alignItems: "center", gap: 5 },
  shortcutCircle: { width: 38, height: 38, borderRadius: 19, backgroundColor: "#F1EEF2", alignItems: "center", justifyContent: "center" },
  shiftCircle: { backgroundColor: "#EDE4F8" },
  shortcutIcon: { width: 18, height: 18, tintColor: "#514955" },
  clockFace: { width: 18, height: 18, borderRadius: 9, borderWidth: 1.6, borderColor: "#604374", alignItems: "center", justifyContent: "center" },
  clockHands: { width: 5, height: 6, marginLeft: 3, marginBottom: 3, borderLeftWidth: 1.6, borderBottomWidth: 1.6, borderColor: "#604374" },
  shortcutLabel: { textAlign: "center", fontSize: 12, fontWeight: "500", color: "#413A46" },
  page: { gap: 22, paddingTop: 6, paddingBottom: 12 },
  grow: { flex: 1, minWidth: 0 },
  fill: { flex: 1 },
  growRow: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 14 },
  muted: { color: SOFT, fontSize: 13, marginTop: -12 },

  greeting: { flexDirection: "row", alignItems: "center", gap: 16 },
  eyebrow: { fontSize: 11, fontWeight: "600", letterSpacing: 1.4, color: "#8B7A93" },
  hello: { fontFamily: sans, fontSize: 30, fontWeight: "500", lineHeight: 36, letterSpacing: -1.1, color: INK, marginTop: 6 },
  subhello: { fontSize: 14, color: SOFT, marginTop: 4 },

  avatar: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: "#E9DEF3" },
  avatarSand: { backgroundColor: "#F3EADB" },
  avatarText: { fontSize: 14, fontWeight: "600", color: "#4A3558", letterSpacing: 0.3 },

  search: { flexDirection: "row", alignItems: "center", minHeight: 52, paddingLeft: 4, paddingRight: 14, borderRadius: 26, backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: LINE },
  searchButton: { width: 46, minHeight: 48, alignItems: "center", justifyContent: "center" },
  searchInput: { flex: 1, minWidth: 0, minHeight: 48, fontSize: 16, color: INK, paddingVertical: 8 },
  glass: { width: 16, height: 16, borderRadius: 8, borderWidth: 2, borderColor: "#9874BC" },
  glassHandle: { position: "absolute", right: -5, bottom: -3, width: 7, height: 2, borderRadius: 1, backgroundColor: "#9874BC", transform: [{ rotate: "45deg" }] },

  pulseBox: { width: 14, height: 14, alignItems: "center", justifyContent: "center" },
  pulseRing: { position: "absolute", width: 10, height: 10, borderRadius: 5 },
  pulseDot: { width: 10, height: 10, borderRadius: 5 },

  onCall: { paddingHorizontal:18, paddingBottom:9, borderRadius:20, borderWidth:StyleSheet.hairlineWidth, borderColor:"#CBDAD0", backgroundColor:"#FEFFFD", shadowColor:"#183C2C", shadowOpacity:0.055, shadowOffset:{width:0,height:3}, shadowRadius:9, elevation:1 },
  coverHeader: { minHeight:55, flexDirection:"row", flexWrap:"wrap", alignItems:"center", justifyContent:"space-between", borderBottomWidth:StyleSheet.hairlineWidth, borderBottomColor:"#E0E7E1", paddingVertical:3, gap:6 },
  coverPill: { flexDirection:"row", alignItems:"center", gap:9, paddingVertical:6 },
  signalHalo: { width:17,height:17,borderRadius:9,backgroundColor:"#E3F1E8",alignItems:"center",justifyContent:"center" },
  coverDot: { width:7, height:7, borderRadius:4, backgroundColor:"#23805B" },
  coverLabel: { fontFamily:serif, color:"#193E2E", fontSize:21, letterSpacing:-0.35 },
  shiftLink: { minHeight:44, justifyContent:"center", paddingHorizontal:2 },
  shiftLinkText: { color:"#694497", fontSize:13, fontWeight:"600" },
  coverRow: { flexDirection:"row", alignItems:"center", gap:9, minHeight:56, paddingLeft:17 },
  timeline: { position:"absolute", left:0, top:0, bottom:0, width:8, alignItems:"center", justifyContent:"center" },
  track: { position:"absolute", width:1, top:0, bottom:0, backgroundColor:"#CCDCD1" },
  firstTrack: {top:"50%"}, lastTrack: {bottom:"50%"},
  stop: {width:7,height:7,borderRadius:4,borderWidth:1.5,borderColor:"#86A590",backgroundColor:"#FEFFFD"}, firstStop: {backgroundColor:"#337553",borderColor:"#337553"},
  coverName: { flex:1, minWidth:0, paddingVertical:10, gap:3 },
  onCallTitle: { fontSize:15, fontWeight:"600", color:"#252329" },
  onCallDetail: { fontSize:13, color:"#615E66" },
  timeLeft: { fontSize:12, fontWeight:"500", color:"#42564C", backgroundColor:"#F1F6F3", borderRadius:7, overflow:"hidden", paddingHorizontal:8, paddingVertical:4 },
  endingSoon: { color:"#855200", backgroundColor:"#FFF4DC" },
  onCallQuiet: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 4, marginTop: -8 },
  onCallQuietDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: "#B4A9BA" },
  onCallQuietText: { flex: 1, fontSize: 13, color: SOFT },

  alert: { flexDirection: "row", borderRadius: 22, backgroundColor: "#FFF6F4", borderWidth: 1, borderColor: "#F4D2CC", overflow: "hidden" },
  alertBar: { width: 5, backgroundColor: "#C2382B" },
  alertBody: { flex: 1, padding: 18, gap: 6 },
  alertTop: { flexDirection: "row", alignItems: "center", gap: 9 },
  alertKicker: { fontSize: 11, fontWeight: "600", letterSpacing: 1.1, color: "#A12F23" },
  alertTitle: { fontSize: 19, lineHeight: 25, fontWeight: "600", letterSpacing: -0.4, color: "#3A1612", marginTop: 4 },
  alertMeta: { fontSize: 13, color: "#7C4A43" },
  alertActions: { flexDirection: "row", gap: 10, marginTop: 10 },
  alertPrimary: { minHeight: 46, paddingHorizontal: 20, borderRadius: 14, justifyContent: "center", backgroundColor: "#A82E22" },
  alertPrimaryText: { color: "#FFFFFF", fontWeight: "600", fontSize: 15 },
  alertSecondary: { minHeight: 46, paddingHorizontal: 20, borderRadius: 14, justifyContent: "center", borderWidth: 1, borderColor: "#E9BFB8", backgroundColor: "#FFFFFF" },
  alertSecondaryText: { color: "#8A2A20", fontWeight: "600", fontSize: 15 },

  filters: { flexDirection: "row", borderBottomWidth: StyleSheet.hairlineWidth, borderColor: LINE, marginBottom: 20 },
  filter: { flex: 1, minHeight: 44, justifyContent: "center", alignItems: "center", paddingVertical: 8, borderBottomWidth: 2, borderColor: "transparent" },
  activeFilter: { borderColor: "#9874BC" },
  filterText: { color: SOFT, fontSize: 13, fontWeight: "500", textAlign: "center" },
  selectedText: { color: INK, fontWeight: "600" },
  ticketRow: { paddingTop: 12, paddingBottom: 5 },
  ticketMeta: { flexDirection:"row",alignItems:"center",flexWrap:"wrap",columnGap:12 },
  rowChevron: { width:8,height:8,marginHorizontal:4,borderRightWidth:1.5,borderTopWidth:1.5,borderColor:"#968E99",transform:[{rotate:"45deg"}] },
  ticketLink: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 44 },
  queueMeta: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, marginTop: 4 },
  groupLabel: { color: SOFT, fontWeight: "500", paddingTop: 14, fontSize: 13 },
  urgent: { color: "#953E31", fontSize: 12, fontWeight: "500", marginTop: 4 },
  deadline: { fontSize: 12, fontWeight: "500" },
  empty: { paddingVertical: 20, fontSize: 14, color: SOFT },

  sectionHead: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", marginBottom: 12, paddingHorizontal: 2 },
  sectionTitle: { fontFamily: sans, fontSize: 20, fontWeight: "500", letterSpacing: -0.3, color: INK },
  sectionLink: { minHeight: 30, justifyContent: "center" },
  sectionLinkText: { fontSize: 13, fontWeight: "600", color: "#6C4A86" },

  card: { borderRadius: 14, backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: LINE, paddingHorizontal: 16 },
  line: { flexDirection: "row", alignItems: "center", gap: 14, paddingVertical: 16, minHeight: 72 },
  lineRule: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: "#E4DCE7" },
  lineTitle: { fontFamily: sans, fontSize: 16, lineHeight: 22, fontWeight: "400", letterSpacing: 0, color: INK },
  lineBody: { fontSize: 13, color: SOFT, marginTop: 3 },
  lineChip: { marginTop: 8 },
  lineTime: { fontSize: 12, color: "#8A8190", fontWeight: "600" },
  chevron: { fontSize: 22, color: "#B3A8B9" },

  bleed: { marginHorizontal: -18 },
  channels: { gap: 10, paddingHorizontal: 18, paddingBottom: 4 },
  channel: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 46, paddingLeft: 14, paddingRight: 8, borderRadius: 23, backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: LINE, maxWidth: 220 },
  channelHash: { fontFamily: sans, fontSize: 18, color: "#8B6AA5" },
  channelName: { fontSize: 15, fontWeight: "600", color: INK, flexShrink: 1 },
  count: { minWidth: 26, height: 26, paddingHorizontal: 7, borderRadius: 13, alignItems: "center", justifyContent: "center", backgroundColor: "#6C4A86" },
  countText: { fontSize: 12, fontWeight: "600", color: "#FFFFFF" },

  take: { minHeight: 40, paddingHorizontal: 16, borderRadius: 13, justifyContent: "center", backgroundColor: "#EFE5F7" },
  takeText: { fontSize: 14, fontWeight: "600", color: "#4A2F5E" },

  quiet: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 14, borderRadius: 18, backgroundColor: "#F2EEF4" },
  moon: { width: 16, height: 16, borderRadius: 8, backgroundColor: "#7A6A85", overflow: "hidden" },
  moonCut: { position: "absolute", top: -3, right: -4, width: 14, height: 14, borderRadius: 7, backgroundColor: "#F2EEF4" },
  quietText: { flex: 1, fontSize: 13, lineHeight: 18, color: "#54485C" },
  quietAction: { fontSize: 13, fontWeight: "600", color: "#6C4A86" },
});
