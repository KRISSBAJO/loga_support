import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { createPool, loadRootEnv, requireEnv, type Pool } from "@logaxp/db";
import { loadConfig, type Config } from "../src/config.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// The site admin: named operators with roles, looking after workspaces,
// people and money, and looking inside a workspace only with its permission.
// What matters most: an operator's role bounds what they can do, nothing they
// see here is a customer's words, and support access is asked for, read-only,
// short, and visible to the workspace.
// Needs a migrated database: pnpm db:up && pnpm db:migrate.

loadRootEnv();

const OPS_KEY = randomBytes(24).toString("hex");
const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const OPERATOR_PASSWORD = `operator-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(4).toString("hex");

interface Fixture extends Provisioned {
  slug: string;
  apiKey: string;
  admin: string;
  agent: string;
  adminEmail: string;
  agentEmail: string;
}
let config: Config;
let ownerPool: Pool;
let appPool: Pool;
let app: FastifyInstance;
let a: Fixture;
let b: Fixture;
/** Cookies for the platform key and for each named operator. */
let root: string;
const operator: Record<string, string> = {};

type Method = "GET" | "POST" | "PATCH" | "DELETE" | "PUT";
const call = (method: Method, cookie: string, url: string, payload?: object) => app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
const get = (cookie: string, url: string) => call("GET", cookie, url);
const post = (cookie: string, url: string, payload: object = {}) => call("POST", cookie, url, payload);

async function ticket(fixture: Fixture, subject: string) {
  const created = await app.inject({
    method: "POST",
    url: "/v1/tickets",
    headers: { authorization: `Bearer ${fixture.apiKey}`, "idempotency-key": unique() },
    payload: { customer: { external_user_id: `user-${unique()}`, email: `${unique()}@example.com`, name: "Ada Customer" }, subject, body: `Body of ${subject}` },
  });
  return created;
}

async function provision(label: string): Promise<Fixture> {
  const suffix = unique();
  const slug = `site-${label}-${suffix}`;
  const adminEmail = `admin-${suffix}@site.test`;
  const agentEmail = `agent-${suffix}@site.test`;
  const apiKey = `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`;
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Site ${label} ${suffix}`,
    ticketPrefix: label === "a" ? "STA" : "STB",
    staff: [
      { email: adminEmail, displayName: "Ngozi Admin", role: "admin", password: PASSWORD },
      { email: agentEmail, displayName: "Tunde Agent", role: "agent", password: PASSWORD },
    ],
    teams: [{ name: "General", isFallback: true, members: [adminEmail, agentEmail] }],
    application: { name: "App", slug: "app", contextFields: [] },
    sandboxApiKey: apiKey,
    secretsKey: requireEnv("SECRETS_KEY"),
  });
  const enter = async (email: string) => {
    const entered = await app.inject({ method: "POST", url: "/v1/staff/sessions", payload: { workspace: slug, email, password: PASSWORD } });
    assert.equal(entered.statusCode, 204, entered.body);
    return `lxp_staff=${entered.cookies.find((entry) => entry.name === "lxp_staff")!.value}`;
  };
  return { ...provisioned, slug, apiKey, adminEmail, agentEmail, admin: await enter(adminEmail), agent: await enter(agentEmail) };
}

const cookieOf = (response: { cookies: { name: string; value: string }[] }, name: string) => `${name}=${response.cookies.find((entry) => entry.name === name)!.value}`;

before(async () => {
  config = { ...loadConfig(), operatorAccessKey: OPS_KEY, rateLimits: { global: 100_000, signIn: 100_000, createTicket: 100_000, portalSignIn: 100_000, upload: 100_000, signup: 100_000, ai: 100_000, appEvents: 100_000 } };
  ownerPool = createPool(requireEnv("DATABASE_OWNER_URL"));
  appPool = createPool(requireEnv("DATABASE_APP_URL"));
  app = await buildApp(appPool, config);
  a = await provision("a");
  b = await provision("b");
  const signIn = await app.inject({ method: "POST", url: "/v1/ops/session", payload: { key: OPS_KEY } });
  assert.equal(signIn.statusCode, 204, signIn.body);
  root = cookieOf(signIn, "lxp_ops");
});

