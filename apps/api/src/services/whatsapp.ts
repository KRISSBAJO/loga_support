import {
  callWhatsApp,
  decryptSecret,
  encryptSecret,
  formatPhone,
  randomToken,
  verifyMetaSignature,
  whatsappError,
  WHATSAPP_WINDOW_MS,
  withWorkspace,
  type ObjectStore,
  type Pool,
  type Tx,
} from "@logaxp/db";
import { DomainError, notFound } from "../lib/errors.ts";
import { storeUpload } from "./attachments.ts";
import { addCustomerReply, replyState, type TicketState } from "./portal.ts";
import { createTicket, recordEvent } from "./tickets.ts";

// WhatsApp with customers (Meta's Cloud API).
//
// An administrator connects the company's own WhatsApp Business number: its
// phone number ID, an access token and the Meta app's secret. Meta then posts
// every customer message to /v1/whatsapp/<workspace>/webhook, signed with the
// app secret; anything not signed for this workspace is refused.
//
// A message from a number not seen before makes a customer with that number
// and the name they use on WhatsApp. A message joins the customer's latest
// WhatsApp request while it can still be answered (open, or resolved and in
// its reopen window), or the request the customer swiped to reply to; any
// other message starts a new request. Photos and PDFs come in as files.
//
// Replies go back from the worker (deliverNotification), whoever wrote them.

interface Actor {
  workspaceId: string;
  membershipId: string;
}

export interface WhatsAppOptions {
  secretsKey: string;
  fetch: typeof fetch;
  apiBase: string;
}

const audit = (tx: Tx, actor: Actor, action: string, data: object = {}) =>
  tx.query("INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data) VALUES ($1, 'staff', $2, $3, 'workspace', $1, $4)", [
    actor.workspaceId, actor.membershipId, action, JSON.stringify(data),
  ]);

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export async function whatsappOverview(tx: Tx, publicApiUrl: string, workspaceId: string) {
  const connection = await tx.query<{
    phone_number_id: string;
    display_phone: string | null;
    verified_name: string | null;
    verify_token: string;
    application_id: string;
    application_name: string;
    template_name: string | null;
    template_language: string;
    connected_at: Date;
    connected_by: string | null;
    last_inbound_at: Date | null;
    last_ok_at: Date | null;
    last_error: string | null;
    last_error_at: Date | null;
  }>(
    `SELECT w.phone_number_id, w.display_phone, w.verified_name, w.verify_token, w.application_id, a.name AS application_name,
            w.template_name, w.template_language, w.connected_at, m.display_name AS connected_by,
            w.last_inbound_at, w.last_ok_at, w.last_error, w.last_error_at
       FROM whatsapp_connections w
       JOIN applications a ON a.id = w.application_id
       LEFT JOIN staff_memberships m ON m.id = w.connected_by`,
  );
  const applications = await tx.query<{ id: string; name: string }>(
    "SELECT id, name FROM applications WHERE slug <> 'employee-portal' ORDER BY created_at",
  );
  const counts = await tx.query<{ received: number; sent: number; failed: number }>(
    `SELECT count(*) FILTER (WHERE direction = 'in')::int AS received,
            count(*) FILTER (WHERE direction = 'out' AND status <> 'failed')::int AS sent,
            count(*) FILTER (WHERE direction = 'out' AND status = 'failed')::int AS failed
       FROM whatsapp_messages WHERE created_at > now() - interval '30 days'`,
  );
  return {
    connection: connection.rows[0] ?? null,
    applications: applications.rows,
    last_30_days: counts.rows[0]!,
    // What to paste into the Meta app's WhatsApp webhook settings.
    webhook_url: `${publicApiUrl}/v1/whatsapp/${workspaceId}/webhook`,
  };
}

export interface ConnectInput {
  phone_number_id?: string | undefined;
  access_token?: string | undefined;
  app_secret?: string | undefined;
  application_id?: string | undefined;
  template_name?: string | null | undefined;
  template_language?: string | undefined;
}

/**
 * Connects a number, or changes its setup. A new number or token is tried
 * against WhatsApp before anything is kept.
 */
