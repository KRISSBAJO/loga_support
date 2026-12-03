import { timingSafeEqual } from "node:crypto";
import {
  callTelegram,
  callWhatsApp,
  decryptSecret,
  encryptSecret,
  randomToken,
  telegramErrorInWords,
  verifyMetaSignature,
  whatsappError,
  withWorkspace,
  type ObjectStore,
  type Pool,
  type SocialChannel,
  type Tx,
} from "@logaxp/db";
import { DomainError } from "../lib/errors.ts";
import { storeUpload } from "./attachments.ts";
import { addCustomerReply, replyState, type TicketState } from "./portal.ts";
import { createTicket } from "./tickets.ts";

// Facebook Messenger, Instagram and Telegram with customers.
//
// Messenger and Instagram come through the company's Facebook Page, in the
// company's own Meta app: the page ID, a page access token and the app
// secret. The Instagram professional account linked to the page comes with
// it. Meta posts messages to /v1/meta/<workspace>/webhook, signed with the app
// secret. Telegram comes through the company's own bot; we register
// /v1/telegram/<workspace>/webhook with Telegram, with a secret it sends back.
//
// These channels know a customer by an ID of their own. A message from an ID
// not seen before makes a customer with the name the channel gives; the ID
// is kept in channel_identities, which a merge carries along. As for
// WhatsApp, a message joins the customer's latest request on that channel
// while it can still be answered, or the one they replied to, and starts a
// new request otherwise. Replies go back from the worker.

interface Actor {
  workspaceId: string;
  membershipId: string;
}

export interface SocialOptions {
  secretsKey: string;
  /** Meta's Graph API. */
  fetch: typeof fetch;
  graphBase: string;
  telegramBase: string;
  publicApiUrl: string;
}

const audit = (tx: Tx, actor: Actor, action: string, data: object = {}) =>
  tx.query("INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data) VALUES ($1, 'staff', $2, $3, 'workspace', $1, $4)", [
    actor.workspaceId, actor.membershipId, action, JSON.stringify(data),
  ]);

const text = (value: unknown, max = 4096) => (typeof value === "string" ? value.slice(0, max) : "");

