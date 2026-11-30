import { AlarmClock, CircleCheckBig, MessageSquareReply, Palmtree, PhoneCall, Siren, TriangleAlert, Wrench, type LucideIcon } from "lucide-react";
import type { CSSProperties, DragEvent, KeyboardEvent, ReactNode } from "react";
import type { CalendarItem, CalendarKind, CalendarOnCall, Severity } from "../../lib/api.ts";
import { QUEUE_COLORS, type QueueColor } from "../../lib/ui.tsx";
import { dayOf, minuteOf, sayMoment, sayTime } from "./zone.tsx";

// What each kind of thing on the calendar is called and how it looks. Every
// kind has a colour, and every one of them also says what it is in words.

export type ShowKey = CalendarKind | "on_call";

export const KINDS: { key: ShowKey; label: string; one: string; icon: LucideIcon; dot: string; hollow?: boolean }[] = [
  { key: "reply_due", label: "Replies due", one: "Reply due", icon: MessageSquareReply, dot: "#0b0d12" },
  { key: "resolution_due", label: "Resolutions due", one: "Resolution due", icon: CircleCheckBig, dot: "#5a6170", hollow: true },
  { key: "reminder", label: "Reminders", one: "Reminder", icon: AlarmClock, dot: "#8B5FB0" },
  { key: "on_call", label: "On call", one: "On call", icon: PhoneCall, dot: "#1E9C93" },
  { key: "away", label: "Away", one: "Away", icon: Palmtree, dot: "#C98A0B" },
  { key: "planned_work", label: "Planned work", one: "Planned work", icon: Wrench, dot: "#3B7BD4" },
  { key: "incident", label: "Incidents", one: "Incident", icon: Siren, dot: "#c0261c" },
  { key: "alert", label: "Alerts", one: "Alert", icon: TriangleAlert, dot: "#D9702B" },
];
export const KIND = Object.fromEntries(KINDS.map((kind) => [kind.key, kind])) as Record<ShowKey, (typeof KINDS)[number]>;

export const SEVERITY: Record<Severity, { label: string; short: string; dot: string }> = {
  critical: { label: "Critical", short: "Crit", dot: "#c0261c" },
  high: { label: "High", short: "High", dot: "#D9702B" },
  warning: { label: "Warning", short: "Warn", dot: "#C98A0B" },
  info: { label: "Info", short: "Info", dot: "#3B7BD4" },
};

export const queueTone = (color: string | null | undefined) => QUEUE_COLORS[(color ?? "slate") as QueueColor] ?? QUEUE_COLORS.slate;

/** A small coloured dot for a kind: filled, or a ring for the hollow ones. */
export function KindDot({ kind, className = "" }: { kind: ShowKey; className?: string }) {
  const meta = KIND[kind];
  return (
    <span
      aria-hidden="true"
      className={`inline-block size-2.5 shrink-0 rounded-full ${className}`}
      style={meta.hollow ? { boxShadow: `inset 0 0 0 2px ${meta.dot}` } : { backgroundColor: meta.dot }}
    />
  );
}

export type PointItem = Extract<CalendarItem, { at: string }>;
export type SpanItem = Extract<CalendarItem, { kind: "planned_work" | "incident" }>;
export type RequestItem = Extract<CalendarItem, { kind: "reply_due" | "resolution_due" }>;

export const isPoint = (item: CalendarItem): item is PointItem => "at" in item;
export const isSpan = (item: CalendarItem): item is SpanItem => item.kind === "planned_work" || item.kind === "incident";
export const isRequest = (item: CalendarItem): item is RequestItem => item.kind === "reply_due" || item.kind === "resolution_due";

/** Where a span ends: an incident still open runs until now. */
export const spanEnd = (item: SpanItem, now: number) => (item.to ? Date.parse(item.to) : now);

/** The name of a thing, in a few words. */
export function titleOf(item: CalendarItem): string {
  switch (item.kind) {
    case "reply_due":
    case "resolution_due":
      return `${item.ticket.reference}${item.ticket.customer_name ? ` · ${item.ticket.customer_name}` : ""}`;
    case "reminder":
    case "planned_work":
    case "incident":
    case "alert":
      return item.title;
    case "away":
      return `${item.person.name} away`;
  }
}

/** What a screen reader hears for an item: kind, time, name, and whether it is late. */
export function spokenLabel(item: CalendarItem, timeZone: string): string {
  const parts: string[] = [KIND[item.kind].one];
  if (isPoint(item)) parts.push(sayMoment(item.at, timeZone));
  if (isSpan(item)) parts.push(`from ${sayMoment(item.from, timeZone)}${item.to ? ` to ${sayMoment(item.to, timeZone)}` : ", still open"}`);
  parts.push(titleOf(item));
  if (isRequest(item) && item.late) parts.push("Late");
  if (item.kind === "alert") parts.push(`${SEVERITY[item.severity].label} severity`);
  if (item.kind === "away") parts.push(`until ${item.until}`);
  return parts.join(", ");
}

/** The days a point item falls on, and its minute. */
export const placeOf = (item: PointItem, timeZone: string) => {
  const ms = Date.parse(item.at);
  return { day: dayOf(ms, timeZone), minute: minuteOf(ms, timeZone), ms };
};

