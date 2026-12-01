import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, beforeEach, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { createPool, loadRootEnv, requireEnv, signMetaRequest, type Pool } from "@logaxp/db";
import { loadConfig, type Config } from "../src/config.ts";
import { generateApiKey } from "../src/lib/secrets.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";
import { deliverNotification } from "../../worker/src/deliverNotification.ts";
import type { OutboundEmail } from "../../worker/src/email.ts";
import { splitReply } from "../../worker/src/whatsappReply.ts";

// WhatsApp with customers: connecting a number, messages coming in as
// requests, and the desk's replies going back on WhatsApp within the 24-hour
// window (or as the template after it). Meta is a stand-in.

loadRootEnv();

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(6).toString("hex");
const GRAPH = "https://graph.test/v21.0";
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(64)]);
const TOKEN = `EAAG${"x".repeat(40)}`;

interface Fixture extends Provisioned {
  slug: string;
  cookie: { admin: string; agent: string };
  phoneNumberId: string;
  appSecret: string;
}

let config: Config;
let ownerPool: Pool;
let appPool: Pool;
let app: FastifyInstance;
let a: Fixture;
let b: Fixture;

// ---- The stand-in for Meta ----
const posted: { phoneNumberId: string; body: Record<string, unknown> }[] = [];
let answerSend: (body: Record<string, unknown>) => { status: number; body: object } = () => ({ status: 200, body: { messages: [{ id: `wamid.out.${unique()}` }] } });
const metaFetch: typeof fetch = async (input, init) => {
  const url = String(input);
  const json = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  if (url.startsWith("https://media.test/")) return new Response(PNG, { status: 200 });
  const auth = new Headers(init?.headers).get("authorization");
  if (auth !== `Bearer ${TOKEN}`) return json(401, { error: { code: 190, message: "Invalid OAuth access token." } });
  const path = url.slice(GRAPH.length + 1);
  const send = /^(\d+)\/messages$/.exec(path);
  if (send && init?.method === "POST") {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    posted.push({ phoneNumberId: send[1]!, body });
    const answer = answerSend(body);
    return json(answer.status, answer.body);
  }
  if (/^\d+\?fields=/.test(path)) return json(200, { display_phone_number: "+234 800 000 0000", verified_name: "Ferries", id: path.split("?")[0] });
  if (path.startsWith("media-")) return json(200, { url: `https://media.test/${path}`, mime_type: "image/png", file_size: PNG.length });
  return json(404, { error: { code: 100, message: "Unknown path" } });
};

const transport = { sent: [] as OutboundEmail[], send: async (email: OutboundEmail) => void transport.sent.push(email) };
const portal = { scheme: "http", baseDomain: "help.localhost:4301" };