after(async () => {
  await app?.close();
  await appPool?.end();
  await ownerPool?.end();
});

describe("operators are named people with roles", () => {
  const emails: Record<string, string> = {};

  test("the platform key makes the first operators, and each then signs in as themselves", async () => {
    assert.deepEqual([(await get(root, "/v1/ops/me")).json().name, (await get(root, "/v1/ops/me")).json().platform_key], ["Platform key", true]);
    for (const role of ["owner", "admin", "support", "finance", "readonly"]) {
      emails[role] = `${role}-${unique()}@operators.test`;
      const made = await post(root, "/v1/ops/operators", { email: emails[role], display_name: `Olu ${role}`, role, password: OPERATOR_PASSWORD });
      assert.equal(made.statusCode, 201, made.body);
      const signIn = await app.inject({ method: "POST", url: "/v1/ops/session", payload: { email: emails[role], password: OPERATOR_PASSWORD } });
      assert.equal(signIn.statusCode, 204, signIn.body);
      operator[role] = cookieOf(signIn, "lxp_ops");
    }
    const me = (await get(operator.support!, "/v1/ops/me")).json();
    assert.deepEqual([me.name, me.role, me.platform_key], ["Olu support", "support", false]);
    assert.deepEqual(me.permissions, ["ops.act", "people.manage", "support.access"]);

    assert.equal((await app.inject({ method: "POST", url: "/v1/ops/session", payload: { email: emails.owner, password: "wrong-password-entirely" } })).statusCode, 401);
    assert.equal((await post(root, "/v1/ops/operators", { email: emails.owner, display_name: "Again", role: "readonly", password: OPERATOR_PASSWORD })).statusCode, 409);
    assert.equal((await post(root, "/v1/ops/operators", { email: `short-${unique()}@operators.test`, display_name: "Short", role: "readonly", password: "short" })).statusCode, 400);
    // A workspace's administrator is not an operator, however senior.
    assert.equal((await get(a.admin, "/v1/ops/me")).statusCode, 401);
    // The list never carries a password, hashed or not.
    assert.ok(!(await get(operator.owner!, "/v1/ops/operators")).body.includes("password"));
  });

  test("a role bounds what its holder can do", async () => {
    const tries: [string, Method, string, object?][] = [
      ["operators.manage", "POST", "/v1/ops/operators", { email: `x-${unique()}@operators.test`, display_name: "X", role: "readonly", password: OPERATOR_PASSWORD }],
      ["workspaces.manage", "PATCH", `/v1/ops/workspaces/${b.workspaceId}`, { flagged: true }],
      ["billing.manage", "POST", `/v1/ops/workspaces/${b.workspaceId}/trial`, { ends_at: new Date(Date.now() + 20 * 86_400_000).toISOString(), reason: "Asked for more time" }],
      ["money.view", "GET", "/v1/ops/money"],
      ["people.manage", "POST", `/v1/ops/people/${randomUUID()}/end-sessions`, { reason: "Checking the role" }],
    ];
    const allowed: Record<string, string[]> = {
      owner: ["operators.manage", "workspaces.manage", "billing.manage", "money.view", "people.manage"],
      admin: ["workspaces.manage", "billing.manage", "money.view", "people.manage"],
      support: ["people.manage"],
      finance: ["billing.manage", "money.view"],
      readonly: [],
    };
    for (const role of Object.keys(allowed)) {
      for (const [permission, method, url, payload] of tries) {
        const status = (await call(method, operator[role]!, url, payload)).statusCode;
        const may = allowed[role]!.includes(permission);
        assert.equal(status === 403, !may, `${role} ${may ? "may" : "may not"} ${permission} (got ${status})`);
      }
      // Everyone may look.
      assert.equal((await get(operator[role]!, "/v1/ops/workspaces/all")).statusCode, 200);
    }
  });

  test("an operator cannot turn themselves off, and one who is turned off is out at once", async () => {
    const list = (await get(operator.owner!, "/v1/ops/operators")).json().operators as { id: string; email: string; active: boolean }[];
    const self = list.find((entry) => entry.email === emails.owner)!;
    assert.equal((await call("PATCH", operator.owner!, `/v1/ops/operators/${self.id}`, { disabled: true })).statusCode, 422);
    assert.equal((await call("PATCH", operator.owner!, `/v1/ops/operators/${self.id}`, { role: "readonly" })).statusCode, 422);

    const readonly = list.find((entry) => entry.email === emails.readonly)!;
    assert.equal((await call("PATCH", operator.owner!, `/v1/ops/operators/${readonly.id}`, { disabled: true })).statusCode, 204);
    assert.equal((await get(operator.readonly!, "/v1/ops/me")).statusCode, 401, "the open session stops");
    assert.equal((await app.inject({ method: "POST", url: "/v1/ops/session", payload: { email: emails.readonly, password: OPERATOR_PASSWORD } })).statusCode, 401);

    // What operators did is recorded under their own names.
    const entries = (await get(operator.owner!, "/v1/ops/audit")).json().entries as { action: string; by: string }[];
    assert.ok(entries.some((entry) => entry.action === "operator.changed" && entry.by === "Olu owner"));
    assert.ok(entries.some((entry) => entry.action === "operator.added" && entry.by === "Platform key"));
  });
});

