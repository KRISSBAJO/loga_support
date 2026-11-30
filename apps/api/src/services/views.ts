import { SEVERITIES, type Tx } from "@logaxp/db";
import { DomainError } from "../lib/errors.ts";
import type { Viewer } from "./channels.ts";

// Saved views and reminders: the two ways a person keeps hold of work.
//
// A view is a filter that is run again each time it is opened, as the person
// opening it. It holds no copy of anything, so what it shows is always the
// record itself, and a view shared with the team shows each of them only what
// is theirs to see.
//
// A reminder is one person's own note to come back to something. It changes
// nothing about the thing: not who owns it, not when the team's reply is due.

// ---- Saved views ---------------------------------------------------------------------------

export const VIEW_RECORDS = ["requests", "alerts", "incidents"] as const;
export type ViewRecord = (typeof VIEW_RECORDS)[number];

export interface ViewFilters {
  // Requests
  status?: "open" | "resolved" | "closed" | "any";
  waiting_on?: "team" | "customer" | "third_party";
  team_id?: string;
  /** "me", "unassigned", or a person. */
  assignee?: string;
  priority?: "low" | "normal" | "high" | "urgent";
  topic?: string;
  /** The reply is late, or will be within the hour. */
  due?: "overdue" | "soon";
  /** Part of an incident, or not. */
  in_incident?: boolean;
  /** A custom field that must have this value. */
  field?: { key: string; value: string };
  text?: string;
  // Alerts
  state?: "open" | "unacknowledged" | "mine" | "resolved" | "suppressed" | "all";
  min_severity?: (typeof SEVERITIES)[number];
  integration_id?: string;
  // Incidents
  /** "me", or a person. */
  lead?: string;
}

export interface ViewInput {
  name: string;
  record: ViewRecord;
  shared?: boolean | undefined;
  filters: ViewFilters;
  columns?: string[] | undefined;
  sort?: "updated" | "created" | "due" | "priority" | "severity" | undefined;
}

export const REQUEST_COLUMNS = ["reference", "subject", "customer", "status", "waiting_on", "team", "assignee", "priority", "topic", "due", "updated", "created"] as const;
const DEFAULT_COLUMNS: Record<ViewRecord, string[]> = {
  requests: ["reference", "subject", "customer", "team", "assignee", "due"],
  alerts: ["title", "severity", "status", "app", "owner", "fired"],
  incidents: ["title", "status", "lead", "requests", "updated"],
};
const MAX_VIEWS = 100;

const notFound = () => new DomainError(404, "view_not_found", "That view does not exist, or it is someone else's own.");

/** Columns a view may show: the fixed ones for its record, and for requests any custom field the workspace has. */
async function checkColumns(tx: Tx, record: ViewRecord, columns: string[] | undefined): Promise<string[]> {
  if (!columns || columns.length === 0) return DEFAULT_COLUMNS[record];
  if (record !== "requests") return columns.filter((column) => DEFAULT_COLUMNS[record].includes(column) || ["service", "environment", "channel", "created"].includes(column));
  const fields = await tx.query<{ key: string }>("SELECT key FROM ticket_field_definitions WHERE archived_at IS NULL");
  const known = new Set<string>([...REQUEST_COLUMNS, ...fields.rows.map((field) => `field:${field.key}`)]);
  const kept = columns.filter((column) => known.has(column));
  return kept.length > 0 ? kept : DEFAULT_COLUMNS.requests;
}

const VIEW = `v.id, v.name, v.record, v.desk, v.shared, v.filters, v.columns, v.sort, v.owner_id, o.display_name AS owner_name, v.updated_at,
  (v.owner_id = $1) AS mine`;

/** My views, then the team's. Views of requests and incidents are listed for the desk being worked in. */
export async function listViews(tx: Tx, viewer: Viewer, desk: string) {
  const { rows } = await tx.query(
    `SELECT ${VIEW} FROM saved_views v JOIN staff_memberships o ON o.id = v.owner_id
      WHERE v.desk IS NULL OR v.desk = $2
      ORDER BY (v.owner_id <> $1), lower(v.name)`,
    [viewer.membershipId, desk],
  );
  return rows;
}

