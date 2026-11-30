// Time in the workspace's own zone. The calendar shows the desk's time, not
// the browser's, so a team spread over several places sees one clock.
//
// A day is named by its key, "2026-12-01", and a moment inside it by minutes
// from midnight there. Converting between the two goes through Intl, which
// knows every zone's rules, including the days the clocks change.

import type { CalendarRange, Weekday } from "../../lib/api.ts";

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

export const sayHour = (hour: number) => `${pad(hour)}:00`;
export const sayMinutes = (minutes: number) => `${pad(Math.floor(minutes / 60) % 24)}:${pad(minutes % 60)}`;
export const parseClock = (text: string) => {
  const [h, m] = text.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

/** "1 – 7 December", "30 November – 6 December", "28 December 2026 – 3 January 2027". */
export function sayRange(first: string, last: string): string {
  const day = (key: string) => Number(key.slice(8));
  const month = (key: string) => sayDay(key, { month: "long" });
  if (first === last) return sayDay(first, { weekday: "long", day: "numeric", month: "long" });
  const sameYear = first.slice(0, 4) === last.slice(0, 4);
  const year = sameYear && first.slice(0, 4) === String(new Date().getFullYear()) ? "" : ` ${last.slice(0, 4)}`;
  if (first.slice(0, 7) === last.slice(0, 7)) return `${day(first)} – ${day(last)} ${month(last)}${year}`;
  if (sameYear) return `${day(first)} ${month(first)} – ${day(last)} ${month(last)}${year}`;
  return `${day(first)} ${month(first)} ${first.slice(0, 4)} – ${day(last)} ${month(last)} ${last.slice(0, 4)}`;
}

/**
 * When the desk is open on a day, as minute spans of that day on the clock it is shown on.
 * A holiday is closed; no hours set at all means round the clock. The desk keeps its hours on
 * its own clock (`range.timezone`): shown on someone else's, the hours are moved across.
 */
export function openSpans(key: string, range: Pick<CalendarRange, "working_hours" | "holidays" | "timezone"> | null, shownIn?: string): [number, number][] {
  if (!range) return [[0, 1440]];
  if (shownIn && range.timezone && shownIn !== range.timezone) {
    // Each quarter hour of this day, wherever it is shown, asked of the desk's own clock.
    const spans: [number, number][] = [];
    for (let minute = 0; minute < 1440; minute += 15) {
      const at = atMinute(key, minute, shownIn);
      const deskDay = dayOf(at, range.timezone);
      const deskOpen = openSpans(deskDay, range).some(([from, to]) => minuteOf(at, range.timezone) >= from && minuteOf(at, range.timezone) < to);
      if (!deskOpen) continue;
      const last = spans[spans.length - 1];
      if (last && last[1] === minute) last[1] = minute + 15;
      else spans.push([minute, minute + 15]);
    }
    return spans;
  }
  if (range.holidays.some((holiday) => holiday.day === key)) return [];
  const hours = range.working_hours ?? {};
  if (Object.keys(hours).length === 0) return [[0, 1440]];
  return (hours[weekdayCode(key)] ?? []).map(([from, to]) => [parseClock(from), to === "00:00" ? 1440 : parseClock(to)] as [number, number]).filter(([from, to]) => to > from);
}

/** The closed parts of a day: what is not open. */
export function closedSpans(open: [number, number][]): [number, number][] {
  const sorted = [...open].sort((a, b) => a[0] - b[0]);
  const closed: [number, number][] = [];
  let cursor = 0;
  for (const [from, to] of sorted) {
    if (from > cursor) closed.push([cursor, from]);
    cursor = Math.max(cursor, to);
  }
  if (cursor < 1440) closed.push([cursor, 1440]);
  return closed;
}

export const isOpenAt = (open: [number, number][], minute: number) => open.some(([from, to]) => minute >= from && minute < to);

/** The subtle diagonal stripe for closed hours and days. */
export const CLOSED_STRIPE = "repeating-linear-gradient(135deg, rgb(11 13 18 / 0.035) 0 6px, transparent 6px 12px)";
