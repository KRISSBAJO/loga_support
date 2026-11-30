import { postAppMessage, SEVERITIES, withWorkspace, type IntegrationRow, type Pool, type Tx } from "@logaxp/db";
import { DomainError } from "../lib/errors.ts";
import { hashToken, randomToken } from "../lib/secrets.ts";
import { receive } from "./alerts.ts";

// The integration centre: the apps a workspace has connected so they can post
// messages and raise alerts. An administrator names the app, chooses its
// picture and the channels it may post to, and is shown its secret once.
//
// Nothing about a particular business is built in. Event names, the fields
// kept, the thresholds and the channels are all the workspace's own; the
// templates below are starting points it can take or leave.

interface Actor {
  workspaceId: string;
  membershipId: string;
}

export const ICONS = ["app", "grafana", "chart", "bell", "server", "database", "cart", "truck", "card", "ticket", "code", "shield", "cloud", "bolt"] as const;
/** How long the old secret keeps working after a new one is made. */
const ROTATION_GRACE_HOURS = 24;

const notFound = () => new DomainError(404, "not_found", "That app is not connected.");
const audit = (tx: Tx, actor: Actor, action: string, id: string, data: object = {}) =>
  tx.query("INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data) VALUES ($1, 'staff', $2, $3, 'integration', $4, $5)", [
    actor.workspaceId, actor.membershipId, action, id, JSON.stringify(data),
  ]);

function newToken(): { token: string; hash: string; hint: string } {
  const token = `lxp_in_${randomToken(24)}`;
  return { token, hash: hashToken(token), hint: `${token.slice(0, 11)}…${token.slice(-4)}` };
}

const SUMMARY = `i.id, i.kind, i.name, i.icon, i.description, i.token_hint, i.previous_token_expires_at > now() AS old_secret_still_works, i.previous_token_expires_at,
  i.allowed_events, i.allowed_fields, i.mapping, i.default_channel_id, i.escalate_after_minutes, i.escalate_to, i.escalation_policy_id, i.created_at, i.disabled_at IS NULL AS enabled,
  i.last_success_at, i.last_failure_at, i.last_failure,
  COALESCE((SELECT json_agg(json_build_object('id', c.id, 'name', c.name, 'visibility', c.visibility) ORDER BY c.name)
              FROM integration_channels ic JOIN channels c ON c.id = ic.channel_id WHERE ic.integration_id = i.id), '[]') AS channels,
  (SELECT count(*)::int FROM alerts a WHERE a.integration_id = i.id AND a.status = 'firing' AND NOT a.suppressed) AS firing,
  -- Healthy: the last thing it sent was understood. Failing: it was not. Quiet: it has sent nothing yet.
  CASE WHEN i.disabled_at IS NOT NULL THEN 'off'
       WHEN i.last_success_at IS NULL AND i.last_failure_at IS NULL THEN 'quiet'
       WHEN i.last_failure_at IS NOT NULL AND (i.last_success_at IS NULL OR i.last_failure_at > i.last_success_at) THEN 'failing'
       ELSE 'healthy' END AS health`;

export async function listIntegrations(tx: Tx) {
  const { rows } = await tx.query(`SELECT ${SUMMARY} FROM integrations i ORDER BY lower(i.name)`);
  return rows;
}

export async function getIntegration(tx: Tx, id: string) {
  const found = await tx.query(`SELECT ${SUMMARY} FROM integrations i WHERE i.id = $1`, [id]);
  if (!found.rows[0]) throw notFound();
  const rules = await tx.query(
    `SELECT r.id, r.name, r.event, r.group_by, r.threshold, r.window_minutes, r.severity, r.title, r.resolve_event, r.quiet_minutes, r.channel_id, r.enabled
       FROM alert_rules r WHERE r.integration_id = $1 ORDER BY r.created_at`,
    [id],
  );
  const windows = await tx.query(
    `SELECT w.id, w.service, w.starts_at, w.ends_at, w.reason, (now() >= w.starts_at AND now() < w.ends_at) AS active
       FROM maintenance_windows w WHERE w.integration_id = $1 AND w.ends_at > now() - interval '7 days' ORDER BY w.starts_at DESC LIMIT 50`,
    [id],
  );
  return { ...found.rows[0], rules: rules.rows, maintenance: windows.rows };
}