export async function connectWhatsApp(tx: Tx, actor: Actor, options: WhatsAppOptions, input: ConnectInput): Promise<void> {
  const existing = (
    await tx.query<{ phone_number_id: string; access_token_ciphertext: string; app_secret_ciphertext: string; verify_token: string; application_id: string; template_name: string | null; template_language: string }>(
      "SELECT phone_number_id, access_token_ciphertext, app_secret_ciphertext, verify_token, application_id, template_name, template_language FROM whatsapp_connections",
    )
  ).rows[0];

  const phoneNumberId = input.phone_number_id ?? existing?.phone_number_id;
  if (!phoneNumberId) throw new DomainError(422, "phone_number_id_required", "Enter the phone number ID from the Meta app's WhatsApp settings.");
  const accessToken = input.access_token ?? (existing ? decryptSecret(existing.access_token_ciphertext, options.secretsKey) : null);
  if (!accessToken) throw new DomainError(422, "access_token_required", "Enter the access token.");
  const appSecret = input.app_secret ?? (existing ? decryptSecret(existing.app_secret_ciphertext, options.secretsKey) : null);
  if (!appSecret) throw new DomainError(422, "app_secret_required", "Enter the Meta app's secret, so messages can be checked as coming from WhatsApp.");

  let applicationId = input.application_id ?? existing?.application_id;
  if (applicationId) {
    const found = await tx.query("SELECT 1 FROM applications WHERE id = $1 AND slug <> 'employee-portal'", [applicationId]);
    if (!found.rowCount) throw new DomainError(422, "unknown_application", "That application does not exist.");
  } else {
    applicationId = (await tx.query<{ id: string }>("SELECT id FROM applications WHERE slug <> 'employee-portal' ORDER BY created_at LIMIT 1")).rows[0]?.id;
    if (!applicationId) throw new DomainError(422, "no_application", "Add an application first: requests from WhatsApp are filed under one.");
  }

  let profile: { display_phone: string | null; verified_name: string | null } | null = null;
  if (!existing || input.phone_number_id !== undefined || input.access_token !== undefined) {
    let answer;
    try {
      answer = await callWhatsApp(options.fetch, options.apiBase, accessToken, `${encodeURIComponent(phoneNumberId)}?fields=display_phone_number,verified_name`);
    } catch {
      throw new DomainError(502, "whatsapp_unreachable", "WhatsApp could not be reached. Try again in a moment.");
    }
    if (!answer.ok) throw new DomainError(422, "whatsapp_refused", whatsappError(answer).message);
    profile = {
      display_phone: typeof answer.body.display_phone_number === "string" ? answer.body.display_phone_number : null,
      verified_name: typeof answer.body.verified_name === "string" ? answer.body.verified_name : null,
    };
  }

  const templateName = input.template_name === undefined ? (existing?.template_name ?? null) : input.template_name;
  const templateLanguage = input.template_language ?? existing?.template_language ?? "en";
  await tx.query(
    `INSERT INTO whatsapp_connections (workspace_id, phone_number_id, display_phone, verified_name, access_token_ciphertext, app_secret_ciphertext,
                                       verify_token, application_id, template_name, template_language, connected_by, last_ok_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now())
     ON CONFLICT (workspace_id) DO UPDATE SET
       phone_number_id = EXCLUDED.phone_number_id,
       display_phone = COALESCE($3, whatsapp_connections.display_phone),
       verified_name = COALESCE($4, whatsapp_connections.verified_name),
       access_token_ciphertext = EXCLUDED.access_token_ciphertext,
       app_secret_ciphertext = EXCLUDED.app_secret_ciphertext,
       application_id = EXCLUDED.application_id,
       template_name = EXCLUDED.template_name,
       template_language = EXCLUDED.template_language,
       last_ok_at = CASE WHEN $3::text IS NOT NULL THEN now() ELSE whatsapp_connections.last_ok_at END,
       last_error = CASE WHEN $3::text IS NOT NULL THEN NULL ELSE whatsapp_connections.last_error END,
       last_error_at = CASE WHEN $3::text IS NOT NULL THEN NULL ELSE whatsapp_connections.last_error_at END`,
    [
      actor.workspaceId,
      phoneNumberId,
      profile?.display_phone ?? null,
      profile?.verified_name ?? null,
      encryptSecret(accessToken, options.secretsKey),
      encryptSecret(appSecret, options.secretsKey),
      existing?.verify_token ?? randomToken(24),
      applicationId,
      templateName,
      templateLanguage,
      actor.membershipId,
    ],
  );
  await audit(tx, actor, existing ? "whatsapp.updated" : "whatsapp.connected", { phone: profile?.display_phone ?? null });
}

