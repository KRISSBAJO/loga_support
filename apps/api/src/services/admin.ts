import { createHash } from "node:crypto";
import type { Tx } from "@logaxp/db";
import { DomainError, notFound } from "../lib/errors.ts";
import { deleteAttachments } from "./attachments.ts";
import { encryptSecret, generateApiKey, hashToken, randomToken } from "../lib/secrets.ts";
import { routeTicket } from "./tickets.ts";
import { categoryKey } from "./team.ts";

// What a workspace administrator can do: manage a connected application's
// credentials and declared context fields, see whether the integration is
// working, and erase a customer's data. Every change writes an audit entry.

interface Actor {
  workspaceId: string;
  membershipId: string;
}

async function audit(
  tx: Tx,
  actor: Actor,
  action: string,
  target: { type: string; id: string },
  data: Record<string, unknown> = {},
): Promise<void> {
  await tx.query(
    `INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data)
     VALUES ($1, 'staff', $2, $3, $4, $5, $6)`,
    [actor.workspaceId, actor.membershipId, action, target.type, target.id, JSON.stringify(data)],
  );
}

// --- Overview ------------------------------------------------------------------

const gatherPluxTopics = [
  ["gatherplux_payment", "Payments and refunds"],
  ["gatherplux_tickets", "Tickets and bookings"],
  ["gatherplux_account", "Account and sign-in"],
  ["gatherplux_organizing", "Hosting and event services"],
  ["gatherplux_other", "Other questions"],
] as const;

interface ApplicationTopic {
  key: string;
  label: string;
  queue_id: string | null;
  visible: boolean;
  position: number;
}

export async function applicationSupportTopics(tx: Tx, applicationId: string) {
  const app = (await tx.query<{ slug: string }>(
    "SELECT slug FROM applications WHERE id = $1 AND slug <> 'employee-portal' AND COALESCE(current_desk(), 'customer') = 'customer'", [applicationId],
  )).rows[0];
  if (!app) throw notFound("Application");
  const { rows } = await tx.query<ApplicationTopic>(
    `SELECT category AS key, topic_label AS label, team_id AS queue_id, topic_visible AS visible, topic_position AS position
       FROM routing_rules WHERE application_id = $1 AND topic_label IS NOT NULL`, [applicationId],
  );
  if (app.slug === "gatherplux") {
    const existing = new Set(rows.map((topic) => topic.key));
    for (const [position, [key, label]] of gatherPluxTopics.entries()) {
      if (!existing.has(key)) rows.push({ key, label, position, visible: true, queue_id: await routeTicket(tx, applicationId, key) });
    }
  }
  return rows.sort((first, second) => first.position - second.position || first.label.localeCompare(second.label) || first.key.localeCompare(second.key));
}

export async function saveApplicationSupportTopic(
  tx: Tx,
  actor: Actor,
  applicationId: string,
  topic: { key?: string | undefined; label: string; queue_id: string; visible: boolean; position: number },
) {
  await tx.query("SELECT id FROM applications WHERE id = $1 FOR UPDATE", [applicationId]);
  const topics = await applicationSupportTopics(tx, applicationId);
  const key = topic.key ?? categoryKey(topic.label.normalize("NFKD").replace(/\p{M}/gu, "")) ??
    "topic_" + createHash("sha256").update(topic.label.toLowerCase()).digest("hex").slice(0, 16);
  if (topic.key && !topics.some((item) => item.key === key)) throw notFound("Support topic");
  if (!topic.key && topics.some((item) => item.key === key)) {
    throw new DomainError(409, "topic_taken", "That topic already exists. Edit it or choose a different name.");
  }
  if (!topic.key && topics.length >= 30) throw new DomainError(422, "topic_limit", "An application can have up to 30 support topics.");
  if (topic.visible && topics.some((item) => item.key !== key && item.visible && item.label.toLowerCase() === topic.label.toLowerCase())) {
    throw new DomainError(409, "topic_label_taken", "Another visible topic already has that name.");
  }
  if (!topic.visible && topics.some((item) => item.key === key && item.visible) && !topics.some((item) => item.key !== key && item.visible)) {
    throw new DomainError(422, "topic_required", "Keep at least one support topic visible.");
  }
  const queue = await tx.query("SELECT 1 FROM teams WHERE id = $1 AND desk = 'customer' FOR KEY SHARE", [topic.queue_id]);
  if (!queue.rowCount) throw notFound("Queue");
  const saved = await tx.query<{ id: string }>(
    `INSERT INTO routing_rules (workspace_id, application_id, category, team_id, topic_label, topic_visible, topic_position)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (workspace_id, application_id, category) DO UPDATE
       SET team_id = excluded.team_id, topic_label = excluded.topic_label, topic_visible = excluded.topic_visible,
           topic_position = excluded.topic_position
       WHERE $8::boolean
     RETURNING id`,
    [actor.workspaceId, applicationId, key, topic.queue_id, topic.label, topic.visible, topic.position, Boolean(topic.key)],
  );
  if (!saved.rows[0]) throw new DomainError(409, "topic_taken", "That topic key is already used by this application. Choose a different name.");
  await audit(tx, actor, "application.support_topic_saved", { type: "application", id: applicationId },
    { topic_id: saved.rows[0].id, key, label: topic.label, queue_id: topic.queue_id, visible: topic.visible, position: topic.position });
}

