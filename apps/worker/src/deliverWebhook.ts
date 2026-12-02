import {
  decryptSecret,
  parseWebhookUrl,
  postWebhook,
  resolveWebhookTarget,
  signWebhook,
  WEBHOOK_SIGNATURE_HEADER,
  withWorkspace,
  type DeliverWebhookPayload,
  type Pool,
  type TargetPolicy,
  type Tx,
} from "@logaxp/db";

/** After this many tries a delivery is marked failed. With the queue's backoff that is roughly an hour and a half. */
export const WEBHOOK_MAX_ATTEMPTS = 8;

export interface WebhookDeps {
  secretsKey: string;
  policy: TargetPolicy;
}

type Outcome = "delivered" | "retry" | "failed" | "skipped";

/** The ticket as it is now. Built at send time, so erased or redacted text is never sent. */
async function ticketData(tx: Tx, ticketId: string, messageId: string | null) {
  const ticket = await tx.query<{
    id: string;
    reference: string;
    subject: string;
    status: string;
    waiting_on: string;
    category: string | null;
    resolution_reason: string | null;
    created_at: Date;
    updated_at: Date;
    reopen_until: Date | null;
    team_id: string | null;
    team_name: string | null;
    assignee_id: string | null;
    assignee_name: string | null;
    application: string;
    environment: string;
    customer_name: string | null;
    customer_email: string | null;
    external_user_id: string | null;
    custom_fields: Record<string, string | number | boolean>;
  }>(
    `SELECT t.id, t.reference, t.subject, t.status, t.waiting_on, t.category, t.resolution_reason, t.created_at, t.updated_at, t.reopen_until,
            t.team_id, tm.name AS team_name, t.assignee_id, m.display_name AS assignee_name,
            a.slug AS application, e.name AS environment,
            c.display_name AS customer_name, c.email::text AS customer_email, t.custom_fields,
            (SELECT i.external_user_id FROM contact_identities i
              WHERE i.contact_id = t.contact_id AND i.application_id = t.application_id LIMIT 1) AS external_user_id
       FROM tickets t
       JOIN applications a ON a.id = t.application_id
       JOIN environments e ON e.id = t.environment_id
       JOIN contacts c ON c.id = t.contact_id
       LEFT JOIN teams tm ON tm.id = t.team_id
       LEFT JOIN staff_memberships m ON m.id = t.assignee_id
      WHERE t.id = $1`,
    [ticketId],
  );
  const row = ticket.rows[0];
  if (!row) return null;

  const data: Record<string, unknown> = {
    ticket: {
      id: row.id,
      reference: row.reference,
      subject: row.subject,
      status: row.status,
      waiting_on: row.waiting_on,
      category: row.category,
      resolution_reason: row.resolution_reason,
      application: row.application,
      environment: row.environment,
      queue: row.team_id ? { id: row.team_id, name: row.team_name } : null,
      assignee: row.assignee_id ? { id: row.assignee_id, name: row.assignee_name } : null,
      customer: { external_user_id: row.external_user_id, name: row.customer_name, email: row.customer_email },
      fields: row.custom_fields,
      created_at: row.created_at,
      updated_at: row.updated_at,
      reopen_until: row.reopen_until,
    },
  };

  if (messageId) {
    // Public messages only: whatever the delivery row says, a note cannot leave this way.
    const message = await tx.query<{ id: string; author_type: string; body: string | null; redacted_at: Date | null; created_at: Date }>(
      "SELECT id, author_type, body, redacted_at, created_at FROM messages WHERE id = $1 AND ticket_id = $2 AND visibility = 'public'",
      [messageId, ticketId],
    );
    const found = message.rows[0];
    if (found) {
      data.message = {
        id: found.id,
        from: found.author_type === "contact" ? "customer" : "agent",
        body: found.body,
        redacted: found.redacted_at !== null,
        created_at: found.created_at,
      };
    }
  }
  return data;
}

/**
 * Sends one delivery, signed, to an address checked at this moment. Returns
 * "retry" when it should be tried again later; the caller turns that into a
 * failed job so the queue backs off.
 */
export async function deliverWebhook(
  pool: Pool,
  deps: WebhookDeps,
  payload: DeliverWebhookPayload,
  attempt: number,
): Promise<Outcome> {
  const loaded = await withWorkspace(pool, payload.workspaceId, async (tx) => {
    const { rows } = await tx.query<{
      event_type: string;
      ticket_id: string | null;
      message_id: string | null;
      created_at: Date;
      url: string;
      secret_ciphertext: string;
      disabled_at: Date | null;
      in_scope: boolean;
    }>(
      `SELECT d.event_type, d.ticket_id, d.message_id, d.created_at, e.url, e.secret_ciphertext, e.disabled_at,
              (d.ticket_id IS NULL OR e.environment_id IS NULL OR e.environment_id = t.environment_id) IS TRUE AS in_scope
         FROM webhook_deliveries d
         JOIN webhook_endpoints e ON e.id = d.endpoint_id
         LEFT JOIN tickets t ON t.id = d.ticket_id
        WHERE d.id = $1 AND d.status = 'pending'`,
      [payload.deliveryId],
    );
    const delivery = rows[0];
    if (!delivery) return null;
    const data = !delivery.in_scope ? null : delivery.ticket_id
      ? await ticketData(tx, delivery.ticket_id, delivery.message_id)
      : { message: "This is a test delivery. Your endpoint is receiving and can verify the signature." };
    return { delivery, data };
  });
  // Already delivered, or the endpoint was removed: nothing to do.
  if (!loaded) return "skipped";
  const { delivery, data } = loaded;

  const finish = (status: "delivered" | "failed" | "pending", code: number | null, error: string | null) =>
    withWorkspace(pool, payload.workspaceId, (tx) =>
      tx.query(
        `UPDATE webhook_deliveries
            SET status = $2, attempts = attempts + 1, last_status_code = $3, last_error = $4,
                delivered_at = CASE WHEN $2 = 'delivered' THEN now() ELSE delivered_at END
          WHERE id = $1`,
        [payload.deliveryId, status, code, error],
      ),
    );

  if (delivery.disabled_at) {
    await finish("failed", null, "The endpoint is turned off.");
    return "failed";
  }
  if (!delivery.in_scope) {
    await finish("failed", null, "This request is outside the endpoint's application environment.");
    return "failed";
  }

  const body = JSON.stringify({ id: payload.deliveryId, type: delivery.event_type, created_at: delivery.created_at, data });
  let code: number | null = null;
  let problem: string;
  try {
    const url = parseWebhookUrl(delivery.url, deps.policy);
    const target = await resolveWebhookTarget(url, deps.policy);
    const response = await postWebhook(
      url,
      target,
      {
        "content-type": "application/json",
        "user-agent": "LogaSupport-Webhooks/1",
        "logasupport-event": delivery.event_type,
        "logasupport-delivery": payload.deliveryId,
        [WEBHOOK_SIGNATURE_HEADER]: signWebhook(decryptSecret(delivery.secret_ciphertext, deps.secretsKey), body, Math.floor(Date.now() / 1000)),
      },
      body,
    );
    if (response.status >= 200 && response.status < 300) {
      await finish("delivered", response.status, null);
      return "delivered";
    }
    code = response.status;
    problem = `Your endpoint answered ${response.status}. It must answer with a 2xx status.`;
  } catch (error) {
    problem = error instanceof Error ? error.message : "The delivery could not be sent.";
  }

  const givingUp = attempt >= WEBHOOK_MAX_ATTEMPTS;
  await finish(givingUp ? "failed" : "pending", code, problem.slice(0, 500));
  return givingUp ? "failed" : "retry";
}
