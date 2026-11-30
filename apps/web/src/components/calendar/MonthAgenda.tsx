import { CalendarDays, Lock } from "lucide-react";
import { useMemo, useState } from "react";
import { LIST_CARD, Meta, RowTile } from "../DeskKit.tsx";
import { EmptyState, StatusPill } from "../SettingsKit.tsx";
import type { CalendarHistoryDay, CalendarItem, CalendarOnCall, CalendarRange } from "../../lib/api.ts";
import { Avatar, QueueTag } from "../../lib/ui.tsx";
import { isPoint, isRequest, isSpan, KIND, KindDot, KINDS, placeOf, SEVERITY, spanEnd, spokenLabel, titleOf, turnsOn, type DragPayload, type ShowKey } from "./kinds.tsx";
import { CLOSED_STRIPE, dayStart, addDays, sayDay, sayMoment, sayTime } from "./zone.tsx";

// The month, as a grid of days that carries its own weather: past days are
// tinted by how busy they were (red where reply targets were missed), coming
// days by how much is already due. And the agenda: the same things as a
// plain list, day by day.

interface DayContent {
  items: CalendarItem[];
  counts: Map<ShowKey, number>;
  turns: CalendarOnCall[];
  due: number;
}

/** What falls on each day, worked out once for both views. */
function useByDay(days: string[], items: CalendarItem[], turns: CalendarOnCall[] | null, timeZone: string, today: string, now: number): Map<string, DayContent> {
  return useMemo(() => {
    const map = new Map<string, DayContent>(days.map((day) => [day, { items: [], counts: new Map(), turns: [], due: 0 }]));
    const add = (day: string, item: CalendarItem) => {
      const entry = map.get(day);
      if (!entry) return;
      entry.items.push(item);
      entry.counts.set(item.kind, (entry.counts.get(item.kind) ?? 0) + 1);
      if (isRequest(item)) entry.due += 1;
    };
    const bounds = days.map((day) => [day, dayStart(day, timeZone), dayStart(addDays(day, 1), timeZone)] as const);
    for (const item of items) {
      if (isPoint(item)) add(placeOf(item, timeZone).day, item);
      else if (isSpan(item)) {
        const from = Date.parse(item.from);
        const to = spanEnd(item, now);
        for (const [day, start, end] of bounds) if (from < end && to > start) add(day, item);
      } else if (item.kind === "away") {
        for (const day of days) if (day >= today && day <= item.until) add(day, item);
      }
    }
    if (turns) {
      for (const [day, start, end] of bounds) {
        const entry = map.get(day)!;
        entry.turns = turnsOn(turns, start, end);
        if (entry.turns.length) entry.counts.set("on_call", entry.turns.length);
      }
    }
    // Late first, then by time; whole-day things after.
    const when = (item: CalendarItem) => (isPoint(item) ? Date.parse(item.at) : isSpan(item) ? Date.parse(item.from) : Number.MAX_SAFE_INTEGER);
    for (const entry of map.values()) entry.items.sort((a, b) => Number(isRequest(b) && b.late) - Number(isRequest(a) && a.late) || when(a) - when(b));
    return map;
  }, [days, items, turns, timeZone, today, now]);
}

const PLUM = "103 67 148";
const RED = "192 38 28";