export async function saveView(tx: Tx, viewer: Viewer, desk: string, id: string | null, input: ViewInput) {
  const columns = await checkColumns(tx, input.record, input.columns);
  if (input.filters.team_id && (await tx.query("SELECT 1 FROM teams WHERE id = $1", [input.filters.team_id])).rowCount === 0) {
    throw new DomainError(422, "unknown_team", "That queue does not exist.");
  }
  const viewDesk = input.record === "alerts" ? null : desk;
  if (id) {
    const found = await tx.query<{ owner_id: string }>("SELECT owner_id FROM saved_views WHERE id = $1 FOR UPDATE", [id]);
    if (!found.rows[0]) throw notFound();
    if (found.rows[0].owner_id !== viewer.membershipId && viewer.role !== "admin") {
      throw new DomainError(403, "not_your_view", "Only its owner or a workspace administrator can change a shared view. Save your own copy instead.");
    }
    await tx.query("UPDATE saved_views SET name = $2, record = $3, desk = $4, shared = $5, filters = $6, columns = $7, sort = $8, updated_at = now() WHERE id = $1", [
      id, input.name, input.record, viewDesk, input.shared === true, JSON.stringify(input.filters), columns, input.sort ?? "updated",
    ]);
    return getView(tx, viewer, id);
  }
  const count = await tx.query<{ n: number }>("SELECT count(*)::int AS n FROM saved_views WHERE owner_id = $1", [viewer.membershipId]);
  if (count.rows[0]!.n >= MAX_VIEWS) throw new DomainError(422, "too_many_views", `One person can keep ${MAX_VIEWS} views.`);
  const made = await tx.query<{ id: string }>(
    "INSERT INTO saved_views (workspace_id, owner_id, name, record, desk, shared, filters, columns, sort) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id",
    [viewer.workspaceId, viewer.membershipId, input.name, input.record, viewDesk, input.shared === true, JSON.stringify(input.filters), columns, input.sort ?? "updated"],
  );
  return getView(tx, viewer, made.rows[0]!.id);
}

async function getView(tx: Tx, viewer: Viewer, id: string) {
  const { rows } = await tx.query<{ id: string; record: ViewRecord; desk: string | null; filters: ViewFilters; columns: string[]; sort: string }>(
    `SELECT ${VIEW} FROM saved_views v JOIN staff_memberships o ON o.id = v.owner_id WHERE v.id = $2`,
    [viewer.membershipId, id],
  );
  if (!rows[0]) throw notFound();
  return rows[0];
}

export async function deleteView(tx: Tx, viewer: Viewer, id: string): Promise<void> {
  const found = await tx.query<{ owner_id: string }>("SELECT owner_id FROM saved_views WHERE id = $1", [id]);
  if (!found.rows[0]) throw notFound();
  if (found.rows[0].owner_id !== viewer.membershipId && viewer.role !== "admin") throw new DomainError(403, "not_your_view", "Only its owner or a workspace administrator can remove a shared view.");
  await tx.query("DELETE FROM saved_views WHERE id = $1", [id]);
}

const person = (value: string | undefined, me: string) => (value === "me" ? me : value && /^[0-9a-f-]{36}$/.test(value) ? value : null);