interface LatestEvent {
  environment_id: string;
  kind: string;
  error_code: string | null;
  error_message: string | null;
  created_at: Date;
}

/** Applications with their environments, credentials (never the secrets), fields and integration health. */
export async function applicationsOverview(tx: Tx) {
  const applications = await tx.query<{ id: string; name: string; slug: string }>(
    // The employee portal is the product's own, not a system the company connects.
    "SELECT id, name, slug FROM applications WHERE slug <> 'employee-portal' ORDER BY name",
  );
  const environments = await tx.query<{ id: string; application_id: string; name: string }>(
    "SELECT id, application_id, name FROM environments ORDER BY (name = 'production') DESC, name",
  );
  const credentials = await tx.query<{
    id: string;
    environment_id: string;
    kind: string;
    key_id: string;
    name: string | null;
    created_at: Date;
    last_used_at: Date | null;
    revoked_at: Date | null;
  }>(
    `SELECT id, environment_id, kind, key_id, name, created_at, last_used_at, revoked_at
       FROM app_credentials
      ORDER BY (revoked_at IS NOT NULL), created_at DESC`,
  );
  const fields = await tx.query<{ id: string; application_id: string; key: string; label: string; value_type: string }>(
    "SELECT id, application_id, key, label, value_type FROM context_field_definitions ORDER BY position, key",
  );
  const latest = (outcome: "success" | "failure") =>
    tx.query<LatestEvent>(
      `SELECT DISTINCT ON (environment_id) environment_id, kind, error_code, error_message, created_at
         FROM integration_events
        WHERE outcome = $1
        ORDER BY environment_id, id DESC`,
      [outcome],
    );
  const [successes, failures] = [await latest("success"), await latest("failure")];
  const lastSuccess = new Map(successes.rows.map((row) => [row.environment_id, row]));
  const lastFailure = new Map(failures.rows.map((row) => [row.environment_id, row]));

  return applications.rows.map((application) => ({
    ...application,
    context_fields: fields.rows
      .filter((field) => field.application_id === application.id)
      .map(({ id, key, label, value_type }) => ({ id, key, label, value_type })),
    environments: environments.rows
      .filter((environment) => environment.application_id === application.id)
      .map((environment) => {
        const success = lastSuccess.get(environment.id);
        const failure = lastFailure.get(environment.id);
        return {
          id: environment.id,
          name: environment.name,
          credentials: credentials.rows
            .filter((credential) => credential.environment_id === environment.id)
            .map(({ environment_id: _environment, ...credential }) => credential),
          last_success: success ? { kind: success.kind, at: success.created_at } : null,
          latest_failure: failure
            ? {
                kind: failure.kind,
                at: failure.created_at,
                code: failure.error_code,
                message: failure.error_message,
                // A failure older than the last success is history, not a current problem.
                resolved: success ? success.created_at > failure.created_at : false,
              }
            : null,
        };
      }),
  }));
}

export async function createApplication(tx: Tx, actor: Actor, name: string, slug: string) {
  const application = (await tx.query<{ id: string }>(
    `INSERT INTO applications (workspace_id, name, slug) VALUES ($1, $2, $3)
     ON CONFLICT (workspace_id, slug) DO NOTHING RETURNING id`,
    [actor.workspaceId, name, slug],
  )).rows[0];
  if (!application) throw new DomainError(409, "application_slug_taken", "An application already uses that identifier.");
  await tx.query(
    `INSERT INTO environments (workspace_id, application_id, name)
     VALUES ($1, $2, 'sandbox'), ($1, $2, 'production')`,
    [actor.workspaceId, application.id],
  );
  await audit(tx, actor, "application.created", { type: "application", id: application.id }, { name, slug });
  return { id: application.id, name, slug };
}

