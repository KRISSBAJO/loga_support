import {
  encryptSecret,
  enqueueJob,
  JOBS,
  parseWebhookUrl,
  randomToken,
  resolveWebhookTarget,
  WEBHOOK_EVENTS,
  WebhookTargetError,
  type DeliverWebhookPayload,
  type TargetPolicy,
  type Tx,
  type WebhookEvent,
} from "@logaxp/db";
import { DomainError, notFound } from "../lib/errors.ts";

// Outbound webhooks: a workspace's own systems are told when something happens
// to a ticket. Registering, changing and removing an endpoint are administrator
// actions and are audited. Private notes never produce an event.

interface Actor {
  workspaceId: string;
  membershipId: string;
}

export const MAX_ENDPOINTS = 10;

async function audit(tx: Tx, actor: Actor, action: string, id: string, data: object = {}) {
  await tx.query(
    `INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data)
     VALUES ($1, 'staff', $2, $3, 'webhook_endpoint', $4, $5)`,
    [actor.workspaceId, actor.membershipId, action, id, JSON.stringify(data)],
  );
}

/** Checks the address as written and where it currently points. Says why, when it refuses. */
async function checkedUrl(raw: string, policy: TargetPolicy): Promise<string> {
  try {
    const url = parseWebhookUrl(raw.trim(), policy);
    await resolveWebhookTarget(url, policy);
    return url.toString();
  } catch (error) {
    if (error instanceof WebhookTargetError) throw new DomainError(422, "invalid_webhook_url", error.message);
    throw error;
  }
}

function checkedEvents(events: string[]): WebhookEvent[] {
  const known = new Set<string>(WEBHOOK_EVENTS.map((event) => event.type));
  const chosen = [...new Set(events)];
  const unknown = chosen.find((event) => !known.has(event));
  if (unknown) throw new DomainError(422, "unknown_event", `“${unknown}” is not an event.`);
  if (chosen.length === 0) throw new DomainError(422, "no_events", "Choose at least one event.");
  return chosen as WebhookEvent[];
}

export async function webhooksOverview(tx: Tx) {
  const endpoints = await tx.query<{
    id: string;
    url: string;
    description: string | null;
    events: string[];
    created_at: Date;
    disabled_at: Date | null;
  }>("SELECT id, url, description, events, created_at, disabled_at FROM webhook_endpoints ORDER BY created_at");
  const deliveries = await tx.query<{
    id: string;
    endpoint_id: string;
    event_type: string;
    status: string;
    attempts: number;
    last_status_code: number | null;
    last_error: string | null;
    created_at: Date;
    delivered_at: Date | null;
  }>(
    `SELECT id, endpoint_id, event_type, status, attempts, last_status_code, last_error, created_at, delivered_at
       FROM (SELECT d.*, row_number() OVER (PARTITION BY endpoint_id ORDER BY created_at DESC, id) AS recent
               FROM webhook_deliveries d) ranked
      WHERE recent <= 10
      ORDER BY created_at DESC`,
  );
  return {
    events: WEBHOOK_EVENTS,
    endpoints: endpoints.rows.map(({ disabled_at, ...endpoint }) => ({
      ...endpoint,
      enabled: disabled_at === null,
      deliveries: deliveries.rows
        .filter((delivery) => delivery.endpoint_id === endpoint.id)
        .map(({ endpoint_id: _endpoint, ...delivery }) => delivery),
    })),
  };
}

export interface EndpointInput {
  url: string;
  description?: string | null | undefined;
  events: string[];
}

/** Registers an endpoint. Its signing secret is returned once and stored encrypted. */
export async function createEndpoint(tx: Tx, actor: Actor, input: EndpointInput, policy: TargetPolicy, secretsKey: string) {
  const count = await tx.query<{ count: number }>("SELECT count(*)::int AS count FROM webhook_endpoints");
  if (count.rows[0]!.count >= MAX_ENDPOINTS) {
    throw new DomainError(422, "too_many_endpoints", `A workspace can have up to ${MAX_ENDPOINTS} webhook endpoints.`);
  }
  const url = await checkedUrl(input.url, policy);
  const events = checkedEvents(input.events);
  const secret = `whsec_${randomToken(32)}`;
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO webhook_endpoints (workspace_id, url, description, events, secret_ciphertext, created_by_membership_id)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [actor.workspaceId, url, input.description ?? null, events, encryptSecret(secret, secretsKey), actor.membershipId],
  );
  const id = rows[0]!.id;
  await audit(tx, actor, "webhook.created", id, { url, events });
  return { id, secret };
}