describe("looking after workspaces", () => {
  test("the list and a workspace's page show its plan, people and setup, and none of what its customers wrote", async () => {
    const marker = `PRIVATE-${unique()}`;
    assert.equal((await ticket(a, marker)).statusCode, 201);
    const list = (await get(operator.admin!, "/v1/ops/workspaces/all")).json().workspaces as { id: string; name: string; plan: string; staff: number; tickets: number; open_tickets: number }[];
    const row = list.find((entry) => entry.id === a.workspaceId)!;
    // Made without a billing record, as the oldest workspaces were: no plan yet.
    assert.deepEqual([row.plan, row.staff, row.tickets, row.open_tickets], ["none", 2, 1, 1]);

    const page = await get(operator.admin!, `/v1/ops/workspaces/${a.workspaceId}`);
    assert.equal(page.statusCode, 200, page.body);
    const body = page.json();
    assert.deepEqual((body.people as { display_name: string; email: string; role: string }[]).map((person) => [person.display_name, person.email, person.role]), [
      ["Ngozi Admin", a.adminEmail, "admin"],
      ["Tunde Agent", a.agentEmail, "agent"],
    ]);
    assert.deepEqual([body.setup.applications, body.setup.slack, body.setup.custom_domain], [1, false, null]);
    assert.ok(!page.body.includes(marker), "no request, subject or body");
    assert.ok(!page.body.includes("Ada Customer") && !page.body.includes("@example.com"), "no customer");
    assert.equal((await get(operator.admin!, `/v1/ops/workspaces/${randomUUID()}`)).statusCode, 404);
  });

  test("a trial can be extended, with the reason kept, and the workspace sees that it was", async () => {
    const until = new Date(Date.now() + 45 * 86_400_000);
    assert.equal((await post(operator.finance!, `/v1/ops/workspaces/${a.workspaceId}/trial`, { ends_at: until.toISOString() })).statusCode, 400, "a reason is required");
    assert.equal((await post(operator.finance!, `/v1/ops/workspaces/${a.workspaceId}/trial`, { ends_at: new Date(Date.now() + 500 * 86_400_000).toISOString(), reason: "Too generous" })).statusCode, 422);
    assert.equal((await post(operator.finance!, `/v1/ops/workspaces/${a.workspaceId}/trial`, { ends_at: until.toISOString(), reason: "Pilot runs to the end of the quarter" })).statusCode, 204);
    const page = (await get(operator.finance!, `/v1/ops/workspaces/${a.workspaceId}`)).json();
    assert.equal(new Date(page.workspace.trial_ends_at).toISOString(), until.toISOString());
    assert.equal(page.workspace.plan, "trialing");
    assert.deepEqual([page.operator_actions[0].action, page.operator_actions[0].by, page.operator_actions[0].data.reason], ["workspace.trial_changed", "Olu finance", "Pilot runs to the end of the quarter"]);
    const audit = await get(a.admin, "/v1/admin/audit");
    assert.ok(audit.body.includes("billing.trial_changed"), "the workspace's own log says an operator changed it");
  });

  test("a suspended workspace is closed to its team and accepts nothing new; reinstated, it is as it was", async () => {
    assert.equal((await post(operator.admin!, `/v1/ops/workspaces/${b.workspaceId}/suspend`, {})).statusCode, 400, "a reason is required");
    assert.equal((await post(operator.admin!, `/v1/ops/workspaces/${b.workspaceId}/suspend`, { reason: "Sending spam through the reply address" })).statusCode, 204);

    // The session that was open is ended; a new one opens only onto a closed door.
    assert.equal((await get(b.admin, "/v1/staff/me")).statusCode, 401);
    const again = await app.inject({ method: "POST", url: "/v1/staff/sessions", payload: { workspace: b.slug, email: b.adminEmail, password: PASSWORD } });
    const closed = await get(cookieOf(again, "lxp_staff"), "/v1/staff/me");
    assert.deepEqual([closed.statusCode, closed.json().error.code], [403, "workspace_suspended"]);
    const refused = await ticket(b, "Let me in");
    assert.deepEqual([refused.statusCode, refused.json().error.code], [403, "workspace_suspended"]);
    // The other workspace carries on.
    assert.equal((await get(a.admin, "/v1/staff/me")).statusCode, 200);

    const row = ((await get(operator.admin!, "/v1/ops/workspaces/all")).json().workspaces as { id: string; suspended_at: string | null; suspended_reason: string | null }[]).find((entry) => entry.id === b.workspaceId)!;
    assert.equal(row.suspended_reason, "Sending spam through the reply address");

    assert.equal((await post(operator.admin!, `/v1/ops/workspaces/${b.workspaceId}/reinstate`)).statusCode, 204);
    b.admin = cookieOf(await app.inject({ method: "POST", url: "/v1/staff/sessions", payload: { workspace: b.slug, email: b.adminEmail, password: PASSWORD } }), "lxp_staff");
    assert.equal((await get(b.admin, "/v1/staff/me")).statusCode, 200);
    assert.equal((await ticket(b, "Back again")).statusCode, 201);
  });

  test("a workspace can be flagged and noted, which changes nothing for it", async () => {
    assert.equal((await call("PATCH", operator.admin!, `/v1/ops/workspaces/${a.workspaceId}`, { flagged: true, note: "Pilot customer. Talk to Chidi before changing anything." })).statusCode, 204);
    const page = (await get(operator.admin!, `/v1/ops/workspaces/${a.workspaceId}`)).json();
    assert.deepEqual([page.workspace?.flagged, page.workspace?.operator_note], [true, "Pilot customer. Talk to Chidi before changing anything."]);
    assert.ok(!(await get(a.admin, "/v1/staff/me")).body.includes("Pilot customer"), "the note is the operators' own");
  });
});

