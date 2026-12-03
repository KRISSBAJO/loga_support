import {
  CUSTOM_DOMAIN_SQL,
  EMAIL_REPLY_MARKER,
  mintPortalLoginToken,
  notificationMessageId,
  replyAddress,
  withWorkspace,
  type DeliverNotificationPayload,
  type Pool,
} from "@logaxp/db";
import type { EmailTransport } from "./email.ts";
import { portalSignInUrl, type PortalAddress } from "./portalUrl.ts";
import { sendOnWhatsApp, type WhatsAppDeps } from "./whatsappReply.ts";
import { sendOnSocial } from "./socialReply.ts";
import type { SocialChannel } from "@logaxp/db";

/** A customer may open the email days later. The link still works once. */
const NOTIFICATION_LINK_MINUTES = 7 * 24 * 60;

// Delivers one pending notification and records the attempt.
//
// The reply already exists and is visible in the portal; this job only tells
// the customer about it. A failure leaves the notification pending, records a
// failed attempt, and throws so the queue retries with backoff. A notification
// that is no longer pending is skipped, so a retry never sends twice after a
// recorded success. (If the process dies between sending and committing, the
// retry sends again: at-least-once, by design.)

interface Outcome {
  failure?: unknown;
}

export async function deliverNotification(
  pool: Pool,
  transport: EmailTransport,
  portal: PortalAddress,
  inboundEmailDomain: string,
  payload: DeliverNotificationPayload,
  /** For requests that came by WhatsApp. Without it, every reply is emailed. */
  whatsapp?: WhatsAppDeps,
): Promise<void> {
  const outcome = await withWorkspace(pool, payload.workspaceId, async (tx): Promise<Outcome> => {
    const { rows } = await tx.query<{
      status: string;
      contact_id: string;
      email: string | null;
      erased: boolean;
      undeliverable: boolean;
      wants_email: boolean;
      reply_token: string;
      body: string | null;
      reference: string;
      subject: string;
      workspace_name: string;
      workspace_slug: string;
      custom_domain: string | null;
      desk: "customer" | "employee";
      ticket_id: string;
      message_id: string;
      phone: string | null;
      via_whatsapp: boolean;
      reply_by: "email" | "whatsapp" | SocialChannel | null;
      via_social: SocialChannel | null;
      via_phone: boolean;
      last_in: Date | null;
      files: number;
    }>(
      `SELECT n.status, n.contact_id, c.email, (c.erased_at IS NOT NULL) AS erased,
              (c.email_undeliverable_at IS NOT NULL) AS undeliverable, c.email_notifications AS wants_email,
              t.reply_token, m.body,
              t.reference, t.subject, t.desk, w.name AS workspace_name, w.slug AS workspace_slug,
              ${CUSTOM_DOMAIN_SQL} AS custom_domain,
              n.ticket_id, n.message_id, c.phone,
              EXISTS (SELECT 1 FROM whatsapp_messages wm WHERE wm.ticket_id = n.ticket_id AND wm.direction = 'in') AS via_whatsapp,
              t.reply_by,
              EXISTS (SELECT 1 FROM phone_calls p WHERE p.ticket_id = n.ticket_id AND p.direction = 'in') AND EXISTS (SELECT 1 FROM sms_connections) AS via_phone,
              (SELECT s.channel FROM social_messages s WHERE s.ticket_id = n.ticket_id AND s.direction = 'in' ORDER BY s.created_at DESC LIMIT 1) AS via_social,
              (SELECT max(wm.created_at) FROM whatsapp_messages wm WHERE wm.contact_id = n.contact_id AND wm.direction = 'in') AS last_in,
              (SELECT count(*) FROM attachments a WHERE a.message_id = n.message_id)::int AS files
         FROM notifications n
         JOIN contacts c ON c.workspace_id = n.workspace_id AND c.id = n.contact_id
         JOIN messages m ON m.workspace_id = n.workspace_id AND m.id = n.message_id
         JOIN tickets t ON t.workspace_id = n.workspace_id AND t.id = n.ticket_id
         JOIN workspaces w ON w.id = n.workspace_id
        WHERE n.id = $1
          FOR UPDATE OF n`,
      [payload.notificationId],
    );
    const notification = rows[0];
    if (!notification || notification.status !== "pending") return {};

    // The link signs the customer in and opens this request. Its token is in
    // the URL fragment, which is never sent to a server or written to a log.
    const signInLink = async () => {
      const token = await mintPortalLoginToken(tx, payload.workspaceId, notification.contact_id, NOTIFICATION_LINK_MINUTES);
      return portalSignInUrl(portal, notification.workspace_slug, token, `/requests/${notification.reference}`, notification.desk, notification.custom_domain);
    };
    const canEmail = Boolean(notification.email) && !notification.erased && !notification.undeliverable && notification.wants_email;

    // A request is answered where it came from, unless someone chose the other
    // channel for it: WhatsApp for one that came by WhatsApp, email otherwise.
    // A request that started as a phone call is answered by text, when texts can be sent.
    const answerOn = notification.reply_by ?? (notification.via_whatsapp ? "whatsapp" : (notification.via_social ?? (notification.via_phone && notification.phone ? "sms" : "email")));
    const onWhatsApp = answerOn === "whatsapp";

    // One that came by Messenger, Instagram or Telegram is answered there.
    if (whatsapp && answerOn !== "email" && answerOn !== "whatsapp" && !notification.erased && notification.body !== null) {
      const sent = await sendOnSocial(tx, { secretsKey: whatsapp.secretsKey, fetch: whatsapp.fetch, graphBase: whatsapp.apiBase, telegramBase: whatsapp.telegramBase, twilioBase: whatsapp.twilioBase, publicApiUrl: whatsapp.publicApiUrl }, {
        channel: answerOn,
        notificationId: payload.notificationId,
        workspaceId: payload.workspaceId,
        ticketId: notification.ticket_id,
        messageId: notification.message_id,
        contactId: notification.contact_id,
        body: notification.body,
        link: signInLink,
        files: notification.files,
        canEmail,
      });
      if ("failure" in sent) return { failure: sent.failure };
      if (sent.done !== "email") return {};
    }
    if (whatsapp && onWhatsApp && notification.phone && !notification.erased && notification.body !== null) {
      const sent = await sendOnWhatsApp(tx, whatsapp, {
        notificationId: payload.notificationId,
        workspaceId: payload.workspaceId,
        ticketId: notification.ticket_id,
        messageId: notification.message_id,
        contactId: notification.contact_id,
        phone: notification.phone,
        body: notification.body,
        lastIn: notification.last_in,
        link: signInLink,
        files: notification.files,
        canEmail,
      });
      if ("failure" in sent) return { failure: sent.failure };
      if (sent.done !== "email") return {};
    }

    // Nothing to send to, or nothing left to say: record why and stop retrying.
    // An address that bounced or complained is not written to again.
    // Nor is a customer who turned these emails off: the reply waits for them in the help center.
    if (
      !notification.email ||
      notification.erased ||
      notification.undeliverable ||
      !notification.wants_email ||
      notification.body === null
    ) {
      await tx.query("UPDATE notifications SET status = 'suppressed' WHERE id = $1", [payload.notificationId]);
      return {};
    }

    const link = await signInLink();
    try {
      await transport.send({
        to: notification.email,
        workspaceId: payload.workspaceId,
        fromName: `${notification.workspace_name} Support`,
        subject: `Re: ${notification.subject} [${notification.reference}]`,
        replyTo: replyAddress(notification.workspace_slug, notification.reply_token, inboundEmailDomain),
        messageId: notificationMessageId(payload.notificationId, notification.workspace_slug, inboundEmailDomain),
        text: [
          EMAIL_REPLY_MARKER,
          "",
          notification.body,
          "",
          `Reply to this email, or view the request here: ${link}`,
          "",
          "The link signs you in and works once.",
        ].join("\n"),
      });
    } catch (failure) {
      await tx.query(
        `INSERT INTO delivery_attempts (workspace_id, notification_id, outcome, error)
         VALUES ($1, $2, 'failed', $3)`,
        [payload.workspaceId, payload.notificationId, failure instanceof Error ? failure.message : String(failure)],
      );
      return { failure };
    }

    await tx.query(
      "INSERT INTO delivery_attempts (workspace_id, notification_id, outcome) VALUES ($1, $2, 'delivered')",
      [payload.workspaceId, payload.notificationId],
    );
    await tx.query("UPDATE notifications SET status = 'sent', sent_at = now() WHERE id = $1", [
      payload.notificationId,
    ]);
    return {};
  });

  if (outcome.failure) throw outcome.failure;
}
