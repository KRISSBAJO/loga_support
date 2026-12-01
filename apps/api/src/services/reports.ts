import type { Tx } from "@logaxp/db";
import { DomainError } from "../lib/errors.ts";
import { satisfactionReport } from "./ratings.ts";
import { agentReport } from "./aiAgent.ts";

// Reports. Counts come from ticket_events, the append-only history, and times
// are counted in the workspace's working hours, by the same functions that set
// the due times. Each count can be opened to the requests behind it.
//
// Everything here runs inside the caller's desk and visibility: a report
// never counts a request its reader could not open.

export interface RangeInput {
  from?: string | undefined;
  to?: string | undefined;
  days?: number | undefined;
}

interface Range {
  from: string;
  to: string;
  timezone: string;
  starts: Date;
  ends: Date;
  previous_starts: Date;
  working_hours: boolean;
  resolution_target_minutes: number | null;
}

const MAX_DAYS = 366;

/** Whole days in the workspace's own time zone. Without dates, the last 30 days up to today. */
async function resolveRange(tx: Tx, input: RangeInput): Promise<Range> {
  const { rows } = await tx.query<Range & { span: number }>(
    `WITH picked AS (
       SELECT w.timezone, w.business_hours, w.resolution_target_minutes,
              COALESCE($2::date, (now() AT TIME ZONE w.timezone)::date) AS last
         FROM workspaces w
     ), bounds AS (
       SELECT *, COALESCE($1::date, last - ($3::int - 1)) AS first FROM picked
     )
     SELECT first::text AS "from", last::text AS "to", timezone, (last - first + 1) AS span,
            first::timestamp AT TIME ZONE timezone AS starts,
            (last + 1)::timestamp AT TIME ZONE timezone AS ends,
            (first - (last - first + 1))::timestamp AT TIME ZONE timezone AS previous_starts,
            keeps_business_hours(business_hours) AS working_hours, resolution_target_minutes
       FROM bounds`,
    [input.from ?? null, input.to ?? null, input.days ?? 30],
  );
  const range = rows[0]!;
  if (range.span < 1) throw new DomainError(422, "invalid_range", "The end date must not be before the start date.");
  if (range.span > MAX_DAYS) throw new DomainError(422, "invalid_range", "A report covers at most a year.");
  return range;
}

interface Totals {
  received: number;
  resolved: number;
  reopened: number;
  response_missed: number;
  resolution_missed: number;
  first_replies: number;
  first_replies_on_time: number;
  first_reply_median_minutes: number | null;
  first_reply_p90_minutes: number | null;
  resolution_median_minutes: number | null;
}

async function totals(tx: Tx, starts: Date, ends: Date): Promise<Totals> {
  const events = await tx.query<Pick<Totals, "received" | "resolved" | "reopened" | "response_missed" | "resolution_missed">>(
    `SELECT count(*) FILTER (WHERE type = 'ticket.created')::int AS received,
            count(*) FILTER (WHERE type = 'ticket.resolved')::int AS resolved,
            count(*) FILTER (WHERE type = 'ticket.reopened')::int AS reopened,
            count(*) FILTER (WHERE type = 'sla.response_breached')::int AS response_missed,
            count(*) FILTER (WHERE type = 'sla.resolution_breached')::int AS resolution_missed
       FROM ticket_events
      WHERE created_at >= $1 AND created_at < $2`,
    [starts, ends],
  );
  // First replies given in the period. One is late when the history holds a
  // missed first-reply target for that request.
  const replies = await tx.query<Pick<Totals, "first_replies" | "first_replies_on_time" | "first_reply_median_minutes" | "first_reply_p90_minutes">>(
    `SELECT count(*)::int AS first_replies,
            count(*) FILTER (WHERE NOT late)::int AS first_replies_on_time,
            round(percentile_cont(0.5) WITHIN GROUP (ORDER BY minutes))::int AS first_reply_median_minutes,
            round(percentile_cont(0.9) WITHIN GROUP (ORDER BY minutes))::int AS first_reply_p90_minutes
       FROM (
         SELECT business_minutes_between(t.created_at, t.first_response_at) AS minutes,
                EXISTS (SELECT 1 FROM ticket_events e
                         WHERE e.ticket_id = t.id AND e.type = 'sla.response_breached'
                           AND (e.data ->> 'first_response')::boolean) AS late
           FROM tickets t
          WHERE t.first_response_at >= $1 AND t.first_response_at < $2
       ) answered`,
    [starts, ends],
  );
  const resolutions = await tx.query<Pick<Totals, "resolution_median_minutes">>(
    `SELECT round(percentile_cont(0.5) WITHIN GROUP (ORDER BY business_minutes_between(created_at, resolved_at)))::int AS resolution_median_minutes
       FROM tickets
      WHERE status <> 'open' AND resolved_at >= $1 AND resolved_at < $2`,
    [starts, ends],
  );
  return { ...events.rows[0]!, ...replies.rows[0]!, ...resolutions.rows[0]! };
}