export async function updateEndpoint(
  tx: Tx,
  actor: Actor,
  endpointId: string,
  change: { url?: string | undefined; description?: string | null | undefined; events?: string[] | undefined; enabled?: boolean | undefined },
  policy: TargetPolicy,
): Promise<void> {
  const found = await tx.query("SELECT 1 FROM webhook_endpoints WHERE id = $1 FOR UPDATE", [endpointId]);
  if (found.rowCount === 0) throw notFound("Webhook endpoint");
  if (change.url !== undefined) {
    await tx.query("UPDATE webhook_endpoints SET url = $2 WHERE id = $1", [endpointId, await checkedUrl(change.url, policy)]);
  }
  if (change.events !== undefined) {
    await tx.query("UPDATE webhook_endpoints SET events = $2 WHERE id = $1", [endpointId, checkedEvents(change.events)]);
  }
  if (change.description !== undefined) {
    await tx.query("UPDATE webhook_endpoints SET description = $2 WHERE id = $1", [endpointId, change.description]);
  }
  if (change.enabled !== undefined) {
    await tx.query("UPDATE webhook_endpoints SET disabled_at = CASE WHEN $2::boolean THEN NULL ELSE COALESCE(disabled_at, now()) END WHERE id = $1", [
      endpointId,
      change.enabled,
    ]);
  }
  await audit(tx, actor, "webhook.updated", endpointId, { fields: Object.keys(change) });
}

export async function deleteEndpoint(tx: Tx, actor: Actor, endpointId: string): Promise<void> {
  const removed = await tx.query("DELETE FROM webhook_endpoints WHERE id = $1", [endpointId]);
  if (removed.rowCount === 0) throw notFound("Webhook endpoint");
  await audit(tx, actor, "webhook.deleted", endpointId);
}

async function queueDelivery(
  tx: Tx,
  workspaceId: string,
  endpointId: string,
  event: string,
  ticketId: string | null,
  messageId: string | null,
): Promise<string> {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO webhook_deliveries (workspace_id, endpoint_id, event_type, ticket_id, message_id)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [workspaceId, endpointId, event, ticketId, messageId],
  );
  const id = rows[0]!.id;
  await enqueueJob(tx, JOBS.deliverWebhook, { workspaceId, deliveryId: id } satisfies DeliverWebhookPayload);
  return id;
}

/** Sends a harmless `ping`, so an administrator can see their endpoint receive and verify a delivery. */
export async function sendTestDelivery(tx: Tx, actor: Actor, endpointId: string): Promise<{ id: string }> {
  const found = await tx.query("SELECT 1 FROM webhook_endpoints WHERE id = $1", [endpointId]);
  if (found.rowCount === 0) throw notFound("Webhook endpoint");
  return { id: await queueDelivery(tx, actor.workspaceId, endpointId, "ping", null, null) };
}

/** Puts a delivery back in the queue with its attempts starting again. */
export async function retryDelivery(tx: Tx, actor: Actor, deliveryId: string): Promise<void> {
  const reset = await tx.query(
    "UPDATE webhook_deliveries SET status = 'pending', last_error = NULL WHERE id = $1 AND status <> 'pending'",
    [deliveryId],
  );
  if (reset.rowCount === 0) throw notFound("Delivery");
  await enqueueJob(tx, JOBS.deliverWebhook, { workspaceId: actor.workspaceId, deliveryId } satisfies DeliverWebhookPayload);
}

/**
 * Called for every ticket event. Works out whether it is one a workspace can
 * subscribe to and, if any endpoint wants it, queues a delivery in the same
 * transaction as the change itself. An internal note is never an event.
 */
export async function queueWebhooksForEvent(
  tx: Tx,
  workspaceId: string,
  ticketId: string,
  type: string,
  actor: { type: string },
  data: Record<string, unknown>,
): Promise<void> {
  let event: WebhookEvent | null = null;
  if (type === "ticket.created" || type === "ticket.assigned" || type === "ticket.resolved" || type === "ticket.reopened") {
    event = type;
  } else if (type === "message.created" && data.visibility === "public") {
    event = actor.type === "staff" ? "ticket.reply_sent" : actor.type === "contact" ? "ticket.customer_replied" : null;
  }
  if (!event) return;
  // Employee requests stay inside the company's own walls.
  const customerDesk = await tx.query("SELECT 1 FROM tickets WHERE id = $1 AND desk = 'customer'", [ticketId]);
  if (customerDesk.rowCount === 0) return;

  const endpoints = await tx.query<{ id: string }>(
    "SELECT id FROM webhook_endpoints WHERE disabled_at IS NULL AND $1 = ANY(events)",
    [event],
  );
  const messageId = typeof data.message_id === "string" ? data.message_id : null;
  for (const endpoint of endpoints.rows) {
    await queueDelivery(tx, workspaceId, endpoint.id, event, ticketId, messageId);
  }
}