// --- Credentials -----------------------------------------------------------------

async function environmentOf(tx: Tx, environmentId: string) {
  const { rows } = await tx.query<{ id: string; application_id: string; name: "production" | "sandbox" }>(
    "SELECT id, application_id, name FROM environments WHERE id = $1",
    [environmentId],
  );
  const environment = rows[0];
  if (!environment) throw notFound("Environment");
  return environment;
}

/** Creates an API key. The key itself is returned once and stored only as a hash. */
export async function createApiKey(tx: Tx, actor: Actor, environmentId: string, name: string) {
  const environment = await environmentOf(tx, environmentId);
  const { key, keyId } = generateApiKey(environment.name);
  const created = await tx.query<{ id: string }>(
    `INSERT INTO app_credentials (workspace_id, application_id, environment_id, kind, key_id, secret_hash, name)
     VALUES ($1, $2, $3, 'api_key', $4, $5, $6)
     RETURNING id`,
    [actor.workspaceId, environment.application_id, environment.id, keyId, hashToken(key), name],
  );
  const id = created.rows[0]!.id;
  await audit(tx, actor, "credential.created", { type: "app_credential", id }, { kind: "api_key", environment: environment.name, name });
  return { id, key_id: keyId, name, secret: key };
}

/** Creates an identity-token signing secret. Returned once; stored encrypted. */
export async function createSigningSecret(tx: Tx, actor: Actor, environmentId: string, name: string, secretsKey: string) {
  const environment = await environmentOf(tx, environmentId);
  const secret = randomToken(32);
  const keyId = `sig_${environment.name}_${randomToken(6)}`;
  const created = await tx.query<{ id: string }>(
    `INSERT INTO app_credentials (workspace_id, application_id, environment_id, kind, key_id, secret_ciphertext, name)
     VALUES ($1, $2, $3, 'signing_secret', $4, $5, $6)
     RETURNING id`,
    [actor.workspaceId, environment.application_id, environment.id, keyId, encryptSecret(secret, secretsKey), name],
  );
  const id = created.rows[0]!.id;
  await audit(tx, actor, "credential.created", { type: "app_credential", id }, { kind: "signing_secret", environment: environment.name, name });
  return { id, key_id: keyId, name, secret };
}

/** Stops a credential working at once. Create its replacement first so the app keeps running. */
export async function revokeCredential(tx: Tx, actor: Actor, credentialId: string): Promise<void> {
  const revoked = await tx.query<{ kind: string }>(
    "UPDATE app_credentials SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL RETURNING kind",
    [credentialId],
  );
  if (revoked.rowCount === 0) throw notFound("Credential");
  await audit(tx, actor, "credential.revoked", { type: "app_credential", id: credentialId }, { kind: revoked.rows[0]!.kind });
}

// --- Declared context fields -----------------------------------------------------

export interface ContextFieldInput {
  key: string;
  label: string;
  valueType: "string" | "number" | "boolean" | "timestamp";
}

export async function addContextField(tx: Tx, actor: Actor, applicationId: string, input: ContextFieldInput) {
  const application = await tx.query("SELECT 1 FROM applications WHERE id = $1", [applicationId]);
  if (application.rowCount === 0) throw notFound("Application");

  const created = await tx.query<{ id: string }>(
    `INSERT INTO context_field_definitions (workspace_id, application_id, key, label, value_type, position)
     VALUES ($1, $2, $3, $4, $5,
             (SELECT COALESCE(max(position), -1) + 1 FROM context_field_definitions WHERE application_id = $2))
     ON CONFLICT (workspace_id, application_id, key) DO NOTHING
     RETURNING id`,
    [actor.workspaceId, applicationId, input.key, input.label, input.valueType],
  );
  const id = created.rows[0]?.id;
  if (!id) throw new DomainError(409, "context_field_exists", `The field "${input.key}" is already declared.`);
  await audit(tx, actor, "context_field.added", { type: "context_field", id }, { key: input.key });
  return { id, key: input.key, label: input.label, value_type: input.valueType };
}

/** Stops the application sending this field. Snapshots already captured keep their value. */
export async function removeContextField(tx: Tx, actor: Actor, fieldId: string): Promise<void> {
  const removed = await tx.query<{ key: string }>("DELETE FROM context_field_definitions WHERE id = $1 RETURNING key", [fieldId]);
  if (removed.rowCount === 0) throw notFound("Context field");
  await audit(tx, actor, "context_field.removed", { type: "context_field", id: fieldId }, { key: removed.rows[0]!.key });
}