async function applicationFor(tx: Tx, wanted: string | undefined, existing: string | undefined): Promise<string> {
  const id = wanted ?? existing;
  if (id) {
    const found = await tx.query("SELECT 1 FROM applications WHERE id = $1 AND slug <> 'employee-portal'", [id]);
    if (!found.rowCount) throw new DomainError(422, "unknown_application", "That application does not exist.");
    return id;
  }
  const first = (await tx.query<{ id: string }>("SELECT id FROM applications WHERE slug <> 'employee-portal' ORDER BY created_at LIMIT 1")).rows[0]?.id;
  if (!first) throw new DomainError(422, "no_application", "Add an application first: requests are filed under one.");
  return first;
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export async function socialOverview(tx: Tx, options: Pick<SocialOptions, "publicApiUrl">, workspaceId: string) {
  const meta = await tx.query(
    `SELECT p.page_id, p.page_name, p.instagram_id, p.instagram_username, p.messenger_enabled, p.instagram_enabled, p.verify_token,
            p.application_id, a.name AS application_name, p.connected_at, m.display_name AS connected_by,
            p.last_inbound_at, p.last_ok_at, p.last_error, p.last_error_at
       FROM meta_page_connections p JOIN applications a ON a.id = p.application_id LEFT JOIN staff_memberships m ON m.id = p.connected_by`,
  );
  const telegram = await tx.query(
    `SELECT t.bot_id, t.bot_username, t.application_id, a.name AS application_name, t.connected_at, m.display_name AS connected_by,
            t.last_inbound_at, t.last_ok_at, t.last_error, t.last_error_at
       FROM telegram_connections t JOIN applications a ON a.id = t.application_id LEFT JOIN staff_memberships m ON m.id = t.connected_by`,
  );
  const counts = await tx.query<{ channel: SocialChannel; received: number; sent: number; failed: number }>(
    `SELECT channel, count(*) FILTER (WHERE direction = 'in')::int AS received,
            count(*) FILTER (WHERE direction = 'out' AND status <> 'failed')::int AS sent,
            count(*) FILTER (WHERE direction = 'out' AND status = 'failed')::int AS failed
       FROM social_messages WHERE created_at > now() - interval '30 days' GROUP BY channel`,
  );
  const applications = await tx.query<{ id: string; name: string }>("SELECT id, name FROM applications WHERE slug <> 'employee-portal' ORDER BY created_at");
  const zero = { received: 0, sent: 0, failed: 0 };
  const last30 = Object.fromEntries((["messenger", "instagram", "telegram", "sms"] as const).map((channel) => {
    const row = counts.rows.find((entry) => entry.channel === channel);
    return [channel, row ? { received: row.received, sent: row.sent, failed: row.failed } : zero];
  }));
  return {
    meta: meta.rows[0] ?? null,
    telegram: telegram.rows[0] ?? null,
    applications: applications.rows,
    last_30_days: last30,
    // What to enter in the Meta app's Webhooks settings, for the Page and Instagram objects.
    meta_webhook_url: `${options.publicApiUrl}/v1/meta/${workspaceId}/webhook`,
  };
}

export interface MetaInput {
  page_id?: string | undefined;
  access_token?: string | undefined;
  app_secret?: string | undefined;
  application_id?: string | undefined;
  messenger_enabled?: boolean | undefined;
  instagram_enabled?: boolean | undefined;
}

/** Connects the Facebook Page (and its Instagram account), or changes the setup. Tried against Meta first. */
export async function connectMeta(tx: Tx, actor: Actor, options: SocialOptions, input: MetaInput): Promise<void> {
  const existing = (await tx.query<{ page_id: string; access_token_ciphertext: string; app_secret_ciphertext: string; verify_token: string; application_id: string; messenger_enabled: boolean; instagram_enabled: boolean }>(
    "SELECT page_id, access_token_ciphertext, app_secret_ciphertext, verify_token, application_id, messenger_enabled, instagram_enabled FROM meta_page_connections",
  )).rows[0];
  const pageId = input.page_id ?? existing?.page_id;
  if (!pageId) throw new DomainError(422, "page_id_required", "Enter the Facebook Page ID.");
  const token = input.access_token ?? (existing ? decryptSecret(existing.access_token_ciphertext, options.secretsKey) : null);
  if (!token) throw new DomainError(422, "access_token_required", "Enter the page access token.");
  const secret = input.app_secret ?? (existing ? decryptSecret(existing.app_secret_ciphertext, options.secretsKey) : null);
  if (!secret) throw new DomainError(422, "app_secret_required", "Enter the Meta app's secret, so messages can be checked as coming from Meta.");
  const applicationId = await applicationFor(tx, input.application_id, existing?.application_id);

  let page: { name: string | null; instagram_id: string | null; instagram_username: string | null } | null = null;
  if (!existing || input.page_id !== undefined || input.access_token !== undefined) {
    let answer;
    try {
      answer = await callWhatsApp(options.fetch, options.graphBase, token, `${encodeURIComponent(pageId)}?fields=name,instagram_business_account{id,username}`);
      if (answer.ok) {
        // Meta sends a page's messages to the app only once the app is subscribed to it.
        const subscribed = await callWhatsApp(options.fetch, options.graphBase, token, `${encodeURIComponent(pageId)}/subscribed_apps`, { subscribed_fields: "messages,messaging_postbacks" });
        if (!subscribed.ok) answer = subscribed;
      }
    } catch {
      throw new DomainError(502, "meta_unreachable", "Meta could not be reached. Try again in a moment.");
    }
    if (!answer.ok) throw new DomainError(422, "meta_refused", whatsappError(answer).message.replace(/WhatsApp/g, "Meta"));
    const instagram = answer.body.instagram_business_account as { id?: unknown; username?: unknown } | undefined;
    page = {
      name: typeof answer.body.name === "string" ? answer.body.name : null,
      instagram_id: typeof instagram?.id === "string" ? instagram.id : null,
      instagram_username: typeof instagram?.username === "string" ? instagram.username : null,
    };
  }

  await tx.query(
    `INSERT INTO meta_page_connections (workspace_id, page_id, page_name, instagram_id, instagram_username, messenger_enabled, instagram_enabled,
                                        access_token_ciphertext, app_secret_ciphertext, verify_token, application_id, connected_by, last_ok_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, now())
     ON CONFLICT (workspace_id) DO UPDATE SET
       page_id = EXCLUDED.page_id,
       page_name = CASE WHEN $13 THEN EXCLUDED.page_name ELSE meta_page_connections.page_name END,
       instagram_id = CASE WHEN $13 THEN EXCLUDED.instagram_id ELSE meta_page_connections.instagram_id END,
       instagram_username = CASE WHEN $13 THEN EXCLUDED.instagram_username ELSE meta_page_connections.instagram_username END,
       messenger_enabled = EXCLUDED.messenger_enabled,
       instagram_enabled = EXCLUDED.instagram_enabled,
       access_token_ciphertext = EXCLUDED.access_token_ciphertext,
       app_secret_ciphertext = EXCLUDED.app_secret_ciphertext,
       application_id = EXCLUDED.application_id,
       last_ok_at = CASE WHEN $13 THEN now() ELSE meta_page_connections.last_ok_at END,
       last_error = CASE WHEN $13 THEN NULL ELSE meta_page_connections.last_error END,
       last_error_at = CASE WHEN $13 THEN NULL ELSE meta_page_connections.last_error_at END`,
    [
      actor.workspaceId, pageId, page?.name ?? null, page?.instagram_id ?? null, page?.instagram_username ?? null,
      input.messenger_enabled ?? existing?.messenger_enabled ?? true, input.instagram_enabled ?? existing?.instagram_enabled ?? true,
      encryptSecret(token, options.secretsKey), encryptSecret(secret, options.secretsKey), existing?.verify_token ?? randomToken(24),
      applicationId, actor.membershipId, page !== null,
    ],
  );
  await audit(tx, actor, existing ? "meta_page.updated" : "meta_page.connected", { page: page?.name ?? null });
}

export async function disconnectMeta(tx: Tx, actor: Actor): Promise<void> {
  const removed = await tx.query("DELETE FROM meta_page_connections WHERE workspace_id = $1", [actor.workspaceId]);
  if (removed.rowCount) await audit(tx, actor, "meta_page.disconnected");
}

/** Connects the Telegram bot: tried with Telegram, and our address registered with it. */
export async function connectTelegram(tx: Tx, actor: Actor, options: SocialOptions, input: { bot_token?: string | undefined; application_id?: string | undefined }): Promise<void> {
  const existing = (await tx.query<{ token_ciphertext: string; secret_token: string; application_id: string }>(
    "SELECT token_ciphertext, secret_token, application_id FROM telegram_connections",
  )).rows[0];
  const token = input.bot_token ?? (existing ? decryptSecret(existing.token_ciphertext, options.secretsKey) : null);
  if (!token) throw new DomainError(422, "bot_token_required", "Enter the bot token from @BotFather.");
  const applicationId = await applicationFor(tx, input.application_id, existing?.application_id);
  const secretToken = existing?.secret_token ?? randomToken(32).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);

  let me;
  try {
    me = await callTelegram(options.fetch, options.telegramBase, token, "getMe");
    if (me.ok) {
      const hooked = await callTelegram(options.fetch, options.telegramBase, token, "setWebhook", {
        url: `${options.publicApiUrl}/v1/telegram/${actor.workspaceId}/webhook`,
        secret_token: secretToken,
        allowed_updates: ["message"],
      });
      if (!hooked.ok) throw new DomainError(422, "telegram_refused", telegramErrorInWords(hooked));
    }
  } catch (error) {
    if (error instanceof DomainError) throw error;
    throw new DomainError(502, "telegram_unreachable", "Telegram could not be reached. Try again in a moment.");
  }
  if (!me.ok || !me.result) throw new DomainError(422, "telegram_refused", telegramErrorInWords(me));

  await tx.query(
    `INSERT INTO telegram_connections (workspace_id, bot_id, bot_username, token_ciphertext, secret_token, application_id, connected_by, last_ok_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now())
     ON CONFLICT (workspace_id) DO UPDATE SET bot_id = EXCLUDED.bot_id, bot_username = EXCLUDED.bot_username, token_ciphertext = EXCLUDED.token_ciphertext,
       application_id = EXCLUDED.application_id, last_ok_at = now(), last_error = NULL, last_error_at = NULL`,
    [actor.workspaceId, String(me.result.id ?? ""), String(me.result.username ?? ""), encryptSecret(token, options.secretsKey), secretToken, applicationId, actor.membershipId],
  );
  await audit(tx, actor, existing ? "telegram.updated" : "telegram.connected", { bot: String(me.result.username ?? "") });
}