interface Slice {
  id: string | null;
  name: string | null;
  requests: number;
}

/** Requests received in the period, split one way. */
async function split(tx: Tx, range: Range, select: string, join: string): Promise<Slice[]> {
  const { rows } = await tx.query<Slice>(
    `SELECT ${select}, count(*)::int AS requests
       FROM tickets t ${join}
      WHERE t.created_at >= $1 AND t.created_at < $2
      GROUP BY 1, 2
      ORDER BY requests DESC, 2 NULLS LAST
      LIMIT 12`,
    [range.starts, range.ends],
  );
  return rows;
}

export async function report(tx: Tx, desk: "customer" | "employee", input: RangeInput) {
  const range = await resolveRange(tx, input);

  const [current, previous] = [await totals(tx, range.starts, range.ends), await totals(tx, range.previous_starts, range.starts)];

  const days = await tx.query<{ day: string; received: number; resolved: number }>(
    `SELECT d.day::date::text AS day, COALESCE(e.received, 0)::int AS received, COALESCE(e.resolved, 0)::int AS resolved
       FROM generate_series($3::date, $4::date, interval '1 day') AS d(day)
       LEFT JOIN (
         SELECT (created_at AT TIME ZONE $5)::date AS day,
                count(*) FILTER (WHERE type = 'ticket.created') AS received,
                count(*) FILTER (WHERE type = 'ticket.resolved') AS resolved
           FROM ticket_events
          WHERE created_at >= $1 AND created_at < $2 AND type IN ('ticket.created', 'ticket.resolved')
          GROUP BY 1
       ) e ON e.day = d.day::date
      ORDER BY d.day`,
    [range.starts, range.ends, range.from, range.to, range.timezone],
  );

  const open = await tx.query<{ open: number; unassigned: number; overdue: number; waiting_on_customer: number }>(
    `SELECT count(*)::int AS open,
            count(*) FILTER (WHERE assignee_id IS NULL)::int AS unassigned,
            count(*) FILTER (WHERE waiting_on = 'team' AND next_response_due_at < now())::int AS overdue,
            count(*) FILTER (WHERE waiting_on = 'customer')::int AS waiting_on_customer
       FROM tickets WHERE status = 'open'`,
  );

  // Where the requests came from: the connected application, or for the
  // employee desk the service that was asked for.
  const bySource =
    desk === "employee"
      ? await split(tx, range, "s.id, s.name", "LEFT JOIN services s ON s.id = t.service_id")
      : await split(tx, range, "a.id, a.name", "JOIN applications a ON a.id = t.application_id");
  const byOrganization =
    desk === "employee" ? [] : (await split(tx, range, "o.id, o.name", "LEFT JOIN customer_organizations o ON o.id = t.organization_id")).filter((slice) => slice.id !== null);
  const byTopic = await split(tx, range, "NULL::uuid AS id, t.category AS name", "");
  const byQueue = await split(tx, range, "q.id, q.name", "LEFT JOIN teams q ON q.id = t.team_id");

  const reasons = await tx.query<{ name: string | null; requests: number }>(
    `SELECT resolution_reason AS name, count(*)::int AS requests
       FROM tickets
      WHERE status <> 'open' AND resolved_at >= $1 AND resolved_at < $2
      GROUP BY 1 ORDER BY requests DESC, 1 NULLS LAST LIMIT 12`,
    [range.starts, range.ends],
  );

  const people = await tx.query<{ id: string; name: string; replies: number; resolved: number }>(
    `SELECT m.id, m.display_name AS name,
            count(*) FILTER (WHERE e.type = 'message.created' AND e.data ->> 'visibility' = 'public')::int AS replies,
            count(*) FILTER (WHERE e.type = 'ticket.resolved')::int AS resolved
       FROM ticket_events e
       JOIN staff_memberships m ON m.id = e.actor_id
      WHERE e.actor_type = 'staff' AND e.type IN ('message.created', 'ticket.resolved')
        AND e.created_at >= $1 AND e.created_at < $2
      GROUP BY m.id, m.display_name
     HAVING count(*) FILTER (WHERE e.type = 'ticket.resolved' OR e.data ->> 'visibility' = 'public') > 0
      ORDER BY replies DESC, resolved DESC, name
      LIMIT 25`,
    [range.starts, range.ends],
  );

  // Support volume against product volume, where the application has said how busy it was.
  const perThousand =
    desk === "employee"
      ? []
      : (
          await tx.query<{ application: string; environment: string; transactions: number; days_reported: number; requests: number }>(
            `SELECT a.name AS application, n.name AS environment,
                    sum(c.count)::float8 AS transactions, count(*)::int AS days_reported,
                    (SELECT count(*)::int FROM tickets t
                      WHERE t.environment_id = n.id
                        AND (t.created_at AT TIME ZONE $3)::date IN (
                          SELECT day FROM app_transaction_counts k WHERE k.environment_id = n.id AND k.day BETWEEN $1::date AND $2::date)) AS requests
               FROM app_transaction_counts c
               JOIN environments n ON n.id = c.environment_id
               JOIN applications a ON a.id = c.application_id
              WHERE c.day BETWEEN $1::date AND $2::date
              GROUP BY a.name, n.name, n.id
             HAVING sum(c.count) > 0
              ORDER BY a.name, n.name`,
            [range.from, range.to, range.timezone],
          )
        ).rows.map((row) => ({ ...row, per_thousand: Math.round((row.requests / row.transactions) * 1000 * 100) / 100 }));

  return {
    range: { from: range.from, to: range.to, timezone: range.timezone },
    // Times are counted in working hours when the workspace keeps them.
    working_hours: range.working_hours,
    has_resolution_target: range.resolution_target_minutes !== null,
    totals: current,
    previous,
    days: days.rows,
    open_now: open.rows[0]!,
    by_source: bySource,
    by_topic: byTopic,
    // Requests from customers who belong to a company. Others are left out.
    by_organization: byOrganization,
    by_queue: byQueue,
    resolution_reasons: reasons.rows,
    people: people.rows,
    per_thousand: perThousand,
    // Customer ratings given in the period ("How did we do?").
    satisfaction: await satisfactionReport(tx, range),
    // What the AI agent did with customers in the period.
    ai_agent: await agentReport(tx, range),
  };
}

