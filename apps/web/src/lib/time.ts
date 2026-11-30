const UNITS: [limit: number, seconds: number, label: string][] = [
  [60, 1, "s"],
  [3600, 60, "m"],
  [86400, 3600, "h"],
  [Number.POSITIVE_INFINITY, 86400, "d"],
];

function compact(seconds: number): string {
  const absolute = Math.abs(seconds);
  for (const [limit, size, label] of UNITS) {
    if (absolute < limit) return `${Math.max(1, Math.floor(absolute / size))}${label}`;
  }
  return "";
}

/** "5m ago", "3h ago". */
export function timeAgo(iso: string, now = Date.now()): string {
  return `${compact((now - Date.parse(iso)) / 1000)} ago`;
}

/** How a response deadline reads in the inbox, and whether it has passed. */
export function dueLabel(iso: string | null, now = Date.now()): { text: string; overdue: boolean } | null {
  if (!iso) return null;
  const seconds = (Date.parse(iso) - now) / 1000;
  return seconds < 0
    ? { text: `Overdue ${compact(seconds)}`, overdue: true }
    : { text: `Due in ${compact(seconds)}`, overdue: false };
}

export function clockTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** "7:39 PM": the time alone, for a message on a day that is already named above it. */
export function hourTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

const dayKey = (date: Date) => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
/** Whether two moments fall on the same day, here. */
export const sameDay = (a: string, b: string) => dayKey(new Date(a)) === dayKey(new Date(b));

/** "Today", "Yesterday", "Monday, November 16": the heading above a day's messages. */
export function dayLabel(iso: string, now = new Date()): string {
  const date = new Date(iso);
  if (dayKey(date) === dayKey(now)) return "Today";
  if (dayKey(date) === dayKey(new Date(now.getTime() - 86_400_000))) return "Yesterday";
  return date.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
}

/** "45 sec", "15 min", "2 h 5 min", "3 days": how long something lasted. */
export function lasted(fromIso: string, toIso: string): string {
  const seconds = Math.max(0, Math.round((Date.parse(toIso) - Date.parse(fromIso)) / 1000));
  if (seconds < 60) return `${seconds} sec`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
  return `${Math.round(hours / 24)} days`;
}