describe("people, money, growth and usage", () => {
  test("a person is found by part of their email, with their workspaces, and their sessions can be ended", async () => {
    const found = (await get(operator.support!, `/v1/ops/people?q=${encodeURIComponent(a.agentEmail.slice(0, 14))}`)).json().people as { staff_user_id: string; email: string; memberships: { workspace: string; role: string; active: boolean }[]; active_sessions: number }[];
    const person = found.find((entry) => entry.email === a.agentEmail)!;
    assert.deepEqual(person.memberships.map((membership) => [membership.role, membership.active]), [["agent", true]]);
    assert.equal(person.active_sessions, 1);

    assert.equal((await post(operator.support!, `/v1/ops/people/${person.staff_user_id}/end-sessions`, {})).statusCode, 400, "a reason is required");
    assert.equal((await post(operator.support!, `/v1/ops/people/${person.staff_user_id}/end-sessions`, { reason: "They reported a stolen laptop" })).json().ended, 1);
    assert.equal((await get(a.agent, "/v1/staff/me")).statusCode, 401);
    assert.equal((await get(a.admin, "/v1/staff/me")).statusCode, 200, "nobody else is signed out");
    assert.equal((await get(operator.support!, "/v1/ops/people?q=x")).statusCode, 400);
    // A search for % does not list everyone.
    assert.equal(((await get(operator.support!, "/v1/ops/people?q=%25%25")).json().people as unknown[]).length, 0);
  });

  test("money, growth and usage are totals and names, never content", async () => {
    const money = (await get(operator.finance!, "/v1/ops/money")).json();
    assert.ok(money.states.trialing >= 1);
    assert.ok(Array.isArray(money.by_currency) && Array.isArray(money.needs_attention));

    const growth = (await get(operator.admin!, "/v1/ops/growth?days=7")).json();
    assert.equal(growth.days.length, 7);
    assert.ok(growth.days.at(-1).workspaces >= 2, "the two made for this test, today");
    assert.ok(Array.isArray(growth.busiest) && Array.isArray(growth.quiet));

    const usage = (await get(operator.admin!, "/v1/ops/usage")).json().workspaces as { id: string; ai_calls: number; apps: number; slack_connected: boolean }[];
    assert.deepEqual([usage.find((entry) => entry.id === a.workspaceId)!.apps, usage.find((entry) => entry.id === a.workspaceId)!.slack_connected], [0, false]);
  });
});

