import {
  callTelegram,
  callTwilio,
  TWILIO_API_BASE,
  twilioErrorInWords,
  callWhatsApp,
  decryptSecret,
  META_HUMAN_AGENT_MS,
  META_WINDOW_MS,
  metaMessagingErrorInWords,
  TELEGRAM_API_BASE,
  telegramErrorInWords,
  WHATSAPP_API_BASE,
  type SocialChannel,
  type Tx,
} from "@logaxp/db";
import type { WhatsAppOutcome } from "./whatsappReply.ts";

// A reply on a request that came by Messenger, Instagram or Telegram goes
// back there.
//
// Telegram takes a bot's message at any time. Messenger and Instagram take
// one freely for 24 hours after the customer last wrote, and after that, for
// up to seven days, only as a person's reply (the human agent tag, which the
// Meta app must be approved for). Past that, or if Meta refuses, a customer
// who has an email address is emailed instead; otherwise the reply is marked
// not delivered and the desk is told why.

export interface SocialDeps {
  secretsKey: string;
  fetch?: typeof fetch;
  graphBase?: string;
  telegramBase?: string;
  twilioBase?: string;
  /** Where the API is reached, so Twilio can report a text that could not be delivered. */
  publicApiUrl?: string;
}

export interface SocialNotification {
  channel: SocialChannel;
  notificationId: string;
  workspaceId: string;
  ticketId: string;
  messageId: string;
  contactId: string;
  body: string;
  link: () => Promise<string>;
  files: number;
  canEmail: boolean;
}

const LIMIT: Record<SocialChannel, number> = { messenger: 2000, instagram: 1000, telegram: 4096, sms: 1600 };