/** The counts that can be opened, and the kind of history entry each one counts. */
export const METRIC_EVENTS = {
  received: "ticket.created",
  resolved: "ticket.resolved",
  reopened: "ticket.reopened",
  response_missed: "sla.response_breached",
  resolution_missed: "sla.resolution_breached",
} as const;
export type Metric = keyof typeof METRIC_EVENTS;

/** The requests behind one of the report's counts: one row per history entry, newest first. */
export async function reportRequests(tx: Tx, input: RangeInput, metric: Metric, before?: string) {
  const range = await resolveRange(tx, input);
  const { rows } = await tx.query<{ event_id: string; at: Date; id: string; reference: string; subject: string; status: string }>(
    `SELECT e.id::text AS event_id, e.created_at AS at, t.id, t.reference, t.subject, t.status
       FROM ticket_events e
       JOIN tickets t ON t.id = e.ticket_id
      WHERE e.type = $3 AND e.created_at >= $1 AND e.created_at < $2
        AND ($4::bigint IS NULL OR e.id < $4)
      ORDER BY e.id DESC
      LIMIT 501`,
    [range.starts, range.ends, METRIC_EVENTS[metric], before ?? null],
  );
  const requests = rows.slice(0, 500);
  return { range: { from: range.from, to: range.to, timezone: range.timezone }, metric, requests,
    next_cursor: rows.length > 500 ? requests[499]!.event_id : null };
}

/** A connected application says how many transactions it handled on a day. Sending the day again replaces it. */
export async function recordTransactions(
  tx: Tx,
  client: { workspaceId: string; applicationId: string; environmentId: string },
  day: string,
  count: number,
): Promise<void> {
  await tx.query(
    `INSERT INTO app_transaction_counts (workspace_id, application_id, environment_id, day, count)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (workspace_id, environment_id, day) DO UPDATE SET count = EXCLUDED.count, updated_at = now()`,
    [client.workspaceId, client.applicationId, client.environmentId, day, count],
  );
}