export interface IntegrationInput {
  kind?: "monitoring" | "events" | undefined;
  name?: string | undefined;
  icon?: string | undefined;
  description?: string | null | undefined;
  channel_ids?: string[] | undefined;
  default_channel_id?: string | null | undefined;
  allowed_events?: string[] | undefined;
  allowed_fields?: string[] | undefined;
  mapping?: Record<string, string> | undefined;
  escalate_after_minutes?: number | null | undefined;
  escalate_to?: string | null | undefined;
  /** A chain of people to page, in place of the single person above. */
  escalation_policy_id?: string | null | undefined;
  enabled?: boolean | undefined;
}

async function setChannels(tx: Tx, actor: Actor, id: string, channelIds: string[]): Promise<void> {
  const known = await tx.query<{ id: string }>("SELECT id FROM channels WHERE id = ANY ($1::uuid[]) AND archived_at IS NULL", [channelIds]);
  if (known.rowCount !== new Set(channelIds).size) throw new DomainError(422, "unknown_channel", "One of those channels does not exist, or is archived.");
  await tx.query("DELETE FROM integration_channels WHERE integration_id = $1 AND channel_id <> ALL ($2::uuid[])", [id, channelIds]);
  await tx.query(
    "INSERT INTO integration_channels (workspace_id, integration_id, channel_id) SELECT $1, $2, c FROM unnest($3::uuid[]) AS c ON CONFLICT DO NOTHING",
    [actor.workspaceId, id, channelIds],
  );
}

/** The usual channel must be one the app may post to. */
async function checkDefault(tx: Tx, id: string): Promise<void> {
  await tx.query(
    `UPDATE integrations i SET default_channel_id = NULL
      WHERE i.id = $1 AND i.default_channel_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM integration_channels ic WHERE ic.integration_id = i.id AND ic.channel_id = i.default_channel_id)`,
    [id],
  );
}

async function named<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if ((error as { code?: string }).code !== "23505") throw error;
    throw new DomainError(409, "name_taken", "Another connected app already has that name.");
  }
}

