import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, beforeEach, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { SignJWT } from "jose";
import { createPool, loadRootEnv, requireEnv, signMetaRequest, type Pool } from "@logaxp/db";
import { loadConfig, type Config } from "../src/config.ts";
import { generateApiKey } from "../src/lib/secrets.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";
import { deliverNotification } from "../../worker/src/deliverNotification.ts";
import type { OutboundEmail } from "../../worker/src/email.ts";
import { splitFor } from "../../worker/src/socialReply.ts";

// Messenger, Instagram and Telegram with customers: connecting the page and
// the bot, messages becoming requests, and replies going back. Meta and
// Telegram are stand-ins.

loadRootEnv();

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(6).toString("hex");
const GRAPH = "https://graph.test/v21.0";
const TG = "https://telegram.test";
const PAGE_TOKEN = `EAAP${"p".repeat(40)}`;
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(64)]);

interface Fixture extends Provisioned {
  slug: string;
  host: string;
  cookie: { admin: string; agent: string };
  pageId: string;
  instagramId: string;
  appSecret: string;
  botToken: string;
}

let config: Config;
let ownerPool: Pool;
let appPool: Pool;
let app: FastifyInstance;
let a: Fixture;
let b: Fixture;

// ---- The stand-ins for Meta and Telegram ----
const calls: { url: string; body: Record<string, unknown> | null }[] = [];
let answerMeta: (body: Record<string, unknown>) => { status: number; body: object } = () => ({ status: 200, body: { recipient_id: "x", message_id: `m_${unique()}` } });
let tgMessage = 100;
const standIn: typeof fetch = async (input, init) => {
  const url = String(input);
  const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
  calls.push({ url, body });
  const json = (status: number, value: object) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
  if (url.startsWith("https://media.test/")) return new Response(PNG, { status: 200 });
  if (url.startsWith(TG)) {
    if (url.includes("/file/bot")) return new Response(PNG, { status: 200 });
    const method = url.split("/").pop();
    if (!url.includes("/bot1234567:")) return json(401, { ok: false, description: "Unauthorized" });
    if (method === "getMe") return json(200, { ok: true, result: { id: 1234567, is_bot: true, username: "ferries_bot" } });
    if (method === "sendMessage") return json(200, { ok: true, result: { message_id: ++tgMessage } });
    if (method === "getFile") return json(200, { ok: true, result: { file_path: "photos/file_1.png" } });
    return json(200, { ok: true, result: true });
  }
  if (new Headers(init?.headers).get("authorization") !== `Bearer ${PAGE_TOKEN}`) return json(401, { error: { code: 190, message: "Invalid OAuth access token." } });
  const path = url.slice(GRAPH.length + 1);
  if (/\/messages$/.test(path)) {
    const answer = answerMeta(body!);
    return json(answer.status, answer.body);
  }
  if (/\/subscribed_apps$/.test(path)) return json(200, { success: true });
  if (path.includes("fields=name,instagram_business_account")) return json(200, { name: "Ferries", id: path.split("?")[0], instagram_business_account: { id: path.startsWith(a?.pageId ?? "x") ? a.instagramId : b.instagramId, username: "ferries.ng" } });
  if (path.includes("fields=first_name,last_name")) return json(200, { first_name: "Ada", last_name: "Obi" });
  if (path.includes("fields=name,username")) return json(200, { name: "Kemi K", username: "kemi.k" });
  return json(404, { error: { code: 100, message: "Unknown path" } });
};

const transport = { sent: [] as OutboundEmail[], send: async (email: OutboundEmail) => void transport.sent.push(email) };

