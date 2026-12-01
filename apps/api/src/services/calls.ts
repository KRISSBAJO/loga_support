import { randomUUID } from "node:crypto";
import { decryptSecret, encryptSecret, parseWebhookUrl, resolveWebhookTarget, WebhookTargetError, withWorkspace, type Pool, type Tx } from "@logaxp/db";
import type { Config } from "../config.ts";
import { DomainError } from "../lib/errors.ts";
import type { Viewer } from "./channels.ts";
import { postStaffMessage } from "./tickets.ts";

// Calls through Patvero. The workspace connects its Patvero account with an
// API key; a call started here asks Patvero for a room that starts now,
// invites the people in the conversation by email, and leaves a card in the
// conversation with the way in. Patvero hosts the call; nothing said in it
// comes back here.
//
// Patvero's integration API: GET  /integrations/workspace           (workspace.read)
//                            POST /integrations/workspace/meetings  (meetings.write)

export const PATVERO_DEFAULT_URL = "https://api.patvero.com/api/v1";
const TIMEOUT_MS = 10_000;
const CALL_MINUTES = 60;
const MAX_INVITEES = 100;

export interface CallDeps {
  fetch: typeof fetch;
  /** False in tests, where the stand-in Patvero has no real address to look up. */
  checkAddresses: boolean;
}

interface Actor {
  workspaceId: string;
  membershipId: string;
}

const notConnected = () => new DomainError(409, "video_not_connected", "Calls are not set up. An administrator can connect Patvero under Settings, Video calls.");

/** Only a public https address: the key is sent there. */
async function patveroUrl(raw: string, path: string, config: Config, deps: CallDeps): Promise<URL> {
  const policy = { allowPrivate: config.webhooksAllowPrivateTargets };
  try {
    const url = parseWebhookUrl(`${raw.replace(/\/+$/, "")}${path}`, policy);
    if (deps.checkAddresses) await resolveWebhookTarget(url, policy);
    return url;
  } catch (error) {
    if (error instanceof WebhookTargetError) throw new DomainError(422, "invalid_api_url", "Patvero's address must be a public https address, such as https://api.patvero.com/api/v1.");
    throw error;
  }
}

/** What Patvero said when it refused, in a sentence a person can act on. Never the key. */
function refusal(status: number, body: unknown): string {
  if (status === 401) return "Patvero did not accept that API key. Check it was copied in full and has not been revoked.";
  if (status === 403) return "The API key needs the scopes meetings.write and workspace.read.";
  const message = (body as { error?: { message?: unknown }; message?: unknown } | null)?.error?.message ?? (body as { message?: unknown } | null)?.message;
  return typeof message === "string" && message ? `Patvero said: ${message.slice(0, 200)}` : `Patvero answered ${status}.`;
}

async function callPatvero(url: URL, key: string, deps: CallDeps, init: { method: "GET" | "POST"; body?: object; idempotencyKey?: string }) {
  let response: Response;
  try {
    response = await deps.fetch(url, {
      method: init.method,
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        authorization: `Bearer ${key}`,
        accept: "application/json",
        ...(init.body ? { "content-type": "application/json" } : {}),
        ...(init.idempotencyKey ? { "x-idempotency-key": init.idempotencyKey } : {}),
      },
      ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    });
  } catch {
    throw new DomainError(502, "video_unreachable", "Patvero could not be reached. Try again in a moment.");
  }
  const body = (await response.json().catch(() => null)) as { data?: unknown } | null;
  // Patvero wraps what it returns as { success, data, meta }.
  return { ok: response.ok, status: response.status, body, data: (body && typeof body === "object" && "data" in body ? body.data : body) as Record<string, unknown> | null };
}

// ---- The connection ---------------------------------------------------------------------