/** Disconnects the number. Customers and their requests stay; nothing more comes in or goes out on WhatsApp. */
export async function disconnectWhatsApp(tx: Tx, actor: Actor): Promise<void> {
  const removed = await tx.query("DELETE FROM whatsapp_connections WHERE workspace_id = $1", [actor.workspaceId]);
  if (removed.rowCount) await audit(tx, actor, "whatsapp.disconnected");
}

// ---------------------------------------------------------------------------
// Meta calls us
// ---------------------------------------------------------------------------

/** Meta checks the webhook address once, with the verify token it was given. */
export async function webhookVerified(pool: Pool, workspaceId: string, token: string | undefined): Promise<boolean> {
  if (!token) return false;
  const found = await withWorkspace(pool, workspaceId, (tx) => tx.query<{ verify_token: string }>("SELECT verify_token FROM whatsapp_connections"), { unscoped: true });
  const wanted = found.rows[0]?.verify_token;
  return Boolean(wanted) && wanted === token;
}

/** Checks Meta's signature with this workspace's app secret. False for a workspace with no connection. */
export async function fromMeta(pool: Pool, secretsKey: string, workspaceId: string, signature: string | undefined, rawBody: string): Promise<boolean> {
  const found = await withWorkspace(pool, workspaceId, (tx) => tx.query<{ app_secret_ciphertext: string }>("SELECT app_secret_ciphertext FROM whatsapp_connections"), { unscoped: true });
  if (!found.rows[0]) return false;
  return verifyMetaSignature(decryptSecret(found.rows[0].app_secret_ciphertext, secretsKey), signature, rawBody);
}

interface WaMessage {
  id?: unknown;
  from?: unknown;
  type?: unknown;
  context?: { id?: unknown };
  text?: { body?: unknown };
  image?: WaMedia;
  document?: WaMedia;
  sticker?: WaMedia;
  audio?: WaMedia;
  video?: WaMedia;
  location?: { latitude?: unknown; longitude?: unknown; name?: unknown; address?: unknown };
  button?: { text?: unknown };
  interactive?: { button_reply?: { title?: unknown }; list_reply?: { title?: unknown } };
}
interface WaMedia {
  id?: unknown;
  caption?: unknown;
  filename?: unknown;
  mime_type?: unknown;
}
interface WaStatus {
  id?: unknown;
  status?: unknown;
  errors?: { code?: unknown; title?: unknown; message?: unknown; error_data?: { details?: unknown } }[];
}

const text = (value: unknown, max = 4096) => (typeof value === "string" ? value.slice(0, max) : "");

/** What Meta posted: customer messages, and reports on the replies we sent. */
export async function whatsappEvent(pool: Pool, options: WhatsAppOptions, store: ObjectStore, workspaceId: string, body: Record<string, unknown>): Promise<{ messages: number; statuses: number }> {
  const connection = (
    await withWorkspace(pool, workspaceId, (tx) =>
      tx.query<{ phone_number_id: string; access_token_ciphertext: string; application_id: string }>(
        "SELECT phone_number_id, access_token_ciphertext, application_id FROM whatsapp_connections",
      ), { unscoped: true })
  ).rows[0];
  if (!connection || body.object !== "whatsapp_business_account") return { messages: 0, statuses: 0 };

  let messages = 0;
  let statuses = 0;
  for (const entry of Array.isArray(body.entry) ? body.entry : []) {
    for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
      const value = change?.value as Record<string, unknown> | undefined;
      if (change?.field !== "messages" || !value) continue;
      // A business account can hold several numbers. Only this workspace's is ours.
      const metadata = value.metadata as { phone_number_id?: unknown } | undefined;
      if (String(metadata?.phone_number_id ?? "") !== connection.phone_number_id) continue;

      const names = new Map<string, string>();
      for (const contact of Array.isArray(value.contacts) ? value.contacts : []) {
        const waId = text(contact?.wa_id, 20);
        const name = text(contact?.profile?.name, 200).trim();
        if (waId && name) names.set(waId, name);
      }
      for (const message of (Array.isArray(value.messages) ? value.messages : []) as WaMessage[]) {
        if (await takeMessage(pool, options, store, workspaceId, connection, message, names)) messages++;
      }
      for (const status of (Array.isArray(value.statuses) ? value.statuses : []) as WaStatus[]) {
        if (await takeStatus(pool, workspaceId, status)) statuses++;
      }
    }
  }
  return { messages, statuses };
}

interface Incoming {
  body: string;
  /** Files fetched from WhatsApp, to be kept as attachments. */
  files: { data: Buffer; filename: string | undefined }[];
  /** Said in the request when a file could not be kept. */
  notes: string[];
}

