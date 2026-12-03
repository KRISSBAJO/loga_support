import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { SignJWT } from "jose";
import { createPool, loadRootEnv, requireEnv, signMetaRequest, type Pool } from "@logaxp/db";
import { loadConfig, type Config } from "../src/config.ts";
import { generateApiKey } from "../src/lib/secrets.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";
import { deliverNotification } from "../../worker/src/deliverNotification.ts";
import type { OutboundEmail } from "../../worker/src/email.ts";

// Reply by: a customer with an email address and a WhatsApp number is
// answered on the channel the request came from, or on the one chosen.

loadRootEnv();

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(6).toString("hex");
const GRAPH = "https://graph.test/v21.0";
const TOKEN = `EAAG${"x".repeat(40)}`;

interface Fixture extends Provisioned {
  slug: string;
  host: string;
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

const posted: Record<string, unknown>[] = [];
const metaFetch: typeof fetch = async (input, init) => {
  const url = String(input);
  if (init?.method === "POST") posted.push(JSON.parse(String(init.body)) as Record<string, unknown>);
  const body = url.includes("?fields=") ? { display_phone_number: "+234 800 000 0000", verified_name: "Ferries" } : { messages: [{ id: `wamid.out.${unique()}` }] };
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
};

async function provision(label: string): Promise<Fixture> {
  const suffix = unique();
  const slug = `reply-${label}-${suffix}`;
  const email = { admin: `admin-${suffix}@reply.test`, agent: `agent-${suffix}@reply.test` };
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Ferries ${label.toUpperCase()}`,
    ticketPrefix: label === "a" ? "RBA" : "RBB",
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
  const fixture = { ...provisioned, slug, host: `${slug}.${config.portalBaseDomain}`, cookie, phoneNumberId: String(100000 + Math.floor(Math.random() * 1e9)), appSecret: `secret-${unique()}${unique()}` };
  const connected = await app.inject({ method: "PUT", url: "/v1/admin/whatsapp", headers: { cookie: cookie.admin }, payload: { phone_number_id: fixture.phoneNumberId, access_token: TOKEN, app_secret: fixture.appSecret } });
  assert.equal(connected.statusCode, 200, connected.body);
  return fixture;
}

const staff = (fixture: Fixture, who: "admin" | "agent" = "agent") => ({
  get: (url: string) => app.inject({ url, headers: { cookie: fixture.cookie[who] } }),
  post: (url: string, payload: object = {}) => app.inject({ method: "POST", url, headers: { cookie: fixture.cookie[who] }, payload }),
  patch: (url: string, payload: object) => app.inject({ method: "PATCH", url, headers: { cookie: fixture.cookie[who] }, payload }),
  put: (url: string, payload: object) => app.inject({ method: "PUT", url, headers: { cookie: fixture.cookie[who] }, payload }),
});

/** A customer who signs in to the help center with an email address and files a request. */
async function emailCustomer(fixture: Fixture, name: string) {
  const email = `cust-${unique()}@example.com`;
  const token = await new SignJWT({ email, name })
    .setProtectedHeader({ alg: "HS256", kid: fixture.sandboxSigning.keyId })
    .setSubject(`user-${unique()}`)
    .setIssuedAt()
    .setExpirationTime("5m")
    .setJti(unique())
    .sign(new TextEncoder().encode(fixture.sandboxSigning.secret));
  const session = await app.inject({ method: "POST", url: "/v1/portal/session", headers: { host: fixture.host }, payload: { identity_token: token } });
  assert.equal(session.statusCode, 204, session.body);
  const cookie = `lxp_portal=${session.cookies.find((entry) => entry.name === "lxp_portal")!.value}`;
  const created = await app.inject({ method: "POST", url: "/v1/portal/requests", headers: { host: fixture.host, cookie }, payload: { subject: "Refund for my seat", body: "Please refund booking ABC." } });
  assert.equal(created.statusCode, 201, created.body);
  const ticket = (await ownerPool.query<{ id: string; contact_id: string }>("SELECT id, contact_id FROM tickets WHERE workspace_id = $1 AND reference = $2", [fixture.workspaceId, created.json().reference])).rows[0]!;
  return { email, cookie, ticketId: ticket.id, contactId: ticket.contact_id };
}

/** A WhatsApp message from a number. */
async function whatsapp(fixture: Fixture, phone: string, text: string, name = "Chioma O.") {
  const payload = JSON.stringify({
    object: "whatsapp_business_account",
    entry: [{ id: "WABA", changes: [{ field: "messages", value: {
      messaging_product: "whatsapp",
      metadata: { phone_number_id: fixture.phoneNumberId },
      contacts: [{ wa_id: phone, profile: { name } }],
      messages: [{ from: phone, id: `wamid.in.${unique()}`, type: "text", text: { body: text } }],
    } }] }],
  });
  const answer = await app.inject({ method: "POST", url: `/v1/whatsapp/${fixture.workspaceId}/webhook`, headers: { "content-type": "application/json", "x-hub-signature-256": signMetaRequest(fixture.appSecret, payload) }, payload });
  assert.equal(answer.statusCode, 200, answer.body);
  return (await ownerPool.query<{ ticket_id: string; contact_id: string }>(
    "SELECT ticket_id, contact_id FROM whatsapp_messages WHERE workspace_id = $1 AND direction = 'in' ORDER BY id DESC LIMIT 1",
    [fixture.workspaceId],
  )).rows[0]!;
}

const newNumber = () => `234${Math.floor(7000000000 + Math.random() * 999999999)}`;

const transport = { sent: [] as OutboundEmail[], send: async (email: OutboundEmail) => void transport.sent.push(email) };

/** A public reply from the desk, delivered as the worker would. Says where it went. */
async function reply(fixture: Fixture, ticketId: string, text: string) {
  posted.length = 0;
  transport.sent.length = 0;
  await staff(fixture).post(`/v1/agent/tickets/${ticketId}/claim`);
  const sent = await staff(fixture).post(`/v1/agent/tickets/${ticketId}/messages`, { body: text, visibility: "public" });
  assert.equal(sent.statusCode, 201, sent.body);
  const notification = (await ownerPool.query<{ id: string }>("SELECT id FROM notifications WHERE message_id = $1", [sent.json().id])).rows[0]!;
  await deliverNotification(appPool, transport, { scheme: "http", baseDomain: config.portalBaseDomain }, config.inboundEmailDomain, { workspaceId: fixture.workspaceId, notificationId: notification.id }, {
    secretsKey: config.secretsKey,
    fetch: metaFetch,
    apiBase: GRAPH,
  });
  return posted.length ? "whatsapp" : transport.sent.length ? "email" : "nowhere";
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

describe("reply by email or WhatsApp", () => {
  test("a request is answered where it came from, or where someone chose", async () => {
    const customer = await emailCustomer(a, "Chioma Okafor");
    let channels = (await staff(a).get(`/v1/agent/tickets/${customer.ticketId}/reply-by`)).json();
    assert.equal(channels.next, "email");
    assert.equal(channels.can_choose, false);
    assert.equal((await staff(a).put(`/v1/agent/tickets/${customer.ticketId}/reply-by`, { reply_by: "whatsapp" })).statusCode, 422);

    // Linked to their WhatsApp number, they can be answered there, once they have written on it.
    const phone = newNumber();
    assert.equal((await staff(a).patch(`/v1/agent/customers/${customer.contactId}`, { phone: `+${phone}` })).statusCode, 200);
    const chosen = await staff(a).put(`/v1/agent/tickets/${customer.ticketId}/reply-by`, { reply_by: "whatsapp" });
    assert.equal(chosen.statusCode, 200, chosen.body);
    channels = chosen.json();
    assert.equal(channels.can_choose, true);
    assert.equal(channels.reply_by, "whatsapp");
    assert.equal(channels.next, "email");
    assert.match(channels.note, /24 hours/);
    assert.equal(await reply(a, customer.ticketId, "We are on it."), "email");

    const asked = await whatsapp(a, phone, "Hi, any update?");
    assert.equal(asked.contact_id, customer.contactId);
    assert.equal((await staff(a).get(`/v1/agent/tickets/${customer.ticketId}/reply-by`)).json().next, "whatsapp");
    assert.equal(await reply(a, customer.ticketId, "Refund sent this morning."), "whatsapp");
    assert.equal((posted[0]!.text as { body: string }).body, "Refund sent this morning.");

    // Back to automatic: the request came from the help center, so email.
    const automatic = await staff(a).put(`/v1/agent/tickets/${customer.ticketId}/reply-by`, { reply_by: null });
    assert.equal(automatic.json().automatic, true);
    assert.equal(await reply(a, customer.ticketId, "Anything else?"), "email");
    const events = await ownerPool.query<{ data: { reply_by: string | null } }>("SELECT data FROM ticket_events WHERE ticket_id = $1 AND type = 'ticket.reply_channel_changed' ORDER BY id", [customer.ticketId]);
    assert.deepEqual(events.rows.map((row) => row.data.reply_by), ["whatsapp", null]);

    // The WhatsApp request can be answered by email instead.
    assert.equal(await reply(a, asked.ticket_id, "Got it."), "whatsapp");
    assert.equal((await staff(a).put(`/v1/agent/tickets/${asked.ticket_id}/reply-by`, { reply_by: "email" })).json().next, "email");
    assert.equal(await reply(a, asked.ticket_id, "Sending the receipt by email."), "email");
  });

  test("another workspace's request can be neither read nor changed", async () => {
    const theirs = await emailCustomer(b, "Bola");
    assert.equal((await staff(a).get(`/v1/agent/tickets/${theirs.ticketId}/reply-by`)).statusCode, 404);
    assert.equal((await staff(a).put(`/v1/agent/tickets/${theirs.ticketId}/reply-by`, { reply_by: "email" })).statusCode, 404);
  });
});