export async function getVideoConnection(tx: Tx) {
  const found = await tx.query<{ provider: string; api_url: string; account_name: string | null; ok_at: Date | null; error: string | null; connected_by: string | null; updated_at: Date }>(
    `SELECT v.provider, v.api_url, v.account_name, v.ok_at, v.error, m.display_name AS connected_by, v.updated_at
       FROM video_connections v LEFT JOIN staff_memberships m ON m.id = v.connected_by`,
  );
  return { connection: found.rows[0] ?? null, default_api_url: PATVERO_DEFAULT_URL };
}

/** Checks the key with Patvero first; only a key Patvero accepts is kept. */
export async function saveVideoConnection(pool: Pool, config: Config, deps: CallDeps, actor: Actor, input: { api_url?: string | undefined; api_key: string }) {
  const apiUrl = (input.api_url?.trim() || PATVERO_DEFAULT_URL).replace(/\/+$/, "");
  const checked = await callPatvero(await patveroUrl(apiUrl, "/integrations/workspace", config, deps), input.api_key.trim(), deps, { method: "GET" });
  if (!checked.ok) throw new DomainError(422, "video_key_refused", refusal(checked.status, checked.body));
  const account = (checked.data as { workspace?: { name?: unknown } } | null)?.workspace?.name;
  return withWorkspace(pool, actor.workspaceId, async (tx) => {
    await tx.query(
      `INSERT INTO video_connections (workspace_id, api_url, api_key_ciphertext, account_name, ok_at, error, connected_by, updated_at)
       VALUES ($1, $2, $3, $4, now(), NULL, $5, now())
       ON CONFLICT (workspace_id) DO UPDATE SET api_url = EXCLUDED.api_url, api_key_ciphertext = EXCLUDED.api_key_ciphertext, account_name = EXCLUDED.account_name,
         ok_at = now(), error = NULL, connected_by = EXCLUDED.connected_by, updated_at = now()`,
      [actor.workspaceId, apiUrl, encryptSecret(input.api_key.trim(), config.secretsKey), typeof account === "string" ? account.slice(0, 200) : null, actor.membershipId],
    );
    // The key itself is never written to the audit log.
    await tx.query("INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data) VALUES ($1, 'staff', $2, 'video.connected', 'workspace', $1, $3)", [
      actor.workspaceId, actor.membershipId, JSON.stringify({ provider: "patvero", api_url: apiUrl }),
    ]);
    return getVideoConnection(tx);
  });
}

/** Asks Patvero again whether the stored key still works, and records the answer. */
export async function testVideoConnection(pool: Pool, config: Config, deps: CallDeps, actor: Actor) {
  const stored = await withWorkspace(pool, actor.workspaceId, (tx) => tx.query<{ api_url: string; api_key_ciphertext: string }>("SELECT api_url, api_key_ciphertext FROM video_connections"));
  const row = stored.rows[0];
  if (!row) throw notConnected();
  const checked = await callPatvero(await patveroUrl(row.api_url, "/integrations/workspace", config, deps), decryptSecret(row.api_key_ciphertext, config.secretsKey), deps, { method: "GET" });
  const error = checked.ok ? null : refusal(checked.status, checked.body);
  await withWorkspace(pool, actor.workspaceId, (tx) =>
    tx.query("UPDATE video_connections SET ok_at = CASE WHEN $1 THEN now() ELSE ok_at END, error = $2", [checked.ok, error]),
  );
  return { ok: checked.ok, error };
}

export async function deleteVideoConnection(tx: Tx, actor: Actor): Promise<void> {
  const gone = await tx.query("DELETE FROM video_connections");
  if (gone.rowCount) {
    await tx.query("INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id) VALUES ($1, 'staff', $2, 'video.disconnected', 'workspace', $1)", [actor.workspaceId, actor.membershipId]);
  }
}

// ---- A call --------------------------------------------------------------------------

export type CallPlace = { channelId: string } | { incidentId: string } | { ticketId: string };

