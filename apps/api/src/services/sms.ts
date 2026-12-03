import {
  callTwilio,
  decryptSecret,
  encryptSecret,
  formatPhone,
  twilioErrorInWords,
  verifyTwilioSignature,
  withWorkspace,
  type ObjectStore,
  type Pool,
  type Tx,
} from "@logaxp/db";
import { DomainError } from "../lib/errors.ts";
import { normalizePhone } from "./customerLinks.ts";
import { takeChannelMessage } from "./social.ts";

// SMS with customers, through the company's own Twilio number.
//
// An administrator gives the account SID, the auth token and the number. We
// check them with Twilio and point the number's incoming-message address at
// /v1/sms/<workspace>/inbound, so nothing has to be pasted into Twilio.
// Twilio signs each request with the auth token. A texter is known by their
// phone number, as on WhatsApp, so one person on both is one customer.
// Replies go back from the worker; Twilio tells us at /v1/sms/<workspace>/status
// when one could not be delivered.

interface Actor {
  workspaceId: string;
  membershipId: string;
}

export interface SmsOptions {
  secretsKey: string;
  fetch: typeof fetch;
  twilioBase: string;
  publicApiUrl: string;
}

const audit = (tx: Tx, actor: Actor, action: string, data: object = {}) =>
  tx.query("INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data) VALUES ($1, 'staff', $2, $3, 'workspace', $1, $4)", [
    actor.workspaceId, actor.membershipId, action, JSON.stringify(data),
  ]);

export const smsInboundUrl = (publicApiUrl: string, workspaceId: string) => `${publicApiUrl}/v1/sms/${workspaceId}/inbound`;
export const smsStatusUrl = (publicApiUrl: string, workspaceId: string) => `${publicApiUrl}/v1/sms/${workspaceId}/status`;

export async function smsOverview(tx: Tx) {
  const row = (await tx.query<{
    account_sid: string; phone_number: string; application_id: string; application_name: string; connected_at: Date; connected_by: string | null;
    last_inbound_at: Date | null; last_ok_at: Date | null; last_error: string | null; last_error_at: Date | null;
  }>(
    `SELECT s.account_sid, s.phone_number, s.application_id, a.name AS application_name, s.connected_at, m.display_name AS connected_by,
            s.last_inbound_at, s.last_ok_at, s.last_error, s.last_error_at
       FROM sms_connections s JOIN applications a ON a.id = s.application_id LEFT JOIN staff_memberships m ON m.id = s.connected_by`,
  )).rows[0];
  // The SID is shown only in part: enough to recognise the account.
  return row ? { ...row, account_sid: `${row.account_sid.slice(0, 6)}…${row.account_sid.slice(-4)}`, phone_number: formatPhone(row.phone_number) } : null;
}

