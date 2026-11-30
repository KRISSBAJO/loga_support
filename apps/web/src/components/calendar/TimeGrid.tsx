import { Plus, UserRoundPlus } from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import type { CalendarItem, CalendarOnCall, CalendarRange } from "../../lib/api.ts";
import { Avatar } from "../../lib/ui.tsx";
import { ItemPill, isPoint, isSpan, placeOf, spanEnd, spokenLabel, titleOf, turnsOn, type DragPayload, type PointItem, type SpanItem } from "./kinds.tsx";
import { addDays, CLOSED_STRIPE, closedSpans, dayStart, isOpenAt, minuteOf, openSpans, sayDay, sayHour, sayMinutes, sayMoment, sayTime } from "./zone.tsx";

// The week and the day: a column per day with the hours down it. Closed hours
// are striped, now is a red line, things due are pills at their time, and
// planned work and incidents are bands across the hours they take. Above the
// hours, a lane for the whole day (who is away, what runs all day) and one
// for who is on call.

export const HOUR = 48;
const SLOT = 30; // minutes a row of pills takes
const SLOT_PX = (SLOT / 60) * HOUR;

export interface GridProps {
  days: string[];
  timeZone: string;
  range: CalendarRange | null;
  items: CalendarItem[];
  /** Null when on call is hidden. */
  turns: CalendarOnCall[] | null;
  now: number;
  today: string;
  meId: string;
  /** The day view: one wide column with more said on each pill. */
  detail: boolean;
  canCover: boolean;
  dragging: DragPayload | null;
  stripOpen: boolean;
  onToggleStrip: () => void;
  onOpen: (item: CalendarItem) => void;
  onOpenTurn: (turn: CalendarOnCall, day: string) => void;
  onOpenList: (title: string, items: CalendarItem[]) => void;
  onOpenDay: (day: string) => void;
  onDragStart: (payload: DragPayload, event: DragEvent) => void;
  onDragEnd: () => void;
  onDropReminder: (item: CalendarItem, day: string, minute: number) => void;
  onDropPerson: (person: { id: string; name: string }, day: string) => void;
  onAddCover: (day: string) => void;
}

const firstName = (name: string) => name.split(/\s+/)[0] ?? name;