interface Plan {
  title: string;
  /** Where the card goes: a channel, and for a request a team-only note on it. */
  channelId: string | null;
  ticketId: string | null;
  incidentId: string | null;
  people: string[];
}

/** Who a call from this place is for, and what it is called. Everything is read as the person starting it. */
async function plan(tx: Tx, viewer: Viewer, place: CallPlace): Promise<Plan> {
  const membersOf = async (channelId: string) =>
    (await tx.query<{ membership_id: string }>(
      "SELECT n.membership_id FROM channel_members n JOIN staff_memberships m ON m.id = n.membership_id AND m.deactivated_at IS NULL WHERE n.channel_id = $1",
      [channelId],
    )).rows.map((row) => row.membership_id);
  if ("channelId" in place) {
    const found = await tx.query<{ id: string; name: string; kind: string; archived_at: Date | null; label: string }>(
      "SELECT c.id, c.name, c.kind, c.archived_at, channel_label(c.id, $2) AS label FROM channels c WHERE c.id = $1",
      [place.channelId, viewer.membershipId],
    );
    const channel = found.rows[0];
    if (!channel) throw new DomainError(404, "not_found", "Channel not found");
    if (channel.archived_at) throw new DomainError(409, "archived", "This channel is archived.");
    const people = await membersOf(channel.id);
    const me = (await tx.query<{ display_name: string }>("SELECT display_name FROM staff_memberships WHERE id = $1", [viewer.membershipId])).rows[0]!.display_name;
    return { title: channel.kind === "direct" ? `${me}, ${channel.label}` : `#${channel.name}`, channelId: channel.id, ticketId: null, incidentId: null, people: [...new Set([viewer.membershipId, ...people])] };
  }
  if ("incidentId" in place) {
    const found = await tx.query<{ id: string; title: string; lead_id: string | null; channel_id: string | null }>(
      `SELECT i.id, i.title, i.lead_id, (SELECT c.id FROM channels c WHERE c.incident_id = i.id AND c.archived_at IS NULL ORDER BY c.created_at LIMIT 1) AS channel_id
         FROM incidents i WHERE i.id = $1`,
      [place.incidentId],
    );
    const incident = found.rows[0];
    if (!incident) throw new DomainError(404, "not_found", "Incident not found");
    const people = incident.channel_id ? await membersOf(incident.channel_id) : [];
    return {
      title: `Incident: ${incident.title}`.slice(0, 255),
      channelId: incident.channel_id,
      ticketId: null,
      incidentId: incident.id,
      people: [...new Set([viewer.membershipId, ...(incident.lead_id ? [incident.lead_id] : []), ...people])],
    };
  }
  const found = await tx.query<{ id: string; reference: string; assignee_id: string | null }>("SELECT id, reference, assignee_id FROM tickets WHERE id = $1", [place.ticketId]);
  const ticket = found.rows[0];
  if (!ticket) throw new DomainError(404, "not_found", "Request not found");
  // The room is named by the request's reference: a customer's words do not leave for another service.
  return { title: `Request ${ticket.reference}`, channelId: null, ticketId: ticket.id, incidentId: null, people: [...new Set([viewer.membershipId, ...(ticket.assignee_id ? [ticket.assignee_id] : [])])] };
}

/**
 * Starts a call where the person is: Patvero makes a room that starts now and
 * emails an invitation to everyone in the conversation; a card is left there.
 */