/** Connects an app. The secret in the answer is shown this once and cannot be read again. */
export async function createIntegration(tx: Tx, actor: Actor, input: IntegrationInput & { name: string; kind: "monitoring" | "events" }) {
  const secret = newToken();
  const created = await named(() =>
    tx.query<{ id: string }>(
      `INSERT INTO integrations (workspace_id, kind, name, icon, description, token_hash, token_hint, allowed_events, allowed_fields, mapping,
                                 escalate_after_minutes, escalate_to, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
      [actor.workspaceId, input.kind, input.name, input.icon ?? (input.kind === "monitoring" ? "chart" : "app"), input.description || null, secret.hash, secret.hint,
       input.allowed_events ?? [], input.allowed_fields ?? [], JSON.stringify(input.mapping ?? {}), input.escalate_after_minutes ?? null, input.escalate_to ?? null, actor.membershipId],
    ),
  );
  const id = created.rows[0]!.id;
  const channels = input.channel_ids ?? [];
  await setChannels(tx, actor, id, channels);
  const usual = input.default_channel_id ?? channels[0] ?? null;
  if (usual) await tx.query("UPDATE integrations SET default_channel_id = $2 WHERE id = $1", [id, usual]);
  await checkDefault(tx, id);
  await audit(tx, actor, "integration.connected", id, { name: input.name, kind: input.kind });
  return { ...(await getIntegration(tx, id)), secret: secret.token };
}

export async function updateIntegration(tx: Tx, actor: Actor, id: string, input: IntegrationInput) {
  const found = await tx.query<{ enabled: boolean }>("SELECT disabled_at IS NULL AS enabled FROM integrations WHERE id = $1 FOR UPDATE", [id]);
  if (!found.rows[0]) throw notFound();
  if (input.escalate_to && (await tx.query("SELECT 1 FROM staff_memberships WHERE id = $1 AND deactivated_at IS NULL", [input.escalate_to])).rowCount === 0) {
    throw new DomainError(422, "unknown_member", "That person is not on the team.");
  }
  const set = async (column: string, value: unknown) => tx.query(`UPDATE integrations SET ${column} = $2 WHERE id = $1`, [id, value]);
  if (input.name !== undefined) await named(() => set("name", input.name));
  if (input.icon !== undefined) await set("icon", input.icon);
  if (input.description !== undefined) await set("description", input.description || null);
  if (input.allowed_events !== undefined) await set("allowed_events", input.allowed_events);
  if (input.allowed_fields !== undefined) await set("allowed_fields", input.allowed_fields);
  if (input.mapping !== undefined) await set("mapping", JSON.stringify(input.mapping));
  if (input.escalate_after_minutes !== undefined) await set("escalate_after_minutes", input.escalate_after_minutes);
  if (input.escalate_to !== undefined) await set("escalate_to", input.escalate_to);
  if (input.escalation_policy_id !== undefined) {
    if (input.escalation_policy_id && (await tx.query("SELECT 1 FROM escalation_policies WHERE id = $1", [input.escalation_policy_id])).rowCount === 0) {
      throw new DomainError(422, "unknown_policy", "That chain no longer exists.");
    }
    await set("escalation_policy_id", input.escalation_policy_id);
  }
  if (input.channel_ids !== undefined) await setChannels(tx, actor, id, input.channel_ids);
  if (input.default_channel_id !== undefined) await set("default_channel_id", input.default_channel_id);
  await checkDefault(tx, id);
  if (input.enabled !== undefined && input.enabled !== found.rows[0].enabled) {
    await tx.query("UPDATE integrations SET disabled_at = CASE WHEN $2 THEN NULL ELSE now() END WHERE id = $1", [id, input.enabled]);
    await audit(tx, actor, input.enabled ? "integration.turned_on" : "integration.turned_off", id);
  }
  return getIntegration(tx, id);
}

/** Makes a new secret. The old one goes on working for a day, so the app can be moved over without losing anything. */
export async function rotateSecret(tx: Tx, actor: Actor, id: string, options: { endOldNow?: boolean } = {}) {
  const secret = newToken();
  const updated = await tx.query(
    `UPDATE integrations SET previous_token_hash = CASE WHEN $4 THEN NULL ELSE token_hash END,
            previous_token_expires_at = CASE WHEN $4 THEN NULL ELSE now() + make_interval(hours => $5) END,
            token_hash = $2, token_hint = $3
      WHERE id = $1`,
    [id, secret.hash, secret.hint, options.endOldNow === true, ROTATION_GRACE_HOURS],
  );
  if (updated.rowCount === 0) throw notFound();
  await audit(tx, actor, "integration.secret_rotated", id, { old_secret_ended_now: options.endOldNow === true });
  return { ...(await getIntegration(tx, id)), secret: secret.token };
}

export async function removeIntegration(tx: Tx, actor: Actor, id: string): Promise<void> {
  const removed = await tx.query<{ name: string }>("DELETE FROM integrations WHERE id = $1 RETURNING name", [id]);
  if (!removed.rows[0]) throw notFound();
  await audit(tx, actor, "integration.removed", id, { name: removed.rows[0].name });
}

// ---- Rules ----

export interface RuleInput {
  name: string;
  event: string;
  group_by?: string[] | undefined;
  threshold?: number | undefined;
  window_minutes?: number | undefined;
  severity?: (typeof SEVERITIES)[number] | undefined;
  title: string;
  resolve_event?: string | null | undefined;
  quiet_minutes?: number | null | undefined;
  channel_id?: string | null | undefined;
  enabled?: boolean | undefined;
}

async function checkRuleChannel(tx: Tx, integrationId: string, channelId: string | null | undefined): Promise<void> {
  if (!channelId) return;
  const allowed = await tx.query("SELECT 1 FROM integration_channels WHERE integration_id = $1 AND channel_id = $2", [integrationId, channelId]);
  if (allowed.rowCount === 0) throw new DomainError(422, "channel_not_allowed", "This app may not post to that channel. Add the channel to the app first.");
}

export async function saveRule(tx: Tx, actor: Actor, integrationId: string, ruleId: string | null, input: RuleInput) {
  if ((await tx.query("SELECT 1 FROM integrations WHERE id = $1", [integrationId])).rowCount === 0) throw notFound();
  await checkRuleChannel(tx, integrationId, input.channel_id);
  const values = [input.name, input.event, input.group_by ?? [], input.threshold ?? 1, input.window_minutes ?? 10, input.severity ?? "warning", input.title,
    input.resolve_event || null, input.quiet_minutes ?? null, input.channel_id ?? null, input.enabled ?? true];
  if (ruleId) {
    const updated = await tx.query(
      `UPDATE alert_rules SET name = $3, event = $4, group_by = $5, threshold = $6, window_minutes = $7, severity = $8, title = $9,
              resolve_event = $10, quiet_minutes = $11, channel_id = $12, enabled = $13
        WHERE id = $1 AND integration_id = $2`,
      [ruleId, integrationId, ...values],
    );
    if (updated.rowCount === 0) throw new DomainError(404, "not_found", "That rule does not exist.");
  } else {
    await tx.query(
      `INSERT INTO alert_rules (workspace_id, integration_id, name, event, group_by, threshold, window_minutes, severity, title, resolve_event, quiet_minutes, channel_id, enabled)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [actor.workspaceId, integrationId, ...values],
    );
  }
  await audit(tx, actor, ruleId ? "integration.rule_changed" : "integration.rule_added", integrationId, { rule: input.name });
  return getIntegration(tx, integrationId);
}