export function TimeGrid(props: GridProps) {
  const { days, timeZone, range, now, today, detail } = props;
  const scroller = useRef<HTMLDivElement>(null);
  const [hint, setHint] = useState<{ day: string; minute: number } | null>(null);
  const [coverHint, setCoverHint] = useState<string | null>(null);

  // Open on the working part of the day, 08:00 to 20:00; the rest is a scroll away.
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 8 * HOUR;
  }, []);
  useEffect(() => {
    if (!props.dragging) {
      setHint(null);
      setCoverHint(null);
    }
  }, [props.dragging]);

  const columns = useMemo(
    () =>
      days.map((day) => {
        const start = dayStart(day, timeZone);
        const end = dayStart(nextDay(day), timeZone);
        const open = openSpans(day, range, timeZone);
        const points = props.items.filter(isPoint).map((item) => ({ item, ...placeOf(item, timeZone) })).filter((entry) => entry.day === day).sort((a, b) => a.ms - b.ms);
        const slots = new Map<number, PointItem[]>();
        for (const entry of points) {
          const slot = Math.floor(entry.minute / SLOT);
          slots.set(slot, [...(slots.get(slot) ?? []), entry.item]);
        }
        const spans = props.items.filter(isSpan).filter((item) => Date.parse(item.from) < end && spanEnd(item, now) > start);
        // A span that began on an earlier day, is still going, or lasts more than half a day is an all-day chip:
        // a band over the grid is kept for something that starts and ends within the day.
        const long = (item: SpanItem) => Date.parse(item.from) < start || item.to === null || spanEnd(item, now) - Date.parse(item.from) > 12 * 3_600_000;
        const allDay: CalendarItem[] = [
          ...props.items.filter((item) => item.kind === "away" && day >= today && day <= item.until),
          ...spans.filter(long),
        ];
        const bands = spans.filter((item) => !long(item));
        const touching = props.turns ? turnsOn(props.turns, start, end) : [];
        const overlap = (turn: (typeof touching)[number]) => Math.min(Date.parse(turn.to), end) - Math.max(Date.parse(turn.from), start);
        // A turn that only spills into the day by an hour or two is left out; a rota's hours that fall wholly inside the day are kept, however short.
        const within = (turn: (typeof touching)[number]) => Date.parse(turn.from) >= start && Date.parse(turn.to) <= end;
        const main = touching.filter((turn) => turn.cover || within(turn) || overlap(turn) >= 4 * 3_600_000);
        const turns = main.length > 0 ? main : touching;
        return { day, start, end, open, slots, allDay, bands, turns, holiday: range?.holidays.find((holiday) => holiday.day === day)?.name ?? null };
      }),
    [days, timeZone, range, props.items, props.turns, now, today],
  );

  const anyAllDay = columns.some((column) => column.allDay.length > 0);
  const template = { gridTemplateColumns: `3.5rem repeat(${days.length}, minmax(${detail ? "16rem" : "7.25rem"}, 1fr))` };
  const capacity = detail ? 4 : 2;
  const laneLabel = "flex items-start justify-end pr-2 pt-2 text-[10px] font-semibold uppercase tracking-[0.08em] text-muted";

  const dropMinute = (event: DragEvent<HTMLElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const minute = Math.round((((event.clientY - rect.top) / HOUR) * 60) / 15) * 15;
    return Math.max(0, Math.min(1440 - 15, minute));
  };

  return (
    <div className="quiet-scroll overflow-x-auto rounded-3xl border border-line bg-surface shadow-card">
      <div style={{ minWidth: detail ? undefined : `${3.5 + days.length * 7.25}rem` }}>
        {/* Day names. */}
        <div className="grid border-b border-line" style={template}>
          <div />
          {columns.map((column) => {
            const isToday = column.day === today;
            return (
              <div key={column.day} className="border-l border-line px-2 py-3 text-center">
                <button
                  type="button"
                  onClick={() => props.onOpenDay(column.day)}
                  className="group inline-flex flex-col items-center gap-1 rounded-xl px-2 py-0.5 transition-colors hover:bg-canvas"
                  aria-label={`Open ${sayDay(column.day, { weekday: "long", day: "numeric", month: "long" })}${isToday ? ", today" : ""}`}
                >
                  <span className={`text-[11px] font-semibold uppercase tracking-[0.09em] ${isToday ? "text-ink" : "text-muted"}`}>{sayDay(column.day, { weekday: detail ? "long" : "short" })}</span>
                  <span className={`grid size-8 place-items-center rounded-full text-[15px] font-semibold tabular-nums ${isToday ? "bg-ink text-white" : column.day < today ? "text-muted" : "text-ink"}`}>
                    {Number(column.day.slice(8))}
                  </span>
                </button>
                {column.holiday && <p className="mt-1 truncate text-[11px] font-medium text-note-ink" title={column.holiday}>{column.holiday}</p>}
              </div>
            );
          })}
        </div>

        <PressureLine days={days} items={props.items} timeZone={timeZone} range={range} template={template} detail={detail} />

        {anyAllDay && (
          <div className="grid border-b border-line" style={template}>
            <div className={laneLabel}>All day</div>
            {columns.map((column) => (
              <div key={column.day} className="min-w-0 space-y-1 border-l border-line p-1.5">
                {column.allDay.slice(0, 3).map((item) => (
                  <AllDayChip key={item.id} item={item} timeZone={timeZone} onOpen={props.onOpen} />
                ))}
                {column.allDay.length > 3 && (
                  <button type="button" className="w-full rounded-md px-1.5 py-0.5 text-left text-[11px] font-semibold text-muted hover:bg-canvas hover:text-ink" onClick={() => props.onOpenList(`All day, ${sayDay(column.day, { weekday: "long", day: "numeric", month: "long" })}`, column.allDay)}>
                    +{column.allDay.length - 3} more
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {props.turns && (
          <div className="grid border-b border-line bg-canvas/50" style={template}>
            <div className={`${laneLabel} flex-col items-end gap-1`}>
              <span>On call</span>
              {props.canCover && (
                <button
                  type="button"
                  onClick={props.onToggleStrip}
                  aria-pressed={props.stripOpen}
                  aria-label={props.stripOpen ? "Hide people for cover" : "Arrange cover: show people to drag onto a day"}
                  title="Arrange cover"
                  className={`grid size-6 place-items-center rounded-full transition-colors ${props.stripOpen ? "bg-ink text-white" : "text-muted hover:bg-ink/5 hover:text-ink"}`}
                >
                  <UserRoundPlus size={13} aria-hidden="true" />
                </button>
              )}
            </div>
            {columns.map((column) => {
              const target = props.dragging?.type === "person";
              return (
                <div
                  key={column.day}
                  onDragOver={(event) => {
                    if (props.dragging?.type !== "person") return;
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "copy";
                    setCoverHint(column.day);
                  }}
                  onDragLeave={() => setCoverHint((current) => (current === column.day ? null : current))}
                  onDrop={(event) => {
                    event.preventDefault();
                    if (props.dragging?.type === "person" && props.dragging.person) props.onDropPerson(props.dragging.person, column.day);
                    setCoverHint(null);
                  }}
                  className={`group relative flex min-h-11 min-w-0 flex-wrap content-start items-center gap-1 border-l border-line p-1.5 transition-colors ${
                    target ? (coverHint === column.day ? "bg-[#DDF3F1] ring-2 ring-inset ring-[#1E9C93]" : "bg-[#DDF3F1]/40") : ""
                  }`}
                >
                  {column.turns.map((turn) => (
                    <button
                      key={`${turn.schedule_id}-${turn.membership_id}-${turn.cover}-${turn.from}`}
                      type="button"
                      onClick={() => props.onOpenTurn(turn, column.day)}
                      title={`${turn.schedule_name}: ${turn.name}${turn.cover ? " (cover)" : ""}, ${sayMoment(turn.from, timeZone)} – ${sayMoment(turn.to, timeZone)}`}
                      aria-label={`${turn.name} on call for ${turn.schedule_name}${turn.cover ? ", cover" : ""}, ${sayMoment(turn.from, timeZone)} to ${sayMoment(turn.to, timeZone)}`}
                      className={`inline-flex h-7 max-w-full shrink-0 items-center gap-1.5 rounded-full bg-surface py-0.5 pl-0.5 pr-2 text-[11px] font-semibold ring-1 transition-shadow hover:shadow-card ${
                        turn.cover ? "bg-[#DDF3F1]/60 ring-[#1E9C93]/50" : turn.membership_id === props.meId ? "ring-[#1E9C93]" : "ring-line"
                      }`}
                    >
                      <span className="[&>span]:size-6 [&>span]:text-[9px]">
                        <Avatar name={turn.name} size="sm" tone={turn.membership_id === props.meId ? "ink" : "plain"} />
                      </span>
                      <span className="truncate">{turn.membership_id === props.meId ? "You" : firstName(turn.name)}</span>
                      {detail && <span className="truncate font-medium text-muted">{turn.schedule_name}</span>}
                      {turn.cover && (detail ? (
                        <span className="shrink-0 rounded-full bg-[#DDF3F1] px-1.5 py-px text-[9px] font-bold uppercase tracking-wide text-[#0F5E59]">Cover</span>
                      ) : (
                        // In a narrow week column the word does not fit beside the name: a small teal mark says it, and the label and title spell it out.
                        <span className="size-1.5 shrink-0 rounded-full bg-[#1E9C93]" aria-hidden="true" />
                      ))}
                    </button>
                  ))}
                  {column.turns.length === 0 && <span className="px-1 text-[11px] text-muted">Nobody</span>}
                  {props.canCover && column.day >= today && (
                    <button
                      type="button"
                      onClick={() => props.onAddCover(column.day)}
                      aria-label={`Add cover on ${sayDay(column.day, { weekday: "long", day: "numeric", month: "long" })}`}
                      title="Add cover"
                      className="grid size-6 place-items-center rounded-full text-muted opacity-0 transition-opacity hover:bg-ink/5 hover:text-ink focus-visible:opacity-100 group-hover:opacity-100"
                    >
                      <Plus size={13} aria-hidden="true" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* The hours. */}
        <div ref={scroller} className="quiet-scroll relative overflow-y-auto" style={{ height: 12 * HOUR + 8 }}>
          <div className="grid" style={template}>
            <div className="relative" style={{ height: 24 * HOUR }}>
              {Array.from({ length: 24 }, (_, hour) => (
                <span key={hour} className="absolute right-2 -translate-y-1/2 text-[10px] tabular-nums text-muted" style={{ top: hour * HOUR }}>
                  {hour === 0 ? "" : sayHour(hour)}
                </span>
              ))}
              {days.includes(today) && (
                <span className="absolute right-1 z-20 -translate-y-1/2 rounded-full bg-danger px-1.5 py-px text-[10px] font-semibold tabular-nums text-white" style={{ top: (minuteOf(now, timeZone) / 60) * HOUR }}>
                  {sayTime(now, timeZone)}
                </span>
              )}
            </div>
            {columns.map((column) => (
              <div
                key={column.day}
                className={`relative border-l border-line ${props.dragging?.type === "reminder" ? "bg-[#F1E8F7]/25" : ""}`}
                style={{
                  height: 24 * HOUR,
                  backgroundImage: "linear-gradient(to bottom, var(--color-line) 1px, transparent 1px)",
                  backgroundSize: `100% ${HOUR}px`,
                }}
                onDragOver={(event) => {
                  if (props.dragging?.type !== "reminder") return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                  const minute = dropMinute(event);
                  setHint((current) => (current?.day === column.day && current.minute === minute ? current : { day: column.day, minute }));
                }}
                onDragLeave={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setHint((current) => (current?.day === column.day ? null : current));
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  if (props.dragging?.type === "reminder" && props.dragging.item) props.onDropReminder(props.dragging.item, column.day, dropMinute(event));
                  setHint(null);
                }}
              >
                {closedSpans(column.open).map(([from, to]) => (
                  <div key={from} aria-hidden="true" className="pointer-events-none absolute inset-x-0 bg-canvas/70" style={{ top: (from / 60) * HOUR, height: ((to - from) / 60) * HOUR, backgroundImage: CLOSED_STRIPE }} />
                ))}
                {column.holiday && (
                  <p className="pointer-events-none absolute inset-x-0 px-2 text-center text-[11px] font-semibold text-note-ink" style={{ top: 8 * HOUR + 10 }}>
                    {column.holiday} · closed
                  </p>
                )}

                {column.bands.map((item, index) => (
                  <Band key={item.id} item={item} column={column} index={index} now={now} timeZone={timeZone} onOpen={props.onOpen} />
                ))}

                {[...column.slots.entries()].map(([slot, entries]) => {
                  const overflow = entries.length > capacity;
                  const shown = overflow ? entries.slice(0, capacity - 1) : entries;
                  return (
                    <div key={slot} className="pointer-events-none absolute inset-x-1 z-10 flex gap-1" style={{ top: slot * SLOT_PX + 1 }}>
                      {shown.map((item) => (
                        <ItemPill
                          key={item.id}
                          item={item}
                          timeZone={timeZone}
                          detail={detail}
                          onOpen={props.onOpen}
                          onDragStart={props.onDragStart}
                          onDragEnd={props.onDragEnd}
                          className="pointer-events-auto flex-1 basis-0"
                        />
                      ))}
                      {overflow && (
                        <button
                          type="button"
                          className="pointer-events-auto h-[22px] shrink-0 rounded-md bg-ink px-1.5 text-[11px] font-semibold tabular-nums text-white transition-opacity hover:opacity-85"
                          aria-label={`${entries.length - shown.length} more at ${sayMinutes(slot * SLOT)}`}
                          onClick={() => props.onOpenList(`${sayDay(column.day, { weekday: "long", day: "numeric", month: "long" })}, ${sayMinutes(slot * SLOT)} – ${sayMinutes(slot * SLOT + SLOT)}`, entries)}
                        >
                          +{entries.length - shown.length}
                        </button>
                      )}
                    </div>
                  );
                })}

                {column.day === today && (
                  <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 z-20" style={{ top: (minuteOf(now, timeZone) / 60) * HOUR }}>
                    <div className="relative h-0.5 bg-danger">
                      <span className="absolute -left-1 -top-[3px] size-2 rounded-full bg-danger" />
                    </div>
                  </div>
                )}

                {hint?.day === column.day && (
                  <div aria-hidden="true" className="pointer-events-none absolute inset-x-1 z-30 rounded-md border-2 border-dashed border-[#8B5FB0] bg-[#F1E8F7]/80 px-1.5 text-[11px] font-semibold leading-[18px] text-[#5B3A78]" style={{ top: (hint.minute / 60) * HOUR, height: 22 }}>
                    Move to {sayMinutes(hint.minute)}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

const nextDay = (day: string) => addDays(day, 1);

/** Planned work or an incident, across the hours it takes that day. */
function Band(props: { item: SpanItem; column: { start: number; end: number }; index: number; now: number; timeZone: string; onOpen: (item: CalendarItem) => void }) {
  const { item, column, timeZone } = props;
  const from = Math.max(Date.parse(item.from), column.start);
  const to = Math.min(spanEnd(item, props.now), column.end);
  const top = from <= column.start ? 0 : (minuteOf(from, timeZone) / 60) * HOUR;
  const bottom = to >= column.end ? 24 * HOUR : (minuteOf(to, timeZone) / 60) * HOUR;
  const planned = item.kind === "planned_work";
  const tone = planned ? { background: "rgb(59 123 212 / 0.09)", borderColor: "#3B7BD4", color: "#1F4E8C" } : { background: "rgb(192 38 28 / 0.07)", borderColor: "#c0261c", color: "#8f1d15" };
  return (
    <div
      className="pointer-events-none absolute right-0.5 rounded-lg border-l-2"
      style={{ top, height: Math.max(bottom - top, 18), left: 2 + Math.min(props.index, 4) * 6, backgroundColor: tone.background, borderColor: tone.borderColor }}
    >
      <button
        type="button"
        onClick={() => props.onOpen(item)}
        aria-label={spokenLabel(item, timeZone)}
        title={spokenLabel(item, timeZone)}
        className="pointer-events-auto relative z-[5] block max-w-full truncate rounded-md px-1.5 py-0.5 text-left text-[10px] font-semibold hover:underline"
        style={{ color: tone.color }}
      >
        {planned ? "Planned work" : "Incident"} · {titleOf(item)}
      </button>
    </div>
  );
}

/** Something that takes the whole day: someone away, a long incident, planned work over several days. */
function AllDayChip({ item, timeZone, onOpen }: { item: CalendarItem; timeZone: string; onOpen: (item: CalendarItem) => void }) {
  const tone =
    item.kind === "away"
      ? { backgroundColor: "#FBEFD2", color: "#7A5306" }
      : item.kind === "planned_work"
        ? { backgroundColor: "#E4EEFB", color: "#1F4E8C" }
        : { backgroundColor: "var(--color-danger-soft)", color: "var(--color-danger)" };
  const lead = item.kind === "away" ? "Away" : item.kind === "planned_work" ? "Planned" : "Incident";
  const name = item.kind === "away" ? item.person.name : titleOf(item);
  return (
    <button type="button" onClick={() => onOpen(item)} aria-label={spokenLabel(item, timeZone)} title={spokenLabel(item, timeZone)} className="flex h-[22px] w-full min-w-0 items-center gap-1 rounded-md px-1.5 text-left text-[11px] transition-opacity hover:opacity-80" style={tone}>
      <span className="shrink-0 font-bold">{lead}</span>
      <span className="truncate">{name}</span>
    </button>
  );
}

/**
 * How many replies come due in each hour, as a slim strip of bars aligned to
 * the days. Closed hours are striped; hours holding late replies are red.
 * The busiest hour is named, and the whole is read out as a table.
 */
export function PressureLine(props: { days: string[]; items: CalendarItem[]; timeZone: string; range: CalendarRange | null; template: { gridTemplateColumns: string }; detail: boolean }) {
  const { days, timeZone } = props;
  const data = useMemo(() => {
    const due = days.map(() => Array.from({ length: 24 }, () => 0));
    const late = days.map(() => Array.from({ length: 24 }, () => 0));
    for (const item of props.items) {
      if (item.kind !== "reply_due") continue;
      const place = placeOf(item, timeZone);
      const index = days.indexOf(place.day);
      if (index < 0) continue;
      const hour = Math.floor(place.minute / 60);
      due[index]![hour]! += 1;
      if (item.late) late[index]![hour]! += 1;
    }
    let busiest: { day: string; hour: number; count: number } | null = null;
    due.forEach((hours, index) =>
      hours.forEach((count, hour) => {
        if (count > 0 && (!busiest || count > busiest.count)) busiest = { day: days[index]!, hour, count };
      }),
    );
    const max = Math.max(1, ...due.flat());
    const total = due.flat().reduce((sum, count) => sum + count, 0);
    return { due, late, busiest: busiest as { day: string; hour: number; count: number } | null, max, total };
  }, [days, props.items, timeZone]);

  const busiestText = data.busiest ? `Busiest: ${sayDay(data.busiest.day, { weekday: "short" })} ${sayHour(data.busiest.hour)}, ${data.busiest.count} due` : "No replies come due here";
  const summary = `Replies coming due by hour: ${data.total} in all. ${busiestText}.`;

  return (
    <figure aria-label={summary} className="grid border-b border-line" style={props.template}>
      <figcaption className="flex items-center justify-end pr-2 text-[10px] font-semibold uppercase tracking-[0.08em] text-muted" title={busiestText}>
        Due
      </figcaption>
      {days.map((day, index) => {
        const open = openSpans(day, props.range, props.timeZone);
        return (
          <div key={day} className="relative border-l border-line px-1.5 pb-1.5 pt-1.5" aria-hidden="true">
            <div className="flex h-7 items-end gap-px">
              {data.due[index]!.map((count, hour) => {
                const closed = !isOpenAt(open, hour * 60);
                const late = data.late[index]![hour]! > 0;
                const isBusiest = data.busiest?.day === day && data.busiest.hour === hour;
                return (
                  <div key={hour} className="relative flex h-full flex-1 items-end rounded-[2px]" style={closed ? { backgroundImage: CLOSED_STRIPE } : undefined} title={`${sayHour(hour)}: ${count} due${late ? `, ${data.late[index]![hour]} late` : ""}${closed ? ", closed" : ""}`}>
                    <div
                      className="w-full rounded-[2px]"
                      style={{
                        height: count === 0 ? 0 : `${Math.max(12, (count / data.max) * 100)}%`,
                        backgroundColor: late ? "var(--color-danger)" : "var(--color-primary-ink)",
                        opacity: isBusiest ? 1 : 0.72,
                      }}
                    />
                  </div>
                );
              })}
            </div>
            {data.busiest?.day === day && (
              <p className="mt-1 truncate text-[10px] font-semibold text-primary-ink">{busiestText}</p>
            )}
          </div>
        );
      })}
      <table className="sr-only">
        <caption>Replies coming due by hour</caption>
        <thead>
          <tr>
            <th scope="col">Day</th>
            <th scope="col">Hour</th>
            <th scope="col">Due</th>
            <th scope="col">Late</th>
          </tr>
        </thead>
        <tbody>
          {days.map((day, index) => (
            <Fragment key={day}>
              {data.due[index]!.map((count, hour) =>
                count > 0 ? (
                  <tr key={hour}>
                    <td>{sayDay(day, { weekday: "long", day: "numeric", month: "long" })}</td>
                    <td>{sayHour(hour)}</td>
                    <td>{count}</td>
                    <td>{data.late[index]![hour]}</td>
                  </tr>
                ) : null,
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