// --- Erasure -----------------------------------------------------------------------

export const ERASED_SUBJECT = "Erased request";

/**
 * Erases a customer (BUILD_SPEC.md 11). Purges their name and email, every way
 * they could sign in, and the text of their requests: every message in them,
 * including the team's replies and notes, which quote the customer. The
 * verified context and the subject line go too. The ticket rows stay, empty
 * and closed, so reporting counts and history remain correct. This cannot be
 * undone.
 */
export async function eraseContact(tx: Tx, actor: Actor, contactId: string) {
  const contact = await tx.query<{ erased: boolean; email: string | null }>(
    "SELECT (erased_at IS NOT NULL) AS erased, email FROM contacts WHERE id = $1 FOR UPDATE",
    [contactId],
  );
  const found = contact.rows[0];
  if (!found) throw notFound("Customer");
  if (found.erased) throw new DomainError(409, "already_erased", "This customer's data has already been erased.");

  const tickets = "SELECT id FROM tickets WHERE contact_id = $1";
  const messages = await tx.query(
    `UPDATE messages
        SET body = NULL, redacted_at = COALESCE(redacted_at, now())
      WHERE (ticket_id IN (${tickets}) OR author_contact_id = $1) AND body IS NOT NULL`,
    [contactId],
  );
  await tx.query(`DELETE FROM ticket_context_snapshots WHERE ticket_id IN (${tickets})`, [contactId]);
  // Every file on their requests, and anything they uploaded but never sent.
  const storageKeys = await deleteAttachments(
    tx,
    `ticket_id IN (${tickets}) OR uploaded_by_contact_id = $1`,
    [contactId],
  );
  // The originals of emails they sent, which hold the unstripped text.
  await tx.query(
    `DELETE FROM inbound_emails WHERE ticket_id IN (${tickets}) OR ($2::citext IS NOT NULL AND from_address = $2::citext)`,
    [contactId, found.email],
  );
  // Their requests are closed as well: there is nobody left to reply to.
  const erasedTickets = await tx.query(
    `UPDATE tickets
        SET subject = $2,
            custom_fields = '{}'::jsonb,
            status = 'closed',
            resolved_at = COALESCE(resolved_at, now()),
            resolution_reason = COALESCE(resolution_reason, 'Customer data erased'),
            reopen_until = NULL,
            next_response_due_at = NULL,
            version = version + 1,
            updated_at = now()
      WHERE contact_id = $1`,
    [contactId, ERASED_SUBJECT],
  );
  await tx.query("UPDATE notifications SET status = 'suppressed' WHERE contact_id = $1 AND status = 'pending'", [contactId]);
  // Their score stays for the reports; their words and the way to change it do not.
  await tx.query("UPDATE satisfaction_ratings SET comment = NULL, token_hash = NULL WHERE contact_id = $1", [contactId]);
  // Tells open agent desks to refresh. The event names no one.
  await tx.query(
    `INSERT INTO ticket_events (workspace_id, ticket_id, type, actor_type, actor_id)
     SELECT workspace_id, id, 'ticket.erased', 'staff', $2 FROM tickets WHERE contact_id = $1`,
    [contactId, actor.membershipId],
  );

  await tx.query("DELETE FROM portal_sessions WHERE contact_id = $1", [contactId]);
  await tx.query("DELETE FROM portal_login_tokens WHERE contact_id = $1", [contactId]);
  await tx.query("DELETE FROM contact_identities WHERE contact_id = $1", [contactId]);
  await tx.query("DELETE FROM channel_identities WHERE contact_id = $1", [contactId]);
  await tx.query("DELETE FROM organization_memberships WHERE contact_id = $1", [contactId]);
  await tx.query(
    `UPDATE contacts
        SET email = NULL, display_name = NULL, phone = NULL, email_undeliverable_at = NULL, email_undeliverable_reason = NULL,
            erased_at = now()
      WHERE id = $1`,
    [contactId],
  );

  // The audit entry records that it happened and how much, and nothing about whom.
  const counts = { tickets: erasedTickets.rowCount ?? 0, messages: messages.rowCount ?? 0 };
  await audit(tx, actor, "contact.erased", { type: "contact", id: contactId }, { ...counts, files: storageKeys.length });
  // The caller deletes the stored files once this transaction has committed.
  return { counts, storageKeys };
}

