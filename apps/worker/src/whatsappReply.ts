import {
  callWhatsApp,
  decryptSecret,
  templateText,
  whatsappError,
  whatsappRetryable,
  WHATSAPP_API_BASE,
  WHATSAPP_WINDOW_MS,
  type Tx,
} from "@logaxp/db";

// A reply on a request that came by WhatsApp goes back on WhatsApp.
//
// WhatsApp lets a business write freely for 24 hours after the customer last
// wrote. After that, it accepts only a template the workspace has had
// approved by Meta: its one variable carries the reply. With no template, a
// customer who also has an email address is emailed instead; otherwise the
// reply is marked as not delivered, and the desk says why.

export interface WhatsAppDeps {
  secretsKey: string;
  fetch?: typeof fetch;
  /** Meta's Graph API: WhatsApp, and Messenger and Instagram. */
  apiBase?: string;
  /** Telegram's Bot API. */
  telegramBase?: string;
  /** Twilio's REST API, for texts. */
  twilioBase?: string;
  /** Where the API is reached, so Twilio can report a text that could not be delivered. */
  publicApiUrl?: string;
}

export interface WhatsAppNotification {
  notificationId: string;
  workspaceId: string;
  ticketId: string;
  messageId: string;
  contactId: string;
  phone: string;
  body: string;
  lastIn: Date | null;
  /** A link that opens the request, for replies with files. */
  link: () => Promise<string>;
  files: number;
  /** Whether the customer can be emailed instead. */
  canEmail: boolean;
}

/**
 * "sent" and "failed" are final; "email" means send it the usual way instead;
 * a failure is thrown back so the queue tries again later.
 */
export type WhatsAppOutcome = { done: "sent" | "failed" | "email" } | { failure: Error };

const MAX_TEXT = 4000;

/** Splits a long reply where WhatsApp's limit would cut it, at a paragraph or line if it can. */
export function splitReply(text: string): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > MAX_TEXT) {
    const window = rest.slice(0, MAX_TEXT);
    const at = Math.max(window.lastIndexOf("\n\n"), window.lastIndexOf("\n"), window.lastIndexOf(". ") + 1);
    const cut = at > MAX_TEXT / 2 ? at : MAX_TEXT;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

export async function sendOnWhatsApp(tx: Tx, deps: WhatsAppDeps, reply: WhatsAppNotification): Promise<WhatsAppOutcome> {
  const connection = (
    await tx.query<{ phone_number_id: string; access_token_ciphertext: string; template_name: string | null; template_language: string }>(
      "SELECT phone_number_id, access_token_ciphertext, template_name, template_language FROM whatsapp_connections",
    )
  ).rows[0];
  // Disconnected since the customer wrote: email, if there is an address.
  if (!connection) return reply.canEmail ? { done: "email" } : fail(tx, reply, "WhatsApp is no longer connected, so the reply could not be sent there.");

  const windowOpen = reply.lastIn !== null && Date.now() - reply.lastIn.getTime() < WHATSAPP_WINDOW_MS;
  if (!windowOpen && !connection.template_name) {
    return reply.canEmail
      ? { done: "email" }
      : fail(tx, reply, "More than 24 hours have passed since the customer last wrote on WhatsApp, and no reply template is set (Settings, WhatsApp).");
  }

  const token = decryptSecret(connection.access_token_ciphertext, deps.secretsKey);
  const send = (payload: Record<string, unknown>) =>
    callWhatsApp(deps.fetch ?? fetch, deps.apiBase ?? WHATSAPP_API_BASE, token, `${encodeURIComponent(connection.phone_number_id)}/messages`, {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: reply.phone,
      ...payload,
    });

  let text = reply.body;
  if (reply.files > 0) text += `\n\nFiles: ${await reply.link()}`;
  const asTemplate = (): Record<string, unknown> => ({
    type: "template",
    template: {
      name: connection.template_name,
      language: { code: connection.template_language },
      components: [{ type: "body", parameters: [{ type: "text", text: templateText(text) }] }],
    },
  });

  let kind: "text" | "template" = windowOpen ? "text" : "template";
  const sent: string[] = [];
  try {
    const payloads = kind === "text" ? splitReply(text).map((part) => ({ type: "text", text: { body: part, preview_url: true } })) : [asTemplate()];
    for (const payload of payloads) {
      let answer = await send(payload);
      let error = answer.ok ? null : whatsappError(answer);
      // The window closed on WhatsApp's clock before ours: the template, if there is one.
      if (error?.code === 131047 && kind === "text" && sent.length === 0 && connection.template_name) {
        kind = "template";
        answer = await send(asTemplate());
        error = answer.ok ? null : whatsappError(answer);
      }
      if (error) {
        if (sent.length > 0) break; // Part of it went: keep what did, and say what didn't below.
        await tx.query("UPDATE whatsapp_connections SET last_error = $1, last_error_at = now()", [error.message]);
        if (whatsappRetryable(answer, error)) {
          await attempt(tx, reply, "failed", error.message);
          return { failure: new Error(error.message) };
        }
        if (error.code === 131047 && reply.canEmail) return { done: "email" };
        return fail(tx, reply, error.message);
      }
      const id = (answer.body.messages as { id?: unknown }[] | undefined)?.[0]?.id;
      if (typeof id === "string") sent.push(id);
      if (kind === "template") break;
    }
  } catch (failure) {
    if (sent.length === 0) {
      const message = `WhatsApp could not be reached: ${(failure as Error).message}`;
      await attempt(tx, reply, "failed", message);
      return { failure: new Error(message) };
    }
  }

  for (const id of sent) {
    await tx.query(
      `INSERT INTO whatsapp_messages (workspace_id, wa_message_id, direction, contact_id, ticket_id, message_id, notification_id, kind, status)
       VALUES ($1, $2, 'out', $3, $4, $5, $6, $7, 'sent') ON CONFLICT (workspace_id, wa_message_id) DO NOTHING`,
      [reply.workspaceId, id, reply.contactId, reply.ticketId, reply.messageId, reply.notificationId, kind],
    );
  }
  await attempt(tx, reply, "delivered", null);
  await tx.query("UPDATE notifications SET status = 'sent', sent_at = now() WHERE id = $1", [reply.notificationId]);
  await tx.query("UPDATE whatsapp_connections SET last_ok_at = now(), last_error = NULL, last_error_at = NULL");
  return { done: "sent" };
}

function attempt(tx: Tx, reply: WhatsAppNotification, outcome: "delivered" | "failed", error: string | null) {
  return tx.query("INSERT INTO delivery_attempts (workspace_id, notification_id, outcome, error) VALUES ($1, $2, $3, $4)", [
    reply.workspaceId,
    reply.notificationId,
    outcome,
    error,
  ]);
}

/** Not delivered, for good: recorded, and the desk is told. */
async function fail(tx: Tx, reply: WhatsAppNotification, reason: string): Promise<WhatsAppOutcome> {
  await attempt(tx, reply, "failed", reason);
  await tx.query("UPDATE notifications SET status = 'failed' WHERE id = $1", [reply.notificationId]);
  await tx.query(
    `INSERT INTO ticket_events (workspace_id, ticket_id, type, actor_type, actor_id, data) VALUES ($1, $2, 'notification.failed', 'system', NULL, $3)`,
    [reply.workspaceId, reply.ticketId, JSON.stringify({ message_id: reply.messageId, channel: "whatsapp", reason })],
  );
  return { done: "failed" };
}
