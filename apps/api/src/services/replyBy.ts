import { formatPhone, META_HUMAN_AGENT_MS, META_WINDOW_MS, WHATSAPP_WINDOW_MS, type SocialChannel, type Tx } from "@logaxp/db";
import { DomainError, notFound } from "../lib/errors.ts";
import { recordEvent } from "./tickets.ts";

// Reply by: email, WhatsApp, Messenger, Instagram or Telegram.
//
// A request is answered where it came from unless someone chooses another
// channel the customer can be reached on; the worker follows the choice for
// every later reply. What the desk is told here is what will actually happen
// to the next reply, so the reply box can say it plainly before Send.

export type ReplyChannel = "email" | "whatsapp" | SocialChannel;

const WORDS: Record<ReplyChannel, string> = { email: "email", whatsapp: "WhatsApp", messenger: "Messenger", instagram: "Instagram", telegram: "Telegram", sms: "SMS" };

interface Facts {
  reply_by: ReplyChannel | null;
  email: string | null;
  undeliverable: boolean;
  wants_email: boolean;
  phone: string | null;
  erased: boolean;
  employee_desk: boolean;
  via_whatsapp: boolean;
  via_social: SocialChannel | null;
  last_in: Date | null;
  connected: boolean;
  template_set: boolean;
  sms_connected: boolean;
  via_phone: boolean;
  contact_id: string;
}

async function facts(tx: Tx, ticketId: string): Promise<Facts> {
  const { rows } = await tx.query<Facts>(
    `SELECT t.reply_by, t.contact_id, c.email, (c.email_undeliverable_at IS NOT NULL) AS undeliverable, c.email_notifications AS wants_email,
            c.phone, (c.erased_at IS NOT NULL) AS erased, (t.desk = 'employee') AS employee_desk,
            EXISTS (SELECT 1 FROM whatsapp_messages w WHERE w.ticket_id = t.id AND w.direction = 'in') AS via_whatsapp,
            (SELECT s.channel FROM social_messages s WHERE s.ticket_id = t.id AND s.direction = 'in' ORDER BY s.created_at DESC LIMIT 1) AS via_social,
            (SELECT max(w.created_at) FROM whatsapp_messages w WHERE w.contact_id = t.contact_id AND w.direction = 'in') AS last_in,
            EXISTS (SELECT 1 FROM whatsapp_connections) AS connected,
            EXISTS (SELECT 1 FROM whatsapp_connections WHERE template_name IS NOT NULL) AS template_set,
            EXISTS (SELECT 1 FROM sms_connections) AS sms_connected,
            EXISTS (SELECT 1 FROM phone_calls p WHERE p.ticket_id = t.id AND p.direction = 'in') AS via_phone
       FROM tickets t JOIN contacts c ON c.workspace_id = t.workspace_id AND c.id = t.contact_id
      WHERE t.id = $1`,
    [ticketId],
  );
  if (!rows[0]) throw notFound("Request");
  return rows[0];
}

/** The Messenger, Instagram and Telegram accounts this customer can be answered on, and when they last wrote there. */
async function socialReach(tx: Tx, contactId: string) {
  const { rows } = await tx.query<{ channel: SocialChannel; handle: string | null; last_in: Date | null; connected: boolean }>(
    `SELECT i.channel, i.handle,
            (SELECT max(s.created_at) FROM social_messages s WHERE s.contact_id = i.contact_id AND s.channel = i.channel AND s.direction = 'in') AS last_in,
            CASE i.channel
              WHEN 'telegram' THEN EXISTS (SELECT 1 FROM telegram_connections)
              WHEN 'messenger' THEN EXISTS (SELECT 1 FROM meta_page_connections WHERE messenger_enabled)
              ELSE EXISTS (SELECT 1 FROM meta_page_connections WHERE instagram_enabled) END AS connected
       FROM channel_identities i WHERE i.contact_id = $1`,
    [contactId],
  );
  return rows.filter((row) => row.connected);
}

