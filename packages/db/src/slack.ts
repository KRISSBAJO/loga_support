import { createHmac, timingSafeEqual } from "node:crypto";
import type { DeliverSlackPayload } from "./alerts.ts";
import { withWorkspace, type Pool } from "./index.ts";
import { decryptSecret } from "./webhooks.ts";

// Slack, as the API and the worker share it: calling Slack, sending one queued
// message, and checking that a request really came from Slack.

export const SLACK_API = "https://slack.com/api";

/** Slack's answer to a call: `ok`, and a short word for what went wrong when it is not. */
export interface SlackReply {
  ok: boolean;
  error?: string;
  [key: string]: unknown;
}

export async function callSlack(fetchImpl: typeof fetch, apiBase: string, token: string, method: string, body: object): Promise<SlackReply> {
  const response = await fetchImpl(`${apiBase}/${method}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status === 429) return { ok: false, error: "ratelimited" };
  if (!response.ok) return { ok: false, error: `http_${response.status}` };
  return (await response.json()) as SlackReply;
}

// Mistakes that sending again will not mend. Anything else is tried again.
const PERMANENT = new Set(["channel_not_found", "not_in_channel", "is_archived", "invalid_auth", "token_revoked", "account_inactive", "not_authed", "missing_scope", "no_permission", "msg_too_long"]);

/** What an administrator is told, in place of Slack's word for it. */
export function slackErrorInWords(code: string): string {
  switch (code) {
    case "channel_not_found":
      return "Slack could not find that channel. Check its ID.";
    case "not_in_channel":
      return "The Slack app has not been added to that channel. Invite it there, then send this again.";
    case "is_archived":
      return "That Slack channel is archived.";
    case "invalid_auth":
    case "token_revoked":
    case "account_inactive":
    case "not_authed":
      return "Slack no longer accepts the bot token. Connect Slack again with a new one.";
    case "missing_scope":
      return "The Slack app is missing a permission it needs (chat:write).";
    case "ratelimited":
      return "Slack asked us to slow down. It will be tried again.";
    default:
      return `Slack refused it (${code}).`;
  }
}

export interface SlackDeliveryOptions {
  secretsKey: string;
  /** Where "Open in LogaSupport" leads. */
  webOrigin: string;
  fetch?: typeof fetch;
  apiBase?: string;
  /** After this many tries a message is marked failed and left for an administrator to send again. */
  maxAttempts?: number;
}

/**
 * Sends one queued message. A message already sent is not sent again, so a
 * job that runs twice posts once. Throws when it should be tried again.
 */
export async function deliverSlackMessage(pool: Pool, options: SlackDeliveryOptions, payload: DeliverSlackPayload): Promise<"sent" | "failed" | "skipped"> {
  const fetchImpl = options.fetch ?? fetch;
  const maxAttempts = options.maxAttempts ?? 5;
  const again: { why: string | null } = { why: null };
  const outcome = await withWorkspace(pool, payload.workspaceId, async (tx) => {
    const found = await tx.query<{
      id: string;
      status: string;
      attempts: number;
      text: string;
      kind: string;
      alert_id: string | null;
      incident_id: string | null;
      slack_channel_id: string;
      root_id: string | null;
      root_ts: string | null;
      root_status: string | null;
    }>(
      `SELECT m.id::text AS id, m.status, m.attempts, m.text, m.kind, m.alert_id, m.incident_id, m.slack_channel_id, m.root_id::text AS root_id,
              r.slack_ts AS root_ts, r.status AS root_status
         FROM slack_messages m LEFT JOIN slack_messages r ON r.id = m.root_id
        WHERE m.id = $1 FOR UPDATE OF m`,
      [payload.messageId],
    );
    const message = found.rows[0];
    if (!message || message.status === "sent") return "skipped" as const;
    const connection = await tx.query<{ bot_token_ciphertext: string }>("SELECT bot_token_ciphertext FROM slack_connections WHERE workspace_id = $1", [payload.workspaceId]);
    const fail = async (error: string, permanent: boolean) => {
      const last = permanent || message.attempts + 1 >= maxAttempts;
      await tx.query("UPDATE slack_messages SET attempts = attempts + 1, last_error = $2, status = $3 WHERE id = $1", [message.id, error, last ? "failed" : "pending"]);
      if (!last) again.why = error;
      return "failed" as const;
    };
    if (!connection.rows[0]) return fail("Slack is not connected.", true);
    // A reply waits for the message it hangs from.
    if (message.root_id && !message.root_ts) return fail("The first message about this has not been sent yet.", message.root_status === "failed");

    const link = message.alert_id ? `${options.webOrigin}/?alert=${message.alert_id}` : message.incident_id ? `${options.webOrigin}/?incident=${message.incident_id}` : options.webOrigin;
    const blocks: object[] = [{ type: "section", text: { type: "mrkdwn", text: message.text } }];
    if (!message.root_id) {
      blocks.push({
        type: "actions",
        elements: [
          ...(message.alert_id ? [{ type: "button", text: { type: "plain_text", text: "Acknowledge" }, action_id: "acknowledge_alert", value: message.alert_id, style: "primary" }] : []),
          { type: "button", text: { type: "plain_text", text: "Open in LogaSupport" }, url: link, action_id: "open" },
        ],
      });
    }
    let reply: SlackReply;
    try {
      reply = await callSlack(fetchImpl, options.apiBase ?? SLACK_API, decryptSecret(connection.rows[0].bot_token_ciphertext, options.secretsKey), "chat.postMessage", {
        channel: message.slack_channel_id,
        text: message.text,
        blocks,
        unfurl_links: false,
        ...(message.root_ts ? { thread_ts: message.root_ts } : {}),
      });
    } catch (error) {
      return fail(`Slack could not be reached: ${(error as Error).message}`.slice(0, 300), false);
    }
    if (!reply.ok) {
      const code = reply.error ?? "unknown_error";
      await tx.query("UPDATE slack_connections SET last_error = $2, last_error_at = now() WHERE workspace_id = $1", [payload.workspaceId, slackErrorInWords(code)]);
      return fail(slackErrorInWords(code), PERMANENT.has(code));
    }
    await tx.query("UPDATE slack_messages SET status = 'sent', attempts = attempts + 1, last_error = NULL, slack_ts = $2, sent_at = now() WHERE id = $1", [message.id, String(reply.ts ?? "")]);
    await tx.query("UPDATE slack_connections SET last_ok_at = now() WHERE workspace_id = $1", [payload.workspaceId]);
    return "sent" as const;
  });
  // Said after the transaction has kept what happened, so the queue tries again and the count is not lost.
  if (again.why) throw new Error(`slack message ${payload.messageId} not sent: ${again.why}`);
  return outcome;
}

/** Whether a request carries Slack's signature for this body, made within the last five minutes. */
export function verifySlackSignature(signingSecret: string, timestamp: string | undefined, signature: string | undefined, rawBody: string, now = Date.now()): boolean {
  if (!timestamp || !signature || !/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > 300) return false;
  const expected = `v0=${createHmac("sha256", signingSecret).update(`v0:${timestamp}:${rawBody}`).digest("hex")}`;
  const given = Buffer.from(signature);
  const wanted = Buffer.from(expected);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

export function signSlackRequest(signingSecret: string, timestamp: string, rawBody: string): string {
  return `v0=${createHmac("sha256", signingSecret).update(`v0:${timestamp}:${rawBody}`).digest("hex")}`;
}
