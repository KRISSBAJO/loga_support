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
  /** Warn this long before a response is due. Null for no warnings. Left out, it is not changed. */
  warning_minutes?: number | null | undefined;
  /** Targets for one queue or one priority. Left out, they are not changed. */
  rules?: SlaRule[] | undefined;
}

/** A target of its own for a queue, or for a priority. Exactly one of the two is set. */
export interface SlaRule {
  team_id: string | null;
  priority: "low" | "normal" | "high" | "urgent" | null;
  response_target_minutes: number;
  resolution_target_minutes: number | null;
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
    warning_minutes: number | null;
    example_response_due_at: Date;
    example_resolution_due_at: Date | null;
  }>(
    `SELECT timezone, business_hours AS hours, response_target_minutes, resolution_target_minutes, sla_warning_minutes AS warning_minutes,
            add_business_minutes(now(), response_target_minutes) AS example_response_due_at,
            add_business_minutes(now(), resolution_target_minutes) AS example_resolution_due_at
       FROM workspaces`,
  );
  const holidays = await tx.query<{ day: string; name: string }>("SELECT day::text AS day, name FROM holidays WHERE day >= current_date - 30 ORDER BY day");
  // Rules for priorities, and for the queues of the desk being worked in.
  const rules = await tx.query<SlaRule & { team_name: string | null }>(
    `SELECT s.team_id, tm.name AS team_name, s.priority, s.response_target_minutes, s.resolution_target_minutes
       FROM sla_targets s LEFT JOIN teams tm ON tm.id = s.team_id
      WHERE s.priority IS NOT NULL OR tm.id IS NOT NULL
      ORDER BY (s.priority IS NULL), array_position(ARRAY['urgent', 'high', 'normal', 'low'], s.priority), tm.name`,
  );
  const row = workspace.rows[0]!;
  return {
    warning_minutes: row.warning_minutes,
    rules: rules.rows,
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
  if (input.warning_minutes !== undefined) await tx.query("UPDATE workspaces SET sla_warning_minutes = $1", [input.warning_minutes]);
  if (input.rules) {
    const seen = new Set<string>();
    for (const rule of input.rules) {
      if ((rule.team_id === null) === (rule.priority === null)) {
        throw new DomainError(422, "invalid_rule", "A target is for one queue or for one priority.");
      }
      const key = rule.team_id ?? rule.priority!;
      if (seen.has(key)) throw new DomainError(422, "invalid_rule", "There can be one target for each queue and each priority.");
      seen.add(key);
      if (rule.team_id && (await tx.query("SELECT 1 FROM teams WHERE id = $1", [rule.team_id])).rowCount === 0) {
        throw new DomainError(422, "invalid_rule", "That queue does not exist.");
      }
    }
    // Only what this desk can see is replaced: another desk's queues keep their targets.
    await tx.query("DELETE FROM sla_targets WHERE priority IS NOT NULL OR team_id IN (SELECT id FROM teams)");
    for (const rule of input.rules) {
      await tx.query(
        "INSERT INTO sla_targets (workspace_id, team_id, priority, response_target_minutes, resolution_target_minutes) VALUES ($1, $2, $3, $4, $5)",
        [actor.workspaceId, rule.team_id, rule.priority, rule.response_target_minutes, rule.resolution_target_minutes],
      );
    }
  }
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
      JSON.stringify({
        timezone: input.timezone,
        response_target_minutes: input.response_target_minutes,
        resolution_target_minutes: input.resolution_target_minutes,
        ...(input.warning_minutes !== undefined ? { warning_minutes: input.warning_minutes ?? "off" } : {}),
        ...(input.rules ? { rules: input.rules.length } : {}),
      }),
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