/** Where the next reply on this request goes, and which channels could be chosen instead. */
export async function replyChannels(tx: Tx, ticketId: string) {
  const f = await facts(tx, ticketId);
  const emailOk = !f.erased && Boolean(f.email) && !f.undeliverable && f.wants_email;
  const whatsappOk = !f.erased && !f.employee_desk && f.connected && Boolean(f.phone);
  // A text goes to their phone number, the one WhatsApp uses too.
  const smsOk = !f.erased && !f.employee_desk && f.sms_connected && Boolean(f.phone);
  const social = f.erased || f.employee_desk ? [] : await socialReach(tx, f.contact_id);
  const windowEnds = f.last_in ? new Date(f.last_in.getTime() + WHATSAPP_WINDOW_MS) : null;
  const windowOpen = Boolean(windowEnds && windowEnds.getTime() > Date.now());

  const options: ReplyChannel[] = [
    ...(emailOk ? (["email"] as const) : []),
    ...(whatsappOk ? (["whatsapp"] as const) : []),
    ...(smsOk ? (["sms"] as const) : []),
    ...social.map((entry) => entry.channel),
  ];
  // A request that started as a phone call is answered by text where it can be.
  const own: ReplyChannel = f.via_whatsapp ? "whatsapp" : (f.via_social ?? (f.via_phone && smsOk ? "sms" : "email"));
  const wanted: ReplyChannel = f.reply_by ?? own;

  // What the worker will do with the next reply, as it decides it.
  const fallback = (why: string) =>
    emailOk ? { next: "email" as const, note: `${why} It is emailed instead.` } : { next: "help_center" as const, note: `${why} It shows in the help center only.` };
  let outcome: { next: ReplyChannel | "help_center"; note: string | null };
  if (wanted === "whatsapp" && whatsappOk) {
    outcome = windowOpen
      ? { next: "whatsapp", note: null }
      : f.template_set
        ? { next: "whatsapp", note: "More than 24 hours since they last wrote on WhatsApp, so it goes as your approved template." }
        : fallback("WhatsApp won't take it: more than 24 hours since they last wrote there, and no template is set.");
  } else if (wanted === "sms" && smsOk) {
    outcome = { next: "sms", note: null };
  } else if (wanted === "telegram" && social.some((entry) => entry.channel === "telegram")) {
    outcome = { next: "telegram", note: null };
  } else if ((wanted === "messenger" || wanted === "instagram") && social.some((entry) => entry.channel === wanted)) {
    const lastIn = social.find((entry) => entry.channel === wanted)!.last_in;
    const age = lastIn ? Date.now() - lastIn.getTime() : Infinity;
    outcome = age < META_WINDOW_MS
      ? { next: wanted, note: null }
      : age < META_HUMAN_AGENT_MS
        ? { next: wanted, note: `More than 24 hours since they last wrote on ${WORDS[wanted]}, so it goes as a person's reply (Meta allows that for seven days).` }
        : fallback(`${WORDS[wanted]} won't take it: more than seven days since they last wrote there.`);
  } else if (wanted !== "email") {
    outcome = fallback(`They can't be reached on ${WORDS[wanted]} now.`);
  } else {
    outcome = emailOk ? { next: "email", note: null } : { next: "help_center", note: null };
  }

  return {
    reply_by: f.reply_by,
    automatic: f.reply_by === null,
    next: outcome.next,
    note: outcome.note,
    email: emailOk ? f.email : null,
    phone: whatsappOk ? formatPhone(f.phone!) : null,
    whatsapp_window_ends_at: windowEnds?.toISOString() ?? null,
    // Every channel this reply could be sent on; a choice is offered when there are two or more.
    options,
    accounts: social.map((entry) => ({ channel: entry.channel, handle: entry.handle })),
    can_choose: options.length > 1,
  };
}

/** Chooses the channel for this request's replies. Null goes back to answering where it came from. */
export async function setReplyChannel(tx: Tx, actor: { workspaceId: string; membershipId: string }, ticketId: string, channel: ReplyChannel | null) {
  const current = await replyChannels(tx, ticketId);
  if (channel && !current.options.includes(channel)) {
    throw new DomainError(422, `no_${channel}`, channel === "email" ? "This customer can't be emailed." : `This customer can't be reached on ${WORDS[channel]}, or it is not connected.`);
  }
  if (channel !== current.reply_by) {
    await tx.query("UPDATE tickets SET reply_by = $2, version = version + 1, updated_at = now() WHERE id = $1", [ticketId, channel]);
    await recordEvent(tx, actor.workspaceId, ticketId, "ticket.reply_channel_changed", { type: "staff", id: actor.membershipId }, { reply_by: channel });
  }
  return replyChannels(tx, ticketId);
}
