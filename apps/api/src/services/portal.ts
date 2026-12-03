import { runAutomations } from "@logaxp/db";
import { enqueueJob, JOBS, type NotifyStaffPayload, type Tx } from "@logaxp/db";
import type { CustomerContext } from "../lib/portalAuth.ts";
import { DomainError, notFound } from "../lib/errors.ts";
import { attachmentsByMessage, linkAttachments } from "./attachments.ts";
import {
  createTicket,
  customerStatus,
  recordEvent,
  type ContextValue,
  type CreatedTicket,
  type TicketStatus,
  type WaitingOn,
} from "./tickets.ts";

// What a customer can see and do. Two rules hold in every query here:
//   * only the customer's own requests (OWNED_BY_CUSTOMER), and
//   * only public messages. Team-only notes, owners, queues and deadlines
//     never leave the agent desk.

/**
 * A request belongs to the signed-in customer if it was filed by their
 * contact, or, when they signed in by proving an email address, by any contact
 * with that address. Expects the ticket as `t`, its contact as `c`, and the
 * parameters (contact ID, verified email) at the given positions.
 */
const ownedByCustomer = (contactParam: number, emailParam: number) =>
  `(t.contact_id = $${contactParam}
    OR ($${emailParam}::citext IS NOT NULL AND c.email = $${emailParam}::citext AND c.erased_at IS NULL))`;

export interface TicketState {
  status: TicketStatus;
  waiting_on: WaitingOn;
  first_response_at: Date | null;
  reopen_until: Date | null;
}

/** A resolved request can be reopened by replying, until its reopen window ends. */
export function replyState(ticket: TicketState): { can_reply: boolean; reply_reopens: boolean } {
  if (ticket.status === "open") return { can_reply: true, reply_reopens: false };
  const reopenable =
    ticket.status === "resolved" && ticket.reopen_until !== null && ticket.reopen_until.getTime() > Date.now();
  return { can_reply: reopenable, reply_reopens: reopenable };
}

export async function listRequests(tx: Tx, customer: CustomerContext) {
  const { rows } = await tx.query<
    TicketState & { reference: string; subject: string; created_at: Date; updated_at: Date; latest_message: string | null }
  >(
    `SELECT t.reference, t.subject, t.status, t.waiting_on, t.first_response_at, t.reopen_until,
            t.created_at, t.updated_at, left(latest.body, 200) AS latest_message
       FROM tickets t
       JOIN contacts c ON c.workspace_id = t.workspace_id AND c.id = t.contact_id
       LEFT JOIN LATERAL (
         SELECT m.body
           FROM messages m
          WHERE m.workspace_id = t.workspace_id AND m.ticket_id = t.id AND m.visibility = 'public'
          ORDER BY m.seq DESC
          LIMIT 1
       ) latest ON true
      WHERE ${ownedByCustomer(1, 2)}
      ORDER BY (t.status = 'open' AND t.waiting_on = 'customer') DESC, t.updated_at DESC
      LIMIT 100`,
    [customer.contactId, customer.verifiedEmail],
  );
  return rows.map((row) => ({
    reference: row.reference,
    subject: row.subject,
    customer_status: customerStatus(row),
    latest_message: row.latest_message,
    created_at: row.created_at,
    updated_at: row.updated_at,
  }));
}

