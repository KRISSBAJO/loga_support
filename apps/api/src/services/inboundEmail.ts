import { EMAIL_REPLY_MARKER, withWorkspace, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { DomainError } from "../lib/errors.ts";
import { addCustomerReply } from "./portal.ts";
import { recordEvent, type TicketStatus, type WaitingOn } from "./tickets.ts";

// Reply by email (BUILD_SPEC.md section 10).
//
// An email provider's webhook is translated to the InboundEmail shape and
// handed to processInboundEmail. The reply address carries the workspace slug
// and the ticket's unguessable token. A reply becomes a message only when it
// was sent from the address of the customer who owns that ticket, is not an
// automatic reply, and was not failed by the provider's authentication checks.
// The email as received is kept in inbound_emails; the ticket shows it with
// quoted text and signatures removed.

export interface InboundEmail {
  /** The email's Message-ID header. */
  message_id: string;
  from: string;
  to: string[];
  subject?: string | undefined;
  text: string;
  headers?: Record<string, string> | undefined;
  /** The provider's own checks, when it reports them. */
  verdicts?: { spam?: boolean | undefined; dmarc?: "pass" | "fail" | "none" | undefined } | undefined;
}

export type InboundResult =
  | { outcome: "accepted"; reopened: boolean }
  | { outcome: "duplicate" }
  | { outcome: "auto_reply" }
  | { outcome: "rejected"; reason: string }
  /** Not addressed to any ticket here. Nothing is stored. */
  | { outcome: "unroutable" };

/** "Ada Obi <Ada@Example.com>" -> "ada@example.com" */
export function extractAddress(raw: string): string {
  const bracketed = /<([^<>\s]+)>/.exec(raw);
  return (bracketed?.[1] ?? raw).trim().toLowerCase();
}

export function parseReplyAddress(raw: string, inboundDomain: string): { slug: string; token: string } | null {
  const address = extractAddress(raw);
  const suffix = `@${inboundDomain.toLowerCase()}`;
  if (!address.endsWith(suffix)) return null;
  const match = /^([a-z0-9][a-z0-9-]{1,38}[a-z0-9])\+([0-9a-f]{32})$/.exec(address.slice(0, -suffix.length));
  return match ? { slug: match[1]!, token: match[2]! } : null;
}

/** Out-of-office replies, mailing-list traffic and bounces must never become a customer message. */
export function isAutomaticReply(email: InboundEmail): boolean {
  const headers = new Map(Object.entries(email.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value.toLowerCase()]));
  const autoSubmitted = headers.get("auto-submitted");
  if (autoSubmitted && autoSubmitted !== "no") return true;
  if (headers.has("x-autoreply") || headers.has("x-autorespond") || headers.has("x-auto-response-suppress")) return true;
  if (/^(bulk|junk|list|auto_reply)$/.test(headers.get("precedence") ?? "")) return true;
  if (/^(mailer-daemon|postmaster|no-?reply)@/.test(extractAddress(email.from))) return true;
  return /^(out of office|automatic reply|auto(matic)?[- ]?reply|autoreply)\b/i.test((email.subject ?? "").trim());
}

/**
 * The part of an email the sender actually wrote: everything above the quoted
 * original and the signature.
 */
export function stripQuotedReply(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let end = lines.length;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const trimmed = line.trim();
    const unquoted = line.replace(/^[>\s]+/, "");
    const next = (lines[index + 1] ?? "").trim();
    const attribution =
      /^On\s.{5,300}\swrote:$/.test(trimmed) ||
      // Some clients wrap the attribution line before "wrote:".
      (/^On\s.{5,300}$/.test(trimmed) && /wrote:$/.test(next) && next.length < 120);
    if (
      unquoted.startsWith(EMAIL_REPLY_MARKER) ||
      attribution ||
      /^-{2,}\s*(Original|Forwarded) Message\s*-{2,}$/i.test(trimmed) ||
      /^_{10,}$/.test(trimmed) ||
      (/^From:\s.+/.test(trimmed) && /^(Sent|Date):\s/.test(next)) ||
      line === "-- " ||
      trimmed === "--" ||
      /^Sent from my\s/.test(trimmed)
    ) {
      end = index;
      break;
    }
  }
  const kept = lines.slice(0, end);
  while (kept.length > 0 && (kept.at(-1)!.trim() === "" || kept.at(-1)!.startsWith(">"))) kept.pop();
  return kept.join("\n").trim();
}

interface ReplyTicket {
  id: string;
  contact_id: string;
  contact_email: string | null;
  contact_erased: boolean;
  status: TicketStatus;
  waiting_on: WaitingOn;
  first_response_at: Date | null;
  reopen_until: Date | null;
}

