import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { SignJWT } from "jose";
import { closeResolvedTickets, createPool, loadRootEnv, requireEnv, withWorkspace, type Pool } from "@logaxp/db";
import { loadConfig, type Config } from "../src/config.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// Workspace administration: application settings, erasure, redaction, and the
// scheduled job that closes resolved requests.
// Needs a migrated database: pnpm db:up && pnpm db:migrate.

loadRootEnv();

interface Fixture extends Provisioned {
  slug: string;
  host: string;
  apiKey: string;
  admin: string;
  agent: string;
}

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(6).toString("hex");
let config: Config;
let ownerPool: Pool;
let appPool: Pool;
let app: FastifyInstance;
let a: Fixture;
let b: Fixture;

async function staffCookie(slug: string, email: string): Promise<string> {
  const signIn = await app.inject({
    method: "POST",
    url: "/v1/staff/sessions",
    payload: { workspace: slug, email, password: PASSWORD },
  });
  assert.equal(signIn.statusCode, 204, signIn.body);
  return `lxp_staff=${signIn.cookies.find((cookie) => cookie.name === "lxp_staff")!.value}`;
}

async function provision(label: string): Promise<Fixture> {
  const suffix = randomBytes(4).toString("hex");
  const slug = `admin-${label}-${suffix}`;
  const adminEmail = `admin-${suffix}@${label}.test`;
  const agentEmail = `agent-${suffix}@${label}.test`;
  const apiKey = `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`;
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Admin ${label.toUpperCase()}`,
    ticketPrefix: label === "a" ? "ADA" : "ADB",
    staff: [
      { email: adminEmail, displayName: "Admin", role: "admin", password: PASSWORD },
      { email: agentEmail, displayName: "Agent", role: "agent", password: PASSWORD },
    ],
    application: {
      name: `App ${label}`,
      slug: `app-${label}`,
      contextFields: [{ key: "booking_reference", label: "Booking reference", valueType: "string" }],
    },
    sandboxApiKey: apiKey,
    secretsKey: requireEnv("SECRETS_KEY"),
  });
  return {
    ...provisioned,
    slug,
    host: `${slug}.${config.portalBaseDomain}`,
    apiKey,
    admin: await staffCookie(slug, adminEmail),
    agent: await staffCookie(slug, agentEmail),
  };
}

const get = (cookie: string, url: string) => app.inject({ url, headers: { cookie } });
const post = (cookie: string, url: string, payload: object = {}) =>
  app.inject({ method: "POST", url, headers: { cookie }, payload });
const del = (cookie: string, url: string) => app.inject({ method: "DELETE", url, headers: { cookie } });
const named = { name: "Test credential" };

function createTicket(apiKey: string, body: Record<string, unknown> = {}) {
  return app.inject({
    method: "POST",
    url: "/v1/tickets",
    headers: { authorization: `Bearer ${apiKey}`, "idempotency-key": unique() },
    payload: {
      customer: { external_user_id: "user-1", email: "customer@example.com", name: "Test Customer" },
      subject: "Problem with my booking",
      body: "Something went wrong.",
      ...body,
    },
  });
}

interface Overview {
  id: string;
  context_fields: { id: string; key: string }[];
  environments: {
    id: string;
    name: string;
    credentials: { id: string; kind: string; key_id: string; name: string | null; revoked_at: string | null }[];
    last_success: { kind: string } | null;
    latest_failure: { kind: string; code: string; message: string; resolved: boolean } | null;
  }[];
}

async function overview(fixture: Fixture): Promise<Overview> {
  const response = await get(fixture.admin, "/v1/admin/applications");
  assert.equal(response.statusCode, 200, response.body);
  return response.json().applications[0];
}
const sandbox = (application: Overview) => application.environments.find((environment) => environment.name === "sandbox")!;

before(async () => {
  config = {
    ...loadConfig(),
    rateLimits: { global: 100_000, signIn: 100_000, createTicket: 100_000, portalSignIn: 100_000, upload: 100_000, signup: 100_000, ai: 100_000 },
  };
  ownerPool = createPool(requireEnv("DATABASE_OWNER_URL"));
  appPool = createPool(requireEnv("DATABASE_APP_URL"));
  app = await buildApp(appPool, config);
  a = await provision("a");
  b = await provision("b");
});

after(async () => {
  await app.close();
  await appPool.end();
  await ownerPool.end();
});

describe("who may administer", () => {
  test("an agent cannot, and nobody can without a session", async () => {
    const environmentId = sandbox(await overview(a)).id;
    const attempts = [
      () => get(a.agent, "/v1/admin/applications"),
      () => post(a.agent, "/v1/admin/applications", { name: "GatherPlux", slug: "gatherplux" }),
      () => post(a.agent, `/v1/admin/environments/${environmentId}/api-keys`, named),
      () => post(a.agent, `/v1/admin/environments/${environmentId}/signing-secrets`, named),
      () => post(a.agent, `/v1/admin/applications/${a.applicationId}/context-fields`, { key: "x", label: "X", value_type: "string" }),
    ];
    for (const attempt of attempts) assert.equal((await attempt()).statusCode, 403);
    assert.equal((await app.inject({ url: "/v1/admin/applications" })).statusCode, 401);
  });

  test("workspace B's administrator cannot see or change workspace A's application", async () => {
    const mine = await overview(a);
    const environment = sandbox(mine);
    const theirs = await overview(b);
    assert.notEqual(theirs.id, mine.id);
    assert.ok(!JSON.stringify(theirs).includes(environment.id));

    assert.equal((await post(b.admin, `/v1/admin/environments/${environment.id}/api-keys`, named)).statusCode, 404);
    assert.equal((await post(b.admin, `/v1/admin/environments/${environment.id}/signing-secrets`, named)).statusCode, 404);
    assert.equal((await del(b.admin, `/v1/admin/credentials/${environment.credentials[0]!.id}`)).statusCode, 404);
    assert.equal((await del(b.admin, `/v1/admin/context-fields/${mine.context_fields[0]!.id}`)).statusCode, 404);
    const field = await post(b.admin, `/v1/admin/applications/${a.applicationId}/context-fields`, {
      key: "planted",
      label: "Planted",
      value_type: "string",
    });
    assert.equal(field.statusCode, 404);
    assert.ok(!(await overview(a)).context_fields.some((entry) => entry.key === "planted"));
  });
});

test("published application topics are scoped to the app and route new requests to the chosen queue", async () => {
  const url = `/v1/admin/applications/${a.applicationId}/support-topics`;
  const queue = await post(a.admin, "/v1/admin/queues", { name: "Marketplace inquiries" });
  assert.equal(queue.statusCode, 201, queue.body);
  const queueId = queue.json().id as string;
  const general = await post(a.admin, "/v1/admin/queues", { name: "General questions", fallback: true });
  assert.equal(general.statusCode, 201, general.body);
  const fallbackId = general.json().id as string;
  const current = { label: "Planner bookings", queue_id: queueId, visible: true, position: 0 };
  const feed = (apiKey: string) => app.inject({ url: "/v1/support/topics", headers: { authorization: `Bearer ${apiKey}` } });
  const edit = (key: string, payload: object) => app.inject({
    method: "PUT", url: `${url}/${key}`, headers: { cookie: a.admin }, payload,
  });
  assert.equal((await post(a.agent, url, current)).statusCode, 403);
  assert.equal((await get(b.admin, url)).statusCode, 404);
  assert.equal((await app.inject({ url: "/v1/support/topics" })).statusCode, 401);
  const saved = await post(a.admin, url, current);
  assert.equal(saved.statusCode, 204, saved.body);
  assert.deepEqual((await feed(a.apiKey)).json(), { topics: [{ key: "planner_bookings", label: current.label }] });
  assert.deepEqual((await feed(b.apiKey)).json(), { topics: [] });
  assert.equal((await post(a.admin, url, { ...current, label: "General help", queue_id: fallbackId, position: 1 })).statusCode, 204);

  const original = await createTicket(a.apiKey, { category: "planner_bookings" });
  assert.equal(original.statusCode, 201, original.body);
  assert.equal((await edit("planner_bookings", { ...current, label: "Planning help", queue_id: fallbackId })).statusCode, 204);
  assert.equal((await feed(a.apiKey)).json().topics[0].label, "Planning help");
  const newRequest = await createTicket(a.apiKey, { category: "planner_bookings" });
  assert.equal(newRequest.statusCode, 201, newRequest.body);
  const assignment = async (id: string) => withWorkspace(appPool, a.workspaceId, async (tx) =>
    (await tx.query("SELECT team_id, assignee_id FROM tickets WHERE id = $1", [id])).rows[0],
  );
  assert.deepEqual(await assignment(original.json().id), { team_id: queueId, assignee_id: null });
  assert.deepEqual(await assignment(newRequest.json().id), { team_id: fallbackId, assignee_id: null });
  assert.equal((await edit("planner_bookings", { ...current, label: "Planning help" })).statusCode, 204);
  assert.equal((await del(a.admin, `/v1/admin/queues/${queueId}`)).statusCode, 200);
  assert.deepEqual(await assignment(original.json().id), { team_id: fallbackId, assignee_id: null });
  assert.equal((await get(a.admin, url)).json().topics[0].queue_id, fallbackId);
  assert.equal((await edit("planner_bookings", { ...current, queue_id: fallbackId, visible: false })).statusCode, 204);
  assert.deepEqual((await feed(a.apiKey)).json(), { topics: [{ key: "general_help", label: "General help" }] });
});

test("a connected app can safely retry customer replies within its own environment", async () => {
  const form = { name: "GatherPlux", slug: "gatherplux" };
  const created = await post(a.admin, "/v1/admin/applications", form);
  assert.equal(created.statusCode, 201, created.body);
  assert.equal((await post(a.admin, "/v1/admin/applications", form)).statusCode, 409);

  const list = await get(a.admin, "/v1/admin/applications");
  const application = list.json().applications.find((entry: Overview) => entry.id === created.json().id) as Overview;
  assert.deepEqual(application.environments.map(({ name }) => name), ["production", "sandbox"]);
  const keys = await Promise.all(application.environments.map(async ({ id }) => {
    const response = await post(a.admin, `/v1/admin/environments/${id}/api-keys`, named);
    assert.equal(response.statusCode, 201, response.body);
    return response.json().secret as string;
  }));
  const [productionKey, sandboxKey] = keys;
  const topics = await app.inject({ url: "/v1/support/topics", headers: { authorization: `Bearer ${sandboxKey}` } });
  assert.equal(topics.statusCode, 200, topics.body);
  assert.deepEqual(topics.json().topics.map((topic: { key: string }) => topic.key), [
    "gatherplux_payment", "gatherplux_tickets", "gatherplux_account", "gatherplux_organizing", "gatherplux_other",
  ]);
  const ticket = await createTicket(sandboxKey!, { customer: { external_user_id: "user-1" }, category: "gatherplux_payment" });
  assert.equal(ticket.statusCode, 201, ticket.body);
  const url = `/v1/tickets/${ticket.json().id}/customer-replies`;
  const key = unique();
  const send = (apiKey: string, external_user_id: string, body: string) => app.inject({
    method: "POST", url, headers: { authorization: `Bearer ${apiKey}`, "idempotency-key": key },
    payload: { external_user_id, body },
  });
  assert.equal((await send(productionKey!, "user-1", "A reply")).statusCode, 404);
  assert.equal((await send(a.apiKey, "user-1", "A reply")).statusCode, 404);
  assert.equal((await send(b.apiKey, "user-1", "A reply")).statusCode, 404);
  assert.equal((await send(sandboxKey!, "different-user", "A reply")).statusCode, 404);
  const original = await send(sandboxKey!, "user-1", "A reply");
  assert.equal(original.statusCode, 201, original.body);
  const replay = await send(sandboxKey!, "user-1", "A reply");
  assert.equal(replay.statusCode, 201);
  assert.equal(replay.headers["idempotent-replayed"], "true");
  assert.deepEqual(replay.json(), original.json());
  assert.equal((await send(sandboxKey!, "user-1", "A different reply")).statusCode, 422);
});

test("queue settings can publish and move an application topic in the same save", async () => {
  const queue = await post(a.admin, "/v1/admin/queues", {
    name: "Planner services",
    support_topics: [{ application_id: a.applicationId, label: "Venue coordination" }],
  });
  assert.equal(queue.statusCode, 201, queue.body);
  const getQueues = () => get(a.admin, "/v1/admin/queues");
  type App = { id: string; topics: { key: string; label: string; queue_id: string }[] };
  const topic = (await getQueues()).json().support_applications.find((item: App) => item.id === a.applicationId)
    .topics.find((item: App["topics"][number]) => item.key === "venue_coordination");
  assert.equal(topic.queue_id, queue.json().id);
  const moved = await post(a.admin, "/v1/admin/queues", {
    name: "Event operations",
    support_topics: [{ application_id: a.applicationId, key: topic.key }],
  });
  assert.equal(moved.statusCode, 201, moved.body);
  const request = await createTicket(a.apiKey, { category: topic.key });
  assert.equal(request.statusCode, 201, request.body);
  const assigned = await withWorkspace(appPool, a.workspaceId, async (tx) =>
    (await tx.query("SELECT team_id FROM tickets WHERE id = $1", [request.json().id])).rows[0]?.team_id,
  );
  assert.equal(assigned, moved.json().id);

  const invalid = await post(a.admin, "/v1/admin/queues", {
    name: "No accidental queue",
    support_topics: [{ application_id: b.applicationId, key: topic.key }],
  });
  assert.equal(invalid.statusCode, 404);
  assert.ok(!(await getQueues()).json().queues.some((item: { name: string }) => item.name === "No accidental queue"));
});

describe("credentials", () => {
  test("a credential cannot be created without saying what it is for", async () => {
    const before = sandbox(await overview(a));
    for (const kind of ["api-keys", "signing-secrets"]) {
      const url = `/v1/admin/environments/${before.id}/${kind}`;
      for (const payload of [{}, { name: "" }, { name: "   " }, { name: "x".repeat(61) }]) {
        assert.equal((await post(a.admin, url, payload)).statusCode, 400, `${kind} ${JSON.stringify(payload)}`);
      }
    }
    assert.equal(sandbox(await overview(a)).credentials.length, before.credentials.length, "nothing was created");
  });

  test("a new API key works, is shown once, and stops working when revoked", async () => {
    const environmentId = sandbox(await overview(a)).id;
    const created = await post(a.admin, `/v1/admin/environments/${environmentId}/api-keys`, { name: "  Booking backend  " });
    assert.equal(created.statusCode, 201, created.body);
    const { id, secret } = created.json();
    assert.match(secret, /^lxp_sk_sandbox_/);

    const listed = await get(a.admin, "/v1/admin/applications");
    assert.ok(!listed.body.includes(secret), "the key is never returned again");
    const row = sandbox(listed.json().applications[0]).credentials.find((credential: { id: string }) => credential.id === id);
    assert.equal(row?.name, "Booking backend", "the name is kept, trimmed");
    assert.ok(!listed.body.includes("secret_hash") && !listed.body.includes("secret_ciphertext"));

    assert.equal((await createTicket(secret)).statusCode, 201);
    assert.equal((await del(a.admin, `/v1/admin/credentials/${id}`)).statusCode, 204);
    assert.equal((await createTicket(secret)).statusCode, 401);
    assert.equal((await createTicket(a.apiKey)).statusCode, 201, "the other key keeps working");
    assert.equal((await del(a.admin, `/v1/admin/credentials/${id}`)).statusCode, 404);
  });

  test("a new signing secret signs tokens the portal accepts, until it is revoked", async () => {
    const environmentId = sandbox(await overview(a)).id;
    const created = (await post(a.admin, `/v1/admin/environments/${environmentId}/signing-secrets`, named)).json();
    const token = () =>
      new SignJWT({})
        .setProtectedHeader({ alg: "HS256", kid: created.key_id })
        .setSubject("user-rotated")
        .setJti(unique() + unique())
        .setExpirationTime("5m")
        .sign(new TextEncoder().encode(created.secret));
    const exchange = async () =>
      app.inject({ method: "POST", url: "/v1/portal/session", headers: { host: a.host }, payload: { identity_token: await token() } });

    assert.equal((await exchange()).statusCode, 204);
    assert.equal((await del(a.admin, `/v1/admin/credentials/${created.id}`)).statusCode, 204);
    assert.equal((await exchange()).statusCode, 401);
  });
});

describe("declared context fields", () => {
  test("a field is accepted once declared and rejected once removed", async () => {
    const key = `seat_${unique()}`;
    assert.equal((await createTicket(a.apiKey, { context: { [key]: "D4" } })).statusCode, 422);

    const added = await post(a.admin, `/v1/admin/applications/${a.applicationId}/context-fields`, {
      key,
      label: "Seat",
      value_type: "string",
    });
    assert.equal(added.statusCode, 201, added.body);
    assert.equal((await createTicket(a.apiKey, { context: { [key]: "D4" } })).statusCode, 201);

    const duplicate = await post(a.admin, `/v1/admin/applications/${a.applicationId}/context-fields`, {
      key,
      label: "Seat again",
      value_type: "string",
    });
    assert.equal(duplicate.statusCode, 409);

    assert.equal((await del(a.admin, `/v1/admin/context-fields/${added.json().id}`)).statusCode, 204);
    assert.equal((await createTicket(a.apiKey, { context: { [key]: "D4" } })).statusCode, 422);
  });
});

describe("integration history", () => {
  test("shows the last success and the reason for the latest failure, per environment", async () => {
    await createTicket(b.apiKey);
    let environment = sandbox(await overview(b));
    assert.equal(environment.last_success?.kind, "ticket_created");
    assert.equal(environment.latest_failure, null);

    await createTicket(b.apiKey, { context: { card_number: "4242" } });
    environment = sandbox(await overview(b));
    assert.equal(environment.latest_failure?.code, "undeclared_context_field");
    assert.match(environment.latest_failure!.message, /card_number/);
    assert.equal(environment.latest_failure!.resolved, false);
    assert.ok(!JSON.stringify(environment).includes("4242"), "request values are never stored");

    await createTicket(b.apiKey);
    assert.equal(sandbox(await overview(b)).latest_failure!.resolved, true);

    // A rejected identity token is recorded against the same environment.
    const forged = await new SignJWT({})
      .setProtectedHeader({ alg: "HS256", kid: b.sandboxSigning.keyId })
      .setSubject("user-1")
      .setJti(unique() + unique())
      .setExpirationTime("5m")
      .sign(new TextEncoder().encode("the-wrong-secret-the-wrong-secret"));
    await app.inject({ method: "POST", url: "/v1/portal/session", headers: { host: b.host }, payload: { identity_token: forged } });
    environment = sandbox(await overview(b));
    assert.equal(environment.latest_failure?.kind, "identity_token_exchanged");
    assert.equal(environment.latest_failure?.code, "invalid_identity_token");
  });
});

describe("redaction", () => {
  test("purges the text from the desk, the portal, search and the database", async () => {
    const secret = `cardnumber${unique()}`;
    const ticketId = (await createTicket(a.apiKey, { body: `My card is ${secret}` })).json().id;
    const messageId = (await get(a.agent, `/v1/agent/tickets/${ticketId}`)).json().messages[0].id;
    assert.equal((await get(a.agent, `/v1/agent/search?q=${secret}`)).json().tickets.length, 1);

    const otherWorkspace = await post(b.agent, `/v1/agent/tickets/${ticketId}/messages/${messageId}/redact`);
    assert.equal(otherWorkspace.statusCode, 404);

    const redacted = await post(a.agent, `/v1/agent/tickets/${ticketId}/messages/${messageId}/redact`);
    assert.equal(redacted.statusCode, 204, redacted.body);

    const detail = await get(a.agent, `/v1/agent/tickets/${ticketId}`);
    assert.ok(!detail.body.includes(secret));
    assert.equal(detail.json().messages[0].redacted, true);
    assert.equal(detail.json().messages[0].body, null);
    assert.deepEqual((await get(a.agent, `/v1/agent/search?q=${secret}`)).json().tickets, []);
    assert.ok(!(await get(a.agent, "/v1/agent/tickets")).body.includes(secret));

    const stored = await withWorkspace(appPool, a.workspaceId, (tx) =>
      tx.query("SELECT body, redacted_by_membership_id FROM messages WHERE id = $1", [messageId]),
    );
    assert.equal(stored.rows[0].body, null);
    assert.ok(stored.rows[0].redacted_by_membership_id);

    assert.equal((await post(a.agent, `/v1/agent/tickets/${ticketId}/messages/${messageId}/redact`)).statusCode, 404);
  });
});

describe("erasing a customer", () => {
  test("removes who they were and what they wrote, keeps the closed ticket records, and cannot cross workspaces", async () => {
    const marker = unique();
    const email = `erase-${marker}@example.com`;
    const customer = { external_user_id: `erase-${marker}`, email, name: `Eraseable ${marker}` };
    const first = (
      await createTicket(a.apiKey, { customer, subject: `Subject ${marker}`, body: `Body ${marker}`, context: { booking_reference: `BK-${marker}` } })
    ).json();
    await createTicket(a.apiKey, { customer, subject: "Second request", body: `More ${marker}` });
    await post(a.agent, `/v1/agent/tickets/${first.id}/messages`, { body: `Hi Eraseable ${marker}, noted.`, visibility: "public" });
    await post(a.agent, `/v1/agent/tickets/${first.id}/messages`, { body: `Internal about ${marker}`, visibility: "internal" });

    const contactId: string = (await get(a.agent, `/v1/agent/tickets/${first.id}`)).json().contact_id;
    const countBefore = (await get(a.agent, "/v1/agent/inbox-counts")).json().all_open;

    assert.equal((await post(a.agent, `/v1/admin/contacts/${contactId}/erase`)).statusCode, 403);
    assert.equal((await post(b.admin, `/v1/admin/contacts/${contactId}/erase`)).statusCode, 404);

    const erased = await post(a.admin, `/v1/admin/contacts/${contactId}/erase`);
    assert.equal(erased.statusCode, 200, erased.body);
    assert.deepEqual(erased.json(), { tickets: 2, messages: 4 });

    // Nothing that identifies the customer remains anywhere the workspace can read.
    const everything = await withWorkspace(appPool, a.workspaceId, async (tx) => {
      const parts = await Promise.all([
        tx.query("SELECT row_to_json(c) FROM contacts c WHERE id = $1", [contactId]),
        tx.query("SELECT row_to_json(t) FROM tickets t WHERE contact_id = $1", [contactId]),
        tx.query("SELECT row_to_json(m) FROM messages m WHERE ticket_id IN (SELECT id FROM tickets WHERE contact_id = $1)", [contactId]),
        tx.query("SELECT row_to_json(s) FROM ticket_context_snapshots s WHERE ticket_id IN (SELECT id FROM tickets WHERE contact_id = $1)", [contactId]),
        tx.query("SELECT row_to_json(i) FROM contact_identities i WHERE contact_id = $1", [contactId]),
        tx.query("SELECT row_to_json(l) FROM audit_log l WHERE target_id = $1", [contactId]),
        tx.query("SELECT row_to_json(e) FROM ticket_events e WHERE ticket_id IN (SELECT id FROM tickets WHERE contact_id = $1)", [contactId]),
      ]);
      return JSON.stringify(parts.map((part) => part.rows));
    });
    assert.ok(!everything.includes(marker), "the customer's marker survives somewhere");
    assert.ok(!everything.includes("example.com"));
    assert.ok(everything.includes("contact.erased"), "the erasure itself is audited");

    const detail = (await get(a.agent, `/v1/agent/tickets/${first.id}`)).json();
    assert.equal(detail.customer_erased, true);
    assert.equal(detail.subject, "Erased request");
    assert.equal(detail.verified_context, null);
    assert.ok(detail.messages.every((message: { body: string | null; redacted: boolean }) => message.body === null && message.redacted));

    // The two requests leave the open queues but remain as closed records.
    assert.equal(detail.status, "closed");
    assert.equal(detail.resolution_reason, "Customer data erased");
    assert.equal((await get(a.agent, "/v1/agent/inbox-counts")).json().all_open, countBefore - 2);
    const kept = await withWorkspace(appPool, a.workspaceId, (tx) =>
      tx.query("SELECT count(*)::int AS n FROM tickets WHERE contact_id = $1", [contactId]),
    );
    assert.equal(kept.rows[0].n, 2);
    assert.deepEqual((await get(a.agent, `/v1/agent/search?q=${marker}`)).json().tickets, []);
    assert.equal((await post(a.admin, `/v1/admin/contacts/${contactId}/erase`)).statusCode, 409);

    // The same person coming back is a new, unconnected customer.
    const returning = (await createTicket(a.apiKey, { customer })).json();
    const newContactId = (await get(a.agent, `/v1/agent/tickets/${returning.id}`)).json().contact_id;
    assert.notEqual(newContactId, contactId);
  });

  test("ends the customer's portal session", async () => {
    const sub = `portal-${unique()}`;
    const token = await new SignJWT({ email: `${sub}@example.com`, name: "Portal Person" })
      .setProtectedHeader({ alg: "HS256", kid: a.sandboxSigning.keyId })
      .setSubject(sub)
      .setJti(unique() + unique())
      .setExpirationTime("5m")
      .sign(new TextEncoder().encode(a.sandboxSigning.secret));
    const signIn = await app.inject({ method: "POST", url: "/v1/portal/session", headers: { host: a.host }, payload: { identity_token: token } });
    const cookie = `lxp_portal=${signIn.cookies.find((entry) => entry.name === "lxp_portal")!.value}`;
    const me = () => app.inject({ url: "/v1/portal/me", headers: { host: a.host, cookie } });
    assert.equal((await me()).statusCode, 200);

    const contact = await withWorkspace(appPool, a.workspaceId, (tx) =>
      tx.query<{ contact_id: string }>("SELECT contact_id FROM contact_identities WHERE external_user_id = $1", [sub]),
    );
    assert.equal((await post(a.admin, `/v1/admin/contacts/${contact.rows[0]!.contact_id}/erase`)).statusCode, 200);
    assert.equal((await me()).statusCode, 401);
  });
});

describe("closing resolved requests", () => {
  test("closes only those past their reopen window, and records it", async () => {
    const expired = (await createTicket(a.apiKey)).json().id;
    const recent = (await createTicket(a.apiKey)).json().id;
    const inB = (await createTicket(b.apiKey)).json().id;
    for (const [cookie, id] of [[a.agent, expired], [a.agent, recent], [b.agent, inB]] as const) {
      assert.equal((await post(cookie, `/v1/agent/tickets/${id}/resolve`, { resolution_reason: "Done" })).statusCode, 204);
    }
    const expire = (workspaceId: string, id: string) =>
      withWorkspace(appPool, workspaceId, (tx) =>
        tx.query("UPDATE tickets SET reopen_until = now() - interval '1 minute' WHERE id = $1", [id]),
      );
    await expire(a.workspaceId, expired);
    await expire(b.workspaceId, inB);

    assert.ok((await closeResolvedTickets(appPool)) >= 2);

    assert.equal((await get(a.agent, `/v1/agent/tickets/${expired}`)).json().status, "closed");
    assert.equal((await get(a.agent, `/v1/agent/tickets/${recent}`)).json().status, "resolved");
    assert.equal((await get(b.agent, `/v1/agent/tickets/${inB}`)).json().status, "closed");

    const events = await withWorkspace(appPool, a.workspaceId, (tx) =>
      tx.query("SELECT 1 FROM ticket_events WHERE ticket_id = $1 AND type = 'ticket.closed'", [expired]),
    );
    assert.equal(events.rowCount, 1);
    const reply = await post(a.agent, `/v1/agent/tickets/${expired}/messages`, { body: "late", visibility: "public" });
    assert.equal(reply.statusCode, 409);
  });
});