export async function getRequest(tx: Tx, customer: CustomerContext, reference: string) {
  const found = await tx.query<TicketState & { id: string; reference: string; subject: string; created_at: Date }>(
    `SELECT t.id, t.reference, t.subject, t.status, t.waiting_on, t.first_response_at, t.reopen_until, t.created_at
       FROM tickets t
       JOIN contacts c ON c.workspace_id = t.workspace_id AND c.id = t.contact_id
      WHERE t.reference = $3 AND ${ownedByCustomer(1, 2)}`,
    [customer.contactId, customer.verifiedEmail, reference],
  );
  const ticket = found.rows[0];
  if (!ticket) throw notFound("Request");

  const messages = await tx.query<{
    id: string;
    author_type: string;
    author_name: string | null;
    channel: string;
    body: string | null;
    redacted: boolean;
    created_at: Date;
  }>(
    `SELECT m.id, m.author_type, m.channel, sm.display_name AS author_name, m.body,
            (m.redacted_at IS NOT NULL) AS redacted, m.created_at
       FROM messages m
       LEFT JOIN staff_memberships sm ON sm.workspace_id = m.workspace_id AND sm.id = m.author_membership_id
      WHERE m.ticket_id = $1 AND m.visibility = 'public'
      ORDER BY m.seq`,
    [ticket.id],
  );

  const agentName = messages.rows.some((message) => message.channel === "ai_agent")
    ? ((await tx.query<{ name: string }>("SELECT name FROM ai_agents")).rows[0]?.name ?? "Assistant")
    : null;

  // Only files on the public messages listed above.
  const files = await attachmentsByMessage(tx, messages.rows.map((message) => message.id));

  return {
    reference: ticket.reference,
    subject: ticket.subject,
    customer_status: customerStatus(ticket),
    created_at: ticket.created_at,
    ...replyState(ticket),
    messages: messages.rows.map((message) => ({
      id: message.id,
      from: message.author_type === "contact" ? ("you" as const) : ("team" as const),
      // The AI agent answers under the name the company gave it, and says it is AI.
      author_name: message.author_type === "staff" ? message.author_name : message.channel === "ai_agent" ? agentName : null,
      ai: message.channel === "ai_agent",
      body: message.body,
      redacted: message.redacted,
      created_at: message.created_at,
      attachments: files.get(message.id) ?? [],
    })),
  };
}

export interface CustomerReplyInput {
  workspaceId: string;
  /** A ticket the caller has locked and has established belongs to this customer. */
  ticket: TicketState & { id: string };
  contactId: string;
  body: string;
  channel: "portal" | "widget" | "email" | "whatsapp" | "api" | "messenger" | "instagram" | "telegram" | "sms" | "phone";
  attachmentIds?: string[] | undefined;
}

/**
 * Adds a customer's reply, whichever channel it arrived on, and hands the
 * request back to the team. Replying to a resolved request inside its reopen
 * window reopens it; after that the request is closed and the reply is refused.
 */
export async function addCustomerReply(tx: Tx, input: CustomerReplyInput): Promise<{ id: string; reopened: boolean }> {
  const { ticket } = input;
  const state = replyState(ticket);
  if (!state.can_reply) {
    throw new DomainError(409, "request_closed", "This request is closed. Please start a new request.");
  }

  const inserted = await tx.query<{ id: string }>(
    `INSERT INTO messages (workspace_id, ticket_id, author_type, author_contact_id, channel, visibility, body)
     VALUES ($1, $2, 'contact', $3, $4, 'public', $5)
     RETURNING id`,
    [input.workspaceId, ticket.id, input.contactId, input.channel, input.body],
  );
  const messageId = inserted.rows[0]!.id;
  await linkAttachments(tx, {
    ticketId: ticket.id,
    messageId,
    attachmentIds: input.attachmentIds,
    uploader: { type: "contact", contactId: input.contactId },
  });

  // The team owes the next response, on the workspace's response target.
  const updated = await tx.query<{ assignee_id: string | null }>(
    `UPDATE tickets t
        SET status = 'open',
            waiting_on = 'team',
            resolved_at = NULL,
            reopen_until = NULL,
            resolution_reason = NULL,
            next_response_due_at = add_business_minutes(now(), (SELECT rule.response_minutes FROM sla_target_for(t.team_id, t.priority) AS rule)),
            response_breached_at = NULL,
            resolution_due_at = CASE
              WHEN t.status <> 'open' THEN add_business_minutes(now(), (SELECT rule.resolution_minutes FROM sla_target_for(t.team_id, t.priority) AS rule))
              WHEN t.resolution_due_at IS NOT NULL THEN t.resolution_due_at
              WHEN t.resolution_remaining_minutes IS NOT NULL THEN add_business_minutes(now(), greatest(t.resolution_remaining_minutes, 1))
              ELSE NULL END,
            resolution_remaining_minutes = NULL,
            resolution_breached_at = CASE WHEN t.status <> 'open' THEN NULL ELSE t.resolution_breached_at END,
            version = t.version + 1,
            updated_at = now()
       FROM workspaces w
      WHERE t.id = $1 AND w.id = t.workspace_id
      RETURNING t.assignee_id`,
    [ticket.id],
  );
  // The ticket's owner hears that their customer answered.
  const assigneeId = updated.rows[0]?.assignee_id;
  if (assigneeId) {
    const payload: NotifyStaffPayload = {
      workspaceId: input.workspaceId,
      membershipId: assigneeId,
      ticketId: ticket.id,
      kind: "customer_reply",
    };
    await enqueueJob(tx, JOBS.notifyStaff, payload);
  }

  const actor = { type: "contact" as const, id: input.contactId };
  if (state.reply_reopens) await recordEvent(tx, input.workspaceId, ticket.id, "ticket.reopened", actor);
  await recordEvent(tx, input.workspaceId, ticket.id, "message.created", actor, {
    message_id: messageId,
    visibility: "public",
    channel: input.channel,
  });
  // The desk's rules for a customer's reply, in this same transaction.
  await runAutomations(tx, input.workspaceId, ticket.id, "customer_replied");
  return { id: messageId, reopened: state.reply_reopens };
}