/** Connects the Twilio number: checked with Twilio, and its incoming texts pointed at us. */
export async function connectSms(
  tx: Tx,
  actor: Actor,
  options: SmsOptions,
  input: { account_sid?: string | undefined; auth_token?: string | undefined; phone_number?: string | undefined; application_id?: string | undefined },
): Promise<void> {
  const existing = (await tx.query<{ account_sid: string; auth_token_ciphertext: string; phone_number: string; application_id: string }>(
    "SELECT account_sid, auth_token_ciphertext, phone_number, application_id FROM sms_connections",
  )).rows[0];
  const sid = input.account_sid ?? existing?.account_sid;
  const token = input.auth_token ?? (existing ? decryptSecret(existing.auth_token_ciphertext, options.secretsKey) : null);
  const phone = input.phone_number !== undefined ? normalizePhone(input.phone_number) : existing?.phone_number;
  if (!sid || !token || !phone) throw new DomainError(422, "twilio_required", "Enter the account SID, the auth token and the number customers text.");

  let applicationId = input.application_id ?? existing?.application_id;
  if (applicationId) {
    if (!(await tx.query("SELECT 1 FROM applications WHERE id = $1 AND slug <> 'employee-portal'", [applicationId])).rowCount) {
      throw new DomainError(422, "unknown_application", "That application does not exist.");
    }
  } else {
    applicationId = (await tx.query<{ id: string }>("SELECT id FROM applications WHERE slug <> 'employee-portal' ORDER BY created_at LIMIT 1")).rows[0]?.id;
    if (!applicationId) throw new DomainError(422, "no_application", "Add an application first: requests are filed under one.");
  }

  // The number must be one of this account's, and able to receive texts.
  let phoneSid: string;
  try {
    const found = await callTwilio(options.fetch, options.twilioBase, sid, token, `/IncomingPhoneNumbers.json?PhoneNumber=${encodeURIComponent(`+${phone}`)}`);
    if (!found.ok) throw new DomainError(422, "twilio_refused", twilioErrorInWords(found));
    const number = (found.body.incoming_phone_numbers as { sid?: unknown; capabilities?: { sms?: unknown } }[] | undefined)?.[0];
    if (!number || typeof number.sid !== "string") throw new DomainError(422, "number_not_found", "That number is not in this Twilio account.");
    if (number.capabilities?.sms === false) throw new DomainError(422, "number_cannot_text", "That Twilio number can't receive texts. Choose one with SMS.");
    phoneSid = number.sid;
    const pointed = await callTwilio(options.fetch, options.twilioBase, sid, token, `/IncomingPhoneNumbers/${encodeURIComponent(phoneSid)}.json`, {
      SmsUrl: smsInboundUrl(options.publicApiUrl, actor.workspaceId),
      SmsMethod: "POST",
    });
    if (!pointed.ok) throw new DomainError(422, "twilio_refused", twilioErrorInWords(pointed));
  } catch (error) {
    if (error instanceof DomainError) throw error;
    throw new DomainError(502, "twilio_unreachable", "Twilio could not be reached. Try again in a moment.");
  }

  await tx.query(
    `INSERT INTO sms_connections (workspace_id, account_sid, auth_token_ciphertext, phone_number, phone_sid, application_id, connected_by, last_ok_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now())
     ON CONFLICT (workspace_id) DO UPDATE SET account_sid = EXCLUDED.account_sid, auth_token_ciphertext = EXCLUDED.auth_token_ciphertext,
       phone_number = EXCLUDED.phone_number, phone_sid = EXCLUDED.phone_sid, application_id = EXCLUDED.application_id,
       last_ok_at = now(), last_error = NULL, last_error_at = NULL`,
    [actor.workspaceId, sid, encryptSecret(token, options.secretsKey), phone, phoneSid, applicationId, actor.membershipId],
  );
  await audit(tx, actor, existing ? "sms.updated" : "sms.connected", { number: formatPhone(phone) });
}

/** Disconnects the number. Its texts are no longer taken; Twilio keeps the address until it is changed there. */
export async function disconnectSms(tx: Tx, actor: Actor): Promise<void> {
  const removed = await tx.query("DELETE FROM sms_connections WHERE workspace_id = $1", [actor.workspaceId]);
  if (removed.rowCount) await audit(tx, actor, "sms.disconnected");
}

/** Checks Twilio's signature for this workspace. Null when it is not Twilio, or the workspace has no number. */
export async function fromTwilio(pool: Pool, secretsKey: string, workspaceId: string, url: string, params: Record<string, string>, signature: string | undefined) {
  const found = (await withWorkspace(pool, workspaceId, (tx) =>
    tx.query<{ auth_token_ciphertext: string; phone_number: string; application_id: string; account_sid: string }>(
      "SELECT auth_token_ciphertext, phone_number, application_id, account_sid FROM sms_connections",
    ), { unscoped: true })).rows[0];
  if (!found) return null;
  if (!verifyTwilioSignature(decryptSecret(found.auth_token_ciphertext, secretsKey), url, params, signature)) return null;
  return found;
}

