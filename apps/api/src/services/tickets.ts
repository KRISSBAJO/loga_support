import { organizationForRequest } from "./organizations.ts";
import { z } from "zod";
import { queueWebhooksForEvent } from "./webhooks.ts";
import { createHash, randomInt } from "node:crypto";
import { enqueueJob, JOBS, runAutomations, type DeliverNotificationPayload, type NotifyStaffPayload, type Tx } from "@logaxp/db";
import { DomainError, notFound } from "../lib/errors.ts";
import { attachmentsByMessage, deleteAttachments, linkAttachments, type Uploader } from "./attachments.ts";

// Ticket lifecycle. Every function takes a transaction that withWorkspace has
// already scoped, so reads are filtered by row-level security. Inserts still
// pass workspace_id explicitly; the policy rejects a mismatch.

export type ContextValue = string | number | boolean;
export type TicketStatus = "open" | "resolved" | "closed";
export type WaitingOn = "team" | "customer" | "third_party";
export type CustomerStatus = "request_received" | "team_working" | "needs_your_reply" | "resolved";

type Actor = { type: "api" | "contact" | "staff" | "system"; id: string | null };

/** The status a customer sees. Derived, never stored. See BUILD_SPEC.md 5.2. */
export function customerStatus(ticket: {
  status: TicketStatus;
  waiting_on: WaitingOn;
  first_response_at: Date | null;
}): CustomerStatus {
  if (ticket.status !== "open") return "resolved";
  if (ticket.first_response_at === null) return "request_received";
  return ticket.waiting_on === "customer" ? "needs_your_reply" : "team_working";
}

// No 0/O, 1/I/L: references get read aloud and typed from emails.
const REFERENCE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

function randomReferenceCode(length = 5): string {
  let code = "";
  for (let i = 0; i < length; i++) code += REFERENCE_ALPHABET[randomInt(REFERENCE_ALPHABET.length)];
  return code;
}

