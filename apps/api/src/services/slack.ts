import {
  callSlack,
  decryptSecret,
  encryptSecret,
  enqueueJob,
  JOBS,
  noteOnAlert,
  SEVERITIES,
  slackErrorInWords,
  verifySlackSignature,
  withWorkspace,
  type DeliverSlackPayload,
  type Pool,
  type Tx,
} from "@logaxp/db";
import { DomainError } from "../lib/errors.ts";
import { permissionsFor } from "../lib/permissions.ts";
import { acknowledgeAlert } from "./alerts.ts";

// Slack as a place to be told. An administrator connects the company's own
// Slack app and says which things go to which Slack channel. Alerts are sent
// there with a link back; a reply in the Slack thread comes in here as an
// internal reply in the alert's conversation, and the Acknowledge button
// acknowledges the alert as the person who pressed it.
//
// Three things keep this from going wrong:
//   * Nothing that came from Slack is ever sent to Slack, and messages from
//     bots (ours included) are not read. There is no loop to get into.
//   * A person in Slack acts here only as the staff member with the same
//     email address, with that person's permissions. Nobody else can.
//   * What Slack is sent is the alert, which the workspace chose to route
//     there. No request, customer or note is ever sent.

interface Actor {
  workspaceId: string;
  membershipId: string;
}

export interface SlackOptions {
  secretsKey: string;
  fetch: typeof fetch;
  apiBase: string;
}

const audit = (tx: Tx, actor: Actor, action: string, data: object = {}) =>
  tx.query("INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data) VALUES ($1, 'staff', $2, $3, 'workspace', $1, $4)", [
    actor.workspaceId, actor.membershipId, action, JSON.stringify(data),
  ]);

export async function slackOverview(tx: Tx, publicApiUrl: string, workspaceId: string) {
  const connection = await tx.query(
    `SELECT s.team_id, s.team_name, s.connected_at, m.display_name AS connected_by, s.last_ok_at, s.last_error, s.last_error_at
       FROM slack_connections s LEFT JOIN staff_memberships m ON m.id = s.connected_by`,
  );
  const routes = await tx.query(
    `SELECT r.id, r.event, r.integration_id, i.name AS integration_name, r.min_severity, r.slack_channel_id, r.slack_channel_name, r.enabled
       FROM slack_routes r LEFT JOIN integrations i ON i.id = r.integration_id ORDER BY r.created_at`,
  );
  const messages = await tx.query(
    `SELECT s.id::text AS id, s.kind, s.slack_channel_id, s.status, s.attempts, s.last_error, s.created_at, s.sent_at, left(s.text, 160) AS text
       FROM slack_messages s ORDER BY s.id DESC LIMIT 50`,
  );
  return {
    connection: connection.rows[0] ?? null,
    routes: routes.rows,
    messages: messages.rows,
    // What to paste into the Slack app's settings, so replies and the Acknowledge button reach us.
    events_url: `${publicApiUrl}/v1/slack/${workspaceId}/events`,
    interactions_url: `${publicApiUrl}/v1/slack/${workspaceId}/interactions`,
  };
}

/** Connects Slack. The token is tried against Slack before anything is kept. */
export async function connectSlack(tx: Tx, actor: Actor, options: SlackOptions, input: { bot_token: string; signing_secret: string }): Promise<void> {
  let reply;
  try {
    reply = await callSlack(options.fetch, options.apiBase, input.bot_token, "auth.test", {});
  } catch {
    throw new DomainError(502, "slack_unreachable", "Slack could not be reached. Try again in a moment.");
  }
  if (!reply.ok) throw new DomainError(422, "slack_refused", slackErrorInWords(reply.error ?? "invalid_auth"));
  await tx.query(
    `INSERT INTO slack_connections (workspace_id, team_id, team_name, bot_user_id, bot_token_ciphertext, signing_secret_ciphertext, connected_by, last_ok_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now())
     ON CONFLICT (workspace_id) DO UPDATE SET team_id = EXCLUDED.team_id, team_name = EXCLUDED.team_name, bot_user_id = EXCLUDED.bot_user_id,
       bot_token_ciphertext = EXCLUDED.bot_token_ciphertext, signing_secret_ciphertext = EXCLUDED.signing_secret_ciphertext,
       connected_by = EXCLUDED.connected_by, connected_at = now(), last_ok_at = now(), last_error = NULL, last_error_at = NULL`,
    [actor.workspaceId, String(reply.team_id ?? ""), String(reply.team ?? ""), String(reply.user_id ?? ""), encryptSecret(input.bot_token, options.secretsKey),
     encryptSecret(input.signing_secret, options.secretsKey), actor.membershipId],
  );
  await audit(tx, actor, "slack.connected", { team: String(reply.team ?? "") });
}