export async function processInboundEmail(pool: Pool, config: Config, email: InboundEmail): Promise<InboundResult> {
  const address = email.to.map((recipient) => parseReplyAddress(recipient, config.inboundEmailDomain)).find(Boolean);
  if (!address) return { outcome: "unroutable" };

  const workspace = await pool.query<{ id: string | null }>("SELECT resolve_workspace_by_slug($1) AS id", [address.slug]);
  const workspaceId = workspace.rows[0]?.id;
  if (!workspaceId) return { outcome: "unroutable" };

  return withWorkspace(pool, workspaceId, async (tx): Promise<InboundResult> => {
    const found = await tx.query<ReplyTicket>(
      `SELECT t.id, t.contact_id, c.email AS contact_email, (c.erased_at IS NOT NULL) AS contact_erased,
              t.status, t.waiting_on, t.first_response_at, t.reopen_until
         FROM tickets t
         JOIN contacts c ON c.workspace_id = t.workspace_id AND c.id = t.contact_id
        WHERE t.reply_token = $1
          FOR UPDATE OF t`,
      [address.token],
    );
    const ticket = found.rows[0];
    if (!ticket) return { outcome: "unroutable" };

    const sender = extractAddress(email.from);
    // The same email delivered twice produces one message: the second insert finds the first.
    const stored = await tx.query<{ id: string }>(
      `INSERT INTO inbound_emails (workspace_id, ticket_id, provider_message_id, from_address, subject, body_text, outcome)
       VALUES ($1, $2, $3, $4, $5, $6, 'processing')
       ON CONFLICT (workspace_id, provider_message_id) DO NOTHING
       RETURNING id`,
      [workspaceId, ticket.id, email.message_id, sender, email.subject ?? null, email.text],
    );
    const inboundId = stored.rows[0]?.id;
    if (!inboundId) return { outcome: "duplicate" };

    const finish = async (result: InboundResult, messageId: string | null = null): Promise<InboundResult> => {
      await tx.query("UPDATE inbound_emails SET outcome = $2, reason = $3, message_id = $4 WHERE id = $1", [
        inboundId,
        result.outcome,
        result.outcome === "rejected" ? result.reason : null,
        messageId,
      ]);
      return result;
    };

    if (email.verdicts?.spam || email.verdicts?.dmarc === "fail") {
      return finish({ outcome: "rejected", reason: "failed_authentication" });
    }
    if (isAutomaticReply(email)) return finish({ outcome: "auto_reply" });
    if (ticket.contact_erased || !ticket.contact_email || sender !== ticket.contact_email.toLowerCase()) {
      return finish({ outcome: "rejected", reason: "unknown_sender" });
    }
    const body = stripQuotedReply(email.text).slice(0, 20_000);
    if (!body) return finish({ outcome: "rejected", reason: "empty" });

    try {
      const message = await addCustomerReply(tx, {
        workspaceId,
        ticket,
        contactId: ticket.contact_id,
        body,
        channel: "email",
      });
      return await finish({ outcome: "accepted", reopened: message.reopened }, message.id);
    } catch (error) {
      if (error instanceof DomainError && error.code === "request_closed") {
        return finish({ outcome: "rejected", reason: "request_closed" });
      }
      throw error;
    }
  });
}

export interface DeliveryEvent {
  type: "bounce" | "complaint";
  /** The Message-ID of the notification email this report is about. */
  message_id: string;
  reason?: string | undefined;
}

/**
 * A bounce or a spam complaint about one of our notification emails. Marks the
 * address undeliverable so nothing more is sent to it, fails the notification,
 * and tells the agent desk.
 */
export async function processDeliveryEvent(pool: Pool, config: Config, event: DeliveryEvent): Promise<{ recorded: boolean }> {
  const domain = config.inboundEmailDomain.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`^<n\\.([0-9a-f-]{36})\\.([a-z0-9-]{3,40})@${domain}>$`).exec(event.message_id.trim().toLowerCase());
  if (!match) return { recorded: false };
  const [, notificationId, slug] = match;

  const workspace = await pool.query<{ id: string | null }>("SELECT resolve_workspace_by_slug($1) AS id", [slug]);
  const workspaceId = workspace.rows[0]?.id;
  if (!workspaceId) return { recorded: false };

  return withWorkspace(pool, workspaceId, async (tx) => {
    const failed = await tx.query<{ contact_id: string; ticket_id: string; message_id: string }>(
      "UPDATE notifications SET status = 'failed' WHERE id = $1 RETURNING contact_id, ticket_id, message_id",
      [notificationId],
    );
    const notification = failed.rows[0];
    if (!notification) return { recorded: false };

    const reason = `${event.type === "bounce" ? "Bounced" : "Reported as spam"}${event.reason ? `: ${event.reason.slice(0, 300)}` : ""}`;
    await tx.query(
      "INSERT INTO delivery_attempts (workspace_id, notification_id, outcome, error) VALUES ($1, $2, 'failed', $3)",
      [workspaceId, notificationId, reason],
    );
    await tx.query(
      "UPDATE contacts SET email_undeliverable_at = now(), email_undeliverable_reason = $2 WHERE id = $1",
      [notification.contact_id, reason],
    );
    await recordEvent(tx, workspaceId, notification.ticket_id, "notification.failed", { type: "system", id: null }, {
      message_id: notification.message_id,
    });
    return { recorded: true };
  });
}
