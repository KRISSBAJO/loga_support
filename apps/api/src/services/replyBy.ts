import { formatPhone, WHATSAPP_WINDOW_MS, type Tx } from "@logaxp/db";
import { DomainError, notFound } from "../lib/errors.ts";
import { recordEvent } from "./tickets.ts";

// Reply by: email or WhatsApp.
//
// A customer with both an email address and a WhatsApp number can be
// answered on either. A request is answered where it came from unless someone
// chooses the other; the worker follows the choice for every later reply.
// What the desk is told here is what will actually happen to the next reply,
// so the reply box can say it plainly before anyone presses Send.

export type ReplyChannel = "email" | "whatsapp";

interface Facts {
  reply_by: ReplyChannel | null;
  email: string | null;
  undeliverable: boolean;
  wants_email: boolean;
  phone: string | null;
  erased: boolean;
  employee_desk: boolean;
  via_whatsapp: boolean;
  last_in: Date | null;
  connected: boolean;
  template_set: boolean;
}

async function facts(tx: Tx, ticketId: string): Promise<Facts> {
  const { rows } = await tx.query<Facts>(
    `SELECT t.reply_by, c.email, (c.email_undeliverable_at IS NOT NULL) AS undeliverable, c.email_notifications AS wants_email,
            c.phone, (c.erased_at IS NOT NULL) AS erased, (t.desk = 'employee') AS employee_desk,
            EXISTS (SELECT 1 FROM whatsapp_messages w WHERE w.ticket_id = t.id AND w.direction = 'in') AS via_whatsapp,
            (SELECT max(w.created_at) FROM whatsapp_messages w WHERE w.contact_id = t.contact_id AND w.direction = 'in') AS last_in,
            EXISTS (SELECT 1 FROM whatsapp_connections) AS connected,
            EXISTS (SELECT 1 FROM whatsapp_connections WHERE template_name IS NOT NULL) AS template_set
       FROM tickets t JOIN contacts c ON c.workspace_id = t.workspace_id AND c.id = t.contact_id
      WHERE t.id = $1`,
    [ticketId],
  );
  if (!rows[0]) throw notFound("Request");
  return rows[0];
}

/** Where the next reply on this request goes, and what could be chosen instead. */
export async function replyChannels(tx: Tx, ticketId: string) {
  const f = await facts(tx, ticketId);
  const emailOk = !f.erased && Boolean(f.email) && !f.undeliverable && f.wants_email;
  const whatsappOk = !f.erased && !f.employee_desk && f.connected && Boolean(f.phone);
  const windowEnds = f.last_in ? new Date(f.last_in.getTime() + WHATSAPP_WINDOW_MS) : null;
  const windowOpen = Boolean(windowEnds && windowEnds.getTime() > Date.now());

  const wanted: ReplyChannel = f.reply_by ?? (f.via_whatsapp ? "whatsapp" : "email");
  // What the worker will do with the next reply, as it decides it.
  let next: ReplyChannel | "help_center";
  let note: string | null = null;
  if (wanted === "whatsapp" && whatsappOk && (windowOpen || f.template_set)) {
    next = "whatsapp";
    if (!windowOpen) note = "More than 24 hours since they last wrote on WhatsApp, so it goes as your approved template.";
  } else if (wanted === "whatsapp" && whatsappOk && emailOk) {
    next = "email";
    note = "WhatsApp won't take it: more than 24 hours since they last wrote there, and no template is set. It is emailed instead.";
  } else if (wanted === "whatsapp" && whatsappOk) {
    next = "help_center";
    note = "WhatsApp won't take it: more than 24 hours since they last wrote there, and no template is set. It shows in the help center only.";
  } else if (emailOk) {
    next = "email";
  } else {
    next = "help_center";
  }

  return {
    reply_by: f.reply_by,
    automatic: f.reply_by === null,
    next,
    note,
    email: emailOk ? f.email : null,
    phone: whatsappOk ? formatPhone(f.phone!) : null,
    whatsapp_window_ends_at: windowEnds?.toISOString() ?? null,
    // The choice is worth offering only when both could be used.
    can_choose: emailOk && whatsappOk,
  };
}

/** Chooses the channel for this request's replies. Null goes back to answering where it came from. */
export async function setReplyChannel(tx: Tx, actor: { workspaceId: string; membershipId: string }, ticketId: string, channel: ReplyChannel | null) {
  const current = await replyChannels(tx, ticketId);
  if (channel === "whatsapp" && !current.phone) throw new DomainError(422, "no_whatsapp", "This customer has no WhatsApp number, or WhatsApp is not connected.");
  if (channel === "email" && !current.email) throw new DomainError(422, "no_email", "This customer can't be emailed.");
  if (channel !== current.reply_by) {
    await tx.query("UPDATE tickets SET reply_by = $2, version = version + 1, updated_at = now() WHERE id = $1", [ticketId, channel]);
    await recordEvent(tx, actor.workspaceId, ticketId, "ticket.reply_channel_changed", { type: "staff", id: actor.membershipId }, { reply_by: channel });
  }
  return replyChannels(tx, ticketId);
}