/** The rows a filter matches now, for this person. */
export async function runFilter(tx: Tx, viewer: Viewer, record: ViewRecord, filters: ViewFilters, sort: string) {
  if (record === "requests") {
    const order = sort === "due" ? "COALESCE(t.next_response_due_at, 'infinity') ASC" : sort === "created" ? "t.created_at DESC" : sort === "priority" ? "array_position(ARRAY['urgent','high','normal','low'], t.priority), t.updated_at DESC" : "t.updated_at DESC";
    const { rows } = await tx.query(
      `SELECT t.id, t.reference, t.subject, t.status, t.waiting_on, t.priority, t.category AS topic, t.desk,
              t.team_id, tm.name AS team, t.assignee_id, sm.display_name AS assignee, c.display_name AS customer,
              t.next_response_due_at AS due, t.updated_at AS updated, t.created_at AS created, t.custom_fields AS fields,
              count(*) OVER ()::int AS total
         FROM tickets t
         JOIN contacts c ON c.workspace_id = t.workspace_id AND c.id = t.contact_id
         LEFT JOIN staff_memberships sm ON sm.id = t.assignee_id
         LEFT JOIN teams tm ON tm.id = t.team_id
        WHERE ($1::text = 'any' OR t.status = COALESCE($1, 'open'))
          AND ($2::text IS NULL OR t.waiting_on = $2)
          AND ($3::uuid IS NULL OR t.team_id = $3)
          AND ($4::boolean IS NOT TRUE OR t.assignee_id IS NULL)
          AND ($5::uuid IS NULL OR t.assignee_id = $5)
          AND ($6::text IS NULL OR t.priority = $6)
          AND ($7::text IS NULL OR t.category = $7)
          AND ($8::text IS NULL OR ($8 = 'overdue' AND t.next_response_due_at < now()) OR ($8 = 'soon' AND t.next_response_due_at < now() + interval '1 hour'))
          AND ($9::boolean IS NULL OR $9 = EXISTS (SELECT 1 FROM incident_tickets l WHERE l.ticket_id = t.id))
          AND ($10::text IS NULL OR t.custom_fields ->> $10 = $11)
          AND ($12::text IS NULL OR t.subject ILIKE '%' || $12 || '%' OR t.reference ILIKE '%' || $12 || '%')
        ORDER BY ${order} LIMIT 200`,
      [filters.status ?? null, filters.waiting_on ?? null, filters.team_id ?? null, filters.assignee === "unassigned", filters.assignee === "unassigned" ? null : person(filters.assignee, viewer.membershipId),
       filters.priority ?? null, filters.topic ?? null, filters.due ?? null, filters.in_incident ?? null, filters.field?.key ?? null, filters.field?.value ?? null, filters.text?.replace(/[\\%_]/g, "\\$&") || null],
    );
    return { rows: rows.map(({ total: _total, ...row }) => row), total: (rows[0] as { total?: number } | undefined)?.total ?? 0 };
  }
  if (record === "alerts") {
    const state = filters.state ?? "open";
    const { rows } = await tx.query(
      `SELECT a.id, a.title, a.status, a.severity, a.service, a.environment, i.name AS app, c.name AS channel, own.display_name AS owner,
              ack.display_name AS acknowledged_by, a.fired_at AS fired, a.created_at AS created, a.updated_at AS updated, count(*) OVER ()::int AS total
         FROM alerts a JOIN integrations i ON i.id = a.integration_id
         LEFT JOIN channels c ON c.id = a.channel_id
         LEFT JOIN staff_memberships own ON own.id = a.owner_id
         LEFT JOIN staff_memberships ack ON ack.id = a.acknowledged_by
        WHERE CASE $1 WHEN 'open' THEN a.status = 'firing' AND NOT a.suppressed
                      WHEN 'unacknowledged' THEN a.status = 'firing' AND NOT a.suppressed AND a.acknowledged_at IS NULL
                      WHEN 'mine' THEN a.owner_id = $2 AND a.status = 'firing'
                      WHEN 'resolved' THEN a.status = 'resolved'
                      WHEN 'suppressed' THEN a.suppressed AND a.status = 'firing' ELSE true END
          AND ($3::uuid IS NULL OR a.integration_id = $3)
          AND array_position(ARRAY['info','warning','high','critical'], a.severity) >= COALESCE(array_position(ARRAY['info','warning','high','critical'], $4::text), 1)
          AND ($5::uuid IS NULL OR c.team_id = $5)
        ORDER BY ${sort === "severity" ? "array_position(ARRAY['critical','high','warning','info'], a.severity), a.fired_at DESC" : "a.fired_at DESC"} LIMIT 200`,
      [state, viewer.membershipId, filters.integration_id ?? null, filters.min_severity ?? null, filters.team_id ?? null],
    );
    return { rows: rows.map(({ total: _total, ...row }) => row), total: (rows[0] as { total?: number } | undefined)?.total ?? 0 };
  }
  const { rows } = await tx.query(
    `SELECT i.id, i.title, i.status, l.display_name AS lead, i.updated_at AS updated, i.created_at AS created,
            (SELECT count(*)::int FROM incident_tickets x WHERE x.incident_id = i.id) AS requests, count(*) OVER ()::int AS total
       FROM incidents i LEFT JOIN staff_memberships l ON l.id = i.lead_id
      WHERE ($1::text IS NULL OR $1 = 'any' OR ($1 = 'resolved') = (i.status = 'resolved'))
        AND ($2::uuid IS NULL OR i.lead_id = $2)
      ORDER BY i.updated_at DESC LIMIT 200`,
    [filters.status ?? "open", person(filters.lead, viewer.membershipId)],
  );
  return { rows: rows.map(({ total: _total, ...row }) => row), total: (rows[0] as { total?: number } | undefined)?.total ?? 0 };
}

