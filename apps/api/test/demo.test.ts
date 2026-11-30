import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { createPool, loadRootEnv, refreshDemoWorkspace, requireEnv, type Pool } from "@logaxp/db";
import { loadConfig, type Config } from "../src/config.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// The public demo: anyone may walk in, as its visitor on the desk or as its
// sample customer in the help center, and nothing either of them does is
// saved. Needs a migrated database: pnpm db:up && pnpm db:migrate.

loadRootEnv();

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(5).toString("hex");

interface Fixture extends Provisioned {
  slug: string;
  host: string;
  apiKey: string;
  agent: string;
  ticketId: string;
  reference: string;
}
let config: Config;
let ownerPool: Pool;
let appPool: Pool;
let app: FastifyInstance;
let demo: Fixture;
let other: Fixture;

const cookieFrom = (response: { cookies: { name: string; value: string }[] }, name: string) => `${name}=${response.cookies.find((entry) => entry.name === name)!.value}`;
const staff = (method: "GET" | "POST" | "PUT" | "DELETE", cookie: string, url: string, payload?: object) =>
  app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
const portal = (method: "GET" | "POST" | "PUT" | "DELETE", host: string, cookie: string | null, url: string, payload?: object) =>
  app.inject({ method, url, headers: { host, ...(cookie ? { cookie } : {}) }, ...(payload ? { payload } : {}) });
const messagesOf = async (ticketId: string) => (await ownerPool.query<{ n: number }>("SELECT count(*)::int AS n FROM messages WHERE ticket_id = $1", [ticketId])).rows[0]!.n;