export function MonthGrid(props: {
  month: string;
  days: string[];
  timeZone: string;
  range: CalendarRange | null;
  items: CalendarItem[];
  turns: CalendarOnCall[] | null;
  history: Map<string, CalendarHistoryDay>;
  today: string;
  now: number;
  dragging: DragPayload | null;
  onOpen: (item: CalendarItem) => void;
  onOpenDay: (day: string) => void;
  onDropReminder: (item: CalendarItem, day: string, minute: number) => void;
  onDropPerson: (person: { id: string; name: string }, day: string) => void;
}) {
  const { days, timeZone, today } = props;
  const byDay = useByDay(days, props.items, props.turns, timeZone, today, props.now);
  const [hover, setHover] = useState<string | null>(null);

  const maxReceived = Math.max(1, ...days.map((day) => props.history.get(day)?.received ?? 0));
  const maxMissed = Math.max(1, ...days.map((day) => props.history.get(day)?.missed ?? 0));
  const maxDue = Math.max(1, ...days.filter((day) => day >= today).map((day) => byDay.get(day)?.due ?? 0));

  const tint = (day: string): string | undefined => {
    if (day < today) {
      const past = props.history.get(day);
      if (!past) return undefined;
      if (past.missed > 0) return `rgb(${RED} / ${(0.04 + 0.1 * (past.missed / maxMissed)).toFixed(3)})`;
      if (past.received > 0) return `rgb(${PLUM} / ${(0.025 + 0.1 * (past.received / maxReceived)).toFixed(3)})`;
      return undefined;
    }
    const due = byDay.get(day)?.due ?? 0;
    return due > 0 ? `rgb(${PLUM} / ${(0.025 + 0.1 * (due / maxDue)).toFixed(3)})` : undefined;
  };

  const minuteOfItem = (item: CalendarItem) => (isPoint(item) ? placeOf(item, timeZone).minute : 9 * 60);

  return (
    <div>
      <div className="overflow-hidden rounded-3xl border border-line bg-surface shadow-card">
        <div className="grid grid-cols-7 border-b border-line">
          {days.slice(0, 7).map((day) => (
            <p key={day} className="px-3 py-2.5 text-[11px] font-semibold uppercase tracking-[0.09em] text-muted">
              {sayDay(day, { weekday: "short" })}
            </p>
          ))}
        </div>
        <div className="grid grid-cols-7">
          {days.map((day, index) => {
            const content = byDay.get(day)!;
            const inMonth = day.slice(0, 7) === props.month.slice(0, 7);
            const holiday = props.range?.holidays.find((entry) => entry.day === day)?.name;
            const past = props.history.get(day);
            const target = props.dragging && (props.dragging.type === "reminder" || props.dragging.type === "person");
            const label = sayDay(day, { weekday: "long", day: "numeric", month: "long" });
            return (
              <div
                key={day}
                className={`flex min-h-[8.5rem] min-w-0 flex-col gap-1.5 p-2 ${index % 7 ? "border-l border-line" : ""} ${index >= 7 ? "border-t border-line" : ""} ${inMonth ? "" : "opacity-55"} ${
                  target && hover === day ? "ring-2 ring-inset ring-primary-ink" : ""
                }`}
                style={{ backgroundColor: tint(day), backgroundImage: holiday ? CLOSED_STRIPE : undefined }}
                onDragOver={(event) => {
                  if (!target) return;
                  if (props.dragging?.type === "person" && day < today) return;
                  event.preventDefault();
                  setHover(day);
                }}
                onDragLeave={() => setHover((current) => (current === day ? null : current))}
                onDrop={(event) => {
                  event.preventDefault();
                  setHover(null);
                  if (props.dragging?.type === "reminder" && props.dragging.item) props.onDropReminder(props.dragging.item, day, minuteOfItem(props.dragging.item));
                  if (props.dragging?.type === "person" && props.dragging.person) props.onDropPerson(props.dragging.person, day);
                }}
              >
                <div className="flex items-center justify-between gap-1">
                  <button
                    type="button"
                    onClick={() => props.onOpenDay(day)}
                    aria-label={`Open ${label}${day === today ? ", today" : ""}`}
                    className={`grid size-7 place-items-center rounded-full text-[13px] font-semibold tabular-nums transition-colors ${day === today ? "bg-ink text-white" : "hover:bg-ink/5"}`}
                  >
                    {Number(day.slice(8))}
                  </button>
                  {past && day < today && (past.received > 0 || past.missed > 0) && (
                    <span className="truncate text-[10px] tabular-nums text-muted" title={`${past.received} received, ${past.resolved} resolved, ${past.missed} reply targets missed`}>
                      {past.received} in{past.missed > 0 && <span className="font-semibold text-danger"> · {past.missed} missed</span>}
                    </span>
                  )}
                </div>
                {holiday && <p className="truncate text-[10px] font-semibold text-note-ink">{holiday}</p>}
                {content.counts.size > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {KINDS.filter((kind) => content.counts.get(kind.key)).map((kind) => (
                      <span key={kind.key} className="inline-flex h-5 items-center gap-1 rounded-full bg-surface/85 px-1.5 text-[10px] font-semibold tabular-nums ring-1 ring-line" title={`${content.counts.get(kind.key)} ${kind.label.toLowerCase()}`}>
                        <KindDot kind={kind.key} className="size-2" />
                        {content.counts.get(kind.key)}
                        <span className="sr-only">{kind.label.toLowerCase()}</span>
                      </span>
                    ))}
                  </div>
                )}
                <div className="min-w-0 space-y-0.5">
                  {content.items.slice(0, 3).map((item) => (
                    <button key={item.id} type="button" onClick={() => props.onOpen(item)} aria-label={spokenLabel(item, timeZone)} className="flex w-full min-w-0 items-center gap-1.5 rounded-md px-1 py-0.5 text-left text-[11px] hover:bg-surface">
                      <KindDot kind={item.kind} className="size-2" />
                      {isPoint(item) && <span className="shrink-0 tabular-nums text-muted">{sayTime(item.at, timeZone)}</span>}
                      {isRequest(item) && item.late && <span className="shrink-0 font-bold text-danger">Late</span>}
                      <span className="truncate">{titleOf(item)}</span>
                    </button>
                  ))}
                  {content.items.length > 3 && (
                    <button type="button" onClick={() => props.onOpenDay(day)} className="px-1 text-[11px] font-semibold text-muted hover:text-ink">
                      +{content.items.length - 3} more
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 px-1 text-[11px] text-muted" aria-label="Legend">
        <span className="inline-flex items-center gap-1.5">
          Quiet
          {[0.025, 0.05, 0.075, 0.1, 0.125].map((alpha) => (
            <span key={alpha} className="size-3 rounded-[4px] ring-1 ring-line" style={{ backgroundColor: `rgb(${PLUM} / ${alpha})` }} aria-hidden="true" />
          ))}
          Busy
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="size-3 rounded-[4px] ring-1 ring-line" style={{ backgroundColor: `rgb(${RED} / 0.1)` }} aria-hidden="true" />
          Missed targets
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="size-3 rounded-[4px] ring-1 ring-line" style={{ backgroundImage: CLOSED_STRIPE }} aria-hidden="true" />
          Closed
        </span>
        <span>Past days show requests received; coming days what is already due.</span>
      </div>
    </div>
  );
}

const TONE: Record<ShowKey, "plain" | "primary" | "warn" | "danger" | "good" | "ink"> = {
  reply_due: "ink",
  resolution_due: "plain",
  reminder: "primary",
  on_call: "good",
  away: "warn",
  planned_work: "plain",
  incident: "danger",
  alert: "warn",
};

/** The same things as a list, one day after another. */
export function Agenda(props: {
  days: string[];
  timeZone: string;
  items: CalendarItem[];
  turns: CalendarOnCall[] | null;
  today: string;
  now: number;
  meId: string;
  onOpen: (item: CalendarItem) => void;
  onOpenTurn: (turn: CalendarOnCall, day: string) => void;
}) {
  const { days, timeZone, today } = props;
  const byDay = useByDay(days, props.items, props.turns, timeZone, today, props.now);
  const shown = days.filter((day) => (byDay.get(day)?.items.length ?? 0) > 0 || (byDay.get(day)?.turns.length ?? 0) > 0 || day === today);
  if (shown.length === 0) {
    return (
      <EmptyState icon={CalendarDays} title="Nothing in these two weeks">
        Nothing comes due, and nobody is on call or away, for what is shown. Try turning more kinds on in Show.
      </EmptyState>
    );
  }
  return (
    <div className="space-y-8">
      {shown.map((day) => {
        const content = byDay.get(day)!;
        return (
          <section key={day} aria-labelledby={`agenda-${day}`}>
            <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
              <h2 id={`agenda-${day}`} className="text-[15px] font-semibold tracking-tight">
                {day === today && <span className="mr-2 rounded-full bg-ink px-2 py-0.5 align-middle text-[11px] font-semibold text-white">Today</span>}
                {sayDay(day, { weekday: "long", day: "numeric", month: "long" })}
              </h2>
              {content.turns.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-semibold uppercase tracking-[0.09em] text-muted">On call</span>
                  {content.turns.map((turn) => (
                    <button
                      key={`${turn.schedule_id}-${turn.membership_id}-${turn.cover}`}
                      type="button"
                      onClick={() => props.onOpenTurn(turn, day)}
                      className="inline-flex h-7 items-center gap-1.5 rounded-full bg-stage py-0.5 pl-0.5 pr-2.5 text-xs font-semibold transition-colors hover:bg-line"
                      aria-label={`${turn.name} on call for ${turn.schedule_name}${turn.cover ? ", cover" : ""}`}
                    >
                      <span className="[&>span]:size-6 [&>span]:text-[9px]">
                        <Avatar name={turn.name} size="sm" tone={turn.membership_id === props.meId ? "ink" : "plain"} />
                      </span>
                      {turn.membership_id === props.meId ? "You" : turn.name}
                      {turn.cover && <span className="text-[10px] font-bold uppercase tracking-wide text-[#0F5E59]">Cover</span>}
                    </button>
                  ))}
                </div>
              )}
            </div>
            {content.items.length === 0 ? (
              <p className="rounded-2xl border border-dashed border-line-strong px-5 py-4 text-[13px] text-muted">Nothing comes due today.</p>
            ) : (
              <ul className={LIST_CARD}>
                {content.items.map((item) => (
                  <li key={item.id}>
                    <AgendaRow item={item} timeZone={timeZone} onOpen={props.onOpen} />
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}

function AgendaRow({ item, timeZone, onOpen }: { item: CalendarItem; timeZone: string; onOpen: (item: CalendarItem) => void }) {
  const late = isRequest(item) && item.late;
  const when = isPoint(item) ? sayTime(item.at, timeZone) : isSpan(item) ? `${sayMoment(item.from, timeZone)} – ${item.to ? sayMoment(item.to, timeZone) : "still open"}` : item.kind === "away" ? `Until ${sayDay(item.until, { weekday: "short", day: "numeric", month: "short" })}` : null;
  return (
    <button type="button" onClick={() => onOpen(item)} aria-label={spokenLabel(item, timeZone)} className={`flex w-full items-start gap-3.5 px-5 py-4 text-left transition-colors hover:bg-canvas ${late ? "bg-danger-soft/40" : ""}`}>
      <RowTile icon={KIND[item.kind].icon} tone={late ? "danger" : TONE[item.kind]} />
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[15px] font-semibold tracking-tight">{item.kind === "reminder" && !item.accessible ? <Lock size={13} className="mr-1 inline" aria-hidden="true" /> : null}{titleOf(item)}</span>
          {late && <StatusPill tone="danger">Late</StatusPill>}
          {item.kind === "alert" && <StatusPill tone={item.severity === "critical" ? "danger" : "warn"} dot>{SEVERITY[item.severity].label}</StatusPill>}
        </span>
        {isRequest(item) && <span className="mt-0.5 block truncate text-[13px] text-muted">{item.ticket.subject}</span>}
        {item.kind === "reminder" && item.note && <span className="mt-2 block rounded-xl bg-note px-3 py-2 text-[13px] leading-relaxed text-note-ink">{item.note}</span>}
        <Meta>
          {[
            when && <span className="tabular-nums">{when}</span>,
            KIND[item.kind].one,
            isRequest(item) && item.ticket.queue && <QueueTag name={item.ticket.queue.name} color={item.ticket.queue.color} />,
            isRequest(item) && (item.ticket.mine ? "Yours" : item.ticket.assignee ? item.ticket.assignee.name : "Nobody has it"),
            item.kind === "alert" && item.app_name,
            item.kind === "incident" && (item.lead_name ? `Led by ${item.lead_name}` : "No lead"),
            item.kind === "planned_work" && item.service,
          ]}
        </Meta>
      </span>
    </button>
  );
}
