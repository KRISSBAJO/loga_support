import type { Tx } from "@logaxp/db";
import { DomainError } from "../lib/errors.ts";

// Service targets: when the team works, and how long it gives itself to
// answer and to resolve. The arithmetic is in the database (migration 0017);
// this is what an administrator sets and what a ticket shows.

interface Actor {
  workspaceId: string;
  membershipId: string;
}

export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Weekday = (typeof WEEKDAYS)[number];
/** Each day's opening hours as [start, end] pairs of "HH:MM". A day left out is a day off. */
export type BusinessHours = Partial<Record<Weekday, [string, string][]>>;

export interface SlaSettings {
  timezone: string;
  /** No hours on any day means the team is counted as working round the clock. */
  hours: BusinessHours;
  response_target_minutes: number;
  resolution_target_minutes: number | null;
  holidays: { day: string; name: string }[];
}

const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/** Rejects hours that end before they start, or overlap on the same day. */
export function checkHours(hours: BusinessHours): void {
  for (const day of WEEKDAYS) {
    const slots = [...(hours[day] ?? [])].sort((a, b) => a[0].localeCompare(b[0]));
    let previousEnd = -1;
    for (const [start, end] of slots) {
      if (minutesOf(end) <= minutesOf(start)) {
        throw new DomainError(422, "invalid_hours", "Closing time must be after opening time.", { day });
      }
      if (minutesOf(start) < previousEnd) {
        throw new DomainError(422, "invalid_hours", "Two sets of hours on the same day overlap.", { day });
      }
      previousEnd = minutesOf(end);
    }
  }
}

export async function slaSettings(tx: Tx) {
  const workspace = await tx.query<{
    timezone: string;
    hours: BusinessHours;
    response_target_minutes: number;
    resolution_target_minutes: number | null;
    example_response_due_at: Date;
    example_resolution_due_at: Date | null;
  }>(
    `SELECT timezone, business_hours AS hours, response_target_minutes, resolution_target_minutes,
            add_business_minutes(now(), response_target_minutes) AS example_response_due_at,
            add_business_minutes(now(), resolution_target_minutes) AS example_resolution_due_at
       FROM workspaces`,
  );
  const holidays = await tx.query<{ day: string; name: string }>("SELECT day::text AS day, name FROM holidays WHERE day >= current_date - 30 ORDER BY day");
  const row = workspace.rows[0]!;
  return {
    timezone: row.timezone,
    hours: row.hours,
    response_target_minutes: row.response_target_minutes,
    resolution_target_minutes: row.resolution_target_minutes,
    holidays: holidays.rows,
    // What these settings mean for a request arriving this minute.
    example: { response_due_at: row.example_response_due_at, resolution_due_at: row.example_resolution_due_at },
  };
}

/**
 * Saves the targets. They apply to requests from now on and to the next
 * response owed on open ones; a due time already set is not moved, so nobody's
 * deadline changes under them.
 */
export async function saveSlaSettings(tx: Tx, actor: Actor, input: SlaSettings): Promise<void> {
  const zone = await tx.query("SELECT 1 FROM pg_timezone_names WHERE name = $1", [input.timezone]);
  if (zone.rowCount === 0) throw new DomainError(422, "unknown_timezone", "That time zone is not recognised.");
  checkHours(input.hours);
  const hours = Object.fromEntries(WEEKDAYS.filter((day) => (input.hours[day] ?? []).length > 0).map((day) => [day, input.hours[day]]));

  await tx.query(
    "UPDATE workspaces SET timezone = $1, business_hours = $2, response_target_minutes = $3, resolution_target_minutes = $4",
    [input.timezone, JSON.stringify(hours), input.response_target_minutes, input.resolution_target_minutes],
  );
  await tx.query("DELETE FROM holidays WHERE day >= current_date - 30");
  for (const holiday of input.holidays) {
    await tx.query("INSERT INTO holidays (workspace_id, day, name) VALUES ($1, $2, $3) ON CONFLICT (workspace_id, day) DO UPDATE SET name = EXCLUDED.name", [
      actor.workspaceId,
      holiday.day,
      holiday.name,
    ]);
  }
  await tx.query(
    `INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data)
     VALUES ($1, 'staff', $2, 'sla.updated', 'workspace', $1, $3)`,
    [
      actor.workspaceId,
      actor.membershipId,
      JSON.stringify({ timezone: input.timezone, response_target_minutes: input.response_target_minutes, resolution_target_minutes: input.resolution_target_minutes }),
    ],
  );
}

/** What a ticket's details say about the rules its due times were worked out by. */
export async function slaSummary(tx: Tx) {
  const { rows } = await tx.query<{ timezone: string; working_hours: boolean; response_target_minutes: number; resolution_target_minutes: number | null }>(
    `SELECT timezone, keeps_business_hours(business_hours) AS working_hours, response_target_minutes, resolution_target_minutes FROM workspaces`,
  );
  return rows[0]!;
}