export async function recordEvent(
  tx: Tx,
  workspaceId: string,
  ticketId: string,
  type: string,
  actor: Actor,
  data: Record<string, unknown> = {},
): Promise<void> {
  await tx.query(
    `INSERT INTO ticket_events (workspace_id, ticket_id, type, actor_type, actor_id, data)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [workspaceId, ticketId, type, actor.type, actor.id, JSON.stringify(data)],
  );
  // The workspace's own systems hear about it too, queued with the change itself.
  await queueWebhooksForEvent(tx, workspaceId, ticketId, type, actor, data);
}

/** Rejects fields the application has not declared, and values of the wrong type. */
export async function validateContext(
  tx: Tx,
  applicationId: string,
  context: Record<string, ContextValue>,
): Promise<void> {
  const { rows } = await tx.query<{ key: string; value_type: string }>(
    "SELECT key, value_type FROM context_field_definitions WHERE application_id = $1",
    [applicationId],
  );
  const declared = new Map(rows.map((row) => [row.key, row.value_type]));

  const undeclared = Object.keys(context).filter((key) => !declared.has(key));
  if (undeclared.length > 0) {
    throw new DomainError(
      422,
      "undeclared_context_field",
      "The request contains context fields this application has not declared.",
      { fields: undeclared, declared: [...declared.keys()] },
    );
  }

  const invalid = Object.entries(context)
    .filter(([key, value]) => {
      const type = declared.get(key);
      if (type === "timestamp") return typeof value !== "string" || Number.isNaN(Date.parse(value));
      return typeof value !== type;
    })
    .map(([key]) => ({ field: key, expected: declared.get(key) }));
  if (invalid.length > 0) {
    throw new DomainError(422, "invalid_context_value", "Some context values have the wrong type.", { invalid });
  }
}

/** Finds the contact for an application's external user ID, creating it on first contact. */
export async function resolveContact(
  tx: Tx,
  workspaceId: string,
  applicationId: string,
  customer: { externalUserId: string; email?: string | undefined; name?: string | undefined },
): Promise<string> {
  // Serialises concurrent first requests from the same external user.
  await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
    `contact:${applicationId}:${customer.externalUserId}`,
  ]);

  const existing = await tx.query<{ contact_id: string }>(
    "SELECT contact_id FROM contact_identities WHERE application_id = $1 AND external_user_id = $2",
    [applicationId, customer.externalUserId],
  );
  const found = existing.rows[0];
  if (found) {
    await tx.query(
      `UPDATE contacts
          SET email = COALESCE($2, email), display_name = COALESCE($3, display_name)
        WHERE id = $1 AND erased_at IS NULL`,
      [found.contact_id, customer.email ?? null, customer.name ?? null],
    );
    return found.contact_id;
  }

  const created = await tx.query<{ id: string }>(
    "INSERT INTO contacts (workspace_id, email, display_name) VALUES ($1, $2, $3) RETURNING id",
    [workspaceId, customer.email ?? null, customer.name ?? null],
  );
  const contactId = created.rows[0]!.id;
  await tx.query(
    `INSERT INTO contact_identities (workspace_id, contact_id, application_id, external_user_id)
     VALUES ($1, $2, $3, $4)`,
    [workspaceId, contactId, applicationId, customer.externalUserId],
  );
  return contactId;
}

import { mentionedPeople, withoutMentionMarkup } from "./channels.ts";

export const PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export type Priority = (typeof PRIORITIES)[number];

export interface CreateTicketInput {
  workspaceId: string;
  applicationId: string;
  environmentId: string;
  /** Either the application's external user, or a contact a portal session already resolved. */
  customer: { externalUserId: string; email?: string | undefined; name?: string | undefined } | { contactId: string };
  subject: string;
  body: string;
  /** What the request is about, as the connected app labels it. Drives routing. */
  category?: string | undefined;
  /** How pressing it is. Normal unless the connected application says otherwise. */
  priority?: Priority | undefined;
  /** Only ever populated from a signed token or an authenticated server call. */
  verifiedContext?: Record<string, ContextValue> | undefined;
  contextSource: "server_api" | "identity_token";
  /** When the context was captured, if earlier than now (a token exchanged before the request was written). */
  contextCapturedAt?: Date | undefined;
  channel: "api" | "portal" | "widget" | "whatsapp" | "messenger" | "instagram" | "telegram" | "sms" | "phone";
  actor: Actor;
  /** Files the customer uploaded to send with the request. */
  attachments?: { ids: string[]; uploader: Uploader } | undefined;
  /** The company the customer belongs to, as the connected application names it. */
  organization?: { externalId: string; name: string } | undefined;
}

export interface CreatedTicket {
  id: string;
  reference: string;
  status: TicketStatus;
  customer_status: CustomerStatus;
  created_at: string;
}

/**
 * Picks the team queue for a new ticket. The most specific rule wins:
 * application and category, then application, then category. Anything
 * unmatched goes to the workspace's fallback team, so no request is left in a
 * queue nobody watches. NULL only when the workspace has no fallback team.
 */
export async function routeTicket(tx: Tx, applicationId: string, category: string | null): Promise<string | null> {
  const { rows } = await tx.query<{ team_id: string }>(
    `SELECT team_id FROM (
       SELECT r.team_id,
              (r.application_id IS NOT NULL)::int * 2 + (r.category IS NOT NULL)::int AS specificity
         FROM routing_rules r
         JOIN teams q ON q.id = r.team_id AND q.desk = COALESCE(current_desk(), 'customer')
        WHERE (r.application_id IS NULL OR r.application_id = $1)
          AND (r.category IS NULL OR r.category = $2)
       UNION ALL
       SELECT t.id, 0 FROM teams t WHERE t.is_fallback AND t.desk = COALESCE(current_desk(), 'customer')
     ) candidates
     ORDER BY specificity DESC
     LIMIT 1`,
    [applicationId, category],
  );
  return rows[0]?.team_id ?? null;
}

export async function createTicket(tx: Tx, input: CreateTicketInput): Promise<CreatedTicket> {
  const context = input.verifiedContext ?? {};
  await validateContext(tx, input.applicationId, context);

  const contactId =
    "contactId" in input.customer
      ? input.customer.contactId
      : await resolveContact(tx, input.workspaceId, input.applicationId, input.customer);

  const category = input.category ?? null;
  const priority = input.priority ?? "normal";
  const teamId = await routeTicket(tx, input.applicationId, category);

  // The targets are those of the request's priority or its queue, where the workspace has set any.
  const settings = await tx.query<{ ticket_prefix: string; response_target_minutes: number; resolution_target_minutes: number | null }>(
    `SELECT w.ticket_prefix, rule.response_minutes AS response_target_minutes, rule.resolution_minutes AS resolution_target_minutes
       FROM workspaces w, sla_target_for($1, $2) AS rule`,
    [teamId, priority],
  );
  const workspace = settings.rows[0];
  if (!workspace) throw new Error("Workspace row not visible inside its own transaction");

  // References are random, so a collision is possible and simply retried.
  let ticket: { id: string; reference: string; created_at: Date; desk: string } | undefined;
  for (let attempt = 0; attempt < 5 && !ticket; attempt++) {
    const reference = `${workspace.ticket_prefix}-${randomReferenceCode()}`;
    const inserted = await tx.query<{ id: string; reference: string; created_at: Date; desk: string }>(
      `INSERT INTO tickets
         (workspace_id, reference, subject, application_id, environment_id, contact_id, next_response_due_at,
          category, team_id, resolution_due_at, priority)
       VALUES ($1, $2, $3, $4, $5, $6, add_business_minutes(now(), $7), $8, $9, add_business_minutes(now(), $10), $11)
       ON CONFLICT (workspace_id, reference) DO NOTHING
       RETURNING id, reference, created_at, desk`,
      [
        input.workspaceId,
        reference,
        input.subject,
        input.applicationId,
        input.environmentId,
        contactId,
        workspace.response_target_minutes,
        category,
        teamId,
        workspace.resolution_target_minutes,
        priority,
      ],
    );
    ticket = inserted.rows[0];
  }
  if (!ticket) throw new Error("Could not allocate a ticket reference");

  // A customer's request is filed under their company, when they have one.
  if (ticket.desk === "customer") {
    const organizationId = await organizationForRequest(tx, input.workspaceId, contactId, input.organization);
    if (organizationId) await tx.query("UPDATE tickets SET organization_id = $2 WHERE id = $1", [ticket.id, organizationId]);
  }

  await tx.query(
    "INSERT INTO ticket_participants (workspace_id, ticket_id, contact_id) VALUES ($1, $2, $3)",
    [input.workspaceId, ticket.id, contactId],
  );
  const firstMessage = await tx.query<{ id: string }>(
    `INSERT INTO messages (workspace_id, ticket_id, author_type, author_contact_id, channel, visibility, body)
     VALUES ($1, $2, 'contact', $3, $4, 'public', $5)
     RETURNING id`,
    [input.workspaceId, ticket.id, contactId, input.channel, input.body],
  );
  if (input.attachments) {
    await linkAttachments(tx, {
      ticketId: ticket.id,
      messageId: firstMessage.rows[0]!.id,
      attachmentIds: input.attachments.ids,
      uploader: input.attachments.uploader,
    });
  }
  if (Object.keys(context).length > 0) {
    await tx.query(
      `INSERT INTO ticket_context_snapshots (workspace_id, ticket_id, source, fields, captured_at)
       VALUES ($1, $2, $3, $4, COALESCE($5, now()))`,
      [input.workspaceId, ticket.id, input.contextSource, JSON.stringify(context), input.contextCapturedAt ?? null],
    );
  }
  await recordEvent(tx, input.workspaceId, ticket.id, "ticket.created", input.actor, {
    channel: input.channel,
    category,
    team_id: teamId,
  });
  // The desk's rules for a new request, in this same transaction.
  await runAutomations(tx, input.workspaceId, ticket.id, "request_created");

  return {
    id: ticket.id,
    reference: ticket.reference,
    status: "open",
    customer_status: "request_received",
    created_at: ticket.created_at.toISOString(),
  };
}

export type TicketFilter =
  | { kind: "all" }
  | { kind: "mine"; membershipId: string }
  | { kind: "unassigned" }
  | { kind: "waiting_on_customer" }
  | { kind: "team"; teamId: string }
  | { kind: "contact"; contactId: string }
  | { kind: "search"; query: string };

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}

function filterClause(filter: TicketFilter): { where: string; params: unknown[]; order: string } {
  const byDue = "t.next_response_due_at ASC NULLS LAST, t.updated_at DESC";
  switch (filter.kind) {
    case "all":
      return { where: "t.status = 'open'", params: [], order: byDue };
    case "mine":
      return { where: "t.status = 'open' AND t.assignee_id = $1", params: [filter.membershipId], order: byDue };
    case "unassigned":
      return { where: "t.status = 'open' AND t.assignee_id IS NULL", params: [], order: byDue };
    case "waiting_on_customer":
      return { where: "t.status = 'open' AND t.waiting_on = 'customer'", params: [], order: byDue };
    case "team":
      return { where: "t.status = 'open' AND t.team_id = $1", params: [filter.teamId], order: byDue };
    case "contact":
      return { where: "t.contact_id = $1", params: [filter.contactId], order: "t.updated_at DESC" };
    case "search":
      // Words match the subject, reference and any message, including team-only
      // notes: this is the agent's search. A customer-facing search must not
      // reuse this clause. Resolved and closed tickets are included.
      return {
        where: `(
          t.search @@ websearch_to_tsquery('simple', $1)
          OR EXISTS (
            SELECT 1 FROM messages m
             WHERE m.workspace_id = t.workspace_id AND m.ticket_id = t.id
               AND m.search @@ websearch_to_tsquery('simple', $1)
          )
          OR t.reference ILIKE $2 || '%'
          OR c.display_name ILIKE '%' || $2 || '%'
          OR c.email ILIKE '%' || $2 || '%'
        )`,
        params: [filter.query, escapeLike(filter.query)],
        order: "t.updated_at DESC",
      };
  }
}

const inboxPosition = z.object({
  id: z.uuid(), due: z.iso.datetime({offset:true}).nullable(), updated: z.iso.datetime({offset:true}),
});

export async function listTickets(tx: Tx, filter: TicketFilter, cursor?: string) {
  const { where, params, order } = filterClause(filter);
  let continuation = "";
  if (cursor) {
    let position: z.infer<typeof inboxPosition>;
    try {
      position = inboxPosition.parse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")));
    } catch {
      throw new DomainError(400, "invalid_cursor", "Invalid inbox page.");
    }
    const updated = "$" + params.push(position.updated);
    const id = "$" + params.push(position.id);
    const later = `(t.updated_at,t.id) < (${updated}::timestamptz,${id}::uuid)`;
    if (filter.kind === "search" || filter.kind === "contact") continuation = later;
    else {
      const due = "$" + params.push(position.due);
      const sortDue = "coalesce(t.next_response_due_at,'infinity'::timestamptz)";
      const boundary = `coalesce(${due}::timestamptz,'infinity'::timestamptz)`;
      continuation = `(${sortDue} > ${boundary} OR (${sortDue} = ${boundary} AND ${later}))`;
    }
  }
  const { rows } = await tx.query(
    `SELECT t.id, t.reference, t.subject, t.status, t.waiting_on, t.category, t.priority,
            t.assignee_id, sm.display_name AS assignee_name,
            t.team_id, tm.name AS team_name, tm.color AS team_color,
            t.next_response_due_at, t.created_at, t.updated_at,
            c.display_name AS customer_name, c.email AS customer_email,
            a.name AS application_name,
              latest.body AS latest_message, latest.visibility AS latest_visibility,
              json_build_object('id',t.id,'due',t.next_response_due_at,'updated',t.updated_at) AS position
       FROM tickets t
       JOIN contacts c ON c.workspace_id = t.workspace_id AND c.id = t.contact_id
       JOIN applications a ON a.workspace_id = t.workspace_id AND a.id = t.application_id
       LEFT JOIN staff_memberships sm ON sm.workspace_id = t.workspace_id AND sm.id = t.assignee_id
       LEFT JOIN teams tm ON tm.workspace_id = t.workspace_id AND tm.id = t.team_id
       LEFT JOIN LATERAL (
         SELECT m.body, m.visibility
           FROM messages m
          WHERE m.workspace_id = t.workspace_id AND m.ticket_id = t.id
          ORDER BY m.seq DESC
          LIMIT 1
       ) latest ON true
        WHERE ${where} ${continuation ? "AND " + continuation : ""}
        ORDER BY ${order}, t.id DESC
        LIMIT 101`,
    params,
  );
  const next_cursor = rows.length > 100 ? Buffer.from(JSON.stringify(rows[99]!.position)).toString("base64url") : null;
  return { tickets: rows.slice(0,100).map(({position, ...ticket}) => ticket), next_cursor };
}

/** Open-ticket counts for the navigation: the fixed views and every team queue. */
export async function inboxCounts(tx: Tx, membershipId: string) {
  const views = await tx.query<{ all_open: number; mine: number; unassigned: number; waiting_on_customer: number }>(
    `SELECT count(*)::int AS all_open,
            count(*) FILTER (WHERE assignee_id = $1)::int AS mine,
            count(*) FILTER (WHERE assignee_id IS NULL)::int AS unassigned,
            count(*) FILTER (WHERE waiting_on = 'customer')::int AS waiting_on_customer
       FROM tickets
      WHERE status = 'open'`,
    [membershipId],
  );
  const teams = await tx.query<{ id: string; name: string; color: string; is_fallback: boolean; open_count: number }>(
    `SELECT tm.id, tm.name, tm.color, tm.is_fallback, count(t.id)::int AS open_count
       FROM teams tm
       LEFT JOIN tickets t
         ON t.workspace_id = tm.workspace_id AND t.team_id = tm.id AND t.status = 'open'
      GROUP BY tm.id, tm.name, tm.color, tm.is_fallback
      ORDER BY tm.is_fallback, tm.name`,
  );
  return { ...views.rows[0]!, teams: teams.rows };
}

export async function getTicketForAgent(tx: Tx, ticketId: string) {
  const ticketResult = await tx.query(
    `SELECT t.id, t.reference, t.subject, t.status, t.waiting_on, t.category, t.priority,
            t.assignee_id, sm.display_name AS assignee_name,
            t.team_id, tm.name AS team_name, tm.color AS team_color,
            t.next_response_due_at, t.first_response_at, t.resolved_at, t.resolution_reason,
            t.resolution_due_at, (t.resolution_remaining_minutes IS NOT NULL) AS resolution_paused,
            t.response_breached_at, t.resolution_breached_at,
            t.version, t.created_at, t.updated_at,
            t.contact_id, c.display_name AS customer_name, c.email AS customer_email,
            (c.erased_at IS NOT NULL) AS customer_erased,
            (c.email_undeliverable_at IS NOT NULL) AS customer_email_undeliverable,
            c.email_notifications AS customer_email_notifications,
            a.name AS application_name, e.name AS environment_name
       FROM tickets t
       JOIN contacts c ON c.workspace_id = t.workspace_id AND c.id = t.contact_id
       JOIN applications a ON a.workspace_id = t.workspace_id AND a.id = t.application_id
       JOIN environments e ON e.workspace_id = t.workspace_id AND e.id = t.environment_id
       LEFT JOIN staff_memberships sm ON sm.workspace_id = t.workspace_id AND sm.id = t.assignee_id
       LEFT JOIN teams tm ON tm.workspace_id = t.workspace_id AND tm.id = t.team_id
      WHERE t.id = $1`,
    [ticketId],
  );
  const ticket = ticketResult.rows[0];
  if (!ticket) throw notFound("Ticket");

  const messages = await tx.query<{ id: string } & Record<string, unknown>>(
    `SELECT m.id, m.author_type, m.channel, m.visibility, m.body, m.created_at, m.reply_to_id, m.author_membership_id AS author_id,
            (m.redacted_at IS NOT NULL) AS redacted,
            COALESCE(sm.display_name, c.display_name, c.email) AS author_name
       FROM messages m
       LEFT JOIN staff_memberships sm ON sm.workspace_id = m.workspace_id AND sm.id = m.author_membership_id
       LEFT JOIN contacts c ON c.workspace_id = m.workspace_id AND c.id = m.author_contact_id
      WHERE m.ticket_id = $1
      ORDER BY m.seq`,
    [ticketId],
  );

  const files = await attachmentsByMessage(tx, messages.rows.map((message) => message.id));

  // Whether the customer was actually told about each public reply.
  const deliveries = await tx.query<{ message_id: string; status: string; error: string | null; created_at: Date }>(
    `SELECT n.message_id, n.status, n.created_at,
            (SELECT a.error FROM delivery_attempts a
              WHERE a.workspace_id = n.workspace_id AND a.notification_id = n.id AND a.outcome = 'failed'
              ORDER BY a.attempted_at DESC LIMIT 1) AS error
       FROM notifications n
      WHERE n.ticket_id = $1`,
    [ticketId],
  );
  const deliveryByMessage = new Map(deliveries.rows.map(({ message_id: messageId, ...delivery }) => [messageId, delivery]));

  const snapshot = await tx.query<{ source: string; captured_at: Date; fields: Record<string, ContextValue> }>(
    "SELECT source, captured_at, fields FROM ticket_context_snapshots WHERE ticket_id = $1",
    [ticketId],
  );
  const labels = await tx.query<{ key: string; label: string }>(
    `SELECT d.key, d.label
       FROM context_field_definitions d
       JOIN tickets t ON t.workspace_id = d.workspace_id AND t.application_id = d.application_id
      WHERE t.id = $1
      ORDER BY d.position, d.key`,
    [ticketId],
  );
  const captured = snapshot.rows[0];
  // Declared order, not JSON key order. A field whose definition was later
  // removed is still part of the snapshot, so it is kept at the end.
  const declaredKeys = labels.rows.map((row) => row.key);
  const labelByKey = new Map(labels.rows.map((row) => [row.key, row.label]));
  const orderedKeys = captured
    ? [
        ...declaredKeys.filter((key) => key in captured.fields),
        ...Object.keys(captured.fields).filter((key) => !labelByKey.has(key)),
      ]
    : [];

  return {
    ...ticket,
    customer_status: customerStatus(ticket),
    messages: messages.rows.map((message) => ({
      ...message,
      attachments: files.get(message.id) ?? [],
      delivery: deliveryByMessage.get(message.id) ?? null,
    })),
    verified_context: captured
      ? {
          source: captured.source,
          captured_at: captured.captured_at,
          fields: orderedKeys.map((key) => ({
            key,
            label: labelByKey.get(key) ?? key,
            value: captured.fields[key]!,
          })),
        }
      : null,
  };
}

async function lockTicket(tx: Tx, ticketId: string) {
  const { rows } = await tx.query<{ id: string; status: TicketStatus; contact_id: string; version: number }>(
    "SELECT id, status, contact_id, version FROM tickets WHERE id = $1 FOR UPDATE",
    [ticketId],
  );
  const ticket = rows[0];
  if (!ticket) throw notFound("Ticket");
  return ticket;
}

export interface StaffMessageInput {
  idempotencyKey?: string | undefined;
  workspaceId: string;
  ticketId: string;
  membershipId: string;
  body: string;
  visibility: "public" | "internal";
  /** Files this agent uploaded to send with the message. They take the message's visibility. */
  attachmentIds?: string[] | undefined;
  /** For a team-only note: the note it answers. */
  replyToId?: string | undefined;
}

/**
 * Adds a reply or an internal note. A public reply and its pending notification
 * are written in this one transaction, together with the job that delivers it:
 * the delivery contract in BUILD_SPEC.md section 6.
 */
export async function postStaffMessage(tx: Tx, input: StaffMessageInput): Promise<{ id: string; created_at: Date }> {
  const ticket = await lockTicket(tx, input.ticketId);
  // lockTicket serializes concurrent sends and rechecks ticket visibility on every replay.
  const scope = "agent-message:" + input.membershipId + ":" + input.ticketId;
  const key = input.idempotencyKey;
  const hash = key && createHash("sha256").update(JSON.stringify([
    input.body, input.visibility, input.replyToId ?? null, input.attachmentIds ?? [],
  ])).digest("hex");
  if (key) {
    const previous = await tx.query<{ request_hash: string; response: { id: string; created_at: string } }>(
      "SELECT request_hash, response FROM idempotency_keys WHERE scope = $1 AND key = $2",
      [scope, key],
    );
    const saved = previous.rows[0];
    if (saved) {
      if (saved.request_hash !== hash) throw new DomainError(422, "idempotency_key_reused", "This send already has a different message.");
      return { id: saved.response.id, created_at: new Date(saved.response.created_at) };
    }
  }
  if (ticket.status === "closed") {
    throw new DomainError(409, "ticket_closed", "This ticket is closed. Open a linked ticket instead.");
  }

  const internal = input.visibility === "internal";
  // A note can answer a note. Threads are one level deep: an answer to an answer joins the same thread.
  let replyTo: string | null = null;
  if (input.replyToId) {
    if (!internal) throw new DomainError(422, "reply_is_internal", "Only a team-only note can answer a note.");
    const parent = await tx.query<{ root: string }>(
      "SELECT COALESCE(reply_to_id, id) AS root FROM messages WHERE id = $1 AND ticket_id = $2 AND visibility = 'internal'",
      [input.replyToId, input.ticketId],
    );
    if (!parent.rows[0]) throw notFound("Note");
    replyTo = parent.rows[0].root;
  }
  // The markup of a mention is for the team. A customer is sent the name alone.
  const body = internal ? input.body : withoutMentionMarkup(input.body);

  const inserted = await tx.query<{ id: string; created_at: Date }>(
    `INSERT INTO messages (workspace_id, ticket_id, author_type, author_membership_id, channel, visibility, body, reply_to_id)
     VALUES ($1, $2, 'staff', $3, 'desk', $4, $5, $6)
     RETURNING id, created_at`,
    [input.workspaceId, input.ticketId, input.membershipId, input.visibility, body, replyTo],
  );
  const message = inserted.rows[0]!;
  await linkAttachments(tx, {
    ticketId: input.ticketId,
    messageId: message.id,
    attachmentIds: input.attachmentIds,
    uploader: { type: "staff", membershipId: input.membershipId },
  });

  if (input.visibility === "public") {
    await tx.query(
      `UPDATE tickets
          SET waiting_on = CASE WHEN status = 'open' THEN 'customer' ELSE waiting_on END,
              first_response_at = COALESCE(first_response_at, now()),
              next_response_due_at = NULL,
              resolution_remaining_minutes = CASE
                WHEN status = 'open' AND resolution_due_at IS NOT NULL THEN business_minutes_between(now(), resolution_due_at)
                ELSE resolution_remaining_minutes END,
              resolution_due_at = CASE WHEN status = 'open' THEN NULL ELSE resolution_due_at END,
              version = version + 1,
              updated_at = now()
        WHERE id = $1`,
      [input.ticketId],
    );
    const notification = await tx.query<{ id: string }>(
      `INSERT INTO notifications (workspace_id, ticket_id, message_id, contact_id)
       VALUES ($1, $2, $3, $4)
       RETURNING id`,
      [input.workspaceId, input.ticketId, message.id, ticket.contact_id],
    );
    const payload: DeliverNotificationPayload = {
      workspaceId: input.workspaceId,
      notificationId: notification.rows[0]!.id,
    };
    await enqueueJob(tx, JOBS.deliverNotification, payload);
  } else {
    await tx.query("UPDATE tickets SET version = version + 1, updated_at = now() WHERE id = $1", [input.ticketId]);
    await tellAboutNote(tx, input, message.id);
  }

  // The event names the visibility so a customer-facing reader can filter
  // internal notes out. It never carries the text.
  await recordEvent(
    tx,
    input.workspaceId,
    input.ticketId,
    "message.created",
    { type: "staff", id: input.membershipId },
    { message_id: message.id, visibility: input.visibility },
  );
  if (key) {
    await tx.query(
      "INSERT INTO idempotency_keys (workspace_id, scope, key, request_hash, response) VALUES ($1, $2, $3, $4, $5)",
      [input.workspaceId, scope, key, hash, message],
    );
  }
  return message;
}

/**
 * A team-only note was written. Tells, in their Activity inbox:
 *   - whoever it mentions, if they may see this request;
 *   - whoever is already part of the notes on it, and the request's owner.
 * Asking a colleague for help changes nothing about who owns the request.
 */
async function tellAboutNote(tx: Tx, input: StaffMessageInput, messageId: string): Promise<void> {
  const group = `notes:${input.ticketId}`;
  const mentioned = await mentionedPeople(tx, input.body);
  // Only people who may see the request. The check is the database's own rule for it.
  const allowed = await tx.query<{ id: string; wants_email: boolean }>(
    `SELECT m.id, m.notify_mentions AS wants_email
       FROM staff_memberships m, tickets t
      WHERE t.id = $2 AND m.id = ANY ($1::uuid[]) AND staff_can_see(m.id, t.desk, t.service_id, t.confidential)`,
    [mentioned, input.ticketId],
  );
  for (const person of allowed.rows) {
    await tx.query("SELECT add_activity($1, 'mention', $2, $3, $4, $5, NULL, NULL, NULL)", [person.id, input.membershipId, group, input.ticketId, messageId]);
    if (person.wants_email && person.id !== input.membershipId) {
      const payload: NotifyStaffPayload = { workspaceId: input.workspaceId, membershipId: person.id, ticketId: input.ticketId, kind: "mention" };
      await enqueueJob(tx, JOBS.notifyStaff, payload);
    }
  }
  // Mentioned once, they hear the rest of the conversation.
  await tx.query(
    `INSERT INTO thread_follows (workspace_id, membership_id, ticket_id, following)
     SELECT $1, m, $2, true FROM unnest($3::uuid[]) AS m ON CONFLICT DO NOTHING`,
    [input.workspaceId, input.ticketId, allowed.rows.map((person) => person.id)],
  );
  await tx.query(
    `SELECT add_activity(who.membership_id, 'reply', $2, $3, $1, $4, NULL, NULL, NULL)
       FROM (SELECT membership_id FROM note_followers($1)
             UNION SELECT t.assignee_id FROM tickets t WHERE t.id = $1 AND t.assignee_id IS NOT NULL) AS who
       JOIN tickets t ON t.id = $1
      WHERE who.membership_id <> ALL ($5::uuid[]) AND staff_can_see(who.membership_id, t.desk, t.service_id, t.confidential)`,
    [input.ticketId, input.membershipId, group, messageId, allowed.rows.map((person) => person.id)],
  );
}

/**
 * Redacts one message, for example a pasted card number. The text is purged,
 * not hidden: it cannot be recovered, and it leaves search with it. Its
 * attachments and the original of any email it arrived in go too. The
 * timeline keeps the message's place and shows that it was redacted.
 *
 * Returns the storage keys of the removed files, for the caller to delete
 * once its transaction has committed.
 */
export async function redactMessage(
  tx: Tx,
  input: { workspaceId: string; ticketId: string; messageId: string; membershipId: string },
): Promise<string[]> {
  await lockTicket(tx, input.ticketId);
  const redacted = await tx.query(
    `UPDATE messages
        SET body = NULL, redacted_at = now(), redacted_by_membership_id = $3
      WHERE id = $1 AND ticket_id = $2 AND redacted_at IS NULL`,
    [input.messageId, input.ticketId, input.membershipId],
  );
  if (redacted.rowCount === 0) throw notFound("Message");
  const storageKeys = await deleteAttachments(tx, "message_id = $1", [input.messageId]);
  await tx.query("UPDATE inbound_emails SET body_text = NULL, subject = NULL WHERE message_id = $1", [input.messageId]);

  await tx.query("UPDATE tickets SET version = version + 1, updated_at = now() WHERE id = $1", [input.ticketId]);
  await tx.query("SELECT clear_activity(NULL, $1)", [input.messageId]);
  const actor = { type: "staff" as const, id: input.membershipId };
  await recordEvent(tx, input.workspaceId, input.ticketId, "message.redacted", actor, { message_id: input.messageId });
  await tx.query(
    `INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id)
     VALUES ($1, 'staff', $2, 'message.redacted', 'message', $3)`,
    [input.workspaceId, input.membershipId, input.messageId],
  );
  return storageKeys;
}

export interface AssignInput {
  workspaceId: string;
  ticketId: string;
  actorMembershipId: string;
  /** undefined leaves the owner unchanged; null removes the owner. */
  assigneeId?: string | null | undefined;
  /** undefined leaves the team unchanged; null removes it from every team queue. */
  teamId?: string | null | undefined;
}

/** Changes a ticket's owner, its team queue, or both. */
export async function assignTicket(tx: Tx, input: AssignInput): Promise<void> {
  await lockTicket(tx, input.ticketId);

  // Checked here so a wrong ID is a clear 422. The composite foreign keys
  // would reject another workspace's member or team regardless.
  if (input.assigneeId) {
    // The new owner must be someone who can see it: on this desk and, for an
    // employee request, on its service.
    const member = await tx.query<{ ok: boolean }>(
      "SELECT staff_can_see($2, t.desk, t.service_id, t.confidential) AS ok FROM tickets t WHERE t.id = $1",
      [input.ticketId, input.assigneeId],
    );
    if (!member.rows[0]?.ok) {
      throw new DomainError(422, "unknown_assignee", "That person is not an active member of this workspace.");
    }
  }
  if (input.teamId) {
    const team = await tx.query("SELECT 1 FROM teams WHERE id = $1", [input.teamId]);
    if (team.rowCount === 0) {
      throw new DomainError(422, "unknown_team", "That team does not exist in this workspace.");
    }
  }

  await tx.query(
    `UPDATE tickets
        SET assignee_id = CASE WHEN $2::boolean THEN $3::uuid ELSE assignee_id END,
            team_id = CASE WHEN $4::boolean THEN $5::uuid ELSE team_id END,
            version = version + 1,
            updated_at = now()
      WHERE id = $1`,
    [
      input.ticketId,
      input.assigneeId !== undefined,
      input.assigneeId ?? null,
      input.teamId !== undefined,
      input.teamId ?? null,
    ],
  );
  // Someone handed a ticket to a teammate: tell the teammate. Nobody is emailed
  // about a ticket they took themselves.
  if (input.assigneeId && input.assigneeId !== input.actorMembershipId) {
    await tx.query("SELECT add_activity($1, 'assigned', $2, $3, $4, NULL, NULL, NULL, NULL)", [input.assigneeId, input.actorMembershipId, `assigned:${input.ticketId}`, input.ticketId]);
    const payload: NotifyStaffPayload = {
      workspaceId: input.workspaceId,
      membershipId: input.assigneeId,
      ticketId: input.ticketId,
      kind: "assigned",
    };
    await enqueueJob(tx, JOBS.notifyStaff, payload);
  }

  await recordEvent(
    tx,
    input.workspaceId,
    input.ticketId,
    "ticket.assigned",
    { type: "staff", id: input.actorMembershipId },
    {
      ...(input.assigneeId !== undefined ? { assignee_id: input.assigneeId } : {}),
      ...(input.teamId !== undefined ? { team_id: input.teamId } : {}),
    },
  );
}

/**
 * Says how pressing a request is. Raising it can bring its due times forward
 * (the database does that, by the workspace's targets); nothing pushes them back.
 */
export async function setPriority(tx: Tx, input: { workspaceId: string; ticketId: string; membershipId: string; priority: Priority }): Promise<void> {
  await lockTicket(tx, input.ticketId);
  const changed = await tx.query<{ was: Priority }>(
    `UPDATE tickets t SET priority = $2, version = version + 1, updated_at = now()
       FROM (SELECT priority AS was FROM tickets WHERE id = $1) before
      WHERE t.id = $1 AND t.priority <> $2
  RETURNING before.was`,
    [input.ticketId, input.priority],
  );
  if (!changed.rows[0]) return;
  await recordEvent(tx, input.workspaceId, input.ticketId, "ticket.priority_changed", { type: "staff", id: input.membershipId }, {
    from: changed.rows[0].was,
    to: input.priority,
  });
}

export async function resolveTicket(
  tx: Tx,
  workspaceId: string,
  ticketId: string,
  membershipId: string,
  resolutionReason: string,
): Promise<void> {
  const ticket = await lockTicket(tx, ticketId);
  if (ticket.status !== "open") {
    throw new DomainError(409, "ticket_not_open", "Only an open ticket can be resolved.");
  }
  await tx.query(
    `UPDATE tickets t
        SET status = 'resolved',
            resolved_at = now(),
            resolution_reason = $2,
            reopen_until = now() + make_interval(days => w.reopen_window_days),
            next_response_due_at = NULL,
            resolution_remaining_minutes = NULL,
            version = t.version + 1,
            updated_at = now()
       FROM workspaces w
      WHERE t.id = $1 AND w.id = t.workspace_id`,
    [ticketId, resolutionReason],
  );
  await recordEvent(tx, workspaceId, ticketId, "ticket.resolved", { type: "staff", id: membershipId }, {
    resolution_reason: resolutionReason,
  });
}

/** Events after a cursor, oldest first. The cursor is opaque to clients. */
export async function listEvents(tx: Tx, after: string) {
  const { rows } = await tx.query<{ id: string; ticket_id: string; type: string; data: unknown; created_at: Date }>(
    `SELECT id, ticket_id, type, data, created_at
       FROM ticket_events
      WHERE id > $1::bigint
      ORDER BY id
      LIMIT 200`,
    [after],
  );
  const last = rows[rows.length - 1];
  return { events: rows, cursor: last ? last.id : after };
}