describe("support access", () => {
  let support: string;
  let ticketId: string;
  const marker = `Refund for order ${unique()}`;

  before(async () => {
    ticketId = (await ticket(a, marker)).json().id;
  });

  test("an operator cannot look inside a workspace that has not allowed it", async () => {
    const tried = await post(operator.support!, `/v1/ops/workspaces/${a.workspaceId}/support-access`, { reason: "Customer asked us to look at their routing" });
    assert.deepEqual([tried.statusCode, tried.json().error.code], [403, "support_not_allowed"]);
    assert.equal((await post(operator.finance!, `/v1/ops/workspaces/${a.workspaceId}/support-access`, { reason: "Not their job to look" })).statusCode, 403);
    assert.equal((await call("PUT", a.agent, "/v1/admin/support-access", { hours: 4 })).statusCode, 401, "the agent was signed out above; and only an administrator may allow it");
  });

  test("once the workspace allows it, support looks for a set time, reads what an administrator reads, and can change nothing", async () => {
    assert.equal((await call("PUT", a.admin, "/v1/admin/support-access", { hours: 4 })).statusCode, 204);
    assert.equal((await post(operator.support!, `/v1/ops/workspaces/${a.workspaceId}/support-access`, { reason: "x" })).statusCode, 400, "a real reason is required");
    const started = await post(operator.support!, `/v1/ops/workspaces/${a.workspaceId}/support-access`, { reason: "Customer asked us to look at their routing", minutes: 30 });
    assert.equal(started.statusCode, 201, started.body);
    const minutes = (new Date(started.json().until).getTime() - Date.now()) / 60_000;
    assert.ok(minutes > 28 && minutes <= 30, `ends in thirty minutes, not ${minutes}`);
    support = cookieOf(started, "lxp_staff");

    const me = (await get(support, "/v1/staff/me")).json();
    assert.deepEqual([me.support, me.demo, me.display_name, me.role], [true, false, "LogaRelay support", "admin"]);
    const read = await get(support, `/v1/agent/tickets/${ticketId}`);
    assert.equal(read.statusCode, 200, read.body);
    assert.ok(read.body.includes(marker));
    assert.equal((await get(support, "/v1/admin/automations")).statusCode, 200, "settings can be read");

    for (const [method, url, payload] of [
      ["POST", `/v1/agent/tickets/${ticketId}/messages`, { body: "Support writing to a customer", visibility: "public" }],
      ["POST", `/v1/agent/tickets/${ticketId}/assign`, { assignee_id: null }],
      ["POST", "/v1/agent/channels", { name: `support-${unique()}` }],
      ["PUT", "/v1/admin/support-access", { hours: 72 }],
    ] as [Method, string, object][]) {
      const tried = await call(method, support, url, payload);
      assert.deepEqual([tried.statusCode, tried.json().error.code], [403, "support_read_only"], `${method} ${url}`);
    }
  });

  test("the support membership is not a member of the team: in no list, taking no seat", async () => {
    const people = await get(a.admin, "/v1/admin/people");
    assert.equal(people.statusCode, 200);
    assert.ok(people.body.includes("Tunde Agent") && !people.body.includes("LogaRelay support") && !people.body.includes("support.invalid"));
    assert.ok(!(await get(a.admin, "/v1/staff/members")).body.includes("LogaRelay support"));
    assert.ok(!(await get(a.admin, "/v1/agent/directory")).body.includes("LogaRelay support"));
    const row = ((await get(operator.admin!, "/v1/ops/workspaces/all")).json().workspaces as { id: string; staff: number }[]).find((entry) => entry.id === a.workspaceId)!;
    assert.equal(row.staff, 2);
    assert.ok(!(await get(operator.admin!, `/v1/ops/workspaces/${a.workspaceId}`)).body.includes("support.invalid"));
    // And nobody can sign in as it.
    assert.equal((await app.inject({ method: "POST", url: "/v1/staff/sessions", payload: { workspace: a.slug, email: `support+${a.workspaceId}@support.invalid`, password: "none" } })).statusCode, 401);
  });

  test("the workspace sees every look, by whom and why, and ends it by withdrawing permission", async () => {
    const seen = (await get(a.admin, "/v1/admin/support-access")).json();
    assert.ok(new Date(seen.allowed_until) > new Date());
    assert.deepEqual([seen.history[0].operator_name, seen.history[0].reason, seen.history[0].ended_at], ["Olu support", "Customer asked us to look at their routing", null]);
    assert.ok((await get(a.admin, "/v1/admin/audit")).body.includes("support.access_started"));

    assert.equal((await call("PUT", a.admin, "/v1/admin/support-access", { hours: 0 })).statusCode, 204);
    assert.equal((await get(support, "/v1/staff/me")).statusCode, 401, "the look ends at once");
    assert.ok((await get(a.admin, "/v1/admin/support-access")).json().history[0].ended_at !== null);
    assert.equal((await post(operator.support!, `/v1/ops/workspaces/${a.workspaceId}/support-access`, { reason: "Trying again after it was withdrawn" })).statusCode, 403);
  });

  test("permission that has run out is no permission, and an operator can end a look early", async () => {
    assert.equal((await call("PUT", a.admin, "/v1/admin/support-access", { hours: 1 })).statusCode, 204);
    const started = await post(operator.support!, `/v1/ops/workspaces/${a.workspaceId}/support-access`, { reason: "Second look, at their request", minutes: 120 });
    const minutes = (new Date(started.json().until).getTime() - Date.now()) / 60_000;
    assert.ok(minutes <= 60, "never longer than the workspace allowed");
    const cookie = cookieOf(started, "lxp_staff");
    assert.equal((await post(operator.support!, `/v1/ops/workspaces/${a.workspaceId}/support-access/end`)).json().ended, 1);
    assert.equal((await get(cookie, "/v1/staff/me")).statusCode, 401);

    await ownerPool.query("UPDATE workspaces SET support_access_until = now() - interval '1 minute' WHERE id = $1", [a.workspaceId]);
    assert.equal((await post(operator.support!, `/v1/ops/workspaces/${a.workspaceId}/support-access`, { reason: "After the permission ran out" })).statusCode, 403);
  });
});