/** Disconnects the bot, and tells Telegram to stop sending to us. */
export async function disconnectTelegram(tx: Tx, actor: Actor, options: SocialOptions): Promise<void> {
  const found = (await tx.query<{ token_ciphertext: string }>("SELECT token_ciphertext FROM telegram_connections")).rows[0];
  if (!found) return;
  await callTelegram(options.fetch, options.telegramBase, decryptSecret(found.token_ciphertext, options.secretsKey), "deleteWebhook").catch(() => undefined);
  await tx.query("DELETE FROM telegram_connections WHERE workspace_id = $1", [actor.workspaceId]);
  await audit(tx, actor, "telegram.disconnected");
}

// ---------------------------------------------------------------------------
// Messages in
// ---------------------------------------------------------------------------

export interface Incoming {
  channel: SocialChannel;
  externalUserId: string;
  name: string | null;
  handle: string | null;
  messageId: string;
  /** The message of ours they replied to, when they did. */
  quotedId: string | null;
  body: string;
  files: { data: Buffer; filename: string | undefined }[];
  notes: string[];
}

type Ticket = TicketState & { id: string };

/**
 * One customer message on Messenger, Instagram, Telegram or SMS. True when it
 * was taken. A texter is known by their phone number, like a WhatsApp
 * customer; the others by the channel's own ID.
 */
