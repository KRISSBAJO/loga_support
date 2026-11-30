import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { hashToken, randomToken, withWorkspace, type Pool, type Tx } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff } from "../lib/auth.ts";
import { DomainError } from "../lib/errors.ts";
import { listReminders } from "../services/views.ts";

// The desk's own time, in one place: replies and resolutions coming due,
// reminders, who is on call and who is away, closed days, planned work,
// incidents and alerts. Everything here is read as the person asking, on the
// desk they are working, by the same rules as the lists it comes from: what
// they cannot open is not shown.
//
//   GET    /v1/agent/calendar?from=&to=          what happens between two times
//   GET    /v1/agent/calendar/history?from=&to=  how each past day went
//   GET    /v1/staff/calendar-feed               whether I have a feed address
//   POST   /v1/staff/calendar-feed               a new address (the old one stops)
//   DELETE /v1/staff/calendar-feed               no address
//   GET    /v1/calendar/feed/:token              the feed itself, for a calendar app

const DAY = 86_400_000;
const range = z
  .object({ from: z.coerce.date(), to: z.coerce.date() })
  .refine((value) => value.to > value.from, "The end has to come after the start.")
  .refine((value) => value.to.getTime() - value.from.getTime() <= 62 * DAY, "Ask for at most 62 days at a time.");

interface Turn {
  schedule_id: string;
  schedule_name: string;
  membership_id: string;
  name: string;
  from: Date;
  to: Date;
  cover: boolean;
  /** The cover's own id, to remove it. */
  cover_id?: string;
  reason?: string | null;
}

/** Who is on call when, for every rota, between two times: turns from the rota's order, cut to the rota's hours where it has them, then cover laid over them. */
async function onCallTurns(tx: Tx, from: Date, to: Date, only?: string): Promise<Turn[]> {
  const schedules = await tx.query<{ id: string; name: string; starts_at: Date; shift_days: number; members: { id: string; name: string }[] }>(
    `SELECT s.id, s.name, s.starts_at, s.shift_days,
            COALESCE((SELECT json_agg(json_build_object('id', m.id, 'name', m.display_name) ORDER BY om.position)
                        FROM oncall_members om JOIN staff_memberships m ON m.id = om.membership_id AND m.deactivated_at IS NULL
                       WHERE om.schedule_id = s.id), '[]') AS members
       FROM oncall_schedules s ORDER BY lower(s.name)`,
  );
  const covers = await tx.query<{ id: string; schedule_id: string; membership_id: string; name: string; starts_at: Date; ends_at: Date; reason: string | null }>(
    `SELECT o.id, o.schedule_id, o.membership_id, m.display_name AS name, o.starts_at, o.ends_at, o.reason
       FROM oncall_overrides o JOIN staff_memberships m ON m.id = o.membership_id AND m.deactivated_at IS NULL
      WHERE o.ends_at > $1 AND o.starts_at < $2 ORDER BY o.starts_at`,
    [from, to],
  );
  // Follow the sun: each day's hours, for rotas that cover only part of the day, worked out on the rota's own clock.
  const windows = await tx.query<{ schedule_id: string; starts: Date; ends: Date }>(
    `SELECT s.id AS schedule_id, (d.day::date + s.hours_from) AT TIME ZONE s.hours_timezone AS starts,
            ((d.day::date + CASE WHEN s.hours_from > s.hours_to THEN 1 ELSE 0 END) + s.hours_to) AT TIME ZONE s.hours_timezone AS ends
       FROM oncall_schedules s
      CROSS JOIN LATERAL generate_series((($1::timestamptz AT TIME ZONE s.hours_timezone)::date - 1)::timestamp, (($2::timestamptz AT TIME ZONE s.hours_timezone)::date)::timestamp, interval '1 day') d(day)
      WHERE s.hours_from IS NOT NULL
      ORDER BY 2`,
    [from, to],
  );
  const hoursOf = new Map<string, { starts: number; ends: number }[]>();
  for (const row of windows.rows) {
    const list = hoursOf.get(row.schedule_id) ?? [];
    list.push({ starts: new Date(row.starts).getTime(), ends: new Date(row.ends).getTime() });
    hoursOf.set(row.schedule_id, list);
  }
  const turns: Turn[] = [];
  const push = (turn: Turn) => {
    const hours = turn.cover ? undefined : hoursOf.get(turn.schedule_id);
    if (!hours) return void turns.push(turn);
    for (const window of hours) {
      const start = Math.max(window.starts, turn.from.getTime());
      const end = Math.min(window.ends, turn.to.getTime());
      if (end > start && end > from.getTime() && start < to.getTime()) turns.push({ ...turn, from: new Date(start), to: new Date(end) });
    }
  };
  for (const schedule of schedules.rows) {
    const length = schedule.shift_days * DAY;
    const begin = new Date(schedule.starts_at).getTime();
    if (schedule.members.length > 0) {
      const first = Math.max(0, Math.floor((from.getTime() - begin) / length));
      for (let turn = first; begin + turn * length < to.getTime() && turns.length < 2000; turn++) {
        const person = schedule.members[turn % schedule.members.length]!;
        push({ schedule_id: schedule.id, schedule_name: schedule.name, membership_id: person.id, name: person.name, from: new Date(begin + turn * length), to: new Date(begin + (turn + 1) * length), cover: false });
      }
    }
    for (const cover of covers.rows.filter((row) => row.schedule_id === schedule.id)) {
      turns.push({ schedule_id: schedule.id, schedule_name: schedule.name, membership_id: cover.membership_id, name: cover.name, from: cover.starts_at, to: cover.ends_at, cover: true, cover_id: cover.id, reason: cover.reason });
    }
  }
  return only ? turns.filter((turn) => turn.membership_id === only) : turns;
}

