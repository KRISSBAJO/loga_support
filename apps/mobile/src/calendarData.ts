// Mobile contract for the agent calendar (API section 18). Dates are civil days in the selected zone.
type Weekday = "sun" | "mon" | "tue" | "wed" | "thu" | "fri" | "sat";
export interface CalendarTicket {
  id: string;
  reference: string;
  subject: string;
  desk: string;
  priority: string;
  waiting_on: string;
  customer_name: string | null;
  queue: { id: string; name: string; color: string } | null;
  assignee: { id: string; name: string } | null;
  /** Assigned to the person asking. */
  mine: boolean;
}

export type CalendarReminderTarget =
  | { type: "ticket"; id: string; desk: string }
  | { type: "alert"; id: string }
  | { type: "incident"; id: string }
  | { type: "thread"; channel_id: string; thread_id: string | null };

export type CalendarItem =
  | { kind: "reply_due"; id: string; at: string; late: boolean; ticket: CalendarTicket }
  | { kind: "resolution_due"; id: string; at: string; late: boolean; ticket: CalendarTicket }
  | { kind: "reminder"; id: string; reminder_id: string | number; at: string; note: string | null; accessible: boolean; title: string; target: CalendarReminderTarget }
  | { kind: "planned_work"; id: string; from: string; to: string; title: string; reason: string | null; service: string | null; app: { id: string; name: string } }
  | { kind: "incident"; id: string; incident_id: string; from: string; to: string | null; title: string; status: string; desk: string; lead_name: string | null }
  | { kind: "alert"; id: string; alert_id: string; at: string; title: string; severity: string; status: string; acknowledged: boolean; app_name: string }
  | { kind: "away"; id: string; person: { id: string; name: string }; until: string };

export type CalendarKind = CalendarItem["kind"];

/** One turn on a rota, or cover laid over it. */
export interface CalendarOnCall {
  schedule_id: string;
  schedule_name: string;
  membership_id: string;
  name: string;
  from: string;
  to: string;
  cover: boolean;
  /** The cover's own id, to remove it. */
  cover_id?: string;
  reason?: string | null;
}

export interface CalendarRange {
  from: string;
  to: string;
  /** The workspace's time zone, for showing every time. */
  timezone: string;
  /** Opening hours by weekday. An empty object means the desk works round the clock. */
  working_hours: Partial<Record<Weekday, [string, string][]>>;
  holidays: { day: string; name: string }[];
  items: CalendarItem[];
  on_call: CalendarOnCall[];
  people: { id: string; name: string }[];
  queues: { id: string; name: string; color: string }[];
  /** `timezone` is the person's own clock, when they have set one. */
  me: { id: string; name: string; timezone?: string | null };
}