/** Opens a view: its definition, and what it matches now for this person. */
export async function openView(tx: Tx, viewer: Viewer, desk: string, id: string) {
  const view = await getView(tx, viewer, id);
  if (view.desk && view.desk !== desk) {
    throw new DomainError(409, "other_desk", `This view is of the ${view.desk === "employee" ? "employee" : "customer"} desk. Switch desk to open it.`);
  }
  return { view, ...(await runFilter(tx, viewer, view.record, view.filters, view.sort)) };
}

/** Three views worth having on the first day. Offered, never made without being asked for. */
export function suggestedViews(teams: { id: string; name: string }[]): ViewInput[] {
  const engineering = teams.find((team) => /engineer|develop|tech/i.test(team.name)) ?? teams[0];
  return [
    { name: "My escalations", record: "requests", filters: { assignee: "me", due: "soon" }, sort: "due" },
    ...(engineering ? [{ name: `Waiting on ${engineering.name}`, record: "requests" as const, filters: { team_id: engineering.id, waiting_on: "team" as const }, sort: "due" as const }] : []),
    { name: "Unacknowledged alerts", record: "alerts", filters: { state: "unacknowledged" }, sort: "severity" },
  ];
}

// ---- Reminders -----------------------------------------------------------------------------

export interface ReminderTarget {
  ticket_id?: string | undefined;
  post_id?: string | undefined;
  alert_id?: string | undefined;
  incident_id?: string | undefined;
}

const REMINDER = `r.id::text AS id, r.note, r.due_at, r.created_at, r.fired_at, r.ticket_id, r.post_id::text AS post_id, r.alert_id, r.incident_id,
  t.reference, t.subject, t.desk AS ticket_desk, a.title AS alert_title, i.title AS incident_title,
  p.channel_id, COALESCE(p.parent_id, p.id)::text AS thread_id, c.name AS channel_name, left(p.body, 160) AS post_excerpt`;
const FROM_REMINDERS = `FROM reminders r
  LEFT JOIN tickets t ON t.id = r.ticket_id
  LEFT JOIN alerts a ON a.id = r.alert_id
  LEFT JOIN incidents i ON i.id = r.incident_id
  LEFT JOIN channel_posts p ON p.id = r.post_id
  LEFT JOIN channels c ON c.id = p.channel_id`;

/** What I have kept for later: what is due first, then what has no time. */
export async function listReminders(tx: Tx, viewer: Viewer) {
  const { rows } = await tx.query(
    `SELECT ${REMINDER} ${FROM_REMINDERS}
      WHERE r.membership_id = $1 AND r.done_at IS NULL
      ORDER BY r.due_at NULLS LAST, r.id DESC LIMIT 200`,
    [viewer.membershipId],
  );
  // A reminder on something that can no longer be read keeps its place and shows nothing of it.
  return rows.map((row: Record<string, unknown>) => ({
    ...row,
    accessible: row.ticket_id ? row.reference !== null : row.alert_id ? row.alert_title !== null : row.incident_id ? row.incident_title !== null : row.channel_name !== null,
  }));
}