async function provision(label: string): Promise<Fixture> {
  const suffix = randomBytes(4).toString("hex");
  const slug = `demo-${label}-${suffix}`;
  const emails = { admin: `admin-${suffix}@demo.test`, agent: `agent-${suffix}@demo.test`, visitor: `visitor-${suffix}@demo.test` };
  const apiKey = `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`;
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Demo ${label}`,
    ticketPrefix: label === "a" ? "DEA" : "DEB",
    staff: [
      { email: emails.admin, displayName: "Admin", role: "admin", password: PASSWORD },
      { email: emails.agent, displayName: "Agent", role: "agent", password: PASSWORD },
      { email: emails.visitor, displayName: "Visitor", role: "agent", password: PASSWORD },
    ],
    application: { name: "Shop", slug: "shop", contextFields: [] },
    sandboxApiKey: apiKey,
    secretsKey: requireEnv("SECRETS_KEY"),
  });
  const signIn = await app.inject({ method: "POST", url: "/v1/staff/sessions", payload: { workspace: slug, email: emails.agent, password: PASSWORD } });
  assert.equal(signIn.statusCode, 204, signIn.body);
  const created = await app.inject({
    method: "POST",
    url: "/v1/tickets",
    headers: { authorization: `Bearer ${apiKey}`, "idempotency-key": unique() },
    payload: { customer: { external_user_id: "ada", email: "ada@example.com", name: "Ada" }, subject: "Where is my order?", body: "It has been a week." },
  });
  assert.equal(created.statusCode, 201, created.body);
  // Marked as the visitor here, though only the demo workspace's visitor is ever let in.
  await ownerPool.query("UPDATE staff_memberships SET demo_visitor = true WHERE id = $1", [provisioned.memberships[emails.visitor]]);
  await ownerPool.query("UPDATE contacts SET demo_visitor = true WHERE id = (SELECT contact_id FROM tickets WHERE id = $1)", [created.json().id]);
  return {
    ...provisioned,
    slug,
    apiKey,
    host: `${slug}.${config.portalBaseDomain}`,
    agent: cookieFrom(signIn, "lxp_staff"),
    ticketId: created.json().id,
    reference: created.json().reference,
  };
}

const noDemo = () => ownerPool.query("UPDATE workspaces SET demo = false WHERE demo");

before(async () => {
  config = {
    ...loadConfig(),
    rateLimits: { global: 100_000, signIn: 100_000, createTicket: 100_000, portalSignIn: 100_000, upload: 100_000, signup: 100_000, ai: 100_000 },
  };
  ownerPool = createPool(requireEnv("DATABASE_OWNER_URL"));
  appPool = createPool(requireEnv("DATABASE_APP_URL"));
  app = await buildApp(appPool, config);
  // There is one demo at a time, and an earlier run may have left its own.
  await noDemo();
  demo = await provision("a");
  other = await provision("b");
});

after(async () => {
  await noDemo();
  await app?.close();
  await appPool?.end();
  await ownerPool?.end();
});

describe("the public demo", () => {
  let visitor: string;
  let customer: string;

  test("with no demo there is nothing to walk into", async () => {
    assert.deepEqual((await app.inject({ url: "/v1/demo" })).json(), { available: false });
    assert.equal((await app.inject({ method: "POST", url: "/v1/demo/session" })).statusCode, 404);
    assert.equal((await portal("POST", demo.host, null, "/v1/portal/demo-session")).statusCode, 404);
  });

  test("anyone can walk into the demo's desk, from the product's own site only", async () => {
    await ownerPool.query("UPDATE workspaces SET demo = true, demo_refreshed_at = now() WHERE id = $1", [demo.workspaceId]);

    const about = (await app.inject({ url: "/v1/demo" })).json();
    assert.equal(about.available, true);
    assert.equal(about.help_center_url, `${config.portalScheme}://${demo.host}`);

    assert.equal((await app.inject({ method: "POST", url: "/v1/demo/session", headers: { origin: "https://evil.example" } })).statusCode, 403);

    const entered = await app.inject({ method: "POST", url: "/v1/demo/session", headers: { origin: config.webOrigin } });
    assert.equal(entered.statusCode, 200, entered.body);
    visitor = cookieFrom(entered, "lxp_staff");
    const session = entered.cookies.find((entry) => entry.name === "lxp_staff")!;
    assert.ok(session.expires!.getTime() - Date.now() < 2.1 * 3600_000, "a visitor's session is short");

    const me = (await staff("GET", visitor, "/v1/staff/me")).json();
    assert.equal(me.demo, true);
    assert.equal(me.workspace.name, "Demo a");
    // A real agent of the same workspace is not a visitor.
    assert.equal((await staff("GET", demo.agent, "/v1/staff/me")).json().demo, false);
  });

  test("the marketing site can tell someone with a workspace of their own, and nobody else can ask", async () => {
    const ask = (cookie: string | null, origin?: string) =>
      app.inject({ url: "/v1/session", headers: { ...(cookie ? { cookie } : {}), ...(origin ? { origin } : {}) } });
    const site = config.landingOrigins[0]!;

    const mine = await ask(demo.agent, site);
    assert.deepEqual(mine.json(), { signed_in: true, workspace: "Demo a" });
    assert.equal(mine.headers["access-control-allow-origin"], site);
    assert.equal(mine.headers["access-control-allow-credentials"], "true");

    // A stranger, and a visitor to the demo, look the same: not signed in.
    assert.deepEqual((await ask(null, site)).json(), { signed_in: false });
    assert.deepEqual((await ask(visitor, site)).json(), { signed_in: false });
    assert.deepEqual((await ask("lxp_staff=made-up", site)).json(), { signed_in: false });

    // Another site's page gets no permission to read the answer.
    const elsewhere = await ask(demo.agent, "https://evil.example");
    assert.equal(elsewhere.headers["access-control-allow-origin"], undefined);
    assert.equal(elsewhere.headers["access-control-allow-credentials"], undefined);
  });

  test("the visitor reads what an agent reads", async () => {
    const list = await staff("GET", visitor, "/v1/agent/tickets?view=all");
    assert.equal(list.statusCode, 200, list.body);
    assert.ok(list.json().tickets.some((ticket: { id: string }) => ticket.id === demo.ticketId));
    const detail = await staff("GET", visitor, `/v1/agent/tickets/${demo.ticketId}`);
    assert.equal(detail.statusCode, 200, detail.body);
    assert.equal(detail.json().messages[0].body, "It has been a week.");
    // And nothing of any other workspace.
    assert.equal((await staff("GET", visitor, `/v1/agent/tickets/${other.ticketId}`)).statusCode, 404);
  });

  test("nothing the visitor does is saved", async () => {
    const before = await messagesOf(demo.ticketId);
    const attempts: [("POST" | "PUT" | "DELETE"), string, object?][] = [
      ["POST", `/v1/agent/tickets/${demo.ticketId}/messages`, { body: "Hello from a stranger", visibility: "public" }],
      ["POST", `/v1/agent/tickets/${demo.ticketId}/claim`],
      ["POST", `/v1/agent/tickets/${demo.ticketId}/priority`, { priority: "urgent" }],
      ["POST", `/v1/agent/tickets/${demo.ticketId}/resolve`, { resolution_reason: "Done" }],
      ["POST", `/v1/agent/tickets/${demo.ticketId}/ai/draft`],
      ["POST", "/v1/agent/saved-replies", { title: "Spam", body: "Spam" }],
      ["PUT", "/v1/staff/preferences", { notify_assigned: false, notify_customer_reply: false }],
      ["PUT", "/v1/admin/widget", { sites: null }],
      ["DELETE", "/v1/admin/domain"],
    ];
    for (const [method, url, payload] of attempts) {
      const refused = await staff(method, visitor, url, payload);
      assert.equal(refused.statusCode, 403, `${method} ${url}: ${refused.body}`);
      assert.equal(refused.json().error.code, "demo_read_only", `${method} ${url}`);
    }
    assert.equal(await messagesOf(demo.ticketId), before);
    const row = await ownerPool.query<{ assignee_id: string | null; status: string; priority: string }>("SELECT assignee_id, status, priority FROM tickets WHERE id = $1", [demo.ticketId]);
    assert.deepEqual(row.rows[0], { assignee_id: null, status: "open", priority: "normal" });

    // Saying "I am looking at this" changes nothing anyone keeps, and is allowed.
    assert.notEqual((await staff("POST", visitor, `/v1/agent/tickets/${demo.ticketId}/presence`, { state: "viewing" })).statusCode, 403);

    // The demo's own staff still work in it, which is how its content is looked after.
    const reply = await staff("POST", demo.agent, `/v1/agent/tickets/${demo.ticketId}/messages`, { body: "A real reply.", visibility: "internal" });
    assert.equal(reply.statusCode, 201, reply.body);
  });

  test("anyone can walk into the demo's help center, and only the demo's", async () => {
    assert.equal((await portal("POST", other.host, null, "/v1/portal/demo-session")).statusCode, 404);

    const entered = await portal("POST", demo.host, null, "/v1/portal/demo-session");
    assert.equal(entered.statusCode, 204, entered.body);
    customer = cookieFrom(entered, "lxp_portal");

    const mine = await portal("GET", demo.host, customer, "/v1/portal/requests");
    assert.equal(mine.statusCode, 200, mine.body);
    assert.deepEqual(mine.json().requests.map((request: { reference: string }) => request.reference), [demo.reference]);
    // The cookie is the demo help center's alone.
    assert.equal((await portal("GET", other.host, customer, "/v1/portal/requests")).statusCode, 401);
  });

  test("nothing the visiting customer does is saved, and nobody is emailed", async () => {
    const before = await messagesOf(demo.ticketId);
    for (const [url, payload] of [
      ["/v1/portal/requests", { subject: "Spam", body: "Spam" }],
      [`/v1/portal/requests/${demo.reference}/messages`, { body: "Spam" }],
    ] as const) {
      const refused = await portal("POST", demo.host, customer, url, payload);
      assert.equal(refused.statusCode, 403, `${url}: ${refused.body}`);
      assert.equal(refused.json().error.code, "demo_read_only");
    }
    assert.equal((await portal("PUT", demo.host, customer, "/v1/portal/preferences", { email_notifications: false })).statusCode, 403);
    assert.equal(await messagesOf(demo.ticketId), before);
    assert.equal((await ownerPool.query("SELECT 1 FROM tickets WHERE workspace_id = $1", [demo.workspaceId])).rowCount, 1);

    // Asking for a sign-in link in the demo sends nothing; in a real workspace it still does.
    const queued = async (workspaceId: string) =>
      (
        await ownerPool.query(
          `SELECT 1 FROM graphile_worker._private_jobs j JOIN graphile_worker._private_tasks t ON t.id = j.task_id
            WHERE t.identifier = 'send_sign_in_link' AND j.payload->>'workspaceId' = $1`,
          [workspaceId],
        )
      ).rowCount;
    assert.equal((await portal("POST", demo.host, null, "/v1/portal/sign-in-link", { email: "ada@example.com" })).statusCode, 204);
    assert.equal(await queued(demo.workspaceId), 0);
    assert.equal((await portal("POST", other.host, null, "/v1/portal/sign-in-link", { email: "ada@example.com" })).statusCode, 204);
    assert.equal(await queued(other.workspaceId), 1);

    // Leaving is allowed.
    assert.equal((await portal("DELETE", demo.host, customer, "/v1/portal/session")).statusCode, 204);
  });

  test("the demo's dates are moved forward so it does not grow old", async () => {
    const dates = async () =>
      (await ownerPool.query<{ created_at: Date; due: Date }>("SELECT created_at, next_response_due_at AS due FROM tickets WHERE id = $1", [demo.ticketId])).rows[0]!;
    const start = await dates();
    assert.equal(await refreshDemoWorkspace(appPool), 0, "nothing to do within a day");

    await ownerPool.query("UPDATE workspaces SET demo_refreshed_at = now() - interval '3 days 4 hours' WHERE id = $1", [demo.workspaceId]);
    assert.equal(await refreshDemoWorkspace(appPool), 3);
    const moved = await dates();
    const day = 86_400_000;
    assert.equal(moved.created_at.getTime() - start.created_at.getTime(), 3 * day);
    assert.equal(moved.due.getTime() - start.due.getTime(), 3 * day);
    assert.equal(await refreshDemoWorkspace(appPool), 0);

    // Only the demo moves.
    const elsewhere = await ownerPool.query<{ age: number }>("SELECT extract(epoch FROM now() - created_at)::int AS age FROM tickets WHERE id = $1", [other.ticketId]);
    assert.ok(elsewhere.rows[0]!.age >= 0);
  });
});
