import type { Tx } from "@logaxp/db";
import { DomainError } from "../lib/errors.ts";
import { postStaffMessage, recordEvent, resolveTicket } from "./tickets.ts";

// Incidents: one fault, many requests. The team links each request about it
// and writes an update once; the update is posted to every linked request as
// an ordinary reply, so each person is told in their own conversation, by
// email and in their portal, exactly as if an agent had answered them.
//
// Everything runs inside the caller's desk and visibility. A link to a request
// the caller cannot see does not exist for them, so a confidential request
// linked by HR is neither listed nor counted for anyone else.

interface Actor {
  workspaceId: string;
  membershipId: string;
}

export const INCIDENT_STATUSES = ["investigating", "identified", "monitoring", "resolved"] as const;
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];

/** Enough requests for a serious outage; a bound on how much one update does at once. */
const MAX_LINKED = 500;

const notFound = () => new DomainError(404, "incident_not_found", "That incident does not exist.");

const SUMMARY = `i.id, i.title, i.summary, i.status, i.created_at, i.updated_at, i.resolved_at,
  (SELECT m.display_name FROM staff_memberships m WHERE m.id = i.created_by) AS created_by,
  (SELECT count(*)::int FROM incident_tickets l WHERE l.incident_id = i.id) AS requests,
  (SELECT count(*)::int FROM incident_tickets l JOIN tickets t ON t.id = l.ticket_id
    WHERE l.incident_id = i.id AND t.status = 'open') AS open_requests`;

/** Incidents on this desk: the ones still going first, then the newest. */
export async function listIncidents(tx: Tx) {
  const { rows } = await tx.query(
    `SELECT ${SUMMARY} FROM incidents i ORDER BY (i.status = 'resolved'), i.created_at DESC LIMIT 100`,
  );
  return rows;
}

export async function getIncident(tx: Tx, id: string) {
  const found = await tx.query(`SELECT ${SUMMARY} FROM incidents i WHERE i.id = $1`, [id]);
  if (!found.rows[0]) throw notFound();
  const updates = await tx.query(
    `SELECT u.id, u.audience, u.body, u.status, u.sent_to, u.resolved, u.created_at, m.display_name AS author
       FROM incident_updates u LEFT JOIN staff_memberships m ON m.id = u.author_id
      WHERE u.incident_id = $1 ORDER BY u.created_at DESC, u.id`,
    [id],
  );
  const requests = await tx.query(
    `SELECT t.id, t.reference, t.subject, t.status, c.display_name AS customer_name, l.created_at AS linked_at
       FROM incident_tickets l
       JOIN tickets t ON t.id = l.ticket_id
       JOIN contacts c ON c.workspace_id = t.workspace_id AND c.id = t.contact_id
      WHERE l.incident_id = $1 ORDER BY l.created_at DESC`,
    [id],
  );
  return { ...found.rows[0], updates: updates.rows, linked: requests.rows };
}

export async function createIncident(tx: Tx, actor: Actor, input: { title: string; summary?: string | null | undefined; ticketIds?: string[] | undefined }) {
  const { rows } = await tx.query<{ id: string }>(
    "INSERT INTO incidents (workspace_id, title, summary, created_by) VALUES ($1, $2, $3, $4) RETURNING id",
    [actor.workspaceId, input.title, input.summary || null, actor.membershipId],
  );
  const id = rows[0]!.id;
  for (const ticketId of new Set(input.ticketIds ?? [])) await linkTicket(tx, actor, id, ticketId);
  return getIncident(tx, id);
}

/** Says a request is about this incident. From then on it receives the incident's updates. */
export async function linkTicket(tx: Tx, actor: Actor, incidentId: string, ticketId: string): Promise<void> {
  const incident = await tx.query<{ status: IncidentStatus; title: string; linked: number }>(
    `SELECT i.status, i.title, (SELECT count(*)::int FROM incident_tickets l WHERE l.incident_id = i.id) AS linked
       FROM incidents i WHERE i.id = $1 FOR UPDATE`,
    [incidentId],
  );
  if (!incident.rows[0]) throw notFound();
  if (incident.rows[0].status === "resolved") {
    throw new DomainError(409, "incident_resolved", "This incident is resolved. Open a new one if the problem is back.");
  }
  if (incident.rows[0].linked >= MAX_LINKED) {
    throw new DomainError(422, "incident_full", `An incident can hold ${MAX_LINKED} requests. Open a second one for the rest.`);
  }
  // The request must be one this person can see, on this desk.
  const ticket = await tx.query("SELECT 1 FROM tickets WHERE id = $1", [ticketId]);
  if (ticket.rowCount === 0) throw new DomainError(404, "not_found", "Ticket not found");

  const existing = await tx.query<{ incident_id: string }>("SELECT incident_id FROM incident_tickets WHERE ticket_id = $1", [ticketId]);
  if (existing.rows[0]?.incident_id === incidentId) return;
  if (existing.rows[0]) {
    throw new DomainError(409, "already_linked", "This request is already linked to another incident. Unlink it there first.");
  }
  await tx.query("INSERT INTO incident_tickets (workspace_id, incident_id, ticket_id, linked_by) VALUES ($1, $2, $3, $4)", [
    actor.workspaceId,
    incidentId,
    ticketId,
    actor.membershipId,
  ]);
  await recordEvent(tx, actor.workspaceId, ticketId, "incident.linked", { type: "staff", id: actor.membershipId }, {
    incident_id: incidentId,
    title: incident.rows[0].title,
  });
}

