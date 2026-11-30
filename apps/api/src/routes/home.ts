import type { FastifyInstance } from "fastify";
import { withWorkspace, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff } from "../lib/auth.ts";
import { listActivity, unreadActivity } from "../services/activity.ts";
import { listChannels } from "../services/channels.ts";

// One call for a home screen: what is waiting for this person, what is on
// fire, who is on call, what they were told and why their phone is quiet.
//
// It is a convenience over calls that already exist. Everything in it is read
// as the person asking, on the desk they are working, by the same rules as the
// lists it summarises: what they cannot open is not counted and not shown.

const TICKET = `t.id, t.reference, t.subject, t.desk, t.priority, t.assignee_id, t.next_response_due_at, t.updated_at,
  c.display_name AS customer_name, tm.name AS team_name, tm.color AS team_color,
  CASE WHEN t.next_response_due_at IS NULL THEN NULL
       WHEN t.next_response_due_at <= now() THEN 'overdue'
       WHEN t.next_response_due_at <= now() + interval '60 minutes' THEN 'soon'
       ELSE 'later' END AS due
  FROM tickets t
  JOIN contacts c ON c.workspace_id = t.workspace_id AND c.id = t.contact_id
  LEFT JOIN teams tm ON tm.workspace_id = t.workspace_id AND tm.id = t.team_id`;
const BY_DUE = "t.next_response_due_at ASC NULLS LAST, t.updated_at DESC, t.id DESC";

export function registerHomeApi(app: FastifyInstance, pool: Pool, config: Config): void {
  app.get("/v1/agent/home", { preHandler: [requireStaff(pool, config)] }, async (request) => {
    const staff = request.staff!;
    const viewer = { workspaceId: staff.workspaceId, membershipId: staff.membershipId, role: staff.role };
    const summary = await withWorkspace(pool, staff.workspaceId, async (tx) => {
      const me = await tx.query<{
        display_name: string; workspace_name: string; timezone: string; dnd_until: Date | null; dnd_now: boolean; quiet_now: boolean; quiet_to: string | null;
      }>(
        `SELECT m.display_name, w.name AS workspace_name, w.timezone, m.dnd_until,
                (m.dnd_until IS NOT NULL AND m.dnd_until > now()) AS dnd_now, to_char(m.quiet_to, 'HH24:MI') AS quiet_to,
                (m.quiet_from IS NOT NULL AND CASE WHEN m.quiet_from <= m.quiet_to
                   THEN (now() AT TIME ZONE COALESCE(m.timezone, w.timezone))::time >= m.quiet_from AND (now() AT TIME ZONE COALESCE(m.timezone, w.timezone))::time < m.quiet_to
                   ELSE (now() AT TIME ZONE COALESCE(m.timezone, w.timezone))::time >= m.quiet_from OR (now() AT TIME ZONE COALESCE(m.timezone, w.timezone))::time < m.quiet_to END) AS quiet_now
           FROM staff_memberships m JOIN workspaces w ON w.id = m.workspace_id WHERE m.id = $1`,
        [staff.membershipId],
      );
      const counts = await tx.query<{ mine: number; waiting: number; unassigned: number; due_soon: number }>(
        `SELECT count(*) FILTER (WHERE t.assignee_id = $1)::int AS mine,
                count(*) FILTER (WHERE t.assignee_id = $1 AND t.waiting_on = 'team')::int AS waiting,
                count(*) FILTER (WHERE t.assignee_id IS NULL)::int AS unassigned,
                count(*) FILTER (WHERE t.assignee_id = $1 AND t.waiting_on = 'team' AND t.next_response_due_at <= now() + interval '60 minutes')::int AS due_soon
           FROM tickets t WHERE t.status = 'open'`,
        [staff.membershipId],
      );
      // Mine, where it is the team's turn to speak: what to do next, most pressing first.
      const next = await tx.query(`SELECT ${TICKET} WHERE t.status = 'open' AND t.assignee_id = $1 AND t.waiting_on = 'team' ORDER BY ${BY_DUE} LIMIT 6`, [staff.membershipId]);
      const unassigned = await tx.query(`SELECT ${TICKET} WHERE t.status = 'open' AND t.assignee_id IS NULL ORDER BY ${BY_DUE} LIMIT 3`);
      const alerts = await tx.query(
        `SELECT a.id, a.title, a.severity, a.service, a.fired_at, a.escalated_at IS NOT NULL AS escalated, i.name AS app_name,
                count(*) OVER ()::int AS total
           FROM alerts a JOIN integrations i ON i.id = a.integration_id
          WHERE a.status = 'firing' AND NOT a.suppressed AND a.acknowledged_at IS NULL
          ORDER BY CASE a.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END, a.fired_at
          LIMIT 3`,
      );
      const onCall = await tx.query<{ schedule_id: string; schedule_name: string; membership_id: string | null; name: string | null; until: Date }>(
        `SELECT s.id AS schedule_id, s.name AS schedule_name, who.id AS membership_id, who.display_name AS name,
                COALESCE((SELECT min(o.ends_at) FROM oncall_overrides o WHERE o.schedule_id = s.id AND now() >= o.starts_at AND now() < o.ends_at),
                         LEAST(s.starts_at + make_interval(days => s.shift_days * (floor(GREATEST(extract(epoch FROM now() - s.starts_at), 0) / (s.shift_days * 86400))::int + 1)),
                               oncall_hours_end(s.id, now()))) AS until
           FROM oncall_schedules s LEFT JOIN staff_memberships who ON who.id = oncall_at(s.id)
          ORDER BY lower(s.name) LIMIT 20`,
      );
      const channels = (await listChannels(tx, viewer)).filter((channel) => channel.unread > 0 && channel.my_notify !== "none");
      return {
        me: me.rows[0]!,
        counts: counts.rows[0]!,
        next: next.rows,
        unassigned: unassigned.rows,
        alerts: alerts.rows,
        onCall: onCall.rows,
        channels: channels.sort((a, b) => b.unread - a.unread).slice(0, 8),
        unread: await unreadActivity(tx, viewer),
      };
    });
    const activity = await listActivity(pool, viewer, { filter: "unread", limit: 3 });
    const { me } = summary;
    const mine = summary.onCall.filter((row) => row.membership_id === staff.membershipId);
    return {
      me: { membership_id: staff.membershipId, display_name: me.display_name, first_name: me.display_name.trim().split(/\s+/)[0] ?? me.display_name },
      workspace: { name: me.workspace_name, timezone: me.timezone },
      counts: { ...summary.counts, unread: summary.unread, alerts: (summary.alerts[0] as { total?: number } | undefined)?.total ?? 0 },
      next: summary.next,
      unassigned: summary.unassigned,
      // Firing, with nobody on them yet. Worst first.
      alerts: summary.alerts.map(({ total: _total, ...alert }) => alert),
      on_call: {
        // The rotas this person is on call for now, and until when.
        me: mine.map((row) => ({ schedule_id: row.schedule_id, schedule_name: row.schedule_name, until: row.until })),
        others: summary.onCall.filter((row) => row.membership_id !== staff.membershipId).map((row) => ({ schedule_id: row.schedule_id, schedule_name: row.schedule_name, name: row.name, until: row.until })),
      },
      activity: activity.items,
      channels: summary.channels.map((channel) => ({ id: channel.id, name: channel.name, visibility: channel.visibility, unread: channel.unread })),
      // Why the phone is silent, when it is.
      quiet: { dnd_now: me.dnd_now, dnd_until: me.dnd_now ? me.dnd_until : null, quiet_now: me.quiet_now, quiet_to: me.quiet_now ? me.quiet_to : null },
    };
  });
}
