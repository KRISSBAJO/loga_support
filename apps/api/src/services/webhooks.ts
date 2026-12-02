import {
  encryptSecret,
  enqueueJob,
  JOBS,
  parseWebhookUrl,
  queueDelivery,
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
    environment_id: string | null;
    created_at: Date;
    disabled_at: Date | null;
  }>("SELECT id, url, description, events, environment_id, created_at, disabled_at FROM webhook_endpoints ORDER BY created_at");
  const environments = await tx.query<{ id: string; application: string; name: string }>(
    `SELECT e.id, a.name AS application, e.name FROM environments e
      JOIN applications a ON a.id = e.application_id WHERE a.slug <> 'employee-portal'
      ORDER BY a.name, e.name`,
  );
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
    environments: environments.rows,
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
  environment_id?: string | null | undefined;
}

async function checkedEnvironment(tx: Tx, id: string | null | undefined) {
  if (id == null) return null;
  const result = await tx.query(
    `SELECT 1 FROM environments e JOIN applications a ON a.id = e.application_id
      WHERE e.id = $1 AND a.slug <> 'employee-portal'`,
    [id],
  );
  if (!result.rowCount) throw new DomainError(422, "invalid_environment", "Choose an environment in this workspace.");
  return id;
}

/** Registers an endpoint. Its signing secret is returned once and stored encrypted. */
export async function createEndpoint(tx: Tx, actor: Actor, input: EndpointInput, policy: TargetPolicy, secretsKey: string) {
  const count = await tx.query<{ count: number }>("SELECT count(*)::int AS count FROM webhook_endpoints");
  if (count.rows[0]!.count >= MAX_ENDPOINTS) {
    throw new DomainError(422, "too_many_endpoints", `A workspace can have up to ${MAX_ENDPOINTS} webhook endpoints.`);
  }
  const url = await checkedUrl(input.url, policy);
  const events = checkedEvents(input.events);
  const environmentId = await checkedEnvironment(tx, input.environment_id);
  const secret = `whsec_${randomToken(32)}`;
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO webhook_endpoints (workspace_id, url, description, events, secret_ciphertext, created_by_membership_id, environment_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [actor.workspaceId, url, input.description ?? null, events, encryptSecret(secret, secretsKey), actor.membershipId, environmentId],
  );
  const id = rows[0]!.id;
  await audit(tx, actor, "webhook.created", id, { url, events, environment_id: environmentId });
  return { id, secret };
}

export async function updateEndpoint(
  tx: Tx,
  actor: Actor,
  endpointId: string,
  change: Partial<EndpointInput> & { enabled?: boolean | undefined },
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
  if (change.environment_id !== undefined) {
    await tx.query("UPDATE webhook_endpoints SET environment_id = $2 WHERE id = $1", [
      endpointId, await checkedEnvironment(tx, change.environment_id),
    ]);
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

// Queued for every ticket event. It lives in the shared package, because automation run by the worker records events too.
export { queueWebhooksForEvent } from "@logaxp/db";