export async function unlinkTicket(tx: Tx, actor: Actor, incidentId: string, ticketId: string): Promise<void> {
  const removed = await tx.query("DELETE FROM incident_tickets WHERE incident_id = $1 AND ticket_id = $2", [incidentId, ticketId]);
  if (removed.rowCount === 0) throw new DomainError(404, "not_linked", "That request is not linked to this incident.");
  await recordEvent(tx, actor.workspaceId, ticketId, "incident.unlinked", { type: "staff", id: actor.membershipId }, { incident_id: incidentId });
}

export interface UpdateInput {
  body: string;
  /** "customers": posted to every linked open request as a reply. "team": kept on the incident. */
  audience: "customers" | "team";
  /** The incident's status from now on. Left out, it stays as it was. */
  status?: IncidentStatus | undefined;
  /** With status "resolved": also resolve the linked requests that are still open. */
  resolveRequests?: boolean | undefined;
}

/**
 * Posts an update. For customers it is written into every linked request that
 * is still open, in this one transaction, each with its own notification: all
 * of them are told, or none are.
 */
export async function postUpdate(tx: Tx, actor: Actor, incidentId: string, input: UpdateInput) {
  const found = await tx.query<{ status: IncidentStatus; title: string }>("SELECT status, title FROM incidents WHERE id = $1 FOR UPDATE", [incidentId]);
  const incident = found.rows[0];
  if (!incident) throw notFound();
  const status = input.status ?? incident.status;
  if (input.resolveRequests && status !== "resolved") {
    throw new DomainError(422, "not_resolving", "Requests are resolved only when the incident is.");
  }

  const open = await tx.query<{ id: string }>(
    `SELECT t.id FROM incident_tickets l JOIN tickets t ON t.id = l.ticket_id
      WHERE l.incident_id = $1 AND t.status = 'open' ORDER BY l.created_at`,
    [incidentId],
  );

  let sentTo = 0;
  if (input.audience === "customers") {
    for (const { id } of open.rows) {
      await postStaffMessage(tx, { workspaceId: actor.workspaceId, ticketId: id, membershipId: actor.membershipId, body: input.body, visibility: "public" });
      sentTo += 1;
    }
  }
  let resolved = 0;
  if (input.resolveRequests) {
    const reason = `Incident resolved: ${incident.title}`.slice(0, 500);
    for (const { id } of open.rows) {
      await resolveTicket(tx, actor.workspaceId, id, actor.membershipId, reason);
      resolved += 1;
    }
  }

  await tx.query(
    `INSERT INTO incident_updates (workspace_id, incident_id, audience, body, status, sent_to, resolved, author_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [actor.workspaceId, incidentId, input.audience, input.body, status, sentTo, resolved, actor.membershipId],
  );
  await tx.query(
    `UPDATE incidents SET status = $2, updated_at = now(),
            resolved_at = CASE WHEN $2 = 'resolved' THEN COALESCE(resolved_at, now()) ELSE NULL END
      WHERE id = $1`,
    [incidentId, status],
  );
  if (status !== incident.status) {
    await tx.query(
      `INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data)
       VALUES ($1, 'staff', $2, 'incident.status_changed', 'incident', $3, $4)`,
      [actor.workspaceId, actor.membershipId, incidentId, JSON.stringify({ from: incident.status, to: status, title: incident.title })],
    );
  }
  return getIncident(tx, incidentId);
}

/** The incident a request is linked to, for the agent looking at it. */
export async function incidentForTicket(tx: Tx, ticketId: string) {
  const { rows } = await tx.query<{ id: string; title: string; status: IncidentStatus }>(
    `SELECT i.id, i.title, i.status FROM incident_tickets l JOIN incidents i ON i.id = l.incident_id WHERE l.ticket_id = $1`,
    [ticketId],
  );
  return rows[0] ?? null;
}

/** What the person who sent a request is told: that it is part of a known issue, and where that stands. */
export async function incidentForRequest(tx: Tx, reference: string) {
  const { rows } = await tx.query<{ title: string; status: IncidentStatus; updated_at: Date }>(
    `SELECT i.title, i.status, i.updated_at
       FROM tickets t JOIN incident_tickets l ON l.ticket_id = t.id JOIN incidents i ON i.id = l.incident_id
      WHERE t.reference = $1`,
    [reference],
  );
  return rows[0] ?? null;
}