export async function removeRule(tx: Tx, actor: Actor, integrationId: string, ruleId: string) {
  const removed = await tx.query<{ name: string }>("DELETE FROM alert_rules WHERE id = $1 AND integration_id = $2 RETURNING name", [ruleId, integrationId]);
  if (!removed.rows[0]) throw new DomainError(404, "not_found", "That rule does not exist.");
  await audit(tx, actor, "integration.rule_removed", integrationId, { rule: removed.rows[0].name });
  return getIntegration(tx, integrationId);
}

// ---- Planned work ----

export async function addMaintenance(tx: Tx, actor: Actor, integrationId: string, input: { starts_at: Date; ends_at: Date; service?: string | null | undefined; reason?: string | null | undefined }) {
  if ((await tx.query("SELECT 1 FROM integrations WHERE id = $1", [integrationId])).rowCount === 0) throw notFound();
  if (input.ends_at <= input.starts_at) throw new DomainError(422, "invalid_window", "Planned work must end after it starts.");
  if (input.ends_at.getTime() - input.starts_at.getTime() > 14 * 24 * 3600 * 1000) throw new DomainError(422, "invalid_window", "Planned work can silence alerts for two weeks at most.");
  await tx.query("INSERT INTO maintenance_windows (workspace_id, integration_id, service, starts_at, ends_at, reason, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)", [
    actor.workspaceId, integrationId, input.service || null, input.starts_at, input.ends_at, input.reason || null, actor.membershipId,
  ]);
  await audit(tx, actor, "integration.maintenance_added", integrationId, { starts_at: input.starts_at, ends_at: input.ends_at, service: input.service ?? null });
  return getIntegration(tx, integrationId);
}

/** Ends planned work now, if it has begun, or cancels it. Alerts still firing are announced within the minute. */
export async function endMaintenance(tx: Tx, actor: Actor, integrationId: string, windowId: string) {
  const changed = await tx.query("UPDATE maintenance_windows SET ends_at = GREATEST(now(), starts_at + interval '1 second') WHERE id = $1 AND integration_id = $2 AND ends_at > now()", [windowId, integrationId]);
  if (changed.rowCount === 0) throw new DomainError(404, "not_found", "That planned work has already ended.");
  await audit(tx, actor, "integration.maintenance_ended", integrationId);
  return getIntegration(tx, integrationId);
}

// ---- Delivery history, replay, test ----

export async function listDeliveries(tx: Tx, integrationId: string, options: { before?: string | undefined; outcome?: string | undefined } = {}) {
  const { rows } = await tx.query(
    `SELECT d.id::text AS id, d.received_at, d.outcome, d.detail, d.results, d.payload IS NOT NULL AS can_replay, d.replay_of::text AS replay_of,
            m.display_name AS replayed_by
       FROM integration_deliveries d LEFT JOIN staff_memberships m ON m.id = d.replayed_by
      WHERE d.integration_id = $1 AND ($2::bigint IS NULL OR d.id < $2) AND ($3::text IS NULL OR d.outcome = $3)
      ORDER BY d.id DESC LIMIT 51`,
    [integrationId, options.before ?? null, options.outcome ?? null],
  );
  return { deliveries: rows.slice(0, 50), next: rows.length > 50 ? (rows[49] as { id: string }).id : null };
}

/** What one request held, for an administrator working out why it did not do what was expected. */
export async function getDelivery(tx: Tx, integrationId: string, deliveryId: string) {
  const { rows } = await tx.query("SELECT id::text AS id, received_at, outcome, detail, results, payload FROM integration_deliveries WHERE id = $1 AND integration_id = $2", [deliveryId, integrationId]);
  if (!rows[0]) throw new DomainError(404, "not_found", "That delivery does not exist.");
  return rows[0];
}

/**
 * Sends a kept request through again, exactly as it came. Because every event
 * is known by its key, what was already acted on is recognised and left
 * alone: a replay mends what failed and repeats nothing.
 */
