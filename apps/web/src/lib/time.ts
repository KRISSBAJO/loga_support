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