export async function takeChannelMessage(pool: Pool, store: ObjectStore, workspaceId: string, applicationId: string, incoming: Incoming): Promise<boolean> {
  return withWorkspace(pool, workspaceId, async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`social:${workspaceId}:${incoming.channel}:${incoming.externalUserId}`]);
    const seen = await tx.query("SELECT 1 FROM social_messages WHERE channel = $1 AND external_message_id = $2", [incoming.channel, incoming.messageId]);
    if (seen.rowCount) return false;

    const byPhone = incoming.channel === "sms";
    let contact = (await tx.query<{ id: string; erased: boolean; display_name: string | null }>(
      byPhone
        ? "SELECT c.id, (c.erased_at IS NOT NULL) AS erased, c.display_name FROM contacts c WHERE c.phone = $1 AND $2::text = 'sms'"
        : `SELECT c.id, (c.erased_at IS NOT NULL) AS erased, c.display_name FROM channel_identities i
             JOIN contacts c ON c.workspace_id = i.workspace_id AND c.id = i.contact_id
            WHERE i.external_id = $1 AND i.channel = $2`,
      [incoming.externalUserId, incoming.channel],
    )).rows[0];
    if (!contact && byPhone) {
      contact = (await tx.query<{ id: string; erased: boolean; display_name: string | null }>(
        "INSERT INTO contacts (workspace_id, display_name, phone) VALUES ($1, $2, $3) RETURNING id, false AS erased, display_name",
        [workspaceId, incoming.name, incoming.externalUserId],
      )).rows[0]!;
    } else if (!contact) {
      contact = (await tx.query<{ id: string; erased: boolean; display_name: string | null }>(
        "INSERT INTO contacts (workspace_id, display_name) VALUES ($1, $2) RETURNING id, false AS erased, display_name",
        [workspaceId, incoming.name],
      )).rows[0]!;
      await tx.query("INSERT INTO channel_identities (workspace_id, contact_id, channel, external_id, handle) VALUES ($1, $2, $3, $4, $5)", [
        workspaceId, contact.id, incoming.channel, incoming.externalUserId, incoming.handle,
      ]);
    } else if (!contact.display_name && incoming.name) {
      await tx.query("UPDATE contacts SET display_name = $2 WHERE id = $1", [contact.id, incoming.name]);
    }
    if (contact.erased) return false;

    const files = [];
    for (const file of incoming.files) {
      try {
        files.push(await storeUpload(tx, store, { workspaceId, uploader: { type: "contact", contactId: contact.id }, filename: file.filename, data: file.data }));
      } catch (error) {
        if (!(error instanceof DomainError)) throw error;
        incoming.notes.push("(Sent a file of a kind that can't be kept here.)");
      }
    }
    const body = [incoming.body, ...incoming.notes].filter(Boolean).join("\n\n") || (files.length ? "(Sent a photo.)" : "");
    if (!body) return false;

    const lockTicket = (where: string, params: unknown[] = []) =>
      tx.query<Ticket>(
        `SELECT t.id, t.status, t.waiting_on, t.first_response_at, t.reopen_until FROM tickets t
          WHERE t.contact_id = $1 AND ${where} ORDER BY t.created_at DESC LIMIT 1 FOR UPDATE OF t`,
        [contact!.id, ...params],
      );
    let ticket: Ticket | undefined;
    if (incoming.quotedId) {
      ticket = (await lockTicket("t.id = (SELECT s.ticket_id FROM social_messages s WHERE s.channel = $2 AND s.external_message_id = $3)", [incoming.channel, incoming.quotedId])).rows[0];
      if (ticket && !replyState(ticket).can_reply) ticket = undefined;
    }
    if (!ticket) {
      ticket = (await lockTicket("EXISTS (SELECT 1 FROM social_messages s WHERE s.ticket_id = t.id AND s.direction = 'in' AND s.channel = $2)", [incoming.channel])).rows[0];
      if (ticket && !replyState(ticket).can_reply) ticket = undefined;
    }

    let ticketId: string;
    let messageId: string | null = null;
    if (ticket) {
      const added = await addCustomerReply(tx, { workspaceId, ticket, contactId: contact.id, body: body.slice(0, 20_000), channel: incoming.channel, attachmentIds: files.map((file) => file.id) });
      ticketId = ticket.id;
      messageId = added.id;
    } else {
      const environment = (await tx.query<{ id: string }>("SELECT id FROM environments WHERE application_id = $1 ORDER BY (name = 'production') DESC LIMIT 1", [applicationId])).rows[0];
      if (!environment) throw new Error("The channel's application has no environment");
      const firstLine = (incoming.body.split("\n").find((line) => line.trim()) ?? "").trim();
      const words: Record<SocialChannel, string> = { messenger: "Messenger", instagram: "Instagram", telegram: "Telegram", sms: "Text" };
      const subject = firstLine && !firstLine.startsWith("(")
        ? firstLine.length > 80 ? `${firstLine.slice(0, 77)}...` : firstLine
        : `${words[incoming.channel]} message from ${contact.display_name ?? incoming.name ?? incoming.handle ?? "a customer"}`;
      const created = await createTicket(tx, {
        workspaceId,
        applicationId,
        environmentId: environment.id,
        customer: { contactId: contact.id },
        subject,
        body: body.slice(0, 20_000),
        contextSource: "server_api",
        channel: incoming.channel,
        actor: { type: "contact", id: contact.id },
        attachments: { ids: files.map((file) => file.id), uploader: { type: "contact", contactId: contact.id } },
      });
      ticketId = created.id;
    }
    messageId ??= (await tx.query<{ id: string }>("SELECT id FROM messages WHERE ticket_id = $1 AND author_type = 'contact' ORDER BY created_at DESC LIMIT 1", [ticketId])).rows[0]?.id ?? null;

    await tx.query(
      `INSERT INTO social_messages (workspace_id, channel, external_message_id, direction, contact_id, ticket_id, message_id, status)
       VALUES ($1, $2, $3, 'in', $4, $5, $6, 'received')`,
      [workspaceId, incoming.channel, incoming.messageId, contact.id, ticketId, messageId],
    );
    const connection = incoming.channel === "telegram" ? "telegram_connections" : incoming.channel === "sms" ? "sms_connections" : "meta_page_connections";
    await tx.query(`UPDATE ${connection} SET last_inbound_at = now()`);
    return true;
  });
}