/** Disconnects Slack. Routes are kept, and do nothing until it is connected again. */
export async function disconnectSlack(tx: Tx, actor: Actor): Promise<void> {
  const removed = await tx.query("DELETE FROM slack_connections WHERE workspace_id = $1", [actor.workspaceId]);
  if (removed.rowCount) await audit(tx, actor, "slack.disconnected");
}

export interface RouteInput {
  event: "alert" | "incident";
  integration_id?: string | null | undefined;
  min_severity?: (typeof SEVERITIES)[number] | null | undefined;
  slack_channel_id: string;
  slack_channel_name?: string | null | undefined;
  enabled?: boolean | undefined;
}

export async function saveRoute(tx: Tx, actor: Actor, routeId: string | null, input: RouteInput): Promise<void> {
  if (input.integration_id && (await tx.query("SELECT 1 FROM integrations WHERE id = $1", [input.integration_id])).rowCount === 0) {
    throw new DomainError(422, "unknown_app", "That app is not connected.");
  }
  const values = [input.event, input.event === "alert" ? (input.integration_id ?? null) : null, input.event === "alert" ? (input.min_severity ?? null) : null, input.slack_channel_id,
    input.slack_channel_name?.replace(/^#/, "") || null, input.enabled ?? true];
  if (routeId) {
    const updated = await tx.query("UPDATE slack_routes SET event = $2, integration_id = $3, min_severity = $4, slack_channel_id = $5, slack_channel_name = $6, enabled = $7 WHERE id = $1", [routeId, ...values]);
    if (updated.rowCount === 0) throw new DomainError(404, "not_found", "That route does not exist.");
  } else {
    await tx.query("INSERT INTO slack_routes (workspace_id, event, integration_id, min_severity, slack_channel_id, slack_channel_name, enabled) VALUES ($1, $2, $3, $4, $5, $6, $7)", [actor.workspaceId, ...values]);
  }
  await audit(tx, actor, routeId ? "slack.route_changed" : "slack.route_added", { event: input.event, channel: input.slack_channel_name ?? input.slack_channel_id });
}

export async function removeRoute(tx: Tx, actor: Actor, routeId: string): Promise<void> {
  const removed = await tx.query("DELETE FROM slack_routes WHERE id = $1", [routeId]);
  if (removed.rowCount === 0) throw new DomainError(404, "not_found", "That route does not exist.");
  await audit(tx, actor, "slack.route_removed");
}

/** Queues a line to a Slack channel to show that the app can post there. */
export async function testRoute(tx: Tx, actor: Actor, routeId: string): Promise<void> {
  const route = await tx.query<{ slack_channel_id: string }>("SELECT slack_channel_id FROM slack_routes WHERE id = $1", [routeId]);
  if (!route.rows[0]) throw new DomainError(404, "not_found", "That route does not exist.");
  if ((await tx.query("SELECT 1 FROM slack_connections")).rowCount === 0) throw new DomainError(409, "slack_not_connected", "Connect Slack first.");
  const queued = await tx.query<{ id: string }>(
    "INSERT INTO slack_messages (workspace_id, dedupe_key, kind, slack_channel_id, text) VALUES ($1, $2, 'test', $3, $4) RETURNING id::text AS id",
    [actor.workspaceId, `test:${routeId}:${Date.now()}`, route.rows[0].slack_channel_id, "This is a test from LogaSupport. If you can read it, alerts routed here will arrive."],
  );
  await enqueueJob(tx, JOBS.deliverSlack, { workspaceId: actor.workspaceId, messageId: queued.rows[0]!.id } satisfies DeliverSlackPayload);
}

/** Tries a failed message again. One that was sent is left alone. */
export async function retrySlackMessage(tx: Tx, actor: Actor, messageId: string): Promise<void> {
  const updated = await tx.query("UPDATE slack_messages SET status = 'pending', attempts = 0, last_error = NULL WHERE id = $1 AND status = 'failed'", [messageId]);
  if (updated.rowCount === 0) throw new DomainError(409, "not_failed", "Only a message that failed can be sent again.");
  await enqueueJob(tx, JOBS.deliverSlack, { workspaceId: actor.workspaceId, messageId } satisfies DeliverSlackPayload);
}

// ---- What Slack sends us ---------------------------------------------------------------------

/** Checks Slack's signature with this workspace's signing secret. False for a workspace with no connection, as for a wrong one. */
export async function fromSlack(pool: Pool, secretsKey: string, workspaceId: string, headers: { timestamp: string | undefined; signature: string | undefined }, rawBody: string): Promise<boolean> {
  const found = await withWorkspace(pool, workspaceId, (tx) => tx.query<{ signing_secret_ciphertext: string }>("SELECT signing_secret_ciphertext FROM slack_connections"), { unscoped: true });
  if (!found.rows[0]) return false;
  return verifySlackSignature(decryptSecret(found.rows[0].signing_secret_ciphertext, secretsKey), headers.timestamp, headers.signature, rawBody);
}

interface Person {
  id: string;
  display_name: string;
  role: "admin" | "agent";
  custom: string[] | null;
}

/** The staff member a Slack user is: the one with the same email address. Nobody, if there is none. */
async function staffForSlackUser(tx: Tx, options: SlackOptions, workspaceId: string, slackUserId: string): Promise<Person | null> {
  const connection = await tx.query<{ bot_token_ciphertext: string }>("SELECT bot_token_ciphertext FROM slack_connections WHERE workspace_id = $1", [workspaceId]);
  if (!connection.rows[0]) return null;
  let email: string | null = null;
  try {
    const reply = await callSlack(options.fetch, options.apiBase, decryptSecret(connection.rows[0].bot_token_ciphertext, options.secretsKey), "users.info", { user: slackUserId });
    const profile = (reply.user as { profile?: { email?: unknown } } | undefined)?.profile;
    if (reply.ok && typeof profile?.email === "string") email = profile.email;
  } catch {
    return null;
  }
  if (!email) return null;
  const { rows } = await tx.query<Person>(
    `SELECT m.id, m.display_name, m.role, r.permissions AS custom
       FROM staff_memberships m LEFT JOIN roles r ON r.id = m.custom_role_id
      WHERE m.deactivated_at IS NULL AND NOT m.demo_visitor AND lower(staff_email_for_membership(m.id)) = lower($1)`,
    [email],
  );
  return rows[0] ?? null;
}

const mayWorkAlerts = (person: Person) => permissionsFor(person.role, person.role === "admin" ? null : person.custom).includes("incidents.manage");

/** Whether this person could read the alert in the desk: it is posted nowhere, or to a channel that is theirs to read. */
async function readableAlert(tx: Tx, alertId: string, membershipId: string) {
  const { rows } = await tx.query<{ id: string; integration_id: string; channel_id: string | null; post_id: string | null }>(
    `SELECT a.id, a.integration_id, a.channel_id, a.post_id::text AS post_id FROM alerts a LEFT JOIN channels c ON c.id = a.channel_id
      WHERE a.id = $1 AND (a.channel_id IS NULL OR c.visibility = 'workspace'
                           OR EXISTS (SELECT 1 FROM channel_members n WHERE n.channel_id = a.channel_id AND n.membership_id = $2))`,
    [alertId, membershipId],
  );
  return rows[0] ?? null;
}

/** Says an event once. True the first time it is seen. */
async function firstTime(tx: Tx, workspaceId: string, eventId: string): Promise<boolean> {
  const noted = await tx.query("INSERT INTO slack_inbound (workspace_id, event_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [workspaceId, eventId.slice(0, 200)]);
  return (noted.rowCount ?? 0) > 0;
}

/**
 * A message in Slack. If it is a person's reply in the thread under an alert
 * we sent, it becomes an internal reply in the alert's conversation here,
 * written by that person. Anything else is not ours and is left.
 */
export async function slackEvent(pool: Pool, options: SlackOptions, workspaceId: string, body: Record<string, unknown>): Promise<"added" | "ignored"> {
  const event = body.event as Record<string, unknown> | undefined;
  if (body.type !== "event_callback" || !event || event.type !== "message") return "ignored";
  // A bot's message (ours, when Slack tells us about what we just posted), an edit, a join: none is a person replying.
  if (event.bot_id || event.subtype || typeof event.user !== "string" || typeof event.text !== "string" || !event.text.trim()) return "ignored";
  if (typeof event.thread_ts !== "string" || event.thread_ts === event.ts || typeof event.channel !== "string") return "ignored";
  return withWorkspace(
    pool,
    workspaceId,
    async (tx) => {
      const id = typeof body.event_id === "string" ? body.event_id : `${String(event.channel)}:${String(event.ts)}`;
      if (!(await firstTime(tx, workspaceId, id))) return "ignored";
      const root = await tx.query<{ alert_id: string | null }>("SELECT alert_id FROM slack_messages WHERE slack_channel_id = $1 AND slack_ts = $2 AND root_id IS NULL", [event.channel, event.thread_ts]);
      const alertId = root.rows[0]?.alert_id;
      if (!alertId) return "ignored";
      const person = await staffForSlackUser(tx, options, workspaceId, event.user as string);
      if (!person || !mayWorkAlerts(person)) return "ignored";
      const alert = await readableAlert(tx, alertId, person.id);
      if (!alert) return "ignored";
      const added = await noteOnAlert(tx, { id: alert.id, workspaceId, integrationId: alert.integration_id, channelId: alert.channel_id, postId: alert.post_id }, "message", event.text as string, person.id, { viaSlack: true });
      return added ? "added" : "ignored";
    },
    { unscoped: true },
  );
}

/** A button pressed in Slack. Returns what to tell the person who pressed it, when there is something to say. */
export async function slackInteraction(pool: Pool, options: SlackOptions, workspaceId: string, payload: Record<string, unknown>): Promise<string | null> {
  const action = Array.isArray(payload.actions) ? (payload.actions[0] as Record<string, unknown> | undefined) : undefined;
  const user = (payload.user as { id?: unknown } | undefined)?.id;
  if (payload.type !== "block_actions" || action?.action_id !== "acknowledge_alert" || typeof action.value !== "string" || typeof user !== "string") return null;
  const alertId = action.value;
  if (!/^[0-9a-f-]{36}$/.test(alertId)) return null;
  return withWorkspace(
    pool,
    workspaceId,
    async (tx) => {
      const person = await staffForSlackUser(tx, options, workspaceId, user);
      if (!person) return "Your Slack email address does not match anyone on the LogaSupport team, so this was not acknowledged.";
      if (!mayWorkAlerts(person)) return "Your role in LogaSupport does not allow acknowledging alerts.";
      if (!(await readableAlert(tx, alertId, person.id))) return "That alert is in a private channel you are not a member of.";
      try {
        await acknowledgeAlert(tx, { workspaceId, membershipId: person.id, displayName: person.display_name }, alertId, true, { viaSlack: true });
      } catch (error) {
        if (error instanceof DomainError) return error.message;
        throw error;
      }
      return null;
    },
    { unscoped: true },
  );
}