/** A reply written in the help center. */
export async function postCustomerMessage(
  tx: Tx,
  customer: CustomerContext,
  reference: string,
  body: string,
  attachmentIds?: string[],
): Promise<{ id: string; reopened: boolean }> {
  const found = await tx.query<TicketState & { id: string }>(
    `SELECT t.id, t.status, t.waiting_on, t.first_response_at, t.reopen_until
       FROM tickets t
       JOIN contacts c ON c.workspace_id = t.workspace_id AND c.id = t.contact_id
      WHERE t.reference = $3 AND ${ownedByCustomer(1, 2)}
        FOR UPDATE OF t`,
    [customer.contactId, customer.verifiedEmail, reference],
  );
  const ticket = found.rows[0];
  if (!ticket) throw notFound("Request");
  return addCustomerReply(tx, {
    workspaceId: customer.workspaceId,
    ticket,
    contactId: customer.contactId,
    body,
    channel: customer.embedded ? "widget" : "portal",
    attachmentIds,
  });
}

/** The verified context the customer arrived with, waiting for their request. */
export async function pendingContext(tx: Tx, customer: CustomerContext) {
  const session = await tx.query<{ pending_context: Record<string, ContextValue> | null; captured_at: Date | null }>(
    "SELECT pending_context, pending_context_captured_at AS captured_at FROM portal_sessions WHERE id = $1",
    [customer.sessionId],
  );
  const row = session.rows[0];
  if (!row?.pending_context || !row.captured_at) return null;

  const labels = await tx.query<{ key: string; label: string }>(
    "SELECT key, label FROM context_field_definitions WHERE application_id = $1 ORDER BY position, key",
    [customer.applicationId],
  );
  const context = row.pending_context;
  return {
    captured_at: row.captured_at,
    fields: labels.rows
      .filter((definition) => definition.key in context)
      .map((definition) => ({ key: definition.key, label: definition.label, value: context[definition.key]! })),
  };
}

/** Files a new request, attaching and consuming the session's pending context. */
export async function createRequest(
  tx: Tx,
  customer: CustomerContext,
  input: { subject: string; body: string; attachmentIds?: string[] | undefined },
): Promise<CreatedTicket> {
  const session = await tx.query<{ pending_context: Record<string, ContextValue> | null; captured_at: Date | null }>(
    `SELECT pending_context, pending_context_captured_at AS captured_at
       FROM portal_sessions
      WHERE id = $1
        FOR UPDATE`,
    [customer.sessionId],
  );
  const pending = session.rows[0];

  const ticket = await createTicket(tx, {
    workspaceId: customer.workspaceId,
    applicationId: customer.applicationId,
    environmentId: customer.environmentId,
    customer: { contactId: customer.contactId },
    subject: input.subject,
    body: input.body,
    verifiedContext: pending?.pending_context ?? undefined,
    contextSource: "identity_token",
    contextCapturedAt: pending?.captured_at ?? undefined,
    channel: customer.embedded ? "widget" : "portal",
    actor: { type: "contact", id: customer.contactId },
    attachments: { ids: input.attachmentIds ?? [], uploader: { type: "contact", contactId: customer.contactId } },
  });

  await tx.query(
    "UPDATE portal_sessions SET pending_context = NULL, pending_context_captured_at = NULL WHERE id = $1",
    [customer.sessionId],
  );
  return ticket;
}
