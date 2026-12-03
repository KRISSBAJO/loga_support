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
import { normalizePhone } from "../src/services/customerLinks.ts";

// One customer across channels: giving a customer their WhatsApp number or
// email address, and merging two customers who are the same person.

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

const metaFetch: typeof fetch = async (input) => {
  const url = String(input);
  const body = url.includes("?fields=") ? { display_phone_number: "+234 800 000 0000", verified_name: "Ferries" } : { messages: [{ id: `wamid.out.${unique()}` }] };
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
};

async function provision(label: string): Promise<Fixture> {
  const suffix = unique();
  const slug = `link-${label}-${suffix}`;
  const email = { admin: `admin-${suffix}@link.test`, agent: `agent-${suffix}@link.test` };
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Ferries ${label.toUpperCase()}`,
    ticketPrefix: label === "a" ? "LKA" : "LKB",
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

describe("one customer across channels", () => {
  test("a number is taken only with its country code", () => {
    assert.equal(normalizePhone("+234 801 234 5678"), "2348012345678");
    assert.equal(normalizePhone("00 44 7700 900123"), "447700900123");
    assert.throws(() => normalizePhone("0801 234 5678"), /country code/);
    assert.throws(() => normalizePhone("12"), /country code/);
  });

  test("giving an email customer their WhatsApp number brings their WhatsApp messages to them", async () => {
    const customer = await emailCustomer(a, "Chioma Okafor");
    const phone = newNumber();
    const given = await staff(a).patch(`/v1/agent/customers/${customer.contactId}`, { phone: `+${phone}` });
    assert.equal(given.statusCode, 200, given.body);
    assert.equal(given.json().phone, `+${phone}`);

    const message = await whatsapp(a, phone, "Any news on my refund?");
    assert.equal(message.contact_id, customer.contactId);
    const profile = (await staff(a).get(`/v1/agent/customers/${customer.contactId}`)).json();
    assert.equal(profile.requests, 2);
    assert.deepEqual(profile.channels, ["portal", "whatsapp"]);
    assert.equal(profile.recent_requests[0].channel, "whatsapp");
    const audit = await ownerPool.query<{ data: object }>("SELECT data FROM audit_log WHERE workspace_id = $1 AND action = 'customer.updated'", [a.workspaceId]);
    assert.deepEqual(audit.rows.at(-1)!.data, { fields: ["phone"] });
  });

  test("two customers who are one person are merged, and stay one", async () => {
    const phone = newNumber();
    const onWhatsApp = await whatsapp(a, phone, "Hello, it's Ngozi. My ticket never came.", "Ngozi");
    const byEmail = await emailCustomer(a, "Ngozi Eze");

    // The number belongs to the WhatsApp customer: the answer says so, and offers them.
    const taken = await staff(a).patch(`/v1/agent/customers/${byEmail.contactId}`, { phone: `+${phone}` });
    assert.equal(taken.statusCode, 409);
    assert.equal(taken.json().error.code, "customer_exists");
    assert.equal(taken.json().error.details.other.id, onWhatsApp.contact_id);
    assert.equal(taken.json().error.details.other.requests, 1);

    assert.equal((await staff(a, "agent").post(`/v1/agent/customers/${byEmail.contactId}/merge`, { other_id: byEmail.contactId })).statusCode, 422);
    const merged = await staff(a).post(`/v1/agent/customers/${byEmail.contactId}/merge`, { other_id: onWhatsApp.contact_id });
    assert.equal(merged.statusCode, 200, merged.body);
    assert.equal(merged.json().moved_requests, 1);
    const customer = merged.json().customer;
    assert.equal(customer.email, byEmail.email);
    assert.equal(customer.phone, `+${phone}`);
    assert.equal(customer.name, "Ngozi Eze");
    assert.equal(customer.requests, 2);

    // Everything moved: the request, its messages, and the WhatsApp record.
    const rows = await ownerPool.query<{ contact_id: string }>("SELECT contact_id FROM tickets WHERE id = $1", [onWhatsApp.ticket_id]);
    assert.equal(rows.rows[0]!.contact_id, byEmail.contactId);
    const authors = await ownerPool.query("SELECT 1 FROM messages WHERE author_contact_id = $1", [onWhatsApp.contact_id]);
    assert.equal(authors.rowCount, 0);
    const event = await ownerPool.query("SELECT 1 FROM ticket_events WHERE ticket_id = $1 AND type = 'customer.merged'", [onWhatsApp.ticket_id]);
    assert.equal(event.rowCount, 1);

    // The other is now only a pointer.
    const gone = (await staff(a).get(`/v1/agent/customers/${onWhatsApp.contact_id}`)).json();
    assert.deepEqual(gone, { merged_into_id: byEmail.contactId });

    // In the help center, the customer sees their WhatsApp request too.
    const mine = await app.inject({ url: "/v1/portal/requests", headers: { host: a.host, cookie: byEmail.cookie } });
    assert.equal(mine.json().requests.length, 2);

    // A new WhatsApp message from that number reaches the one customer.
    const later = await whatsapp(a, phone, "Thanks!");
    assert.equal(later.contact_id, byEmail.contactId);
  });

  test("the same name is offered as a possible match; an email address in use is refused", async () => {
    const first = await emailCustomer(a, "Femi Ade");
    const phone = newNumber();
    const onWhatsApp = await whatsapp(a, phone, "Hi", "Femi Ade");
    const profile = (await staff(a).get(`/v1/agent/customers/${onWhatsApp.contact_id}`)).json();
    const match = profile.possible_matches.find((entry: { id: string }) => entry.id === first.contactId);
    assert.equal(match.reason, "name");

    const given = await staff(a).patch(`/v1/agent/customers/${onWhatsApp.contact_id}`, { email: first.email });
    assert.equal(given.statusCode, 409);
    assert.equal(given.json().error.details.other.id, first.contactId);
  });

  test("another workspace's customer can be neither seen nor merged", async () => {
    const theirs = await emailCustomer(b, "Bola");
    const ours = await emailCustomer(a, "Bola");
    assert.equal((await staff(a).get(`/v1/agent/customers/${theirs.contactId}`)).statusCode, 404);
    assert.equal((await staff(a).post(`/v1/agent/customers/${ours.contactId}/merge`, { other_id: theirs.contactId })).statusCode, 404);
    assert.equal((await staff(a).patch(`/v1/agent/customers/${theirs.contactId}`, { phone: `+${newNumber()}` })).statusCode, 404);
  });
});
