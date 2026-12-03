import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, beforeEach, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { SignJWT } from "jose";
import { createPool, loadRootEnv, requireEnv, signTwilioRequest, type Pool } from "@logaxp/db";
import { loadConfig, type Config } from "../src/config.ts";
import { generateApiKey } from "../src/lib/secrets.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";
import { deliverNotification } from "../../worker/src/deliverNotification.ts";
import type { OutboundEmail } from "../../worker/src/email.ts";

// SMS with customers: connecting a Twilio number, texts becoming requests,
// and replies going back by text. Twilio is a stand-in.

loadRootEnv();

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(6).toString("hex");
const TWILIO = "https://twilio.test";
const SID = `AC${"0123456789abcdef".repeat(2)}`;
const AUTH = "f".repeat(32);
const NUMBER = "2349012345678";

interface Fixture extends Provisioned {
  slug: string;
  host: string;
  cookie: { admin: string; agent: string };
}

let config: Config;
let ownerPool: Pool;
let appPool: Pool;
let app: FastifyInstance;
let a: Fixture;
let b: Fixture;

const calls: { url: string; method: string; form: Record<string, string> }[] = [];
const standIn: typeof fetch = async (input, init) => {
  const url = String(input);
  const form = init?.body ? Object.fromEntries(new URLSearchParams(String(init.body))) : {};
  calls.push({ url, method: init?.method ?? "GET", form });
  const json = (status: number, value: object) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
  if (new Headers(init?.headers).get("authorization") !== `Basic ${Buffer.from(`${SID}:${AUTH}`).toString("base64")}`) return json(401, { code: 20003, message: "Authenticate" });
  if (url.includes("/IncomingPhoneNumbers.json?PhoneNumber=")) {
    const asked = decodeURIComponent(url.split("PhoneNumber=")[1]!);
    return json(200, { incoming_phone_numbers: asked === `+${NUMBER}` ? [{ sid: "PN0001", phone_number: asked, capabilities: { sms: true, voice: true } }] : [] });
  }
  if (url.endsWith("/IncomingPhoneNumbers/PN0001.json")) return json(200, { sid: "PN0001" });
  if (url.endsWith("/Messages.json")) return json(201, { sid: `SM${unique()}${unique()}`, status: "queued" });
  return json(404, { code: 20404, message: "Not found" });
};

const transport = { sent: [] as OutboundEmail[], send: async (email: OutboundEmail) => void transport.sent.push(email) };