export interface CalendarHistoryDay {
  day: string;
  received: number;
  resolved: number;
  missed: number;
}
export const DAY_MS = 86_400_000;
const WEEKDAYS: Weekday[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(timeZone: string, options: Intl.DateTimeFormatOptions, locale?: string): Intl.DateTimeFormat {
  const key = `${locale ?? ""}|${timeZone}|${JSON.stringify(options)}`;
  let found = formatters.get(key);
  if (!found) {
    try {
      found = new Intl.DateTimeFormat(locale, { ...options, timeZone });
    } catch {
      // A zone this browser does not know: fall back to UTC rather than break the page.
      found = new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" });
    }
    formatters.set(key, found);
  }
  return found;
}

const pad = (value: number) => String(value).padStart(2, "0");

/** The wall clock in a zone at a moment. */
export function wallClock(ms: number, timeZone: string): { y: number; m: number; d: number; h: number; min: number; s: number } {
  const parts = formatter(timeZone, { hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }, "en-US").formatToParts(new Date(ms));
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return { y: get("year"), m: get("month"), d: get("day"), h: get("hour") % 24, min: get("minute"), s: get("second") };
}

/** How far the zone is ahead of UTC at a moment, in milliseconds. */
function offset(ms: number, timeZone: string): number {
  const wall = wallClock(ms, timeZone);
  return Date.UTC(wall.y, wall.m - 1, wall.d, wall.h, wall.min, wall.s) - Math.floor(ms / 1000) * 1000;
}

export const browserZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

/** "2026-12-01" for the day a moment falls on, there. */
export function dayOf(ms: number, timeZone: string): string {
  const wall = wallClock(ms, timeZone);
  return `${wall.y}-${pad(wall.m)}-${pad(wall.d)}`;
}

/** Minutes since midnight there. */
export function minuteOf(ms: number, timeZone: string): number {
  const wall = wallClock(ms, timeZone);
  return wall.h * 60 + wall.min;
}

const split = (key: string) => key.split("-").map(Number) as [number, number, number];

/** The moment a wall-clock time on a day happens in the zone. */
export function atMinute(key: string, minutes: number, timeZone: string): number {
  const [y, m, d] = split(key);
  const guess = Date.UTC(y, m - 1, d, 0, minutes);
  const first = offset(guess - offset(guess, timeZone), timeZone);
  let result = guess - first;
  const second = offset(result, timeZone);
  if (second !== first) result = guess - second;
  return result;
}

export const dayStart = (key: string, timeZone: string) => atMinute(key, 0, timeZone);
export const dayEnd = (key: string, timeZone: string) => atMinute(addDays(key, 1), 0, timeZone);

export function addDays(key: string, days: number): string {
  const [y, m, d] = split(key);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** The first of the month, `months` away from the one this day is in. */
export function addMonths(key: string, months: number): string {
  const [y, m] = split(key);
  return new Date(Date.UTC(y, m - 1 + months, 1)).toISOString().slice(0, 10);
}

export const firstOfMonth = (key: string) => `${key.slice(0, 7)}-01`;

/** 0 for Sunday. */
export const weekdayIndex = (key: string) => {
  const [y, m, d] = split(key);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};
export const weekdayCode = (key: string): Weekday => WEEKDAYS[weekdayIndex(key)]!;

/** Weeks start on Monday. */
export const mondayOf = (key: string) => addDays(key, -((weekdayIndex(key) + 6) % 7));

export function daysBetween(first: string, count: number): string[] {
  return Array.from({ length: count }, (_, index) => addDays(first, index));
}

/** A day named in words: formatted at noon UTC, so no zone can move it to the day before. */
export function sayDay(key: string, options: Intl.DateTimeFormatOptions): string {
  const [y, m, d] = split(key);
  return formatter("UTC", options).format(new Date(Date.UTC(y, m - 1, d, 12)));
}

/** "09:30", on the desk's clock. */
export function sayTime(ms: number | string, timeZone: string): string {
  return formatter(timeZone, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(ms));
}

/** "Tue 1 Dec, 09:30", on the desk's clock. */
export function sayMoment(ms: number | string, timeZone: string): string {
  return formatter(timeZone, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(ms));
}


export const isDue = (item: CalendarItem): item is Extract<CalendarItem,{kind:"reply_due"|"resolution_due"}> => "ticket" in item;
export const labels: Record<CalendarKind,string> = {
  reply_due:"Reply due", resolution_due:"Resolution due", reminder:"Reminder",
  away:"Away", planned_work:"Planned work", incident:"Incident", alert:"Alert",
};

export function onDay(item: CalendarItem, day: string, zone: string, today: string) {
  if ("at" in item) return dayOf(Date.parse(item.at),zone) === day;
  if (item.kind === "away") return day >= today && day <= item.until.slice(0,10);
  return Date.parse(item.from) < dayEnd(day,zone) && (!item.to || Date.parse(item.to) > dayStart(day,zone));
}

export function itemName(item: CalendarItem) {
  if (isDue(item)) return item.ticket.subject;
  if (item.kind === "away") return item.person.name;
  if (item.kind === "reminder" && item.accessible) return item.note || item.title;
  return item.title;
}

export function dayItems(items: CalendarItem[], day: string, zone: string, today: string) {
  return items.filter(item => onDay(item,day,zone,today)).sort((a,b) =>
    Number(isDue(b) && b.late) - Number(isDue(a) && a.late) ||
    ("at" in a ? Date.parse(a.at) : 0) - ("at" in b ? Date.parse(b.at) : 0));
}

export function pressure(items: CalendarItem[], start: string, zone: string) {
  const buckets = new Map<string,number>();
  for (const item of items) {
    if (item.kind !== "reply_due") continue;
    const day = dayOf(Date.parse(item.at),zone);
    if (day < start || day >= addDays(start,7)) continue;
    const hour = day+" "+sayTime(item.at,zone).slice(0,2);
    buckets.set(hour,(buckets.get(hour) ?? 0)+1);
  }
  return [...buckets].sort((a,b)=>b[1]-a[1] || a[0].localeCompare(b[0]));
}

// A cover replaces the scheduled responder for the overlapping interval only.
export function effectiveTurns(turns: CalendarOnCall[]) {
  const result: CalendarOnCall[] = [];
  for (const turn of turns) {
    if (turn.cover) { result.push(turn); continue; }
    let periods = [[Date.parse(turn.from), Date.parse(turn.to)]];
    for (const cover of turns.filter(c => c.cover && c.schedule_id === turn.schedule_id)) {
      const start = Date.parse(cover.from), end = Date.parse(cover.to);
      periods = periods.flatMap(([a,b]) => end <= a || start >= b ? [[a,b]] :
        [[a,Math.min(start,b)], [Math.max(end,a),b]].filter(([left,right]) => left < right));
    }
    for (const [a,b] of periods) result.push({...turn,from:new Date(a).toISOString(),to:new Date(b).toISOString()});
  }
  return result.sort((a,b)=>Date.parse(a.from)-Date.parse(b.from));
}
