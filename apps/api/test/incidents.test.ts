import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { SignJWT } from "jose";
import { createPool, loadRootEnv, requireEnv, type Pool } from "@logaxp/db";
import { loadConfig, type Config } from "../src/config.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// Incidents. The release gate: a team handles a fault that reaches several
// customers, links their requests to it, and tells all of them with one update.
// Needs a migrated database: pnpm db:up && pnpm db:migrate.

loadRootEnv();

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(5).toString("hex");

interface Fixture extends Provisioned {
  slug: string;
  host: string;
  apiKey: string;
  admin: string;
  agent: string;
}
let config: Config;
let ownerPool: Pool;
let appPool: Pool;
let app: FastifyInstance;
let a: Fixture;
let b: Fixture;

type Method = "GET" | "POST" | "PUT" | "DELETE";
const staff = (method: Method, cookie: string, url: string, payload?: object, desk?: "customer" | "employee") =>
  app.inject({ method, url, headers: { cookie, ...(desk ? { "x-desk": desk } : {}) }, ...(payload ? { payload } : {}) });

async function provision(label: string): Promise<Fixture> {
  const suffix = randomBytes(4).toString("hex");
  const slug = `inc-${label}-${suffix}`;
  const emails = { admin: `admin-${suffix}@inc.test`, agent: `agent-${suffix}@inc.test` };
  const apiKey = `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`;
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Incidents ${label}`,
    ticketPrefix: label === "a" ? "INA" : "INB",
    staff: [
      { email: emails.admin, displayName: "Admin", role: "admin", password: PASSWORD },
      { email: emails.agent, displayName: "Agent", role: "agent", password: PASSWORD },
    ],
    application: { name: "Shop", slug: "shop", contextFields: [] },
    sandboxApiKey: apiKey,
    secretsKey: requireEnv("SECRETS_KEY"),
  });
  const cookie = async (email: string) => {
    const signIn = await app.inject({ method: "POST", url: "/v1/staff/sessions", payload: { workspace: slug, email, password: PASSWORD } });
    assert.equal(signIn.statusCode, 204, signIn.body);
    return `lxp_staff=${signIn.cookies.find((entry) => entry.name === "lxp_staff")!.value}`;
  };
  return { ...provisioned, slug, apiKey, host: `${slug}.${config.portalBaseDomain}`, admin: await cookie(emails.admin), agent: await cookie(emails.agent) };
}

interface Opened {
  id: string;
  reference: string;
  user: string;
}
async function open(fixture: Fixture, subject: string): Promise<Opened> {
  const user = `user-${unique()}`;
  const created = await app.inject({
    method: "POST",
    url: "/v1/tickets",
    headers: { authorization: `Bearer ${fixture.apiKey}`, "idempotency-key": unique() },
    payload: { customer: { external_user_id: user, email: `${user}@example.com` }, subject, body: "The payment page shows an error." },
  });
  assert.equal(created.statusCode, 201, created.body);
  return { ...created.json(), user };
}

/** What the customer who sent a request sees in the help center. */
async function asCustomer(fixture: Fixture, request: Opened) {
  const token = await new SignJWT({ email: `${request.user}@example.com` })
    .setProtectedHeader({ alg: "HS256", kid: fixture.sandboxSigning.keyId })
    .setSubject(request.user)
    .setJti(unique() + unique())
    .setExpirationTime("5m")
    .sign(new TextEncoder().encode(fixture.sandboxSigning.secret));
  const signIn = await app.inject({ method: "POST", url: "/v1/portal/session", headers: { host: fixture.host }, payload: { identity_token: token } });
  assert.equal(signIn.statusCode, 204, signIn.body);
  const cookie = `lxp_portal=${signIn.cookies.find((entry) => entry.name === "lxp_portal")!.value}`;
  const seen = await app.inject({ method: "GET", url: `/v1/portal/requests/${request.reference}`, headers: { host: fixture.host, cookie } });
  assert.equal(seen.statusCode, 200, seen.body);
  return seen.json() as { customer_status: string; incident: { title: string; status: string } | null; messages: { from: string; body: string }[] };
}

const detail = async (fixture: Fixture, id: string) => (await staff("GET", fixture.agent, `/v1/agent/tickets/${id}`)).json();
const publicReplies = async (ticketId: string) =>
  (await ownerPool.query<{ body: string }>("SELECT body FROM messages WHERE ticket_id = $1 AND author_type = 'staff' AND visibility = 'public' ORDER BY seq", [ticketId])).rows.map(
    (row) => row.body,
  );
const notifications = async (ticketId: string) => (await ownerPool.query("SELECT 1 FROM notifications WHERE ticket_id = $1", [ticketId])).rowCount;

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

describe("handling an incident that reaches several customers", () => {
  let first: Opened;
  let second: Opened;
  let third: Opened;
  let unrelated: Opened;
  let incidentId: string;

  before(async () => {
    first = await open(a, "Cannot pay");
    second = await open(a, "Checkout error");
    third = await open(a, "Payment failed twice");
    unrelated = await open(a, "Change my email address");
  });

  test("an incident is opened and the requests about it are linked", async () => {
    assert.equal((await staff("POST", a.agent, "/v1/agent/incidents", { title: " " })).statusCode, 400);

    const created = await staff("POST", a.agent, "/v1/agent/incidents", {
      title: "Card payments failing",
      summary: "Provider returning 502 since 09:10.",
      ticket_ids: [first.id, second.id],
    });
    assert.equal(created.statusCode, 201, created.body);
    incidentId = created.json().id;
    assert.equal(created.json().status, "investigating");
    assert.equal(created.json().requests, 2);
    assert.equal(created.json().created_by, "Agent");

    const link = (ticketId: string, incident = incidentId) => staff("PUT", a.agent, `/v1/agent/incidents/${incident}/tickets/${ticketId}`);
    assert.equal((await link(third.id)).statusCode, 204);
    assert.equal((await link(third.id)).statusCode, 204, "linking again changes nothing");
    assert.equal((await staff("GET", a.agent, `/v1/agent/incidents/${incidentId}`)).json().linked.length, 3);

    // A request is about one incident at a time.
    const other = (await staff("POST", a.agent, "/v1/agent/incidents", { title: "Emails delayed" })).json();
    const twice = await link(third.id, other.id);
    assert.equal(twice.statusCode, 409);
    assert.equal(twice.json().error.code, "already_linked");

    // The request says so, to the agent and in its history.
    assert.deepEqual((await detail(a, third.id)).incident, { id: incidentId, title: "Card payments failing", status: "investigating" });
    assert.equal((await detail(a, unrelated.id)).incident, null);
    const history = await ownerPool.query("SELECT 1 FROM ticket_events WHERE ticket_id = $1 AND type = 'incident.linked'", [third.id]);
    assert.equal(history.rowCount, 1);

    const listed = (await staff("GET", a.agent, "/v1/agent/incidents")).json().incidents;
    assert.deepEqual(listed.map((incident: { title: string; requests: number }) => [incident.title, incident.requests]).sort(), [
      ["Card payments failing", 3],
      ["Emails delayed", 0],
    ]);
  });

  test("a note for the team stays on the incident", async () => {
    const posted = await staff("POST", a.agent, `/v1/agent/incidents/${incidentId}/updates`, { body: "Provider confirms an outage on their side.", audience: "team", status: "identified" });
    assert.equal(posted.statusCode, 201, posted.body);
    assert.equal(posted.json().status, "identified");
    assert.equal(posted.json().updates[0].sent_to, 0);
    assert.deepEqual(await publicReplies(first.id), []);
    assert.equal((await asCustomer(a, first)).messages.length, 1, "the customer sees only what they wrote");
  });

  test("one update for customers reaches every linked request, each with its own notification, and no other", async () => {
    const text = "We know card payments are failing and are working with our payment provider. You do not need to do anything; we will write again within the hour.";
    const posted = await staff("POST", a.agent, `/v1/agent/incidents/${incidentId}/updates`, { body: text, audience: "customers" });
    assert.equal(posted.statusCode, 201, posted.body);
    assert.equal(posted.json().updates[0].sent_to, 3);
    assert.equal(posted.json().updates[0].author, "Agent");
    assert.equal(posted.json().status, "identified", "the status stays unless the update changes it");

    for (const request of [first, second, third]) {
      assert.deepEqual(await publicReplies(request.id), [text]);
      assert.equal(await notifications(request.id), 1, "queued for email like any reply");
      assert.equal((await detail(a, request.id)).waiting_on, "customer");
    }
    assert.deepEqual(await publicReplies(unrelated.id), []);
    assert.equal(await notifications(unrelated.id), 0);

    // In the help center: the update in their conversation, and that it is a known issue.
    const seen = await asCustomer(a, second);
    assert.equal(seen.messages.at(-1)!.body, text);
    assert.equal(seen.messages.at(-1)!.from, "team");
    assert.equal(seen.incident!.title, "Card payments failing");
    assert.equal(seen.incident!.status, "identified");
    assert.equal((await asCustomer(a, unrelated)).incident, null);
  });

  test("a request can be unlinked, and then hears no more", async () => {
    assert.equal((await staff("DELETE", a.agent, `/v1/agent/incidents/${incidentId}/tickets/${third.id}`)).statusCode, 204);
    assert.equal((await staff("DELETE", a.agent, `/v1/agent/incidents/${incidentId}/tickets/${third.id}`)).statusCode, 404);
    assert.equal((await detail(a, third.id)).incident, null);

    const posted = await staff("POST", a.agent, `/v1/agent/incidents/${incidentId}/updates`, { body: "A fix is in place and we are watching it.", audience: "customers", status: "monitoring" });
    assert.equal(posted.json().updates[0].sent_to, 2);
    assert.equal((await publicReplies(third.id)).length, 1);
    assert.equal((await staff("PUT", a.agent, `/v1/agent/incidents/${incidentId}/tickets/${third.id}`)).statusCode, 204, "and linked again");
  });

  test("resolving the incident tells everyone and resolves their requests", async () => {
    const early = await staff("POST", a.agent, `/v1/agent/incidents/${incidentId}/updates`, { body: "Still watching.", audience: "team", resolve_requests: true });
    assert.equal(early.statusCode, 422, "requests are resolved only with the incident");

    // One customer was already helped by hand.
    assert.equal((await staff("POST", a.agent, `/v1/agent/tickets/${first.id}/resolve`, { resolution_reason: "Paid by bank transfer" })).statusCode, 204);

    const done = await staff("POST", a.agent, `/v1/agent/incidents/${incidentId}/updates`, {
      body: "Card payments are working again. Sorry for the trouble. Please try once more.",
      audience: "customers",
      status: "resolved",
      resolve_requests: true,
    });
    assert.equal(done.statusCode, 201, done.body);
    assert.equal(done.json().status, "resolved");
    assert.ok(done.json().resolved_at);
    assert.equal(done.json().updates[0].sent_to, 2, "only requests still open are written to");
    assert.equal(done.json().updates[0].resolved, 2);
    assert.equal(done.json().open_requests, 0);

    assert.equal((await detail(a, second.id)).resolution_reason, "Incident resolved: Card payments failing");
    assert.equal((await detail(a, first.id)).resolution_reason, "Paid by bank transfer", "a request resolved earlier keeps its own reason");
    assert.equal((await asCustomer(a, third)).customer_status, "resolved");
    assert.equal((await detail(a, unrelated.id)).status, "open");

    const late = await staff("PUT", a.agent, `/v1/agent/incidents/${incidentId}/tickets/${unrelated.id}`);
    assert.equal(late.statusCode, 409);
    assert.equal(late.json().error.code, "incident_resolved");

    const log = await ownerPool.query<{ data: { to: string } }>("SELECT data FROM audit_log WHERE target_id = $1 AND action = 'incident.status_changed' ORDER BY created_at", [incidentId]);
    assert.deepEqual(log.rows.map((row) => row.data.to), ["identified", "monitoring", "resolved"]);
  });

  test("another workspace and the other desk see none of it", async () => {
    assert.deepEqual((await staff("GET", b.agent, "/v1/agent/incidents")).json().incidents, []);
    assert.equal((await staff("GET", b.agent, `/v1/agent/incidents/${incidentId}`)).statusCode, 404);
    assert.equal((await staff("POST", b.admin, `/v1/agent/incidents/${incidentId}/updates`, { body: "Hello", audience: "customers" })).statusCode, 404);

    // Their request cannot be drawn into this workspace's incident, nor ours into theirs.
    const theirs = await open(b, "Cannot pay either");
    const open2 = (await staff("POST", a.agent, "/v1/agent/incidents", { title: "Second outage" })).json();
    assert.equal((await staff("PUT", a.agent, `/v1/agent/incidents/${open2.id}/tickets/${theirs.id}`)).statusCode, 404);
    const theirIncident = (await staff("POST", b.agent, "/v1/agent/incidents", { title: "B outage" })).json();
    assert.equal((await staff("PUT", b.agent, `/v1/agent/incidents/${theirIncident.id}/tickets/${unrelated.id}`)).statusCode, 404);
    assert.equal((await staff("POST", b.agent, "/v1/agent/incidents", { title: "Grab", ticket_ids: [unrelated.id] })).statusCode, 404);

    assert.equal((await staff("POST", a.admin, "/v1/admin/employee-desk/enable")).statusCode, 204);
    assert.deepEqual((await staff("GET", a.admin, "/v1/agent/incidents", undefined, "employee")).json().incidents, []);
    assert.equal((await staff("GET", a.admin, `/v1/agent/incidents/${incidentId}`, undefined, "employee")).statusCode, 404);
    assert.equal((await app.inject({ method: "GET", url: "/v1/agent/incidents" })).statusCode, 401);
  });
});
