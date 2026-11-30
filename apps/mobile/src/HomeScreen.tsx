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
  id: string;
  reference: string;
  subject: string;
  desk: string;
  customer_name: string;
  team_name: string | null;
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
  channels: { id: string; name: string; visibility: "workspace" | "private"; unread: number }[];
  quiet: { dnd_now: boolean; dnd_until: string | null; quiet_now: boolean; quiet_to: string | null };
};

type Props = {
  summary: HomeSummary;
  /** Whether this person may change things now: not offline, not a demo, not paused. */
  canAct: boolean;
  busy: boolean;
  search: (query: string) => void;
  openTicket: (id: string, desk?: string) => void;
  openInbox: (view: "mine" | "unassigned") => void;
  openActivity: () => void;
  openActivityItem: (item: Activity) => void;
  openAlert: (id: string) => void;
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
function DueChip({ ticket, dark = false }: { ticket: HomeTicket; dark?: boolean }) {
  const label = dueLabel(ticket);
  if (!label || !ticket.due) return null;
  const tone = DUE_TONE[ticket.due];
  return (
    <View style={[s.chip, { backgroundColor: dark && ticket.due === "later" ? "rgba(255,255,255,0.12)" : tone.bg }]}>
      <View style={[s.chipDot, { backgroundColor: dark && ticket.due === "later" ? "#D9C8E6" : tone.ink }]} />
      <Text style={[s.chipText, { color: dark && ticket.due === "later" ? "#EADFF1" : tone.ink }]}>{label}</Text>
    </View>
  );
}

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
  const [at, setAt] = React.useState(0);
  const input = React.useRef<React.ElementRef<typeof TextInput>>(null);
  const now = new Date();

  function submitSearch() {
    const text = query.trim();
    if (text.length >= 2) return props.search(text);
    setHint(text.length > 0);
    input.current?.focus();
  }

  const next = summary.next;
  const index = Math.min(at, Math.max(0, next.length - 1));
  const hero = next[index];
  const rest = next.filter((_, position) => position !== index);
  const { counts } = summary;
  const needs = counts.alerts + counts.waiting + counts.unread;
  const pausedUntil = summary.quiet.dnd_now && summary.quiet.dnd_until ? `Notifications are paused until ${clock(new Date(summary.quiet.dnd_until))}` : null;
  const quietUntil = !pausedUntil && summary.quiet.quiet_now ? `Quiet hours${summary.quiet.quiet_to ? ` until ${summary.quiet.quiet_to}` : ""}` : null;

  return (
    <View style={s.page}>
      {/* Who, when, and how much. */}
      <View style={s.greeting}>
        <View style={s.grow}>
          <Text style={s.eyebrow}>{now.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" }).toUpperCase()}</Text>
          <Text accessibilityRole="header" style={s.hello}>
            {greeting(now.getHours())}
            {summary.me.first_name ? `, ${summary.me.first_name}` : ""}
          </Text>
          <Text style={s.subhello}>
            {summary.workspace.name}{!summary.partial && (" · "+(needs === 0 ? "nothing is waiting on you" : needs+" "+(needs===1?"thing needs":"things need")+" you"))}
          </Text>
        </View>
        <Avatar name={summary.me.display_name} />
      </View>

      <View style={s.search}>
        <Pressable accessibilityRole="button" accessibilityLabel="Search tickets" onPress={submitSearch} style={s.searchButton}>
          <View accessible={false} style={s.glass}>
            <View style={s.glassHandle} />
          </View>
        </Pressable>
        <TextInput
          ref={input}
          accessibilityLabel="Ticket search"
          placeholder="Search requests and customers"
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
      {summary.on_call.me.map((turn) => (
        <View key={turn.schedule_id} style={s.onCall} accessible accessibilityLabel={`You are on call for ${turn.schedule_name} until ${untilLabel(turn.until)}`}>
          <Pulse color="#2F9E6B" />
          <View style={s.grow}>
            <Text style={s.onCallTitle}>You're on call</Text>
            <Text style={s.onCallDetail}>
              {turn.schedule_name} · until {untilLabel(turn.until)}
            </Text>
          </View>
        </View>
      ))}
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
      {counts.alerts > summary.alerts.length && (
        <Text style={s.muted}>
          and {counts.alerts - summary.alerts.length} more firing with nobody on {counts.alerts - summary.alerts.length === 1 ? "it" : "them"}.
        </Text>
      )}

      {/* The numbers. */}
      <View style={s.tiles}>
        <Tap fill label={`${counts.mine} assigned to me`} onPress={() => props.openInbox("mine")} style={s.tile}>
          <Text style={s.tileNumber}>{counts.mine}{summary.partial?.mineMore?"+":""}</Text>
          <Text style={s.tileLabel}>Assigned{"\n"}to me</Text>
        </Tap>
        <Tap fill label={`${counts.due_soon} due within the hour`} onPress={() => props.openInbox("mine")} style={[s.tile, counts.due_soon > 0 && s.tileWarm]}>
          <Text style={[s.tileNumber, counts.due_soon > 0 && s.tileNumberWarm]}>{counts.due_soon}{summary.partial?.mineMore?"+":""}</Text>
          <Text style={[s.tileLabel, counts.due_soon > 0 && s.tileLabelWarm]}>Due within{"\n"}the hour</Text>
        </Tap>
        <Tap fill label={`${counts.unassigned} unassigned`} onPress={() => props.openInbox("unassigned")} style={s.tile}>
          <Text style={s.tileNumber}>{counts.unassigned}{summary.partial?.unassignedMore?"+":""}</Text>
          <Text style={s.tileLabel}>Waiting for{"\n"}an owner</Text>
        </Tap>
      </View>

      {/* The one thing to do next. */}
      {hero ? (
        <View style={s.hero}>
          <View style={s.heroTop}>
            <Text style={s.heroKicker}>NEEDS YOU{next.length > 1 ? `  ·  ${index + 1} OF ${next.length}` : ""}</Text>
            <DueChip ticket={hero} dark />
          </View>
          <Text style={s.heroTitle} numberOfLines={3}>
            {hero.subject}
          </Text>
          <Text style={s.heroByline}>
            {hero.customer_name} · {hero.team_name ?? "No queue"} · {hero.reference}
          </Text>
          <View style={s.heroActions}>
            <Tap onPress={() => props.openTicket(hero.id, hero.desk)} style={s.heroPrimary}>
              <Text style={s.heroPrimaryText}>Open conversation</Text>
              <Text style={s.heroPrimaryText}>→</Text>
            </Tap>
            {next.length > 1 && (
              <Tap label="Show the next one" onPress={() => setAt((index + 1) % next.length)} style={s.heroNext}>
                <Text style={s.heroNextText}>Next</Text>
              </Tap>
            )}
          </View>
          {next.length > 1 && (
            <View style={s.dots} accessible={false}>
              {next.map((ticket, position) => (
                <View key={ticket.id} style={[s.dot, position === index && s.dotOn]} />
              ))}
            </View>
          )}
        </View>
      ) : (
        <View style={s.clear}>
          <View style={s.clearSeal} accessible={false}>
            <View style={s.tick} />
          </View>
          <Text style={s.clearTitle}>{summary.partial?.mineMore?"Your assigned queue":"You're all caught up."}</Text>
          <Text style={s.clearBody}>
            {summary.partial?.mineMore ? "Open your inbox to see all assigned requests." : counts.unassigned > 0
              ? `Nothing of yours is waiting. ${counts.unassigned} ${counts.unassigned === 1 ? "request has" : "requests have"} no owner yet.`
              : "Nothing of yours is waiting on a reply. Enjoy the quiet."}
          </Text>
          {counts.unassigned > 0 && (
            <Tap onPress={() => props.openInbox("unassigned")} style={s.clearButton}>
              <Text style={s.clearButtonText}>See what needs an owner</Text>
            </Tap>
          )}
        </View>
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
              <Tap key={channel.id} label={`${channel.name}, ${channel.unread} unread`} onPress={() => props.openChannel(channel.id, channel.name)} style={s.channel}>
                <Text style={s.channelHash}>{channel.visibility === "private" ? "•" : "#"}</Text>
                <Text style={s.channelName} numberOfLines={1}>
                  {channel.name}
                </Text>
                <View style={s.count}>
                  <Text style={s.countText}>{channel.unread > 99 ? "99+" : channel.unread}</Text>
                </View>
              </Tap>
            ))}
          </ScrollView>
        </View>
      )}

      {/* The rest of my queue. */}
      {rest.length > 0 && (
        <View>
          <SectionHead title="Up next" action="Inbox" onAction={() => props.openInbox("mine")} />
          <View style={s.card}>
            {rest.map((ticket, position) => (
              <Tap key={ticket.id} onPress={() => props.openTicket(ticket.id, ticket.desk)} style={[s.line, position > 0 && s.lineRule]}>
                <Avatar name={ticket.customer_name} />
                <View style={s.grow}>
                  <Text style={s.lineTitle} numberOfLines={2}>
                    {ticket.subject}
                  </Text>
                  <Text style={s.lineBody} numberOfLines={1}>
                    {ticket.customer_name} · {ticket.reference}
                  </Text>
                  <View style={s.lineChip}>
                    <DueChip ticket={ticket} />
                  </View>
                </View>
                <Text style={s.chevron}>›</Text>
              </Tap>
            ))}
          </View>
        </View>
      )}

      {/* Nobody's yet. */}
      {summary.unassigned.length > 0 && (
        <View>
          <SectionHead title="Needs an owner" action={counts.unassigned > summary.unassigned.length ? `All ${counts.unassigned}` : undefined} onAction={() => props.openInbox("unassigned")} />
          <View style={s.card}>
            {summary.unassigned.map((ticket, position) => (
              <View key={ticket.id} style={[s.line, position > 0 && s.lineRule]}>
                <Pressable accessibilityRole="button" onPress={() => props.openTicket(ticket.id, ticket.desk)} style={s.growRow}>
                  <Avatar name={ticket.customer_name} />
                  <View style={s.grow}>
                    <Text style={s.lineTitle} numberOfLines={2}>
                      {ticket.subject}
                    </Text>
                    <Text style={s.lineBody} numberOfLines={1}>
                      {ticket.customer_name} · {ticket.team_name ?? "No queue"}
                    </Text>
                    <View style={s.lineChip}>
                      <DueChip ticket={ticket} />
                    </View>
                  </View>
                </Pressable>
                {props.take && (
                  <Tap label={`Take ${ticket.subject}`} disabled={!canAct || busy} onPress={() => props.take!(ticket.id)} style={s.take}>
                    <Text style={s.takeText}>Take</Text>
                  </Tap>
                )}
              </View>
            ))}
          </View>
        </View>
      )}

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
export function HomeSkeleton() {
  const glow = React.useRef(new Animated.Value(0.45)).current;
  React.useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(glow, { toValue: 1, duration: 800, easing: Easing.inOut(Easing.quad), useNativeDriver: Platform.OS !== "web" }),
        Animated.timing(glow, { toValue: 0.45, duration: 800, easing: Easing.inOut(Easing.quad), useNativeDriver: Platform.OS !== "web" }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [glow]);
  const bar = (width: number | `${number}%`, height: number, radius = 8) => <View style={{ width, height, borderRadius: radius, backgroundColor: "#E9E2EC" }} />;
  return (
    <Animated.View accessibilityLabel="Loading your day" style={[s.page, { opacity: glow }]}>
      <View style={{ gap: 10 }}>
        {bar(120, 10)}
        {bar("72%", 30)}
        {bar("48%", 12)}
      </View>
      {bar("100%", 52, 26)}
      <View style={s.tiles}>
        {[0, 1, 2].map((n) => (
          <View key={n} style={[s.tile, { height: 96, backgroundColor: "#F1ECF3", borderColor: "#F1ECF3" }]} />
        ))}
      </View>
      <View style={{ height: 210, borderRadius: 26, backgroundColor: "#E4DBE8" }} />
      <View style={{ gap: 14 }}>
        {bar(110, 20)}
        {bar("100%", 64, 18)}
        {bar("100%", 64, 18)}
      </View>
    </Animated.View>
  );
}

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