export interface DragPayload {
  type: "reminder" | "request" | "person";
  item?: CalendarItem;
  person?: { id: string; name: string };
}

/** A timed item as a compact pill. `detail` is for the day view, where there is room to say more. */
export function ItemPill(props: {
  item: PointItem;
  timeZone: string;
  detail?: boolean;
  onOpen: (item: CalendarItem) => void;
  onDragStart?: (payload: DragPayload, event: DragEvent) => void;
  onDragEnd?: () => void;
  className?: string;
}) {
  const { item, timeZone, detail } = props;
  const time = sayTime(item.at, timeZone);
  let style: CSSProperties = {};
  let tone = "bg-surface text-ink ring-1 ring-line";
  let body: ReactNode;
  let drag: DragPayload | null = null;
  if (item.kind === "reply_due") {
    const queue = queueTone(item.ticket.queue?.color);
    style = { borderLeftColor: item.late ? "var(--color-danger)" : queue.dot };
    tone = item.late ? "border-l-[3px] bg-danger-soft text-danger ring-1 ring-danger/20" : "border-l-[3px] bg-surface text-ink ring-1 ring-line shadow-[0_1px_2px_rgb(11_13_18/0.05)]";
    drag = { type: "request", item };
    body = (
      <>
        {item.late && <span className="font-bold">Late</span>}
        <span className="font-semibold">{item.ticket.reference}</span>
        {item.ticket.customer_name && <span className="truncate opacity-75">{item.ticket.customer_name}</span>}
        {detail && <span className="truncate opacity-60">{item.ticket.subject}</span>}
        {detail && item.ticket.assignee && <span className="ml-auto shrink-0 opacity-60">{item.ticket.mine ? "You" : item.ticket.assignee.name}</span>}
      </>
    );
  } else if (item.kind === "resolution_due") {
    tone = item.late ? "border border-dashed border-danger bg-transparent text-danger" : "border border-dashed border-line-strong bg-surface/60 text-ink/80";
    drag = { type: "request", item };
    body = (
      <>
        {item.late && <span className="font-bold">Late</span>}
        <span className="opacity-70">Resolve</span>
        <span className="font-semibold">{item.ticket.reference}</span>
        {detail && item.ticket.customer_name && <span className="truncate opacity-70">{item.ticket.customer_name}</span>}
        {detail && <span className="truncate opacity-60">{item.ticket.subject}</span>}
      </>
    );
  } else if (item.kind === "reminder") {
    tone = "text-[#5B3A78] ring-1 ring-[#8B5FB0]/25";
    style = { backgroundColor: "#F1E8F7" };
    drag = { type: "reminder", item };
    body = (
      <>
        <AlarmClock size={11} className="shrink-0" aria-hidden="true" />
        <span className="truncate font-semibold">{item.title}</span>
        {detail && item.note && <span className="truncate opacity-70">{item.note}</span>}
      </>
    );
  } else if (item.kind === "alert") {
    const severity = SEVERITY[item.severity];
    body = (
      <>
        <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: severity.dot }} aria-hidden="true" />
        <span className="shrink-0 text-[10px] font-bold uppercase tracking-wide opacity-70">{detail ? severity.label : severity.short}</span>
        <span className="truncate">{item.title}</span>
        {detail && <span className="ml-auto shrink-0 opacity-60">{item.app_name}</span>}
      </>
    );
  }
  const draggable = Boolean(drag && props.onDragStart && (item.kind !== "reminder" || item.accessible));
  return (
    <button
      type="button"
      aria-label={spokenLabel(item, timeZone)}
      title={`${time} · ${spokenLabel(item, timeZone)}`}
      onClick={() => props.onOpen(item)}
      draggable={draggable}
      onDragStart={draggable ? (event) => props.onDragStart!(drag!, event) : undefined}
      onDragEnd={draggable ? props.onDragEnd : undefined}
      style={style}
      className={`flex h-[22px] min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap rounded-md px-1.5 text-left text-[11px] leading-none transition-[transform,box-shadow] hover:z-20 hover:-translate-y-px hover:shadow-card focus-visible:z-20 ${draggable ? "cursor-grab active:cursor-grabbing" : ""} ${tone} ${props.className ?? ""}`}
    >
      {detail && <span className="shrink-0 tabular-nums opacity-60">{time}</span>}
      {body}
    </button>
  );
}

/** Enter or space on something that is not a button. */
export const onActivate = (fn: () => void) => (event: KeyboardEvent) => {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    fn();
  }
};

/** Turns on a day, one per rota and person, cover after the turn it covers. */
export function turnsOn(turns: CalendarOnCall[], start: number, end: number): CalendarOnCall[] {
  const seen = new Set<string>();
  // A rota with hours has a stretch a day, and last night's may spill into this one: keep each person's stretch that covers most of the day.
  const within = (turn: CalendarOnCall) => Math.min(Date.parse(turn.to), end) - Math.max(Date.parse(turn.from), start);
  return turns
    .filter((turn) => Date.parse(turn.from) < end && Date.parse(turn.to) > start)
    .sort((a, b) => Number(a.cover) - Number(b.cover) || a.schedule_name.localeCompare(b.schedule_name) || within(b) - within(a) || Date.parse(a.from) - Date.parse(b.from))
    .filter((turn) => {
      const key = `${turn.schedule_id}|${turn.membership_id}|${turn.cover}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}