async function download(fetchImpl: typeof fetch, url: string): Promise<Buffer | null> {
  try {
    if (!/^https:\/\//.test(url)) return null;
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(20_000) });
    if (!response.ok) return null;
    const data = Buffer.from(await response.arrayBuffer());
    return data.length > 0 && data.length <= 10 * 1024 * 1024 ? data : null;
  } catch {
    return null;
  }
}

const KIND_WORDS: Record<string, string> = { image: "a photo", file: "a file", audio: "a voice message", video: "a video", sticker: "a sticker", document: "a file", voice: "a voice message" };

// ---- Messenger and Instagram ----

/** Meta checks the webhook address once, with the verify token it was given. */
export async function metaWebhookVerified(pool: Pool, workspaceId: string, token: string | undefined): Promise<boolean> {
  if (!token) return false;
  const found = await withWorkspace(pool, workspaceId, (tx) => tx.query<{ verify_token: string }>("SELECT verify_token FROM meta_page_connections"), { unscoped: true });
  return Boolean(found.rows[0]) && found.rows[0]!.verify_token === token;
}

export async function fromMetaPage(pool: Pool, secretsKey: string, workspaceId: string, signature: string | undefined, rawBody: string): Promise<boolean> {
  const found = await withWorkspace(pool, workspaceId, (tx) => tx.query<{ app_secret_ciphertext: string }>("SELECT app_secret_ciphertext FROM meta_page_connections"), { unscoped: true });
  if (!found.rows[0]) return false;
  return verifyMetaSignature(decryptSecret(found.rows[0].app_secret_ciphertext, secretsKey), signature, rawBody);
}