async function provision(label: string): Promise<Fixture> {
  const suffix = unique();
  const slug = `social-${label}-${suffix}`;
  const email = { admin: `admin-${suffix}@social.test`, agent: `agent-${suffix}@social.test` };
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Ferries ${label.toUpperCase()}`,
    ticketPrefix: label === "a" ? "SCA" : "SCB",
    staff: [
      { email: email.admin, displayName: "Ada Admin", role: "admin", password: PASSWORD },
      { email: email.agent, displayName: "Tunde Agent", role: "agent", password: PASSWORD },
    ],
    teams: [{ name: "General", isFallback: true, members: [email.agent] }],
    application: { name: "App", slug: "app", contextFields: [] },
    sandboxApiKey: generateApiKey("sandbox").key,
    secretsKey: requireEnv("SECRETS_KEY"),
  });
  const cookie = {} as Fixture["cookie"];
  for (const who of ["admin", "agent"] as const) {
    const entered = await app.inject({ method: "POST", url: "/v1/staff/sessions", payload: { workspace: slug, email: email[who], password: PASSWORD } });
    assert.equal(entered.statusCode, 204, entered.body);
    cookie[who] = `lxp_staff=${entered.cookies.find((entry) => entry.name === "lxp_staff")!.value}`;
  }
  const id = () => String(10_000_000 + Math.floor(Math.random() * 1e9));
  return { ...provisioned, slug, host: `${slug}.${config.portalBaseDomain}`, cookie, pageId: id(), instagramId: `1784${id()}`, appSecret: `secret-${unique()}${unique()}`, botToken: `1234567:AA${unique()}${unique()}${unique()}` };
}

const staff = (fixture: Fixture, who: "admin" | "agent" = "agent") => ({
  get: (url: string) => app.inject({ url, headers: { cookie: fixture.cookie[who] } }),
  post: (url: string, payload: object = {}) => app.inject({ method: "POST", url, headers: { cookie: fixture.cookie[who] }, payload }),
  put: (url: string, payload: object) => app.inject({ method: "PUT", url, headers: { cookie: fixture.cookie[who] }, payload }),
  patch: (url: string, payload: object) => app.inject({ method: "PATCH", url, headers: { cookie: fixture.cookie[who] }, payload }),
  delete: (url: string) => app.inject({ method: "DELETE", url, headers: { cookie: fixture.cookie[who] } }),
});

/** What Meta posts for one message from a customer. */
function meta(fixture: Fixture, object: "page" | "instagram", sender: string, message: object, secret = fixture.appSecret) {
  const payload = JSON.stringify({
    object,
    entry: [{ id: object === "page" ? fixture.pageId : fixture.instagramId, time: Date.now(), messaging: [{ sender: { id: sender }, recipient: { id: fixture.pageId }, timestamp: Date.now(), message: { mid: `m_${unique()}`, ...message } }] }],
  });
  return app.inject({ method: "POST", url: `/v1/meta/${fixture.workspaceId}/webhook`, headers: { "content-type": "application/json", "x-hub-signature-256": signMetaRequest(secret, payload) }, payload });
}

let secretOf: Record<string, string> = {};
/** What Telegram posts for one message to the bot. */
function telegram(fixture: Fixture, userId: number, message: object, secret = secretOf[fixture.workspaceId]) {
  const update = { update_id: Math.floor(Math.random() * 1e9), message: { message_id: ++tgMessage, from: { id: userId, is_bot: false, first_name: "Musa", last_name: "Bello", username: "musab" }, chat: { id: userId, type: "private" }, date: 1764590000, ...message } };
  return app.inject({ method: "POST", url: `/v1/telegram/${fixture.workspaceId}/webhook`, headers: { "content-type": "application/json", ...(secret ? { "x-telegram-bot-api-secret-token": secret } : {}) }, payload: JSON.stringify(update) });
}

const latestIn = async (fixture: Fixture, channel: string) =>
  (await ownerPool.query<{ ticket_id: string; contact_id: string }>(
    "SELECT ticket_id, contact_id FROM social_messages WHERE workspace_id = $1 AND channel = $2 AND direction = 'in' ORDER BY id DESC LIMIT 1",
    [fixture.workspaceId, channel],
  )).rows[0]!;

/** A public reply from the desk, delivered as the worker would. */
async function reply(fixture: Fixture, ticketId: string, text: string) {
  calls.length = 0;
  transport.sent.length = 0;
  await staff(fixture).post(`/v1/agent/tickets/${ticketId}/claim`);
  const sent = await staff(fixture).post(`/v1/agent/tickets/${ticketId}/messages`, { body: text, visibility: "public" });
  assert.equal(sent.statusCode, 201, sent.body);
  const notification = (await ownerPool.query<{ id: string }>("SELECT id FROM notifications WHERE message_id = $1", [sent.json().id])).rows[0]!;
  let failure: unknown = null;
  await deliverNotification(appPool, transport, { scheme: "http", baseDomain: config.portalBaseDomain }, config.inboundEmailDomain, { workspaceId: fixture.workspaceId, notificationId: notification.id }, {
    secretsKey: config.secretsKey,
    fetch: standIn,
    apiBase: GRAPH,
    telegramBase: TG,
  }).catch((error) => (failure = error));
  const state = (await ownerPool.query<{ status: string }>("SELECT status FROM notifications WHERE id = $1", [notification.id])).rows[0]!.status;
  const sends = calls.filter((call) => call.url.endsWith("/messages") || call.url.endsWith("/sendMessage"));
  return { state, sends, emails: transport.sent.length, failure };
}

before(async () => {
  config = { ...loadConfig(), whatsappApiUrl: GRAPH, telegramApiUrl: TG, rateLimits: { global: 100_000, signIn: 100_000, createTicket: 100_000, portalSignIn: 100_000, upload: 100_000, signup: 100_000, ai: 100_000 } };
  ownerPool = createPool(requireEnv("DATABASE_OWNER_URL"));
  appPool = createPool(requireEnv("DATABASE_APP_URL"));
  app = await buildApp(appPool, config, { socialFetch: standIn });
  a = await provision("a");
  b = await provision("b");
});

after(async () => {
  await app?.close();
  await appPool?.end();
  await ownerPool?.end();
});

beforeEach(() => {
  answerMeta = () => ({ status: 200, body: { recipient_id: "x", message_id: `m_${unique()}` } });
});

describe("connecting", () => {
  test("the Facebook Page brings its Instagram account; secrets stay ours", async () => {
    const refused = await staff(a, "admin").put("/v1/admin/social/meta", { page_id: a.pageId, access_token: `bad-${PAGE_TOKEN}`, app_secret: a.appSecret });
    assert.equal(refused.statusCode, 422);
    assert.equal((await staff(a, "agent").put("/v1/admin/social/meta", { page_id: a.pageId, access_token: PAGE_TOKEN, app_secret: a.appSecret })).statusCode, 403);

    const connected = await staff(a, "admin").put("/v1/admin/social/meta", { page_id: a.pageId, access_token: PAGE_TOKEN, app_secret: a.appSecret });
    assert.equal(connected.statusCode, 200, connected.body);
    const overview = connected.json();
    assert.equal(overview.meta.page_name, "Ferries");
    assert.equal(overview.meta.instagram_id, a.instagramId);
    assert.equal(overview.meta.instagram_username, "ferries.ng");
    assert.equal(overview.meta_webhook_url, `${config.publicApiUrl}/v1/meta/${a.workspaceId}/webhook`);
    assert.ok(!JSON.stringify(overview).includes(PAGE_TOKEN) && !JSON.stringify(overview).includes(a.appSecret));
    assert.ok(calls.some((call) => call.url.endsWith(`${a.pageId}/subscribed_apps`)));

    const check = await app.inject({ url: `/v1/meta/${a.workspaceId}/webhook?hub.mode=subscribe&hub.verify_token=${overview.meta.verify_token}&hub.challenge=777` });
    assert.equal(check.body, "777");
    assert.equal((await staff(b, "admin").put("/v1/admin/social/meta", { page_id: b.pageId, access_token: PAGE_TOKEN, app_secret: b.appSecret })).statusCode, 200);
  });

  test("the Telegram bot is tried, and our address registered with a secret", async () => {
    assert.equal((await staff(a, "admin").put("/v1/admin/social/telegram", { bot_token: "nope" })).statusCode, 400);
    calls.length = 0;
    const connected = await staff(a, "admin").put("/v1/admin/social/telegram", { bot_token: a.botToken });
    assert.equal(connected.statusCode, 200, connected.body);
    assert.equal(connected.json().telegram.bot_username, "ferries_bot");
    const hook = calls.find((call) => call.url.endsWith("/setWebhook"))!;
    assert.equal(hook.body!.url, `${config.publicApiUrl}/v1/telegram/${a.workspaceId}/webhook`);
    assert.match(String(hook.body!.secret_token), /^[A-Za-z0-9_-]{20,}$/);
    secretOf[a.workspaceId] = String(hook.body!.secret_token);
    assert.ok(!JSON.stringify(connected.json()).includes(a.botToken));
  });
});

describe("Messenger and Instagram", () => {
  test("a Messenger message becomes a request; echoes, repeats and unsigned posts are not", async () => {
    const psid = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
    assert.equal((await meta(a, "page", psid, { text: "Hi" }, b.appSecret)).statusCode, 401);
    const first = await meta(a, "page", psid, { text: "Is the 9am ferry running today?" });
    assert.deepEqual(first.json(), { messages: 1 });
    assert.deepEqual((await meta(a, "page", psid, { text: "our reply", is_echo: true })).json(), { messages: 0 });
    const { ticket_id: ticketId, contact_id: contactId } = await latestIn(a, "messenger");
    const ticket = (await ownerPool.query<{ subject: string }>("SELECT subject FROM tickets WHERE id = $1", [ticketId])).rows[0]!;
    assert.equal(ticket.subject, "Is the 9am ferry running today?");
    assert.equal((await ownerPool.query<{ display_name: string }>("SELECT display_name FROM contacts WHERE id = $1", [contactId])).rows[0]!.display_name, "Ada Obi");

    // The same message posted twice is one message.
    const repeated = { mid: `m_${unique()}`, text: "Hello?" };
    assert.deepEqual((await meta(a, "page", psid, repeated)).json(), { messages: 1 });
    assert.deepEqual((await meta(a, "page", psid, repeated)).json(), { messages: 0 });
    const count = await ownerPool.query("SELECT 1 FROM messages WHERE ticket_id = $1 AND author_type = 'contact'", [ticketId]);
    assert.equal(count.rowCount, 2);

    // The reply goes back on Messenger, as a response; later, as a person's reply; after a week, nowhere.
    let sent = await reply(a, ticketId, "Yes, on time.");
    assert.equal(sent.state, "sent");
    assert.equal(sent.sends.length, 1);
    assert.ok(sent.sends[0]!.url.endsWith(`${a.pageId}/messages`));
    assert.deepEqual(sent.sends[0]!.body, { recipient: { id: psid }, messaging_type: "RESPONSE", message: { text: "Yes, on time." } });

    await ownerPool.query("UPDATE social_messages SET created_at = now() - interval '2 days' WHERE contact_id = $1 AND direction = 'in'", [contactId]);
    sent = await reply(a, ticketId, "Following up.");
    assert.equal(sent.sends[0]!.body!.messaging_type, "MESSAGE_TAG");
    assert.equal((sent.sends[0]!.body as Record<string, unknown>).tag, "HUMAN_AGENT");

    await ownerPool.query("UPDATE social_messages SET created_at = now() - interval '8 days' WHERE contact_id = $1 AND direction = 'in'", [contactId]);
    sent = await reply(a, ticketId, "Still there?");
    assert.equal(sent.state, "failed");
    assert.equal(sent.sends.length, 0);
    const why = await ownerPool.query<{ data: { reason: string } }>("SELECT data FROM ticket_events WHERE ticket_id = $1 AND type = 'notification.failed' ORDER BY id DESC LIMIT 1", [ticketId]);
    assert.match(why.rows[0]!.data.reason, /seven days/);
  });

  test("an Instagram photo arrives as a file, and the reply goes back to Instagram", async () => {
    const igsid = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
    const posted = await meta(a, "instagram", igsid, { attachments: [{ type: "image", payload: { url: "https://media.test/photo.png" } }] });
    assert.deepEqual(posted.json(), { messages: 1 });
    const { ticket_id: ticketId, contact_id: contactId } = await latestIn(a, "instagram");
    const files = await ownerPool.query("SELECT content_type FROM attachments WHERE ticket_id = $1", [ticketId]);
    assert.deepEqual(files.rows, [{ content_type: "image/png" }]);
    const identity = await ownerPool.query<{ handle: string }>("SELECT handle FROM channel_identities WHERE contact_id = $1", [contactId]);
    assert.equal(identity.rows[0]!.handle, "kemi.k");
    const sent = await reply(a, ticketId, "Thanks, we can see it.");
    assert.equal(sent.sends[0]!.body!.recipient && (sent.sends[0]!.body!.recipient as { id: string }).id, igsid);

    // The Instagram account of another workspace is not ours.
    assert.deepEqual((await meta(b, "instagram", igsid, { text: "hi" }, b.appSecret)).statusCode, 200);
    const theirs = await ownerPool.query("SELECT 1 FROM channel_identities WHERE workspace_id = $1 AND external_id = $2", [a.workspaceId, igsid]);
    assert.equal(theirs.rowCount, 1);
  });
});

describe("Telegram", () => {
  test("a message to the bot becomes a request, and the reply goes back to the chat", async () => {
    const user = 500_000_000 + Math.floor(Math.random() * 1e8);
    assert.equal((await telegram(a, user, { text: "Hi" }, "wrong-secret")).statusCode, 401);
    assert.deepEqual((await telegram(a, user, { text: "/start" })).json(), { messages: 0 });
    assert.deepEqual((await telegram(a, user, { text: "My ticket QR code won't scan" })).json(), { messages: 1 });
    const { ticket_id: ticketId, contact_id: contactId } = await latestIn(a, "telegram");
    assert.equal((await ownerPool.query<{ display_name: string }>("SELECT display_name FROM contacts WHERE id = $1", [contactId])).rows[0]!.display_name, "Musa Bello");

    await telegram(a, user, { caption: "Here it is", photo: [{ file_id: "small" }, { file_id: "large" }] });
    const files = await ownerPool.query("SELECT 1 FROM attachments WHERE ticket_id = $1", [ticketId]);
    assert.equal(files.rowCount, 1);

    const sent = await reply(a, ticketId, "Try brightness up on your phone.");
    assert.equal(sent.state, "sent");
    assert.equal(sent.sends[0]!.body!.chat_id, String(user));
    assert.equal(sent.sends[0]!.body!.text, "Try brightness up on your phone.");

    // Answering that reply in Telegram goes to this request, even after another is started.
    const ours = (await ownerPool.query<{ external_message_id: string }>("SELECT external_message_id FROM social_messages WHERE ticket_id = $1 AND direction = 'out'", [ticketId])).rows[0]!;
    await ownerPool.query("UPDATE tickets SET status = 'closed' WHERE id = $1", [ticketId]);
    await telegram(a, user, { text: "Different question" });
    await ownerPool.query("UPDATE tickets SET status = 'open' WHERE id = $1", [ticketId]);
    await telegram(a, user, { text: "That worked!", reply_to_message: { message_id: Number(ours.external_message_id.split(":")[1]) } });
    const last = await ownerPool.query<{ body: string }>("SELECT body FROM messages WHERE ticket_id = $1 ORDER BY created_at DESC LIMIT 1", [ticketId]);
    assert.equal(last.rows[0]!.body, "That worked!");
  });

  test("reply by: a Telegram customer given an email can be answered there; a merge keeps their Telegram", async () => {
    const user = 600_000_000 + Math.floor(Math.random() * 1e8);
    await telegram(a, user, { text: "Refund please" });
    const onTelegram = await latestIn(a, "telegram");
    let channels = (await staff(a).get(`/v1/agent/tickets/${onTelegram.ticket_id}/reply-by`)).json();
    assert.equal(channels.next, "telegram");
    assert.deepEqual(channels.options, ["telegram"]);

    // Someone who used the help center with an email is the same person.
    const email = `musa-${unique()}@example.com`;
    const token = await new SignJWT({ email, name: "Musa Bello" })
      .setProtectedHeader({ alg: "HS256", kid: a.sandboxSigning.keyId }).setSubject(`user-${unique()}`).setIssuedAt().setExpirationTime("5m").setJti(unique())
      .sign(new TextEncoder().encode(a.sandboxSigning.secret));
    const session = await app.inject({ method: "POST", url: "/v1/portal/session", headers: { host: a.host }, payload: { identity_token: token } });
    const cookie = `lxp_portal=${session.cookies.find((entry) => entry.name === "lxp_portal")!.value}`;
    const created = await app.inject({ method: "POST", url: "/v1/portal/requests", headers: { host: a.host, cookie }, payload: { subject: "Refund", body: "As I said on Telegram." } });
    const byEmail = (await ownerPool.query<{ id: string; contact_id: string }>("SELECT id, contact_id FROM tickets WHERE workspace_id = $1 AND reference = $2", [a.workspaceId, created.json().reference])).rows[0]!;

    const merged = await staff(a).post(`/v1/agent/customers/${byEmail.contact_id}/merge`, { other_id: onTelegram.contact_id });
    assert.equal(merged.statusCode, 200, merged.body);
    assert.deepEqual(merged.json().customer.accounts, [{ channel: "telegram", handle: "musab" }]);

    channels = (await staff(a).get(`/v1/agent/tickets/${onTelegram.ticket_id}/reply-by`)).json();
    assert.deepEqual(channels.options, ["email", "telegram"]);
    assert.equal(channels.can_choose, true);
    assert.equal((await staff(a).put(`/v1/agent/tickets/${onTelegram.ticket_id}/reply-by`, { reply_by: "email" })).json().next, "email");
    const sent = await reply(a, onTelegram.ticket_id, "Refund sent.");
    assert.equal(sent.emails, 1);
    assert.equal(sent.sends.length, 0);

    // The help-center request can go to Telegram instead.
    assert.equal((await staff(a).put(`/v1/agent/tickets/${byEmail.id}/reply-by`, { reply_by: "telegram" })).json().next, "telegram");
    assert.equal((await reply(a, byEmail.id, "Also on Telegram.")).sends.length, 1);
    assert.equal((await staff(a).put(`/v1/agent/tickets/${byEmail.id}/reply-by`, { reply_by: "messenger" })).statusCode, 422);

    // Their next Telegram message reaches the one customer.
    await telegram(a, user, { text: "Thanks!" });
    assert.equal((await latestIn(a, "telegram")).contact_id, byEmail.contact_id);
  });

  test("long replies are split to each channel's limit", () => {
    assert.deepEqual(splitFor("instagram", `${"a".repeat(900)}\n\n${"b".repeat(900)}`).map((part) => part.length), [900, 900]);
    assert.equal(splitFor("telegram", "x".repeat(5000)).length, 2);
  });

  test("disconnecting the bot tells Telegram to stop, and later updates are refused", async () => {
    calls.length = 0;
    assert.equal((await staff(a, "admin").delete("/v1/admin/social/telegram")).statusCode, 204);
    assert.ok(calls.some((call) => call.url.endsWith("/deleteWebhook")));
    assert.equal((await telegram(a, 700_000_000, { text: "Anyone?" })).statusCode, 401);
  });
});