export async function replayDelivery(pool: Pool, actor: Actor, integrationId: string, deliveryId: string) {
  const kept = await withWorkspace(pool, actor.workspaceId, async (tx) => {
    const found = await tx.query<{ payload: unknown }>("SELECT payload FROM integration_deliveries WHERE id = $1 AND integration_id = $2", [deliveryId, integrationId]);
    if (!found.rows[0]) throw new DomainError(404, "not_found", "That delivery does not exist.");
    if (found.rows[0].payload === null) throw new DomainError(409, "payload_gone", "What was sent is kept for thirty days. This one is older than that.");
    await audit(tx, actor, "integration.delivery_replayed", integrationId, { delivery: deliveryId });
    return found.rows[0].payload;
  });
  return receive(pool, { workspaceId: actor.workspaceId, integrationId }, kept, { of: deliveryId, by: actor.membershipId });
}

/** Posts a line as the app in its usual channel, to show that it can. Marked as a test. */
export async function sendTest(tx: Tx, actor: Actor, integrationId: string) {
  const found = await tx.query<IntegrationRow & { enabled: boolean }>(
    "SELECT id, workspace_id, kind, name, default_channel_id, escalate_after_minutes, escalate_to, disabled_at IS NULL AS enabled FROM integrations WHERE id = $1",
    [integrationId],
  );
  const integration = found.rows[0];
  if (!integration) throw notFound();
  const posted = integration.default_channel_id ? await postAppMessage(tx, integration, `This is a test from ${integration.name}. If you can read it, the app can post here.`, null, "test") : null;
  const detail = posted ? "A test message was posted." : "There is no channel for it to post to. Choose one for this app.";
  await tx.query("INSERT INTO integration_deliveries (workspace_id, integration_id, outcome, detail) VALUES ($1, $2, 'test', $3)", [actor.workspaceId, integrationId, detail]);
  return { posted: posted !== null, detail, channel_id: integration.default_channel_id };
}

// ---- Templates ----
// Optional starting points. Nothing in the application depends on them.

export const TEMPLATES = [
  {
    id: "grafana",
    label: "Grafana alerts",
    summary: "Alerts from Grafana Alerting or Prometheus Alertmanager, with their recoveries.",
    integration: { kind: "monitoring", name: "Grafana", icon: "grafana", escalate_after_minutes: 15 },
    rules: [],
  },
  {
    id: "retail-fulfilment",
    label: "Retail: fulfilment",
    summary: "A warehouse system reporting shipments that failed to synchronise.",
    integration: { kind: "events", name: "Warehouse", icon: "truck", allowed_events: ["shipment.sync_failed", "shipment.sync_recovered"], allowed_fields: ["warehouse", "carrier", "order_id"] },
    rules: [
      { name: "Shipments failing to synchronise", event: "shipment.sync_failed", group_by: ["warehouse"], threshold: 5, window_minutes: 10, severity: "high", title: "{count} shipments failed to synchronise at {warehouse}", resolve_event: "shipment.sync_recovered", quiet_minutes: 30 },
    ],
  },
  {
    id: "software-releases",
    label: "Software: errors after a release",
    summary: "An application reporting failed jobs or errors, grouped by service.",
    integration: { kind: "events", name: "Production", icon: "server", allowed_events: ["job.failed", "error.spike"], allowed_fields: ["service", "environment", "release"] },
    rules: [{ name: "Jobs failing", event: "job.failed", group_by: ["service"], threshold: 3, window_minutes: 5, severity: "high", title: "{count} jobs failed in {service}", quiet_minutes: 20 }],
  },
  {
    id: "internal-it",
    label: "Internal IT: sign-in trouble",
    summary: "An identity system reporting people who cannot sign in.",
    integration: { kind: "events", name: "Identity", icon: "shield", allowed_events: ["login.failed"], allowed_fields: ["office", "method"] },
    rules: [{ name: "Many failed sign-ins", event: "login.failed", group_by: ["office"], threshold: 20, window_minutes: 15, severity: "warning", title: "{count} failed sign-ins at {office}", quiet_minutes: 30 }],
  },
  {
    id: "omoshow",
    label: "Omoshow: bookings and payments",
    summary: "The example ticketing business: payments failing at a provider, and bookings not confirming.",
    integration: { kind: "events", name: "Omoshow bookings", icon: "ticket", allowed_events: ["payment.failed", "booking.unconfirmed"], allowed_fields: ["provider", "event_id", "booking_id", "payment_state"] },
    rules: [
      { name: "Payments failing at a provider", event: "payment.failed", group_by: ["provider"], threshold: 5, window_minutes: 10, severity: "critical", title: "{count} payments failed at {provider}", quiet_minutes: 30 },
      { name: "Bookings not confirming", event: "booking.unconfirmed", group_by: ["event_id"], threshold: 10, window_minutes: 15, severity: "high", title: "{count} bookings unconfirmed for event {event_id}", quiet_minutes: 30 },
    ],
  },
] as const;