async function provision(label: string): Promise<Fixture> {
  const suffix = unique();
  const slug = `wa-${label}-${suffix}`;
  const email = { admin: `admin-${suffix}@wa.test`, agent: `agent-${suffix}@wa.test` };
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Ferries ${label.toUpperCase()}`,
    ticketPrefix: label === "a" ? "WAA" : "WAB",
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
  return { ...provisioned, slug, cookie, phoneNumberId: String(100000 + Math.floor(Math.random() * 1e9)), appSecret: `secret-${unique()}${unique()}` };
}

const staff = (fixture: Fixture, who: "admin" | "agent" = "agent") => ({
  get: (url: string) => app.inject({ url, headers: { cookie: fixture.cookie[who] } }),
  post: (url: string, payload: object = {}) => app.inject({ method: "POST", url, headers: { cookie: fixture.cookie[who] }, payload }),
  put: (url: string, payload: object) => app.inject({ method: "PUT", url, headers: { cookie: fixture.cookie[who] }, payload }),
  delete: (url: string) => app.inject({ method: "DELETE", url, headers: { cookie: fixture.cookie[who] } }),
});

async function connect(fixture: Fixture, extra: object = {}) {
  const answer = await staff(fixture, "admin").put("/v1/admin/whatsapp", { phone_number_id: fixture.phoneNumberId, access_token: TOKEN, app_secret: fixture.appSecret, ...extra });
  assert.equal(answer.statusCode, 200, answer.body);
  return answer.json();
}

/** What Meta posts for one customer message, signed with the given secret. */
function webhook(fixture: Fixture, messages: object[], options: { secret?: string; name?: string; statuses?: object[] } = {}) {
  const from = (messages[0] as { from?: string } | undefined)?.from ?? "2348000000000";
  const payload = JSON.stringify({
    object: "whatsapp_business_account",
    entry: [{
      id: "WABA",
      changes: [{
        field: "messages",
        value: {
          messaging_product: "whatsapp",
          metadata: { display_phone_number: "2348000000000", phone_number_id: fixture.phoneNumberId },
          ...(messages.length ? { contacts: [{ wa_id: from, profile: { name: options.name ?? "Chioma Okafor" } }], messages } : {}),
          ...(options.statuses ? { statuses: options.statuses } : {}),
        },
      }],
    }],
  });
  return app.inject({
    method: "POST",
    url: `/v1/whatsapp/${fixture.workspaceId}/webhook`,
    headers: { "content-type": "application/json", "x-hub-signature-256": signMetaRequest(options.secret ?? fixture.appSecret, payload) },
    payload,
  });
}

const textMessage = (from: string, body: string, extra: object = {}) => ({ from, id: `wamid.in.${unique()}`, timestamp: "1764590000", type: "text", text: { body }, ...extra });
const newNumber = () => `234${Math.floor(7000000000 + Math.random() * 999999999)}`;

const ticketsOf = async (fixture: Fixture, phone: string) =>
  (await ownerPool.query<{ id: string; subject: string; status: string; reference: string }>(
    `SELECT t.id, t.subject, t.status, t.reference FROM tickets t JOIN contacts c ON c.id = t.contact_id
      WHERE t.workspace_id = $1 AND c.phone = $2 ORDER BY t.created_at`,
    [fixture.workspaceId, phone],
  )).rows;
const messagesOf = async (ticketId: string) =>
  (await ownerPool.query<{ id: string; author_type: string; channel: string; body: string }>("SELECT id, author_type, channel, body FROM messages WHERE ticket_id = $1 ORDER BY created_at", [ticketId])).rows;

/** A public reply from the desk, delivered as the worker would. */
async function replyFromDesk(fixture: Fixture, ticketId: string, body: string) {
  await staff(fixture).post(`/v1/agent/tickets/${ticketId}/claim`);
  const reply = await staff(fixture).post(`/v1/agent/tickets/${ticketId}/messages`, { body, visibility: "public" });
  assert.equal(reply.statusCode, 201, reply.body);
  const notification = (await ownerPool.query<{ id: string }>("SELECT id FROM notifications WHERE message_id = $1", [reply.json().id])).rows[0]!;
  let failure: unknown = null;
  await deliverNotification(appPool, transport, portal, config.inboundEmailDomain, { workspaceId: fixture.workspaceId, notificationId: notification.id }, {
    secretsKey: config.secretsKey,
    fetch: metaFetch,
    apiBase: GRAPH,
  }).catch((error) => (failure = error));
  const state = (await ownerPool.query<{ status: string }>("SELECT status FROM notifications WHERE id = $1", [notification.id])).rows[0]!.status;
  return { messageId: reply.json().id as string, notificationId: notification.id, state, failure };
}

before(async () => {
  config = { ...loadConfig(), whatsappApiUrl: GRAPH, rateLimits: { global: 100_000, signIn: 100_000, createTicket: 100_000, portalSignIn: 100_000, upload: 100_000, signup: 100_000, ai: 100_000 } };
  ownerPool = createPool(requireEnv("DATABASE_OWNER_URL"));
  appPool = createPool(requireEnv("DATABASE_APP_URL"));
  app = await buildApp(appPool, config, { whatsappFetch: metaFetch });
  a = await provision("a");
  b = await provision("b");
});

after(async () => {
  await app?.close();
  await appPool?.end();
  await ownerPool?.end();
});

beforeEach(() => {
  posted.length = 0;
  transport.sent.length = 0;
  answerSend = () => ({ status: 200, body: { messages: [{ id: `wamid.out.${unique()}` }] } });
});

describe("connecting a number", () => {
  test("is tried against WhatsApp first, keeps its secrets to itself, and says what to paste into Meta", async () => {
    const refused = await staff(a, "admin").put("/v1/admin/whatsapp", { phone_number_id: a.phoneNumberId, access_token: `bad-${TOKEN}`, app_secret: a.appSecret });
    assert.equal(refused.statusCode, 422);
    assert.match(refused.json().error.message, /access token/);
    assert.equal((await staff(a, "admin").put("/v1/admin/whatsapp", { phone_number_id: a.phoneNumberId })).statusCode, 422);
    assert.equal((await staff(a, "agent").put("/v1/admin/whatsapp", { phone_number_id: a.phoneNumberId, access_token: TOKEN, app_secret: a.appSecret })).statusCode, 403);

    const connected = await connect(a);
    assert.equal(connected.connection.display_phone, "+234 800 000 0000");
    assert.equal(connected.connection.verified_name, "Ferries");
    assert.equal(connected.webhook_url, `${config.publicApiUrl}/v1/whatsapp/${a.workspaceId}/webhook`);
    assert.match(connected.connection.verify_token, /^[A-Za-z0-9_-]{20,}$/);
    const text = JSON.stringify(connected);
    assert.ok(!text.includes(TOKEN) && !text.includes(a.appSecret));

    // Changing only the template keeps the token, the secret and the verify token.
    const changed = await staff(a, "admin").put("/v1/admin/whatsapp", { template_name: "desk_reply", template_language: "en_US" });
    assert.equal(changed.statusCode, 200, changed.body);
    assert.equal(changed.json().connection.template_name, "desk_reply");
    assert.equal(changed.json().connection.verify_token, connected.connection.verify_token);
    await staff(a, "admin").put("/v1/admin/whatsapp", { template_name: null });

    await connect(b);
  });

  test("Meta's address check needs the workspace's verify token", async () => {
    const { connection } = (await staff(a, "admin").get("/v1/admin/whatsapp")).json();
    const ok = await app.inject({ url: `/v1/whatsapp/${a.workspaceId}/webhook?hub.mode=subscribe&hub.verify_token=${connection.verify_token}&hub.challenge=12345` });
    assert.equal(ok.statusCode, 200);
    assert.equal(ok.body, "12345");
    const wrong = await app.inject({ url: `/v1/whatsapp/${b.workspaceId}/webhook?hub.mode=subscribe&hub.verify_token=${connection.verify_token}&hub.challenge=12345` });
    assert.equal(wrong.statusCode, 401);
  });

  test("a message not signed with this workspace's app secret is refused", async () => {
    const phone = newNumber();
    assert.equal((await webhook(a, [textMessage(phone, "Hello")], { secret: b.appSecret })).statusCode, 401);
    assert.equal((await webhook(a, [textMessage(phone, "Hello")], { secret: "nope-nope-nope-nope" })).statusCode, 401);
    assert.equal((await ticketsOf(a, phone)).length, 0);
  });
});

describe("messages from customers", () => {
  test("a new number becomes a customer and a request; more messages join it; a repeat is taken once", async () => {
    const phone = newNumber();
    const first = textMessage(phone, "My booking code ABC123 is not showing\nCan you help?");
    const taken = await webhook(a, [first]);
    assert.equal(taken.statusCode, 200, taken.body);
    assert.deepEqual(taken.json(), { messages: 1, statuses: 0 });
    assert.deepEqual((await webhook(a, [first])).json(), { messages: 0, statuses: 0 });

    const [ticket] = await ticketsOf(a, phone);
    assert.equal(ticket!.subject, "My booking code ABC123 is not showing");
    const contact = (await ownerPool.query<{ display_name: string; email: string | null }>("SELECT display_name, email FROM contacts WHERE workspace_id = $1 AND phone = $2", [a.workspaceId, phone])).rows[0]!;
    assert.deepEqual(contact, { display_name: "Chioma Okafor", email: null });

    await webhook(a, [textMessage(phone, "It was booked yesterday")]);
    const tickets = await ticketsOf(a, phone);
    assert.equal(tickets.length, 1);
    const messages = await messagesOf(ticket!.id);
    assert.deepEqual(messages.map((message) => [message.author_type, message.channel]), [["contact", "whatsapp"], ["contact", "whatsapp"]]);
    assert.equal(messages[1]!.body, "It was booked yesterday");

    // The desk sees it as a WhatsApp request, with the window open.
    const panel = (await staff(a).get(`/v1/agent/tickets/${ticket!.id}/whatsapp`)).json();
    assert.equal(panel.whatsapp, true);
    assert.equal(panel.phone, `+${phone}`);
    assert.equal(panel.window_open, true);

    // The other workspace sees none of it, and the same number there is a different customer.
    assert.equal((await ticketsOf(b, phone)).length, 0);
    assert.equal((await staff(b).get(`/v1/agent/tickets/${ticket!.id}/whatsapp`)).statusCode, 404);
  });

  test("a photo comes in as a file; a voice message is said, not lost", async () => {
    const phone = newNumber();
    await webhook(a, [{ from: phone, id: `wamid.in.${unique()}`, type: "image", image: { id: "media-1", mime_type: "image/png", caption: "This is the error" } }]);
    const [ticket] = await ticketsOf(a, phone);
    assert.equal(ticket!.subject, "This is the error");
    const files = await ownerPool.query("SELECT content_type FROM attachments WHERE ticket_id = $1", [ticket!.id]);
    assert.deepEqual(files.rows, [{ content_type: "image/png" }]);

    await webhook(a, [{ from: phone, id: `wamid.in.${unique()}`, type: "audio", audio: { id: "media-2", mime_type: "audio/ogg" } }]);
    const messages = await messagesOf(ticket!.id);
    assert.match(messages.at(-1)!.body, /voice message/);
  });

  test("a closed request is not reopened: the next message starts a new one", async () => {
    const phone = newNumber();
    await webhook(a, [textMessage(phone, "First problem")]);
    const [first] = await ticketsOf(a, phone);
    await ownerPool.query("UPDATE tickets SET status = 'closed' WHERE id = $1", [first!.id]);
    await webhook(a, [textMessage(phone, "Another thing entirely")]);
    const tickets = await ticketsOf(a, phone);
    assert.equal(tickets.length, 2);
    assert.equal(tickets[1]!.subject, "Another thing entirely");
  });
});

describe("replies from the desk", () => {
  test("go back on WhatsApp within the window, and delivery reports are kept in order", async () => {
    const phone = newNumber();
    await webhook(a, [textMessage(phone, "Where is my refund?")]);
    const [ticket] = await ticketsOf(a, phone);
    const sent = await replyFromDesk(a, ticket!.id, "It went out this morning.\nIt takes 3 days.");
    assert.equal(sent.state, "sent");
    assert.equal(transport.sent.length, 0);
    assert.equal(posted.length, 1);
    assert.equal(posted[0]!.phoneNumberId, a.phoneNumberId);
    assert.equal(posted[0]!.body.to, phone);
    assert.deepEqual(posted[0]!.body.text, { body: "It went out this morning.\nIt takes 3 days.", preview_url: true });

    const out = (await ownerPool.query<{ wa_message_id: string }>("SELECT wa_message_id FROM whatsapp_messages WHERE ticket_id = $1 AND direction = 'out'", [ticket!.id])).rows[0]!;
    const report = (status: string) => webhook(a, [], { statuses: [{ id: out.wa_message_id, status, recipient_id: phone }] });
    assert.equal((await report("read")).json().statuses, 1);
    assert.equal((await report("delivered")).json().statuses, 0);
    const panel = (await staff(a).get(`/v1/agent/tickets/${ticket!.id}/whatsapp`)).json();
    assert.equal(panel.replies[0].status, "read");
    assert.equal(panel.replies[0].message_id, sent.messageId);

    // A swipe-reply to that message goes to that request, even with a newer one open.
    await webhook(a, [textMessage(phone, "Something else")]);
    await ownerPool.query("UPDATE tickets SET status = 'closed' WHERE id = $1", [ticket!.id]);
    await webhook(a, [textMessage(phone, "New topic")]);
    const [, second] = await ticketsOf(a, phone);
    await ownerPool.query("UPDATE tickets SET status = 'open' WHERE id = $1", [ticket!.id]);
    await webhook(a, [textMessage(phone, "Thanks, got it", { context: { from: "2348000000000", id: out.wa_message_id } })]);
    assert.equal((await messagesOf(ticket!.id)).at(-1)!.body, "Thanks, got it");
    assert.notEqual((await messagesOf(second!.id)).at(-1)!.body, "Thanks, got it");
  });

  test("after 24 hours: the template if there is one, otherwise not delivered and the desk is told", async () => {
    const phone = newNumber();
    await webhook(a, [textMessage(phone, "Hello?")]);
    const [ticket] = await ticketsOf(a, phone);
    await ownerPool.query("UPDATE whatsapp_messages SET created_at = now() - interval '25 hours' WHERE contact_id = (SELECT id FROM contacts WHERE workspace_id = $1 AND phone = $2)", [a.workspaceId, phone]);

    const unsent = await replyFromDesk(a, ticket!.id, "Sorry for the wait.");
    assert.equal(unsent.state, "failed");
    assert.equal(posted.length, 0);
    const event = await ownerPool.query<{ data: { reason: string } }>("SELECT data FROM ticket_events WHERE ticket_id = $1 AND type = 'notification.failed'", [ticket!.id]);
    assert.match(event.rows[0]!.data.reason, /24 hours/);
    assert.equal((await staff(a).get(`/v1/agent/tickets/${ticket!.id}/whatsapp`)).json().window_open, false);

    await staff(a, "admin").put("/v1/admin/whatsapp", { template_name: "desk_reply", template_language: "en" });
    const templated = await replyFromDesk(a, ticket!.id, "We have fixed it.\n\nTry again now.");
    assert.equal(templated.state, "sent");
    assert.deepEqual(posted[0]!.body.template, {
      name: "desk_reply",
      language: { code: "en" },
      components: [{ type: "body", parameters: [{ type: "text", text: "We have fixed it. · Try again now." }] }],
    });
    await staff(a, "admin").put("/v1/admin/whatsapp", { template_name: null });
  });

  test("WhatsApp's own clock wins: a refused plain message goes again as the template", async () => {
    await staff(a, "admin").put("/v1/admin/whatsapp", { template_name: "desk_reply" });
    const phone = newNumber();
    await webhook(a, [textMessage(phone, "Hi")]);
    const [ticket] = await ticketsOf(a, phone);
    answerSend = (body) => body.type === "text"
      ? { status: 400, body: { error: { code: 131047, message: "Re-engagement message" } } }
      : { status: 200, body: { messages: [{ id: `wamid.out.${unique()}` }] } };
    const sent = await replyFromDesk(a, ticket!.id, "Here you go.");
    assert.equal(sent.state, "sent");
    assert.deepEqual(posted.map((call) => call.body.type), ["text", "template"]);
    await staff(a, "admin").put("/v1/admin/whatsapp", { template_name: null });
  });

  test("WhatsApp being down is tried again later; a refusal is final and said", async () => {
    const phone = newNumber();
    await webhook(a, [textMessage(phone, "Hi")]);
    const [ticket] = await ticketsOf(a, phone);
    answerSend = () => ({ status: 503, body: { error: { code: 2, message: "Service temporarily unavailable" } } });
    const later = await replyFromDesk(a, ticket!.id, "One moment.");
    assert.equal(later.state, "pending");
    assert.ok(later.failure);

    answerSend = () => ({ status: 400, body: { error: { code: 131026, message: "Message undeliverable" } } });
    const refused = await replyFromDesk(a, ticket!.id, "Are you there?");
    assert.equal(refused.state, "failed");
    const overview = (await staff(a, "admin").get("/v1/admin/whatsapp")).json();
    assert.match(overview.connection.last_error, /cannot receive WhatsApp/);
  });

  test("a long reply is split where it reads naturally", () => {
    const parts = splitReply(`${"a".repeat(3000)}\n\n${"b".repeat(3000)}`);
    assert.deepEqual(parts.map((part) => part.length), [3000, 3000]);
    assert.equal(splitReply("short").length, 1);
  });

  test("disconnecting stops WhatsApp; the customers and their requests stay", async () => {
    const phone = newNumber();
    await webhook(b, [textMessage(phone, "Hi from B")]);
    assert.equal((await ticketsOf(b, phone)).length, 1);
    assert.equal((await staff(b, "admin").delete("/v1/admin/whatsapp")).statusCode, 204);
    assert.equal((await webhook(b, [textMessage(phone, "Anyone?")])).statusCode, 401);
    assert.equal((await ticketsOf(b, phone)).length, 1);
    const audit = await ownerPool.query<{ action: string }>("SELECT action FROM audit_log WHERE workspace_id = $1 AND action LIKE 'whatsapp.%' ORDER BY created_at", [b.workspaceId]);
    assert.deepEqual(audit.rows.map((row) => row.action), ["whatsapp.connected", "whatsapp.disconnected"]);
  });
});