interface MetaEvent {
  sender?: { id?: unknown };
  message?: {
    mid?: unknown;
    text?: unknown;
    is_echo?: unknown;
    is_deleted?: unknown;
    is_unsupported?: unknown;
    reply_to?: { mid?: unknown };
    attachments?: { type?: unknown; payload?: { url?: unknown; title?: unknown; coordinates?: { lat?: unknown; long?: unknown } } }[];
  };
  postback?: { mid?: unknown; title?: unknown };
}

/** What Meta posted: Messenger messages (object "page") and Instagram messages (object "instagram"). */
export async function metaEvent(pool: Pool, options: SocialOptions, store: ObjectStore, workspaceId: string, body: Record<string, unknown>): Promise<{ messages: number }> {
  const connection = (await withWorkspace(pool, workspaceId, (tx) =>
    tx.query<{ page_id: string; instagram_id: string | null; messenger_enabled: boolean; instagram_enabled: boolean; access_token_ciphertext: string; application_id: string }>(
      "SELECT page_id, instagram_id, messenger_enabled, instagram_enabled, access_token_ciphertext, application_id FROM meta_page_connections",
    ), { unscoped: true })).rows[0];
  if (!connection) return { messages: 0 };
  const channel: SocialChannel | null = body.object === "page" ? "messenger" : body.object === "instagram" ? "instagram" : null;
  if (!channel || (channel === "messenger" ? !connection.messenger_enabled : !connection.instagram_enabled)) return { messages: 0 };
  const ours = channel === "messenger" ? connection.page_id : connection.instagram_id;
  const token = decryptSecret(connection.access_token_ciphertext, options.secretsKey);

  let messages = 0;
  for (const entry of Array.isArray(body.entry) ? body.entry : []) {
    // Only this workspace's page, or its Instagram account.
    if (!ours || String(entry?.id ?? "") !== ours) continue;
    for (const event of (Array.isArray(entry?.messaging) ? entry.messaging : []) as MetaEvent[]) {
      const sender = text(event.sender?.id, 100);
      if (!sender || sender === ours) continue;
      const message = event.message;
      // Our own replies come back as echoes; they are not the customer's.
      if (message?.is_echo || message?.is_deleted) continue;
      const messageId = text(message?.mid ?? event.postback?.mid, 300);
      if (!messageId) continue;

      const incoming: Incoming = { channel, externalUserId: sender, name: null, handle: null, messageId, quotedId: text(message?.reply_to?.mid, 300) || null, body: "", files: [], notes: [] };
      if (event.postback) incoming.body = text(event.postback.title, 1000).trim();
      else {
        incoming.body = text(message?.text, 20_000).trim();
        if (message?.is_unsupported) incoming.notes.push("(Sent a kind of message that can't be shown here.)");
        for (const attachment of Array.isArray(message?.attachments) ? message.attachments : []) {
          const kind = text(attachment?.type, 40);
          const url = text(attachment?.payload?.url, 2000);
          if (kind === "location" && attachment.payload?.coordinates) {
            const { lat, long } = attachment.payload.coordinates;
            incoming.notes.push(`(Shared a location) https://maps.google.com/?q=${Number(lat)},${Number(long)}`);
          } else if ((kind === "image" || kind === "file") && url) {
            const data = await download(options.fetch, url);
            if (data) incoming.files.push({ data, filename: undefined });
            else incoming.notes.push(`(Sent ${KIND_WORDS[kind]}, which can't be shown here.)`);
          } else if (kind) {
            incoming.notes.push(`(Sent ${KIND_WORDS[kind] ?? "something"}, which can't be shown here.)`);
          }
        }
      }

      // The name the channel gives, asked once, when this is a new customer.
      const known = await withWorkspace(pool, workspaceId, (tx) => tx.query("SELECT 1 FROM channel_identities WHERE channel = $1 AND external_id = $2", [channel, sender]), { unscoped: true });
      if (!known.rowCount) {
        try {
          const profile = await callWhatsApp(options.fetch, options.graphBase, token, `${encodeURIComponent(sender)}?fields=${channel === "messenger" ? "first_name,last_name" : "name,username"}`);
          if (profile.ok) {
            const name = channel === "messenger" ? [text(profile.body.first_name, 100), text(profile.body.last_name, 100)].filter(Boolean).join(" ") : text(profile.body.name, 200);
            incoming.name = name.trim() || null;
            incoming.handle = channel === "instagram" ? text(profile.body.username, 100) || null : null;
            if (!incoming.name && incoming.handle) incoming.name = `@${incoming.handle}`;
          }
        } catch {
          // A customer without a name is still a customer.
        }
      }
      if (await takeChannelMessage(pool, store, workspaceId, connection.application_id, incoming)) messages++;
    }
  }
  return { messages };
}