const KIND_WORDS: Record<string, string> = {
  image: "a photo",
  document: "a file",
  sticker: "a sticker",
  audio: "a voice message",
  video: "a video",
};

/** Fetches a photo or file the customer sent. Null when it cannot be had. */
async function fetchMedia(options: WhatsAppOptions, accessToken: string, mediaId: string): Promise<Buffer | null> {
  try {
    const meta = await callWhatsApp(options.fetch, options.apiBase, accessToken, encodeURIComponent(mediaId));
    const url = meta.body.url;
    const size = Number(meta.body.file_size ?? 0);
    if (!meta.ok || typeof url !== "string" || !/^https:\/\//.test(url) || size > 10 * 1024 * 1024) return null;
    const response = await options.fetch(url, { headers: { authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(20_000) });
    if (!response.ok) return null;
    const data = Buffer.from(await response.arrayBuffer());
    return data.length > 0 && data.length <= 10 * 1024 * 1024 ? data : null;
  } catch {
    return null;
  }
}

async function readIncoming(options: WhatsAppOptions, accessToken: string, message: WaMessage): Promise<Incoming | null> {
  const type = text(message.type, 40);
  const incoming: Incoming = { body: "", files: [], notes: [] };
  switch (type) {
    case "text":
      incoming.body = text(message.text?.body, 20_000).trim();
      break;
    case "image":
    case "document":
    case "sticker":
    case "audio":
    case "video": {
      const media = message[type]!;
      incoming.body = text(media.caption, 20_000).trim();
      // Voice messages and videos are not files the desk can keep.
      const keepable = type === "image" || type === "document" || type === "sticker";
      const data = keepable && typeof media.id === "string" ? await fetchMedia(options, accessToken, media.id) : null;
      if (data) incoming.files.push({ data, filename: text(media.filename, 200) || undefined });
      else incoming.notes.push(`(Sent ${KIND_WORDS[type]} on WhatsApp, which can't be shown here.)`);
      break;
    }
    case "location": {
      const where = message.location ?? {};
      const lat = Number(where.latitude);
      const lng = Number(where.longitude);
      const label = [text(where.name, 200), text(where.address, 300)].filter(Boolean).join(", ");
      incoming.body = Number.isFinite(lat) && Number.isFinite(lng)
        ? `(Shared a location${label ? `: ${label}` : ""}) https://maps.google.com/?q=${lat},${lng}`
        : "(Shared a location.)";
      break;
    }
    case "contacts":
      incoming.body = "(Shared a contact card on WhatsApp.)";
      break;
    case "button":
      incoming.body = text(message.button?.text, 1000).trim();
      break;
    case "interactive":
      incoming.body = text(message.interactive?.button_reply?.title ?? message.interactive?.list_reply?.title, 1000).trim();
      break;
    case "reaction":
      // A thumbs-up on a reply is not a message to answer.
      return null;
    default:
      incoming.body = "(Sent a kind of WhatsApp message that can't be shown here.)";
  }
  return incoming;
}

type Ticket = TicketState & { id: string };

/** One customer message. True when it was taken (false: a repeat, or not a message to keep). */
async function takeMessage(
  pool: Pool,
  options: WhatsAppOptions,
  store: ObjectStore,
  workspaceId: string,
  connection: { access_token_ciphertext: string; application_id: string },
  message: WaMessage,
  names: Map<string, string>,
): Promise<boolean> {
  const waMessageId = text(message.id, 200);
  const phone = text(message.from, 20);
  if (!waMessageId || !/^[0-9]{6,15}$/.test(phone)) return false;

  // A repeat is recognised before anything is fetched.
  const seen = await withWorkspace(pool, workspaceId, (tx) => tx.query("SELECT 1 FROM whatsapp_messages WHERE wa_message_id = $1", [waMessageId]), { unscoped: true });
  if (seen.rowCount) return false;

  const accessToken = decryptSecret(connection.access_token_ciphertext, options.secretsKey);
  const incoming = await readIncoming(options, accessToken, message);
  if (!incoming) return false;

  return withWorkspace(pool, workspaceId, async (tx) => {
    // One customer's messages are taken one at a time, so two at once make one request.
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('whatsapp:' || $1))", [`${workspaceId}:${phone}`]);
    if ((await tx.query("SELECT 1 FROM whatsapp_messages WHERE wa_message_id = $1", [waMessageId])).rowCount) return false;

    const name = names.get(phone) ?? null;
    let contact = (await tx.query<{ id: string; erased: boolean; display_name: string | null }>(
      "SELECT id, (erased_at IS NOT NULL) AS erased, display_name FROM contacts WHERE phone = $1",
      [phone],
    )).rows[0];
    if (!contact) {
      contact = (await tx.query<{ id: string; erased: boolean; display_name: string | null }>(
        "INSERT INTO contacts (workspace_id, display_name, phone) VALUES ($1, $2, $3) RETURNING id, false AS erased, display_name",
        [workspaceId, name, phone],
      )).rows[0]!;
    } else if (!contact.display_name && name) {
      await tx.query("UPDATE contacts SET display_name = $2 WHERE id = $1", [contact.id, name]);
    }
    if (contact.erased) return false;

    const files = [];
    for (const file of incoming.files) {
      try {
        files.push(await storeUpload(tx, store, { workspaceId, uploader: { type: "contact", contactId: contact.id }, filename: file.filename, data: file.data }));
      } catch (error) {
        if (!(error instanceof DomainError)) throw error;
        incoming.notes.push("(Sent a file on WhatsApp of a kind that can't be kept here.)");
      }
    }
    const body = [incoming.body, ...incoming.notes].filter(Boolean).join("\n\n") || (files.length ? "(Sent a photo.)" : "");
    if (!body) return false;

    // The request the customer swiped to answer, or their latest WhatsApp request.
    const lockTicket = (where: string, params: unknown[] = []) =>
      tx.query<Ticket>(
        `SELECT t.id, t.status, t.waiting_on, t.first_response_at, t.reopen_until FROM tickets t
          WHERE t.contact_id = $1 AND ${where}
          ORDER BY t.created_at DESC LIMIT 1 FOR UPDATE OF t`,
        [contact!.id, ...params],
      );
    const quoted = text(message.context?.id, 200);
    let ticket: Ticket | undefined;
    if (quoted) {
      ticket = (await lockTicket("t.id = (SELECT w.ticket_id FROM whatsapp_messages w WHERE w.wa_message_id = $2)", [quoted])).rows[0];
      if (ticket && !replyState(ticket).can_reply) ticket = undefined;
    }
    if (!ticket) {
      ticket = (await lockTicket("EXISTS (SELECT 1 FROM whatsapp_messages w WHERE w.ticket_id = t.id AND w.direction = 'in')")).rows[0];
      if (ticket && !replyState(ticket).can_reply) ticket = undefined;
    }

    let ticketId: string;
    let messageId: string | null = null;
    if (ticket) {
      const added = await addCustomerReply(tx, {
        workspaceId,
        ticket,
        contactId: contact.id,
        body: body.slice(0, 20_000),
        channel: "whatsapp",
        attachmentIds: files.map((file) => file.id),
      });
      ticketId = ticket.id;
      messageId = added.id;
    } else {
      const environment = (await tx.query<{ id: string }>(
        "SELECT id FROM environments WHERE application_id = $1 ORDER BY (name = 'production') DESC LIMIT 1",
        [connection.application_id],
      )).rows[0];
      if (!environment) throw new Error("The WhatsApp application has no environment");
      const firstLine = (incoming.body.split("\n").find((line) => line.trim()) ?? "").trim();
      const subject = firstLine && !firstLine.startsWith("(")
        ? firstLine.length > 80 ? `${firstLine.slice(0, 77)}...` : firstLine
        : `WhatsApp message from ${contact.display_name ?? name ?? formatPhone(phone)}`;
      const created = await createTicket(tx, {
        workspaceId,
        applicationId: connection.application_id,
        environmentId: environment.id,
        customer: { contactId: contact.id },
        subject,
        body: body.slice(0, 20_000),
        // No context comes with a WhatsApp message; nothing is snapshotted.
        contextSource: "server_api",
        channel: "whatsapp",
        actor: { type: "contact", id: contact.id },
        attachments: { ids: files.map((file) => file.id), uploader: { type: "contact", contactId: contact.id } },
      });
      ticketId = created.id;
    }
    messageId ??= (await tx.query<{ id: string }>(
      "SELECT id FROM messages WHERE ticket_id = $1 AND author_type = 'contact' ORDER BY created_at DESC LIMIT 1",
      [ticketId],
    )).rows[0]?.id ?? null;

    await tx.query(
      `INSERT INTO whatsapp_messages (workspace_id, wa_message_id, direction, contact_id, ticket_id, message_id, status)
       VALUES ($1, $2, 'in', $3, $4, $5, 'received')`,
      [workspaceId, waMessageId, contact.id, ticketId, messageId],
    );
    await tx.query("UPDATE whatsapp_connections SET last_inbound_at = now()");
    return true;
  });
}

const STATUS_ORDER: Record<string, number> = { sent: 1, delivered: 2, read: 3, failed: 4 };

/** A report on a reply we sent: delivered, read, or failed. */
async function takeStatus(pool: Pool, workspaceId: string, status: WaStatus): Promise<boolean> {
  const waMessageId = text(status.id, 200);
  const state = text(status.status, 20);
  if (!waMessageId || !(state in STATUS_ORDER)) return false;
  return withWorkspace(pool, workspaceId, async (tx) => {
    const row = (await tx.query<{ id: string; status: string; notification_id: string | null; ticket_id: string | null; message_id: string | null }>(
      "SELECT id::text, status, notification_id, ticket_id, message_id FROM whatsapp_messages WHERE wa_message_id = $1 AND direction = 'out' FOR UPDATE",
      [waMessageId],
    )).rows[0];
    // Reports arrive out of order: "delivered" after "read" changes nothing.
    if (!row || row.status === "failed" || STATUS_ORDER[state]! <= (STATUS_ORDER[row.status] ?? 0)) return false;

    if (state !== "failed") {
      await tx.query("UPDATE whatsapp_messages SET status = $2, updated_at = now() WHERE id = $1", [row.id, state]);
      return true;
    }
    const first = status.errors?.[0];
    const error = whatsappError({ error: { code: first?.code, message: first?.message ?? first?.title, error_data: first?.error_data } }).message;
    await tx.query("UPDATE whatsapp_messages SET status = 'failed', error = $2, updated_at = now() WHERE id = $1", [row.id, error]);
    if (row.notification_id && row.ticket_id) {
      await tx.query("UPDATE notifications SET status = 'failed' WHERE id = $1", [row.notification_id]);
      await tx.query("INSERT INTO delivery_attempts (workspace_id, notification_id, outcome, error) VALUES ($1, $2, 'failed', $3)", [workspaceId, row.notification_id, error]);
      await recordEvent(tx, workspaceId, row.ticket_id, "notification.failed", { type: "system", id: null }, { message_id: row.message_id, channel: "whatsapp" });
    }
    return true;
  });
}

// ---------------------------------------------------------------------------
// The desk
// ---------------------------------------------------------------------------

/** For a request that came by WhatsApp: the number, until when a plain reply can go, and how the last replies went. */
export async function ticketWhatsApp(tx: Tx, ticketId: string) {
  const ticket = (await tx.query<{ contact_id: string; phone: string | null }>(
    "SELECT t.contact_id, c.phone FROM tickets t JOIN contacts c ON c.workspace_id = t.workspace_id AND c.id = t.contact_id WHERE t.id = $1",
    [ticketId],
  )).rows[0];
  if (!ticket) throw notFound("Request");
  const via = await tx.query("SELECT 1 FROM whatsapp_messages WHERE ticket_id = $1 AND direction = 'in' LIMIT 1", [ticketId]);
  if (!via.rowCount || !ticket.phone) return { whatsapp: false as const };

  const lastIn = (await tx.query<{ at: Date | null }>(
    "SELECT max(created_at) AS at FROM whatsapp_messages WHERE contact_id = $1 AND direction = 'in'",
    [ticket.contact_id],
  )).rows[0]?.at ?? null;
  const connection = (await tx.query<{ template_name: string | null }>("SELECT template_name FROM whatsapp_connections")).rows[0];
  const replies = await tx.query<{ message_id: string | null; kind: string; status: string; error: string | null; updated_at: Date }>(
    `SELECT message_id, kind, status, error, updated_at FROM whatsapp_messages
      WHERE ticket_id = $1 AND direction = 'out' ORDER BY created_at DESC LIMIT 20`,
    [ticketId],
  );
  const windowEnds = lastIn ? new Date(lastIn.getTime() + WHATSAPP_WINDOW_MS) : null;
  return {
    whatsapp: true as const,
    phone: formatPhone(ticket.phone),
    connected: Boolean(connection),
    // Until then a reply goes as written; after, only as the template (or by email, when the customer has an address).
    window_ends_at: windowEnds?.toISOString() ?? null,
    window_open: Boolean(windowEnds && windowEnds.getTime() > Date.now()),
    template_set: Boolean(connection?.template_name),
    replies: replies.rows.map((reply) => ({ ...reply, updated_at: reply.updated_at.toISOString() })),
  };
}