/** A text from a customer. */
export async function smsInbound(pool: Pool, options: SmsOptions, store: ObjectStore, workspaceId: string, connection: { phone_number: string; application_id: string; account_sid: string; auth_token_ciphertext: string }, params: Record<string, string>): Promise<boolean> {
  const from = (params.From ?? "").replace(/^\+/, "");
  const to = (params.To ?? "").replace(/^\+/, "");
  const sid = params.MessageSid ?? params.SmsSid ?? "";
  // Only texts to this workspace's number, from a real number.
  if (!/^[0-9]{6,15}$/.test(from) || to !== connection.phone_number || !sid || params.AccountSid !== connection.account_sid) return false;

  const files: { data: Buffer; filename: string | undefined }[] = [];
  const notes: string[] = [];
  const media = Math.min(Number(params.NumMedia ?? 0) || 0, 5);
  const token = decryptSecret(connection.auth_token_ciphertext, options.secretsKey);
  for (let index = 0; index < media; index++) {
    const url = params[`MediaUrl${index}`];
    if (!url || !/^https:\/\//.test(url)) continue;
    try {
      // Twilio's media needs the account's credentials.
      const response = await options.fetch(url, { headers: { authorization: `Basic ${Buffer.from(`${connection.account_sid}:${token}`).toString("base64")}` }, signal: AbortSignal.timeout(20_000) });
      const data = response.ok ? Buffer.from(await response.arrayBuffer()) : null;
      if (data && data.length > 0 && data.length <= 10 * 1024 * 1024) files.push({ data, filename: undefined });
      else notes.push("(Sent a picture by text, which can't be shown here.)");
    } catch {
      notes.push("(Sent a picture by text, which can't be shown here.)");
    }
  }

  return takeChannelMessage(pool, store, workspaceId, connection.application_id, {
    channel: "sms",
    externalUserId: from,
    name: null,
    handle: formatPhone(from),
    messageId: sid,
    quotedId: null,
    body: (params.Body ?? "").slice(0, 20_000).trim(),
    files,
    notes,
  });
}

/** Twilio's report on a text we sent. Only a failure changes anything here. */
export async function smsStatus(pool: Pool, workspaceId: string, params: Record<string, string>): Promise<void> {
  const state = params.MessageStatus ?? params.SmsStatus;
  const sid = params.MessageSid ?? params.SmsSid;
  if (!sid || (state !== "failed" && state !== "undelivered")) return;
  await withWorkspace(pool, workspaceId, async (tx) => {
    const row = (await tx.query<{ id: string; notification_id: string | null; ticket_id: string | null; message_id: string | null; status: string }>(
      "SELECT id::text, notification_id, ticket_id, message_id, status FROM social_messages WHERE channel = 'sms' AND external_message_id = $1 AND direction = 'out' FOR UPDATE",
      [sid],
    )).rows[0];
    if (!row || row.status === "failed") return;
    const reason = twilioErrorInWords({ ok: false, status: 400, body: { code: Number(params.ErrorCode) || null, message: params.ErrorMessage ?? (state === "undelivered" ? "The carrier did not deliver the text." : undefined) } });
    await tx.query("UPDATE social_messages SET status = 'failed', error = $2 WHERE id = $1", [row.id, reason]);
    if (row.notification_id && row.ticket_id) {
      await tx.query("UPDATE notifications SET status = 'failed' WHERE id = $1", [row.notification_id]);
      await tx.query("INSERT INTO delivery_attempts (workspace_id, notification_id, outcome, error) VALUES ($1, $2, 'failed', $3)", [workspaceId, row.notification_id, reason]);
      await tx.query(
        "INSERT INTO ticket_events (workspace_id, ticket_id, type, actor_type, actor_id, data) VALUES ($1, $2, 'notification.failed', 'system', NULL, $3)",
        [workspaceId, row.ticket_id, JSON.stringify({ message_id: row.message_id, channel: "sms", reason })],
      );
    }
  });
}