// ---- Telegram ----

export async function fromTelegram(pool: Pool, workspaceId: string, secret: string | undefined): Promise<{ token: string; applicationId: string } | null> {
  if (!secret) return null;
  const found = (await withWorkspace(pool, workspaceId, (tx) =>
    tx.query<{ secret_token: string; token_ciphertext: string; application_id: string }>("SELECT secret_token, token_ciphertext, application_id FROM telegram_connections"), { unscoped: true })).rows[0];
  if (!found) return null;
  const given = Buffer.from(secret);
  const wanted = Buffer.from(found.secret_token);
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return null;
  return { token: found.token_ciphertext, applicationId: found.application_id };
}

interface TelegramMessage {
  message_id?: unknown;
  from?: { id?: unknown; is_bot?: unknown; first_name?: unknown; last_name?: unknown; username?: unknown };
  chat?: { id?: unknown; type?: unknown };
  text?: unknown;
  caption?: unknown;
  photo?: { file_id?: unknown; file_size?: unknown }[];
  document?: { file_id?: unknown; file_name?: unknown; file_size?: unknown };
  voice?: unknown;
  audio?: unknown;
  video?: unknown;
  sticker?: unknown;
  location?: { latitude?: unknown; longitude?: unknown };
  contact?: unknown;
  reply_to_message?: { message_id?: unknown };
}