const serif = Platform.select({ ios: "Georgia", android: "serif", web: "Georgia, serif" });
const INK = "#2B2030";
const SOFT = "#6F6474";
const LINE = "#ECE6EE";
const lift = { shadowColor: "#3B2A45", shadowOffset: { width: 0, height: 6 }, shadowRadius: 16, shadowOpacity: 0.06, elevation: 2 };

const s = StyleSheet.create({
  page: { gap: 22, paddingTop: 6, paddingBottom: 12 },
  grow: { flex: 1, minWidth: 0 },
  fill: { flex: 1 },
  growRow: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 14 },
  muted: { color: SOFT, fontSize: 13, marginTop: -12 },

  greeting: { flexDirection: "row", alignItems: "center", gap: 16 },
  eyebrow: { fontSize: 11, fontWeight: "700", letterSpacing: 1.4, color: "#8B7A93" },
  hello: { fontFamily: serif, fontSize: 34, lineHeight: 40, letterSpacing: -1.1, color: INK, marginTop: 6 },
  subhello: { fontSize: 14, color: SOFT, marginTop: 4 },

  avatar: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: "#E9DEF3" },
  avatarSand: { backgroundColor: "#F3EADB" },
  avatarText: { fontSize: 14, fontWeight: "700", color: "#4A3558", letterSpacing: 0.3 },

  search: { flexDirection: "row", alignItems: "center", minHeight: 52, paddingLeft: 4, paddingRight: 14, borderRadius: 26, backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: LINE, ...lift },
  searchButton: { width: 46, minHeight: 48, alignItems: "center", justifyContent: "center" },
  searchInput: { flex: 1, minWidth: 0, minHeight: 48, fontSize: 16, color: INK, paddingVertical: 8 },
  glass: { width: 16, height: 16, borderRadius: 8, borderWidth: 2, borderColor: "#9874BC" },
  glassHandle: { position: "absolute", right: -5, bottom: -3, width: 7, height: 2, borderRadius: 1, backgroundColor: "#9874BC", transform: [{ rotate: "45deg" }] },

  pulseBox: { width: 14, height: 14, alignItems: "center", justifyContent: "center" },
  pulseRing: { position: "absolute", width: 10, height: 10, borderRadius: 5 },
  pulseDot: { width: 10, height: 10, borderRadius: 5 },

  onCall: { flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 18, paddingVertical: 14, borderRadius: 20, backgroundColor: "#E8F5EE", borderWidth: 1, borderColor: "#CFE9DB" },
  onCallTitle: { fontSize: 15, fontWeight: "700", color: "#17573A" },
  onCallDetail: { fontSize: 13, color: "#2F6E52", marginTop: 2 },
  onCallQuiet: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 4, marginTop: -8 },
  onCallQuietDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: "#B4A9BA" },
  onCallQuietText: { flex: 1, fontSize: 13, color: SOFT },

  alert: { flexDirection: "row", borderRadius: 22, backgroundColor: "#FFF6F4", borderWidth: 1, borderColor: "#F4D2CC", overflow: "hidden" },
  alertBar: { width: 5, backgroundColor: "#C2382B" },
  alertBody: { flex: 1, padding: 18, gap: 6 },
  alertTop: { flexDirection: "row", alignItems: "center", gap: 9 },
  alertKicker: { fontSize: 11, fontWeight: "700", letterSpacing: 1.1, color: "#A12F23" },
  alertTitle: { fontSize: 19, lineHeight: 25, fontWeight: "700", letterSpacing: -0.4, color: "#3A1612", marginTop: 4 },
  alertMeta: { fontSize: 13, color: "#7C4A43" },
  alertActions: { flexDirection: "row", gap: 10, marginTop: 10 },
  alertPrimary: { minHeight: 46, paddingHorizontal: 20, borderRadius: 14, justifyContent: "center", backgroundColor: "#A82E22" },
  alertPrimaryText: { color: "#FFFFFF", fontWeight: "700", fontSize: 15 },
  alertSecondary: { minHeight: 46, paddingHorizontal: 20, borderRadius: 14, justifyContent: "center", borderWidth: 1, borderColor: "#E9BFB8", backgroundColor: "#FFFFFF" },
  alertSecondaryText: { color: "#8A2A20", fontWeight: "600", fontSize: 15 },

  tiles: { flexDirection: "row", gap: 12 },
  tile: { minHeight: 104, padding: 16, borderRadius: 22, backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: LINE, justifyContent: "space-between", ...lift },
  tileWarm: { backgroundColor: "#FFF4DF", borderColor: "#F3DDB0" },
  // Not the serif: its old-style figures make a nought look like a letter.
  tileNumber: { fontSize: 34, lineHeight: 40, fontWeight: "700", letterSpacing: -1.4, color: INK, fontVariant: ["tabular-nums"] },
  tileNumberWarm: { color: "#7A4D06" },
  tileLabel: { fontSize: 12, lineHeight: 16, fontWeight: "600", color: SOFT, marginTop: 8 },
  tileLabelWarm: { color: "#8A5A0B" },

  hero: { borderRadius: 28, padding: 24, backgroundColor: "#2F2233", ...lift, shadowOpacity: 0.18 },
  heroTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" },
  heroKicker: { fontSize: 11, fontWeight: "700", letterSpacing: 1.5, color: "#CDB9DB" },
  heroTitle: { fontFamily: serif, fontSize: 30, lineHeight: 36, letterSpacing: -0.9, color: "#FFF9F3", marginTop: 16 },
  heroByline: { fontSize: 14, color: "#DCCFE3", marginTop: 10 },
  heroActions: { flexDirection: "row", gap: 10, marginTop: 22 },
  heroPrimary: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 50, paddingHorizontal: 22, borderRadius: 16, backgroundColor: "#E6D3F4" },
  heroPrimaryText: { fontWeight: "700", fontSize: 15, color: "#2F1C38" },
  heroNext: { minHeight: 50, paddingHorizontal: 20, borderRadius: 16, justifyContent: "center", backgroundColor: "rgba(255,255,255,0.10)" },
  heroNextText: { fontWeight: "600", fontSize: 15, color: "#F1E7F6" },
  dots: { flexDirection: "row", gap: 6, marginTop: 20 },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: "rgba(255,255,255,0.22)" },
  dotOn: { width: 18, backgroundColor: "#E6D3F4" },

  chip: { flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", paddingHorizontal: 10, minHeight: 26, borderRadius: 13 },
  chipDot: { width: 6, height: 6, borderRadius: 3 },
  chipText: { fontSize: 12, fontWeight: "700" },

  clear: { alignItems: "center", paddingVertical: 34, paddingHorizontal: 24, borderRadius: 28, backgroundColor: "#F4EEF8", borderWidth: 1, borderColor: "#E8DDF0" },
  clearSeal: { width: 56, height: 56, borderRadius: 28, alignItems: "center", justifyContent: "center", backgroundColor: "#FFFFFF", ...lift },
  tick: { width: 20, height: 11, borderLeftWidth: 3, borderBottomWidth: 3, borderColor: "#6C4A86", transform: [{ rotate: "-45deg" }, { translateY: -3 }] },
  clearTitle: { fontFamily: serif, fontSize: 28, letterSpacing: -0.8, color: INK, marginTop: 18, textAlign: "center" },
  clearBody: { fontSize: 15, lineHeight: 22, color: SOFT, marginTop: 8, textAlign: "center", maxWidth: 300 },
  clearButton: { minHeight: 46, paddingHorizontal: 20, borderRadius: 14, justifyContent: "center", backgroundColor: "#2F2233", marginTop: 18 },
  clearButtonText: { color: "#FFFFFF", fontWeight: "600", fontSize: 15 },

  sectionHead: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", marginBottom: 12, paddingHorizontal: 2 },
  sectionTitle: { fontFamily: serif, fontSize: 24, letterSpacing: -0.7, color: INK },
  sectionLink: { minHeight: 30, justifyContent: "center" },
  sectionLinkText: { fontSize: 13, fontWeight: "700", color: "#6C4A86" },

  card: { borderRadius: 22, backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: LINE, paddingHorizontal: 16, ...lift },
  line: { flexDirection: "row", alignItems: "center", gap: 14, paddingVertical: 16, minHeight: 72 },
  lineRule: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: "#E4DCE7" },
  lineTitle: { fontSize: 16, lineHeight: 21, fontWeight: "600", letterSpacing: -0.2, color: INK },
  lineBody: { fontSize: 13, color: SOFT, marginTop: 3 },
  lineChip: { marginTop: 8 },
  lineTime: { fontSize: 12, color: "#8A8190", fontWeight: "600" },
  chevron: { fontSize: 22, color: "#B3A8B9" },

  bleed: { marginHorizontal: -18 },
  channels: { gap: 10, paddingHorizontal: 18, paddingBottom: 4 },
  channel: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 46, paddingLeft: 14, paddingRight: 8, borderRadius: 23, backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: LINE, maxWidth: 220 },
  channelHash: { fontFamily: serif, fontSize: 18, color: "#8B6AA5" },
  channelName: { fontSize: 15, fontWeight: "600", color: INK, flexShrink: 1 },
  count: { minWidth: 26, height: 26, paddingHorizontal: 7, borderRadius: 13, alignItems: "center", justifyContent: "center", backgroundColor: "#6C4A86" },
  countText: { fontSize: 12, fontWeight: "700", color: "#FFFFFF" },

  take: { minHeight: 40, paddingHorizontal: 16, borderRadius: 13, justifyContent: "center", backgroundColor: "#EFE5F7" },
  takeText: { fontSize: 14, fontWeight: "700", color: "#4A2F5E" },

  quiet: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 14, borderRadius: 18, backgroundColor: "#F2EEF4" },
  moon: { width: 16, height: 16, borderRadius: 8, backgroundColor: "#7A6A85", overflow: "hidden" },
  moonCut: { position: "absolute", top: -3, right: -4, width: 14, height: 14, borderRadius: 7, backgroundColor: "#F2EEF4" },
  quietText: { flex: 1, fontSize: 13, lineHeight: 18, color: "#54485C" },
  quietAction: { fontSize: 13, fontWeight: "700", color: "#6C4A86" },
});