export async function startCall(pool: Pool, config: Config, deps: CallDeps, viewer: Viewer, place: CallPlace) {
  const callId = randomUUID();
  const { connection, invitees, timezone, where } = await withWorkspace(pool, viewer.workspaceId, async (tx) => {
    const stored = await tx.query<{ api_url: string; api_key_ciphertext: string }>("SELECT api_url, api_key_ciphertext FROM video_connections");
    if (!stored.rows[0]) throw notConnected();
    const where = await plan(tx, viewer, place);
    const people = await tx.query<{ email: string | null; name: string }>(
      "SELECT staff_email_for_membership(m.id) AS email, m.display_name AS name FROM staff_memberships m WHERE m.id = ANY ($1::uuid[]) AND m.deactivated_at IS NULL",
      [where.people],
    );
    const zone = await tx.query<{ zone: string }>("SELECT person_timezone($1) AS zone", [viewer.membershipId]);
    return {
      connection: stored.rows[0],
      where,
      timezone: zone.rows[0]?.zone ?? "UTC",
      invitees: people.rows.filter((row) => row.email).slice(0, MAX_INVITEES).map((row) => ({ email: row.email!, displayName: row.name.slice(0, 128) })),
    };
  });

  const made = await callPatvero(await patveroUrl(connection.api_url, "/integrations/workspace/meetings", config, deps), decryptSecret(connection.api_key_ciphertext, config.secretsKey), deps, {
    method: "POST",
    idempotencyKey: `logarelay-${callId}`,
    body: {
      title: where.title,
      scheduledStartAt: new Date().toISOString(),
      timeZone: timezone,
      durationMinutes: CALL_MINUTES,
      reminderMinutesBefore: 0,
      invitees,
      createChatSpace: false,
      externalReference: `logarelay:call:${callId}`,
    },
  });
  if (!made.ok) {
    const error = refusal(made.status, made.body);
    await withWorkspace(pool, viewer.workspaceId, (tx) => tx.query("UPDATE video_connections SET error = $1", [error]));
    throw new DomainError(made.status === 401 || made.status === 403 ? 409 : 502, "video_refused", error);
  }
  const meeting = made.data as { id?: unknown; joinUrl?: unknown; joinCode?: unknown } | null;
  const joinUrl = typeof meeting?.joinUrl === "string" && /^https:\/\//.test(meeting.joinUrl) ? meeting.joinUrl : null;
  if (!joinUrl || typeof meeting?.id !== "string") throw new DomainError(502, "video_refused", "Patvero made the room but did not say how to join it.");

  return withWorkspace(pool, viewer.workspaceId, async (tx) => {
    await tx.query(
      `INSERT INTO calls (id, workspace_id, started_by, channel_id, ticket_id, incident_id, meeting_id, join_url, join_code, title, invited)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [callId, viewer.workspaceId, viewer.membershipId, where.channelId, where.ticketId, where.incidentId, meeting.id, joinUrl,
       typeof meeting.joinCode === "string" ? meeting.joinCode.slice(0, 100) : null, where.title, invitees.length],
    );
    if (where.channelId) {
      await tx.query("INSERT INTO channel_posts (workspace_id, channel_id, author_membership_id, body, call_id, incident_id) VALUES ($1, $2, $3, $4, $5, $6)", [
        viewer.workspaceId, where.channelId, viewer.membershipId, "Started a call.", callId, where.incidentId,
      ]);
      await tx.query("UPDATE video_connections SET ok_at = now(), error = NULL");
    } else if (where.ticketId) {
      await postStaffMessage(tx, { workspaceId: viewer.workspaceId, ticketId: where.ticketId, membershipId: viewer.membershipId, body: `Started a call: ${joinUrl}`, visibility: "internal" });
    }
    await tx.query("INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data) VALUES ($1, 'staff', $2, 'call.started', 'call', $3, $4)", [
      viewer.workspaceId, viewer.membershipId, callId, JSON.stringify({ invited: invitees.length, channel_id: where.channelId, ticket_id: where.ticketId, incident_id: where.incidentId }),
    ]);
    return { id: callId, title: where.title, join_url: joinUrl, invited: invitees.length, channel_id: where.channelId };
  });
}

/** Whether calls can be started here, for showing the button. */
export async function callsAvailable(tx: Tx) {
  const found = await tx.query<{ provider: string }>("SELECT provider FROM video_connections");
  return { enabled: found.rows.length > 0, provider: found.rows[0]?.provider ?? null };
}