/** One update from Telegram: a customer's message to the bot, in a private chat. */
export async function telegramUpdate(pool: Pool, options: SocialOptions, store: ObjectStore, workspaceId: string, auth: { token: string; applicationId: string }, update: Record<string, unknown>): Promise<{ messages: number }> {
  const message = update.message as TelegramMessage | undefined;
  if (!message || message.chat?.type !== "private" || message.from?.is_bot) return { messages: 0 };
  const userId = String(message.from?.id ?? "");
  const chatId = String(message.chat?.id ?? "");
  if (!/^[0-9]{1,20}$/.test(userId) || !chatId) return { messages: 0 };
  const token = decryptSecret(auth.token, options.secretsKey);

  const fetchFile = async (fileId: unknown): Promise<Buffer | null> => {
    if (typeof fileId !== "string") return null;
    try {
      const file = await callTelegram(options.fetch, options.telegramBase, token, "getFile", { file_id: fileId });
      const path = file.result?.file_path;
      if (!file.ok || typeof path !== "string") return null;
      const response = await options.fetch(`${options.telegramBase.replace(/\/+$/, "")}/file/bot${token}/${path}`, { signal: AbortSignal.timeout(20_000) });
      if (!response.ok) return null;
      const data = Buffer.from(await response.arrayBuffer());
      return data.length > 0 && data.length <= 10 * 1024 * 1024 ? data : null;
    } catch {
      return null;
    }
  };

  const name = [text(message.from?.first_name, 100), text(message.from?.last_name, 100)].filter(Boolean).join(" ").trim();
  const handle = text(message.from?.username, 100) || null;
  // Telegram numbers messages within a chat, so the chat makes them unique.
  const incoming: Incoming = {
    channel: "telegram",
    externalUserId: userId,
    name: name || (handle ? `@${handle}` : null),
    handle,
    messageId: `${chatId}:${String(message.message_id ?? "")}`,
    quotedId: message.reply_to_message?.message_id !== undefined ? `${chatId}:${String(message.reply_to_message.message_id)}` : null,
    body: text(message.text ?? message.caption, 20_000).trim(),
    files: [],
    notes: [],
  };
  // Opening the chat with the bot sends /start, which is not a question.
  if (message.text === "/start") return { messages: 0 };
  if (Array.isArray(message.photo) && message.photo.length) {
    const largest = message.photo[message.photo.length - 1];
    const data = await fetchFile(largest?.file_id);
    if (data) incoming.files.push({ data, filename: undefined });
    else incoming.notes.push("(Sent a photo, which can't be shown here.)");
  }
  if (message.document) {
    const data = await fetchFile(message.document.file_id);
    if (data) incoming.files.push({ data, filename: text(message.document.file_name, 200) || undefined });
    else incoming.notes.push("(Sent a file, which can't be shown here.)");
  }
  for (const kind of ["voice", "audio", "video", "sticker"] as const) {
    if (message[kind]) incoming.notes.push(`(Sent ${KIND_WORDS[kind] ?? "something"} on Telegram, which can't be shown here.)`);
  }
  if (message.location) incoming.notes.push(`(Shared a location) https://maps.google.com/?q=${Number(message.location.latitude)},${Number(message.location.longitude)}`);
  if (message.contact) incoming.notes.push("(Shared a contact on Telegram.)");

  return { messages: (await takeChannelMessage(pool, store, workspaceId, auth.applicationId, incoming)) ? 1 : 0 };
}