export function registerCalendarApi(app: FastifyInstance, pool: Pool, config: Config): void {
  const read = { preHandler: [requireStaff(pool, config)] };
  const as = <T>(request: FastifyRequest, fn: Parameters<typeof withWorkspace<T>>[2]) => withWorkspace(pool, request.staff!.workspaceId, fn);
  const viewer = (request: FastifyRequest) => ({ workspaceId: request.staff!.workspaceId, membershipId: request.staff!.membershipId, role: request.staff!.role });

  app.get("/v1/agent/calendar", read, async (request) => {
    const { from, to } = range.parse(request.query);
    const me = request.staff!.membershipId;
    return as(request, async (tx) => {
      const workspace = await tx.query<{ timezone: string; business_hours: Record<string, [string, string][]> }>("SELECT timezone, business_hours FROM workspaces WHERE id = current_workspace_id()");
      const holidays = await tx.query<{ day: string; name: string }>(
        "SELECT day::text AS day, name FROM holidays WHERE day >= ($1::timestamptz AT TIME ZONE 'UTC')::date - 1 AND day <= ($2::timestamptz AT TIME ZONE 'UTC')::date + 1 ORDER BY day",
        [from, to],
      );
      // Open requests with a reply or a resolution due in the window. Late ones are marked; the clock is the request's own.
      const due = await tx.query(
        `SELECT t.id, t.reference, t.subject, t.desk, t.priority, t.waiting_on, t.assignee_id, a.display_name AS assignee_name,
                t.team_id, tm.name AS team_name, tm.color AS team_color, c.display_name AS customer_name,
                t.next_response_due_at, t.resolution_due_at, (t.resolution_remaining_minutes IS NOT NULL) AS resolution_paused
           FROM tickets t
           JOIN contacts c ON c.workspace_id = t.workspace_id AND c.id = t.contact_id
           LEFT JOIN staff_memberships a ON a.id = t.assignee_id
           LEFT JOIN teams tm ON tm.id = t.team_id
          WHERE t.status = 'open'
            AND ((t.next_response_due_at >= $1 AND t.next_response_due_at < $2) OR (t.resolution_due_at >= $1 AND t.resolution_due_at < $2))
          ORDER BY LEAST(COALESCE(t.next_response_due_at, 'infinity'), COALESCE(t.resolution_due_at, 'infinity'))
          LIMIT 600`,
        [from, to],
      );
      const items: Record<string, unknown>[] = [];
      const now = Date.now();
      for (const row of due.rows as Record<string, unknown>[]) {
        const ticket = {
          id: row.id, reference: row.reference, subject: row.subject, desk: row.desk, priority: row.priority, waiting_on: row.waiting_on,
          customer_name: row.customer_name,
          queue: row.team_id ? { id: row.team_id, name: row.team_name, color: row.team_color } : null,
          assignee: row.assignee_id ? { id: row.assignee_id, name: row.assignee_name } : null,
          mine: row.assignee_id === me,
        };
        const reply = row.next_response_due_at as Date | null;
        const resolution = row.resolution_due_at as Date | null;
        if (reply && reply >= from && reply < to && row.waiting_on === "team") items.push({ kind: "reply_due", id: `reply:${row.id}`, at: reply, late: reply.getTime() < now, ticket });
        if (resolution && resolution >= from && resolution < to && !row.resolution_paused) items.push({ kind: "resolution_due", id: `resolution:${row.id}`, at: resolution, late: resolution.getTime() < now, ticket });
      }
      // My own reminders with a time in the window.
      for (const reminder of (await listReminders(tx, viewer(request))) as Record<string, unknown>[]) {
        const at = reminder.due_at as Date | null;
        if (!at || at < from || at >= to) continue;
        const title = reminder.ticket_id ? `${reminder.reference ?? "A request"}` : reminder.alert_id ? (reminder.alert_title ?? "An alert") : reminder.incident_id ? (reminder.incident_title ?? "An incident") : `A thread in #${reminder.channel_name ?? "a channel"}`;
        items.push({
          kind: "reminder", id: `reminder:${reminder.id}`, reminder_id: reminder.id, at, note: reminder.note, accessible: reminder.accessible, title: reminder.accessible ? title : "Something you can no longer open",
          target: reminder.ticket_id ? { type: "ticket", id: reminder.ticket_id, desk: reminder.ticket_desk } : reminder.alert_id ? { type: "alert", id: reminder.alert_id } : reminder.incident_id ? { type: "incident", id: reminder.incident_id } : { type: "thread", channel_id: reminder.channel_id, thread_id: reminder.thread_id },
        });
      }
      const planned = await tx.query(
        `SELECT w.id, w.starts_at, w.ends_at, w.reason, w.service, i.id AS app_id, i.name AS app_name
           FROM maintenance_windows w JOIN integrations i ON i.id = w.integration_id
          WHERE w.ends_at > $1 AND w.starts_at < $2 ORDER BY w.starts_at LIMIT 200`,
        [from, to],
      );
      for (const row of planned.rows as Record<string, unknown>[]) {
        items.push({ kind: "planned_work", id: `planned:${row.id}`, from: row.starts_at, to: row.ends_at, title: `${row.app_name}: planned work`, reason: row.reason, service: row.service, app: { id: row.app_id, name: row.app_name } });
      }
      const incidents = await tx.query(
        `SELECT i.id, i.title, i.status, i.desk, i.created_at, i.resolved_at, l.display_name AS lead_name
           FROM incidents i LEFT JOIN staff_memberships l ON l.id = i.lead_id
          WHERE i.created_at < $2 AND (i.resolved_at IS NULL OR i.resolved_at > $1) ORDER BY i.created_at LIMIT 200`,
        [from, to],
      );
      for (const row of incidents.rows as Record<string, unknown>[]) {
        items.push({ kind: "incident", id: `incident:${row.id}`, incident_id: row.id, from: row.created_at, to: row.resolved_at, title: row.title, status: row.status, desk: row.desk, lead_name: row.lead_name });
      }
      const alerts = await tx.query(
        `SELECT a.id, a.title, a.severity, a.status, a.fired_at, a.acknowledged_at IS NOT NULL AS acknowledged, i.name AS app_name
           FROM alerts a JOIN integrations i ON i.id = a.integration_id
          WHERE a.fired_at >= $1 AND a.fired_at < $2 AND NOT a.suppressed ORDER BY a.fired_at LIMIT 300`,
        [from, to],
      );
      for (const row of alerts.rows as Record<string, unknown>[]) {
        items.push({ kind: "alert", id: `alert:${row.id}`, alert_id: row.id, at: row.fired_at, title: row.title, severity: row.severity, status: row.status, acknowledged: row.acknowledged, app_name: row.app_name });
      }
      // Away: until the day they gave, from today or the start of the window, whichever is later.
      const away = await tx.query<{ id: string; name: string; until: string }>(
        `SELECT m.id, m.display_name AS name, m.away_until::text AS until FROM staff_memberships m
          WHERE m.deactivated_at IS NULL AND NOT m.demo_visitor AND NOT m.support_visitor AND m.away_until >= current_date AND m.away_until >= ($1::timestamptz)::date
          ORDER BY lower(m.display_name)`,
        [from],
      );
      for (const person of away.rows) items.push({ kind: "away", id: `away:${person.id}`, person: { id: person.id, name: person.name }, until: person.until });

      const people = await tx.query<{ id: string; name: string }>(
        "SELECT m.id, m.display_name AS name FROM staff_memberships m WHERE m.deactivated_at IS NULL AND NOT m.demo_visitor AND NOT m.support_visitor ORDER BY lower(m.display_name)",
      );
      const queues = await tx.query<{ id: string; name: string; color: string }>("SELECT id, name, color FROM teams ORDER BY is_fallback, lower(name)");
      const turns = await onCallTurns(tx, from, to);
      return {
        from,
        to,
        timezone: workspace.rows[0]!.timezone,
        working_hours: workspace.rows[0]!.business_hours,
        holidays: holidays.rows,
        items,
        on_call: turns,
        people: people.rows,
        queues: queues.rows,
        // The clock to show it on: the person's own, if they set one. Working hours and holidays stay on the desk's clock (`timezone`).
        me: { id: me, name: request.staff!.displayName, timezone: (await tx.query<{ tz: string | null }>("SELECT timezone AS tz FROM staff_memberships WHERE id = $1", [me])).rows[0]?.tz ?? null },
      };
    });
  });

  /** How each past day went: requests in, resolved, and reply targets missed, by the workspace's clock. */
  app.get("/v1/agent/calendar/history", read, async (request) => {
    const { from, to } = range.parse(request.query);
    return as(request, async (tx) => {
      const days = await tx.query(
        `WITH tz AS (SELECT timezone FROM workspaces WHERE id = current_workspace_id()),
              span AS (SELECT generate_series((($1::timestamptz) AT TIME ZONE (SELECT timezone FROM tz))::date,
                                              ((($2::timestamptz) - interval '1 second') AT TIME ZONE (SELECT timezone FROM tz))::date, interval '1 day')::date AS day)
         SELECT s.day::text AS day,
                (SELECT count(*)::int FROM tickets t WHERE (t.created_at AT TIME ZONE (SELECT timezone FROM tz))::date = s.day) AS received,
                (SELECT count(*)::int FROM tickets t WHERE t.resolved_at IS NOT NULL AND (t.resolved_at AT TIME ZONE (SELECT timezone FROM tz))::date = s.day) AS resolved,
                (SELECT count(*)::int FROM tickets t WHERE t.response_breached_at IS NOT NULL AND (t.response_breached_at AT TIME ZONE (SELECT timezone FROM tz))::date = s.day) AS missed
           FROM span s ORDER BY s.day`,
        [from, to],
      );
      return { days: days.rows };
    });
  });

  // ---- A private feed for calendar apps ----
  const feedUrl = (token: string) => `${config.publicApiUrl}/v1/calendar/feed/${token}.ics`;

  app.get("/v1/staff/calendar-feed", read, async (request) => {
    const found = await as(request, (tx) => tx.query<{ on: boolean; created_at: Date | null }>("SELECT calendar_feed_hash IS NOT NULL AS on, calendar_feed_created_at AS created_at FROM staff_memberships WHERE id = $1", [request.staff!.membershipId]));
    return { enabled: found.rows[0]!.on, created_at: found.rows[0]!.created_at };
  });

  /** A new address. It is shown this once; only its hash is kept. Any earlier address stops working. */
  app.post("/v1/staff/calendar-feed", read, async (request, reply) => {
    if (request.staff!.demoVisitor || request.staff!.supportVisitor) throw new DomainError(403, "forbidden", "A calendar feed is for members of the team.");
    const token = `cal_${randomToken(32)}`;
    await as(request, (tx) => tx.query("UPDATE staff_memberships SET calendar_feed_hash = $2, calendar_feed_created_at = now() WHERE id = $1", [request.staff!.membershipId, hashToken(token)]));
    return reply.code(201).header("cache-control", "no-store").send({ url: feedUrl(token) });
  });

  app.delete("/v1/staff/calendar-feed", read, async (request, reply) => {
    await as(request, (tx) => tx.query("UPDATE staff_memberships SET calendar_feed_hash = NULL, calendar_feed_created_at = NULL WHERE id = $1", [request.staff!.membershipId]));
    return reply.code(204).send();
  });

  app.get("/v1/calendar/feed/:token", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (request, reply) => {
    const { token } = z.object({ token: z.string().max(200) }).parse(request.params);
    const raw = token.replace(/\.ics$/, "");
    const found = await pool.query<{ workspace_id: string; membership_id: string }>("SELECT workspace_id, membership_id FROM resolve_calendar_feed($1)", [hashToken(raw)]);
    const owner = found.rows[0];
    if (!owner) return reply.code(404).type("text/plain").send("This calendar address is not in use.");
    const from = new Date(Date.now() - 7 * DAY);
    const to = new Date(Date.now() + 56 * DAY);
    const events = await withWorkspace(pool, owner.workspace_id, async (tx) => {
      const name = (await tx.query<{ name: string }>("SELECT name FROM workspaces WHERE id = current_workspace_id()")).rows[0]!.name;
      const turns = await onCallTurns(tx, from, to, owner.membership_id);
      // Reminders are named by what they are about: a reference or a title, never a customer's words.
      const reminders = await tx.query<{ id: string; due_at: Date; note: string | null; reference: string | null; alert_title: string | null; incident_title: string | null; channel_name: string | null; ticket_id: string | null }>(
        `SELECT r.id::text AS id, r.due_at, r.note, t.reference, a.title AS alert_title, i.title AS incident_title, c.name AS channel_name, r.ticket_id
           FROM reminders r LEFT JOIN tickets t ON t.id = r.ticket_id LEFT JOIN alerts a ON a.id = r.alert_id LEFT JOIN incidents i ON i.id = r.incident_id
           LEFT JOIN channel_posts p ON p.id = r.post_id LEFT JOIN channels c ON c.id = p.channel_id
          WHERE r.membership_id = $1 AND r.done_at IS NULL AND r.due_at >= $2 AND r.due_at < $3 ORDER BY r.due_at`,
        [owner.membership_id, from, to],
      );
      return { name, turns, reminders: reminders.rows };
    });
    const stamp = (date: Date) => date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
    const escape = (text: string) => text.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
    const now = stamp(new Date());
    const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//LogaRelay//Desk calendar//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", `X-WR-CALNAME:${escape(`${events.name} desk`)}`, "X-PUBLISHED-TTL:PT1H"];
    for (const turn of events.turns) {
      lines.push("BEGIN:VEVENT", `UID:oncall-${turn.schedule_id}-${turn.from.getTime()}-${turn.cover ? "cover" : "turn"}@logarelay`, `DTSTAMP:${now}`, `DTSTART:${stamp(turn.from)}`, `DTEND:${stamp(turn.to)}`,
        `SUMMARY:${escape(`${turn.cover ? "Covering" : "On call"}: ${turn.schedule_name}`)}`, "TRANSP:TRANSPARENT", "END:VEVENT");
    }
    for (const reminder of events.reminders) {
      const about = reminder.reference ?? reminder.alert_title ?? reminder.incident_title ?? (reminder.channel_name ? `a thread in #${reminder.channel_name}` : "something you kept");
      lines.push("BEGIN:VEVENT", `UID:reminder-${reminder.id}@logarelay`, `DTSTAMP:${now}`, `DTSTART:${stamp(reminder.due_at)}`, `DTEND:${stamp(new Date(reminder.due_at.getTime() + 15 * 60_000))}`,
        `SUMMARY:${escape(`Reminder: ${about}`)}`, ...(reminder.note ? [`DESCRIPTION:${escape(reminder.note)}`] : []), `URL:${config.webOrigin}/${reminder.ticket_id ? `?ticket=${reminder.ticket_id}` : "?screen=views"}`, "END:VEVENT");
    }
    lines.push("END:VCALENDAR");
    return reply.type("text/calendar; charset=utf-8").header("cache-control", "private, max-age=900").send(lines.join("\r\n") + "\r\n");
  });
}