async function provision(label: string): Promise<Fixture> {
  const suffix = unique();
  const slug = `sms-${label}-${suffix}`;
  const email = { admin: `admin-${suffix}@sms.test`, agent: `agent-${suffix}@sms.test` };
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Ferries ${label.toUpperCase()}`,
    ticketPrefix: label === "a" ? "SMA" : "SMB",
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
  return { ...provisioned, slug, host: `${slug}.${config.portalBaseDomain}`, cookie };
}

const staff = (fixture: Fixture, who: "admin" | "agent" = "agent") => ({
  get: (url: string) => app.inject({ url, headers: { cookie: fixture.cookie[who] } }),
  post: (url: string, payload: object = {}) => app.inject({ method: "POST", url, headers: { cookie: fixture.cookie[who] }, payload }),
  put: (url: string, payload: object) => app.inject({ method: "PUT", url, headers: { cookie: fixture.cookie[who] }, payload }),
  patch: (url: string, payload: object) => app.inject({ method: "PATCH", url, headers: { cookie: fixture.cookie[who] }, payload }),
  delete: (url: string) => app.inject({ method: "DELETE", url, headers: { cookie: fixture.cookie[who] } }),
});

/** What Twilio posts, signed with the auth token over the address and the fields. */
function twilio(fixture: Fixture, path: "inbound" | "status", params: Record<string, string>, token = AUTH) {
  const url = `${config.publicApiUrl}/v1/sms/${fixture.workspaceId}/${path}`;
  return app.inject({
    method: "POST",
    url: `/v1/sms/${fixture.workspaceId}/${path}`,
    headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": signTwilioRequest(token, url, params) },
    payload: new URLSearchParams(params).toString(),
  });
}
const text = (fixture: Fixture, from: string, body: string, sid = `SM${unique()}${unique()}`) =>
  twilio(fixture, "inbound", { AccountSid: SID, MessageSid: sid, From: `+${from}`, To: `+${NUMBER}`, Body: body, NumMedia: "0" });

const newNumber = () => `234${Math.floor(7000000000 + Math.random() * 999999999)}`;
const ticketsOf = async (fixture: Fixture, phone: string) =>
  (await ownerPool.query<{ id: string; contact_id: string }>(
    "SELECT t.id, t.contact_id FROM tickets t JOIN contacts c ON c.id = t.contact_id WHERE t.workspace_id = $1 AND c.phone = $2 ORDER BY t.created_at",
    [fixture.workspaceId, phone],
  )).rows;

async function reply(fixture: Fixture, ticketId: string, body: string) {
  calls.length = 0;
  transport.sent.length = 0;
  await staff(fixture).post(`/v1/agent/tickets/${ticketId}/claim`);
  const sent = await staff(fixture).post(`/v1/agent/tickets/${ticketId}/messages`, { body, visibility: "public" });
  assert.equal(sent.statusCode, 201, sent.body);
  const notification = (await ownerPool.query<{ id: string }>("SELECT id FROM notifications WHERE message_id = $1", [sent.json().id])).rows[0]!;
  await deliverNotification(appPool, transport, { scheme: "http", baseDomain: config.portalBaseDomain }, config.inboundEmailDomain, { workspaceId: fixture.workspaceId, notificationId: notification.id }, {
    secretsKey: config.secretsKey,
    fetch: standIn,
    twilioBase: TWILIO,
    publicApiUrl: config.publicApiUrl,
  });
  const state = (await ownerPool.query<{ status: string }>("SELECT status FROM notifications WHERE id = $1", [notification.id])).rows[0]!.status;
  return { state, texts: calls.filter((call) => call.url.endsWith("/Messages.json")), emails: transport.sent.length, notificationId: notification.id };
}

before(async () => {
  config = { ...loadConfig(), twilioApiUrl: TWILIO, rateLimits: { global: 100_000, signIn: 100_000, createTicket: 100_000, portalSignIn: 100_000, upload: 100_000, signup: 100_000, ai: 100_000 } };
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

describe("SMS with customers", () => {
  test("connecting checks the number with Twilio and points its texts here", async () => {
    assert.equal((await staff(a, "admin").put("/v1/admin/social/sms", { account_sid: SID, auth_token: "0".repeat(32), phone_number: `+${NUMBER}` })).statusCode, 422);
    const missing = await staff(a, "admin").put("/v1/admin/social/sms", { account_sid: SID, auth_token: AUTH, phone_number: "+2348000000001" });
    assert.equal(missing.statusCode, 422);
    assert.match(missing.json().error.message, /not in this Twilio account/);
    assert.equal((await staff(a, "agent").put("/v1/admin/social/sms", { account_sid: SID, auth_token: AUTH, phone_number: `+${NUMBER}` })).statusCode, 403);

    calls.length = 0;
    const connected = await staff(a, "admin").put("/v1/admin/social/sms", { account_sid: SID, auth_token: AUTH, phone_number: "+234 901 234 5678" });
    assert.equal(connected.statusCode, 200, connected.body);
    const sms = connected.json().sms;
    assert.equal(sms.phone_number, `+${NUMBER}`);
    assert.ok(!JSON.stringify(connected.json()).includes(AUTH) && !JSON.stringify(connected.json()).includes(SID));
    const pointed = calls.find((call) => call.url.endsWith("/IncomingPhoneNumbers/PN0001.json"))!;
    assert.equal(pointed.form.SmsUrl, `${config.publicApiUrl}/v1/sms/${a.workspaceId}/inbound`);
    assert.equal((await staff(b, "admin").put("/v1/admin/social/sms", { account_sid: SID, auth_token: AUTH, phone_number: `+${NUMBER}` })).statusCode, 200);
  });

  test("a text becomes a request from that number; a repeat and an unsigned post are not", async () => {
    const phone = newNumber();
    assert.equal((await twilio(a, "inbound", { AccountSid: SID, MessageSid: "SMx", From: `+${phone}`, To: `+${NUMBER}`, Body: "Hi" }, "e".repeat(32))).statusCode, 401);
    const sid = `SM${unique()}`;
    const first = await text(a, phone, "Can I bring a bicycle on the ferry?", sid);
    assert.equal(first.statusCode, 200);
    assert.equal(first.body, "<Response/>");
    await text(a, phone, "Can I bring a bicycle on the ferry?", sid);
    const [ticket] = await ticketsOf(a, phone);
    const subject = (await ownerPool.query<{ subject: string }>("SELECT subject FROM tickets WHERE id = $1", [ticket!.id])).rows[0]!.subject;
    assert.equal(subject, "Can I bring a bicycle on the ferry?");
    const messages = await ownerPool.query<{ channel: string }>("SELECT channel FROM messages WHERE ticket_id = $1", [ticket!.id]);
    assert.deepEqual(messages.rows, [{ channel: "sms" }]);
    // The other workspace, on the same Twilio account, keeps its own customers.
    assert.equal((await ticketsOf(b, phone)).length, 0);
  });

  test("the reply goes back by text, and Twilio's report of a failure reaches the request", async () => {
    const phone = newNumber();
    await text(a, phone, "Is the 6pm boat full?");
    const [ticket] = await ticketsOf(a, phone);
    const sent = await reply(a, ticket!.id, "Two seats left.");
    assert.equal(sent.state, "sent");
    assert.equal(sent.texts.length, 1);
    assert.deepEqual(
      { To: sent.texts[0]!.form.To, From: sent.texts[0]!.form.From, Body: sent.texts[0]!.form.Body, StatusCallback: sent.texts[0]!.form.StatusCallback },
      { To: `+${phone}`, From: `+${NUMBER}`, Body: "Two seats left.", StatusCallback: `${config.publicApiUrl}/v1/sms/${a.workspaceId}/status` },
    );
    const out = (await ownerPool.query<{ external_message_id: string }>("SELECT external_message_id FROM social_messages WHERE ticket_id = $1 AND direction = 'out'", [ticket!.id])).rows[0]!;
    assert.equal((await twilio(a, "status", { AccountSid: SID, MessageSid: out.external_message_id, MessageStatus: "undelivered", ErrorCode: "30003" })).statusCode, 204);
    const state = (await ownerPool.query<{ status: string }>("SELECT status FROM notifications WHERE id = $1", [sent.notificationId])).rows[0]!.status;
    assert.equal(state, "failed");
  });

  test("one number is one customer, on WhatsApp and by text, and Reply by offers SMS", async () => {
    // A help-center customer given their number can be texted.
    const email = `cust-${unique()}@example.com`;
    const token = await new SignJWT({ email, name: "Bisi" })
      .setProtectedHeader({ alg: "HS256", kid: a.sandboxSigning.keyId }).setSubject(`user-${unique()}`).setIssuedAt().setExpirationTime("5m").setJti(unique())
      .sign(new TextEncoder().encode(a.sandboxSigning.secret));
    const session = await app.inject({ method: "POST", url: "/v1/portal/session", headers: { host: a.host }, payload: { identity_token: token } });
    const cookie = `lxp_portal=${session.cookies.find((entry) => entry.name === "lxp_portal")!.value}`;
    const created = await app.inject({ method: "POST", url: "/v1/portal/requests", headers: { host: a.host, cookie }, payload: { subject: "Lost bag", body: "Left it on the boat." } });
    const ticket = (await ownerPool.query<{ id: string; contact_id: string }>("SELECT id, contact_id FROM tickets WHERE workspace_id = $1 AND reference = $2", [a.workspaceId, created.json().reference])).rows[0]!;
    const phone = newNumber();
    assert.equal((await staff(a).patch(`/v1/agent/customers/${ticket.contact_id}`, { phone: `+${phone}` })).statusCode, 200);

    const channels = (await staff(a).get(`/v1/agent/tickets/${ticket.id}/reply-by`)).json();
    assert.ok(channels.options.includes("sms"));
    assert.equal((await staff(a).put(`/v1/agent/tickets/${ticket.id}/reply-by`, { reply_by: "sms" })).json().next, "sms");
    const sent = await reply(a, ticket.id, "We found your bag.");
    assert.equal(sent.texts.length, 1);
    assert.equal(sent.emails, 0);

    // Their text arrives as the same customer.
    await text(a, phone, "Thank you!");
    const theirs = await ownerPool.query<{ contact_id: string }>("SELECT contact_id FROM social_messages WHERE workspace_id = $1 AND channel = 'sms' AND direction = 'in' ORDER BY id DESC LIMIT 1", [a.workspaceId]);
    assert.equal(theirs.rows[0]!.contact_id, ticket.contact_id);
  });
});