/**
 * Keeps something for later, with a time to bring it back or without one.
 * Only on what this person can open. Nothing about the thing itself changes.
 */
export async function addReminder(tx: Tx, viewer: Viewer, target: ReminderTarget, dueAt: Date | null, note: string | null): Promise<{ id: string }> {
  const given = [target.ticket_id, target.post_id, target.alert_id, target.incident_id].filter(Boolean);
  if (given.length !== 1) throw new DomainError(422, "one_target", "A reminder is about one thing.");
  if (dueAt && dueAt.getTime() <= Date.now()) throw new DomainError(422, "in_the_past", "Choose a time that has not passed.");
  const seen = target.ticket_id
    ? await tx.query("SELECT 1 FROM tickets WHERE id = $1", [target.ticket_id])
    : target.alert_id
      ? await tx.query("SELECT 1 FROM alerts WHERE id = $1", [target.alert_id])
      : target.incident_id
        ? await tx.query("SELECT 1 FROM incidents WHERE id = $1", [target.incident_id])
        : await tx.query("SELECT 1 FROM channel_posts WHERE id = $1 AND deleted_at IS NULL", [target.post_id]);
  if (seen.rowCount === 0) throw new DomainError(404, "not_found", "That does not exist, or is not yours to see.");
  const made = await tx.query<{ id: string }>(
    `INSERT INTO reminders (workspace_id, membership_id, ticket_id, post_id, alert_id, incident_id, note, due_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id::text AS id`,
    [viewer.workspaceId, viewer.membershipId, target.ticket_id ?? null, target.post_id ?? null, target.alert_id ?? null, target.incident_id ?? null, note || null, dueAt],
  );
  return made.rows[0]!;
}

/** Done with it, or "not now": move it to another time. */
export async function changeReminder(tx: Tx, viewer: Viewer, id: string, change: { done?: boolean | undefined; due_at?: Date | null | undefined }): Promise<void> {
  if (change.due_at && change.due_at.getTime() <= Date.now()) throw new DomainError(422, "in_the_past", "Choose a time that has not passed.");
  const updated = await tx.query(
    `UPDATE reminders SET done_at = CASE WHEN $3 THEN now() ELSE done_at END,
            due_at = CASE WHEN $4 THEN $5::timestamptz ELSE due_at END,
            fired_at = CASE WHEN $4 THEN NULL ELSE fired_at END
      WHERE id = $1 AND membership_id = $2 AND done_at IS NULL`,
    [id, viewer.membershipId, change.done === true, change.due_at !== undefined, change.due_at ?? null],
  );
  if (updated.rowCount === 0) throw new DomainError(404, "not_found", "That reminder does not exist.");
}

/**
 * "Not now" on a line in Activity: the line is marked read, and comes back as
 * a reminder at the time chosen. The request, alert or thread it is about is
 * left exactly as it was.
 */
export async function snoozeActivity(tx: Tx, viewer: Viewer, activityId: string, until: Date): Promise<{ id: string }> {
  const found = await tx.query<{ ticket_id: string | null; post_id: string | null; alert_id: string | null; incident_id: string | null; channel_id: string | null }>(
    "SELECT ticket_id, post_id::text AS post_id, alert_id, incident_id, channel_id FROM activity_items WHERE id = $1 AND membership_id = $2",
    [activityId, viewer.membershipId],
  );
  const item = found.rows[0];
  if (!item) throw new DomainError(404, "not_found", "That is not in your Activity.");
  const target: ReminderTarget = item.alert_id ? { alert_id: item.alert_id } : item.post_id ? { post_id: item.post_id } : item.ticket_id ? { ticket_id: item.ticket_id } : item.incident_id ? { incident_id: item.incident_id } : {};
  const made = await addReminder(tx, viewer, target, until, null);
  await tx.query("UPDATE activity_items SET read_at = now() WHERE id = $1 AND read_at IS NULL", [activityId]);
  return made;
}