/** Splits a reply where the channel's limit would cut it, at a paragraph or line if it can. */
export function splitFor(channel: SocialChannel, text: string): string[] {
  const max = LIMIT[channel];
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const window = rest.slice(0, max);
    const at = Math.max(window.lastIndexOf("\n\n"), window.lastIndexOf("\n"), window.lastIndexOf(". ") + 1);
    const cut = at > max / 2 ? at : max;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

const attempt = (tx: Tx, reply: SocialNotification, outcome: "delivered" | "failed", error: string | null) =>
  tx.query("INSERT INTO delivery_attempts (workspace_id, notification_id, outcome, error) VALUES ($1, $2, $3, $4)", [reply.workspaceId, reply.notificationId, outcome, error]);

async function fail(tx: Tx, reply: SocialNotification, reason: string): Promise<WhatsAppOutcome> {
  await attempt(tx, reply, "failed", reason);
  await tx.query("UPDATE notifications SET status = 'failed' WHERE id = $1", [reply.notificationId]);
  await tx.query(
    "INSERT INTO ticket_events (workspace_id, ticket_id, type, actor_type, actor_id, data) VALUES ($1, $2, 'notification.failed', 'system', NULL, $3)",
    [reply.workspaceId, reply.ticketId, JSON.stringify({ message_id: reply.messageId, channel: reply.channel, reason })],
  );
  return { done: "failed" };
}

const WORDS: Record<SocialChannel, string> = { messenger: "Messenger", instagram: "Instagram", telegram: "Telegram", sms: "SMS" };

export async function sendOnSocial(tx: Tx, deps: SocialDeps, reply: SocialNotification): Promise<WhatsAppOutcome> {
  const fetchImpl = deps.fetch ?? fetch;
  const elsewhere = (reason: string) => (reply.canEmail ? Promise.resolve<WhatsAppOutcome>({ done: "email" }) : fail(tx, reply, reason));

  // A texter is reached at their phone number; the others at the channel's own ID for them.
  const identity = (await tx.query<{ external_id: string }>(
    reply.channel === "sms"
      ? "SELECT phone AS external_id FROM contacts WHERE id = $1 AND phone IS NOT NULL AND $2::text = 'sms'"
      : "SELECT external_id FROM channel_identities WHERE contact_id = $1 AND channel = $2 ORDER BY created_at DESC LIMIT 1",
    [reply.contactId, reply.channel],
  )).rows[0];
  if (!identity) return elsewhere(`This customer can't be reached on ${WORDS[reply.channel]}.`);
  const lastIn = (await tx.query<{ at: Date | null }>(
    "SELECT max(created_at) AS at FROM social_messages WHERE contact_id = $1 AND channel = $2 AND direction = 'in'",
    [reply.contactId, reply.channel],
  )).rows[0]?.at ?? null;

  let text = reply.body;
  if (reply.files > 0) text += `\n\nFiles: ${await reply.link()}`;
  const sent: string[] = [];
  const connectionTable = reply.channel === "telegram" ? "telegram_connections" : reply.channel === "sms" ? "sms_connections" : "meta_page_connections";

  try {
    if (reply.channel === "sms") {
      const connection = (await tx.query<{ account_sid: string; auth_token_ciphertext: string; phone_number: string }>(
        "SELECT account_sid, auth_token_ciphertext, phone_number FROM sms_connections",
      )).rows[0];
      if (!connection) return elsewhere("SMS is no longer connected, so the reply could not be sent by text.");
      const token = decryptSecret(connection.auth_token_ciphertext, deps.secretsKey);
      for (const part of splitFor("sms", text)) {
        const answer = await callTwilio(fetchImpl, deps.twilioBase ?? TWILIO_API_BASE, connection.account_sid, token, "/Messages.json", {
          To: `+${identity.external_id}`,
          From: `+${connection.phone_number}`,
          Body: part,
          ...(deps.publicApiUrl ? { StatusCallback: `${deps.publicApiUrl.replace(/\/+$/, "")}/v1/sms/${reply.workspaceId}/status` } : {}),
        });
        if (!answer.ok) {
          if (sent.length) break;
          const message = twilioErrorInWords(answer);
          await tx.query("UPDATE sms_connections SET last_error = $1, last_error_at = now()", [message]);
          if (answer.status >= 500 || answer.status === 429) {
            await attempt(tx, reply, "failed", message);
            return { failure: new Error(message) };
          }
          return elsewhere(message);
        }
        if (typeof answer.body.sid === "string") sent.push(answer.body.sid);
      }
    } else if (reply.channel === "telegram") {
      const connection = (await tx.query<{ token_ciphertext: string }>("SELECT token_ciphertext FROM telegram_connections")).rows[0];
      if (!connection) return elsewhere("Telegram is no longer connected, so the reply could not be sent there.");
      const token = decryptSecret(connection.token_ciphertext, deps.secretsKey);
      for (const part of splitFor("telegram", text)) {
        const answer = await callTelegram(fetchImpl, deps.telegramBase ?? TELEGRAM_API_BASE, token, "sendMessage", { chat_id: identity.external_id, text: part, link_preview_options: { is_disabled: false } });
        if (!answer.ok) {
          if (sent.length) break;
          const message = telegramErrorInWords(answer);
          await tx.query("UPDATE telegram_connections SET last_error = $1, last_error_at = now()", [message]);
          if (answer.status >= 500 || answer.status === 429) {
            await attempt(tx, reply, "failed", message);
            return { failure: new Error(message) };
          }
          return elsewhere(message);
        }
        sent.push(`${identity.external_id}:${String(answer.result?.message_id ?? "")}`);
      }
    } else {
      const connection = (await tx.query<{ page_id: string; access_token_ciphertext: string; messenger_enabled: boolean; instagram_enabled: boolean }>(
        "SELECT page_id, access_token_ciphertext, messenger_enabled, instagram_enabled FROM meta_page_connections",
      )).rows[0];
      if (!connection || !(reply.channel === "messenger" ? connection.messenger_enabled : connection.instagram_enabled)) {
        return elsewhere(`${WORDS[reply.channel]} is no longer connected, so the reply could not be sent there.`);
      }
      const age = lastIn ? Date.now() - lastIn.getTime() : Infinity;
      if (age >= META_HUMAN_AGENT_MS) return elsewhere(`More than seven days have passed since the customer last wrote on ${WORDS[reply.channel]}, so Meta won't take a reply.`);
      const tagged = age >= META_WINDOW_MS;
      const token = decryptSecret(connection.access_token_ciphertext, deps.secretsKey);
      for (const part of splitFor(reply.channel, text)) {
        const answer = await callWhatsApp(fetchImpl, deps.graphBase ?? WHATSAPP_API_BASE, token, `${encodeURIComponent(connection.page_id)}/messages`, {
          recipient: { id: identity.external_id },
          messaging_type: tagged ? "MESSAGE_TAG" : "RESPONSE",
          ...(tagged ? { tag: "HUMAN_AGENT" } : {}),
          message: { text: part },
        });
        if (!answer.ok) {
          if (sent.length) break;
          const error = answer.body.error as { code?: unknown; error_subcode?: unknown; message?: unknown } | undefined;
          const code = typeof error?.code === "number" ? error.code : null;
          const message = metaMessagingErrorInWords(code, typeof error?.error_subcode === "number" ? error.error_subcode : null, typeof error?.message === "string" ? error.message : null);
          await tx.query("UPDATE meta_page_connections SET last_error = $1, last_error_at = now()", [message]);
          if (answer.status >= 500 || code === 4 || code === 613 || code === 32 || code === 2) {
            await attempt(tx, reply, "failed", message);
            return { failure: new Error(message) };
          }
          return elsewhere(message);
        }
        if (typeof answer.body.message_id === "string") sent.push(answer.body.message_id);
      }
    }
  } catch (failure) {
    if (sent.length === 0) {
      const message = `${WORDS[reply.channel]} could not be reached: ${(failure as Error).message}`;
      await attempt(tx, reply, "failed", message);
      return { failure: new Error(message) };
    }
  }

  for (const id of sent) {
    await tx.query(
      `INSERT INTO social_messages (workspace_id, channel, external_message_id, direction, contact_id, ticket_id, message_id, notification_id, status)
       VALUES ($1, $2, $3, 'out', $4, $5, $6, $7, 'sent') ON CONFLICT (workspace_id, channel, external_message_id) DO NOTHING`,
      [reply.workspaceId, reply.channel, id, reply.contactId, reply.ticketId, reply.messageId, reply.notificationId],
    );
  }
  await attempt(tx, reply, "delivered", null);
  await tx.query("UPDATE notifications SET status = 'sent', sent_at = now() WHERE id = $1", [reply.notificationId]);
  await tx.query(`UPDATE ${connectionTable} SET last_ok_at = now(), last_error = NULL, last_error_at = NULL`);
  return { done: "sent" };
}
