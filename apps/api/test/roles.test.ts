import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { createPool, loadRootEnv, requireEnv, type Pool } from "@logaxp/db";
import { loadConfig, type Config } from "../src/config.ts";
import { AGENT_PERMISSIONS, ALL_PERMISSIONS } from "../src/lib/permissions.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// Custom roles: what a role with fewer permissions than an agent cannot do,
// what a role with more can, that a changed role applies at once, and that no
// role reaches people, roles or another workspace.
// Needs a migrated database: pnpm db:up && pnpm db:migrate.

loadRootEnv();

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(5).toString("hex");

interface Fixture extends Provisioned {
  slug: string;
  apiKey: string;
  admin: string;
  /** Three agents: one will be made read-only, one given more, one left as an agent. */
  reader: string;
  manager: string;
  plain: string;
  ids: { reader: string; manager: string; plain: string; admin: string };
}
let config: Config;
let ownerPool: Pool;
let appPool: Pool;
let app: FastifyInstance;
let a: Fixture;
let b: Fixture;

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
const call = (method: Method, cookie: string, url: string, payload?: object) => app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
const status = async (method: Method, cookie: string, url: string, payload?: object) => (await call(method, cookie, url, payload)).statusCode;

async function provision(label: string): Promise<Fixture> {
  const suffix = randomBytes(4).toString("hex");
  const slug = `roles-${label}-${suffix}`;
  const email = (who: string) => `${who}-${suffix}@roles.test`;
  const apiKey = `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`;
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Roles ${label}`,
    ticketPrefix: label === "a" ? "RLA" : "RLB",
    staff: [
      { email: email("admin"), displayName: "Admin", role: "admin", password: PASSWORD },
      { email: email("reader"), displayName: "Reader", role: "agent", password: PASSWORD },
      { email: email("manager"), displayName: "Manager", role: "agent", password: PASSWORD },
      { email: email("plain"), displayName: "Plain", role: "agent", password: PASSWORD },
    ],
    application: { name: "Shop", slug: "shop", contextFields: [] },
    sandboxApiKey: apiKey,
    secretsKey: requireEnv("SECRETS_KEY"),
  });
  const cookie = async (who: string) => {
    const signIn = await app.inject({ method: "POST", url: "/v1/staff/sessions", payload: { workspace: slug, email: email(who), password: PASSWORD } });
    assert.equal(signIn.statusCode, 204, signIn.body);
    return `lxp_staff=${signIn.cookies.find((entry) => entry.name === "lxp_staff")!.value}`;
  };
  const id = (who: string) => provisioned.memberships[email(who)]!;
  return {
    ...provisioned,
    slug,
    apiKey,
    admin: await cookie("admin"),
    reader: await cookie("reader"),
    manager: await cookie("manager"),
    plain: await cookie("plain"),
    ids: { admin: id("admin"), reader: id("reader"), manager: id("manager"), plain: id("plain") },
  };
}

const me = async (cookie: string) => (await call("GET", cookie, "/v1/staff/me")).json() as { role: string; role_name: string; permissions: string[] };
const makeRole = async (fixture: Fixture, body: object) => {
  const made = await call("POST", fixture.admin, "/v1/admin/roles", body);
  assert.equal(made.statusCode, 201, made.body);
  return made.json().id as string;
};
const give = (fixture: Fixture, memberId: string, roleId: string | null) => call("PATCH", fixture.admin, `/v1/admin/members/${memberId}`, { custom_role_id: roleId });

let ticket: string;
let readOnly: string;
let deskManager: string;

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
  const created = await app.inject({
    method: "POST",
    url: "/v1/tickets",
    headers: { authorization: `Bearer ${a.apiKey}`, "idempotency-key": unique() },
    payload: { customer: { external_user_id: "user-1" }, subject: "A question", body: "Hello." },
  });
  ticket = created.json().id;
});

after(async () => {
  await app.close();
  await appPool.end();
  await ownerPool.end();
});

describe("the two built-in roles", () => {
  test("an administrator holds every permission and an agent the everyday ones, exactly as before", async () => {
    const admin = await me(a.admin);
    assert.deepEqual([admin.role, admin.role_name], ["admin", "Administrator"]);
    assert.deepEqual(admin.permissions, ALL_PERMISSIONS);
    const agent = await me(a.plain);
    assert.deepEqual([agent.role, agent.role_name], ["agent", "Agent"]);
    assert.deepEqual(agent.permissions, AGENT_PERMISSIONS);

    const listed = (await call("GET", a.admin, "/v1/admin/roles")).json();
    assert.deepEqual(listed.built_in.map((role: { name: string; members: number }) => [role.name, role.members]), [
      ["Administrator", 1],
      ["Agent", 3],
    ]);
    assert.deepEqual(listed.roles, []);
    assert.equal(listed.catalog.length, ALL_PERMISSIONS.length);
  });
});

describe("making roles", () => {
  test("administrators only, with a name of their own and permissions the application knows", async () => {
    assert.equal(await status("GET", a.plain, "/v1/admin/roles"), 403);
    assert.equal(await status("POST", a.plain, "/v1/admin/roles", { name: "Mine", permissions: ALL_PERMISSIONS }), 403);

    assert.equal(await status("POST", a.admin, "/v1/admin/roles", { name: "", permissions: [] }), 400);
    assert.equal(await status("POST", a.admin, "/v1/admin/roles", { name: "Odd", permissions: ["people.manage"] }), 400, "managing people cannot be granted");
    assert.equal(await status("POST", a.admin, "/v1/admin/roles", { name: "agent", permissions: [] }), 409, "a built-in name");

    readOnly = await makeRole(a, { name: "Read only", description: "Auditors and trainees.", permissions: [] });
    deskManager = await makeRole(a, { name: "Desk manager", permissions: ["requests.work", "settings.manage", "audit.view"] });
    assert.equal(await status("POST", a.admin, "/v1/admin/roles", { name: "read ONLY", permissions: [] }), 409);
  });
});

describe("a role with less than an agent", () => {
  test("a read-only person reads requests, articles and incidents, and can change none of them", async () => {
    assert.equal((await give(a, a.ids.reader, readOnly)).statusCode, 204);
    const now = await me(a.reader);
    assert.deepEqual([now.role, now.role_name, now.permissions], ["agent", "Read only", []]);

    // Reading is unchanged.
    assert.equal(await status("GET", a.reader, "/v1/agent/tickets"), 200);
    assert.equal(await status("GET", a.reader, `/v1/agent/tickets/${ticket}`), 200);
    assert.equal(await status("GET", a.reader, "/v1/agent/articles"), 200);
    assert.equal(await status("GET", a.reader, "/v1/agent/incidents"), 200);
    assert.equal(await status("GET", a.reader, "/v1/agent/organizations"), 200);

    // Every way of changing something is refused, and says why.
    const refused = await call("POST", a.reader, `/v1/agent/tickets/${ticket}/messages`, { body: "Hi", visibility: "public" });
    assert.equal(refused.statusCode, 403);
    assert.equal(refused.json().error.code, "permission_required");
    const changes: [Method, string, object?][] = [
      ["POST", `/v1/agent/tickets/${ticket}/messages`, { body: "A note", visibility: "internal" }],
      ["POST", `/v1/agent/tickets/${ticket}/claim`],
      ["POST", `/v1/agent/tickets/${ticket}/assign`, { assignee_id: a.ids.plain }],
      ["POST", `/v1/agent/tickets/${ticket}/resolve`, { resolution_reason: "Done" }],
      ["POST", `/v1/agent/tickets/${ticket}/ai/draft`],
      ["POST", "/v1/agent/saved-replies", { title: "Hello", body: "Hello" }],
      ["POST", "/v1/agent/articles", { title: "An article" }],
      ["POST", "/v1/agent/incidents", { title: "An incident" }],
      ["POST", "/v1/agent/organizations", { name: "A company" }],
      ["GET", "/v1/agent/reports"],
      ["GET", "/v1/admin/sla"],
    ];
    for (const [method, url, payload] of changes) assert.equal(await status(method, a.reader, url, payload ?? {}), 403, `${method} ${url}`);
    assert.equal((await call("GET", a.plain, `/v1/agent/tickets/${ticket}`)).json().messages.length, 1, "nothing was written");

    // An ordinary agent beside them is unaffected.
    assert.equal(await status("POST", a.plain, `/v1/agent/tickets/${ticket}/messages`, { body: "On it.", visibility: "public" }), 201);
    assert.equal(await status("GET", a.plain, "/v1/agent/reports"), 200);
  });
});

describe("a role with more than an agent", () => {
  test("it opens exactly what it grants, and neither people nor roles", async () => {
    assert.equal((await give(a, a.ids.manager, deskManager)).statusCode, 204);
    assert.equal((await me(a.manager)).role_name, "Desk manager");

    // Granted.
    assert.equal(await status("GET", a.manager, "/v1/admin/sla"), 200);
    assert.equal(await status("GET", a.manager, "/v1/admin/queues"), 200);
    assert.equal(await status("GET", a.manager, "/v1/admin/automations"), 200);
    assert.equal(await status("GET", a.manager, "/v1/admin/audit"), 200);
    assert.equal(await status("POST", a.manager, `/v1/agent/tickets/${ticket}/messages`, { body: "A note", visibility: "internal" }), 201);

    // Not granted.
    assert.equal(await status("GET", a.manager, "/v1/admin/applications"), 403);
    assert.equal(await status("GET", a.manager, "/v1/admin/webhooks"), 403);
    assert.equal(await status("GET", a.manager, "/v1/admin/billing"), 403);
    assert.equal(await status("GET", a.manager, "/v1/admin/usage"), 403);
    assert.equal(await status("GET", a.manager, "/v1/admin/retention"), 403);
    assert.equal(await status("GET", a.manager, "/v1/admin/exports"), 403);
    assert.equal(await status("POST", a.manager, "/v1/agent/articles", { title: "An article" }), 403, "a custom role is exactly its own list, not an agent's plus more");

    // Never grantable.
    assert.equal(await status("GET", a.manager, "/v1/admin/people"), 403);
    assert.equal(await status("PATCH", a.manager, `/v1/admin/members/${a.ids.plain}`, { role: "admin" }), 403);
    assert.equal(await status("GET", a.manager, "/v1/admin/roles"), 403);
    assert.equal(await status("PUT", a.manager, `/v1/admin/roles/${deskManager}`, { name: "Desk manager", permissions: ALL_PERMISSIONS }), 403, "nobody widens their own role");
  });

  test("changing a role applies to everyone who holds it on their next request", async () => {
    const change = (permissions: string[]) => call("PUT", a.admin, `/v1/admin/roles/${deskManager}`, { name: "Desk manager", permissions });
    assert.equal((await change(["requests.work", "settings.manage", "audit.view", "developer.manage"])).statusCode, 204);
    assert.equal(await status("GET", a.manager, "/v1/admin/applications"), 200);

    assert.equal((await change(["requests.work"])).statusCode, 204);
    assert.equal(await status("GET", a.manager, "/v1/admin/applications"), 403);
    assert.equal(await status("GET", a.manager, "/v1/admin/sla"), 403);
    assert.deepEqual((await me(a.manager)).permissions, ["requests.work"]);

    const log = await ownerPool.query<{ action: string; data: { granted?: string[]; withdrawn?: string[]; role?: string } }>(
      "SELECT action, data FROM audit_log WHERE workspace_id = $1 AND (action LIKE 'role.%' OR action = 'member.custom_role_changed') ORDER BY id",
      [a.workspaceId],
    );
    assert.deepEqual(log.rows.map((entry) => entry.action), ["role.created", "role.created", "member.custom_role_changed", "member.custom_role_changed", "role.updated", "role.updated"]);
    assert.deepEqual(log.rows[4]!.data.granted, ["developer.manage"]);
    assert.deepEqual(log.rows[5]!.data.withdrawn?.sort(), ["audit.view", "developer.manage", "settings.manage"]);
    assert.equal(log.rows[2]!.data.role, "Read only");
  });
});

describe("giving and taking roles away", () => {
  test("an administrator needs no custom role, and becoming one drops it", async () => {
    const refused = await give(a, a.ids.admin, readOnly);
    assert.equal(refused.statusCode, 422, refused.body);
    assert.equal((await give(a, a.ids.plain, "00000000-0000-4000-8000-000000000000")).statusCode, 404);

    assert.equal(await status("PATCH", a.admin, `/v1/admin/members/${a.ids.reader}`, { role: "admin" }), 204);
    assert.deepEqual((await me(a.reader)).permissions, ALL_PERMISSIONS);
    assert.equal((await ownerPool.query("SELECT 1 FROM staff_memberships WHERE id = $1 AND custom_role_id IS NULL", [a.ids.reader])).rowCount, 1);
    assert.equal(await status("PATCH", a.admin, `/v1/admin/members/${a.ids.reader}`, { role: "agent" }), 204);
    assert.equal((await me(a.reader)).role_name, "Agent", "back as an ordinary agent, not silently read-only again");
  });

  test("a role people still hold cannot be deleted, and a deleted role is gone", async () => {
    const held = await call("DELETE", a.admin, `/v1/admin/roles/${deskManager}`);
    assert.equal(held.statusCode, 409);
    assert.equal(held.json().error.code, "role_in_use");

    assert.equal((await give(a, a.ids.manager, null)).statusCode, 204);
    assert.deepEqual((await me(a.manager)).permissions, AGENT_PERMISSIONS);
    assert.equal(await status("DELETE", a.admin, `/v1/admin/roles/${deskManager}`), 204);
    assert.equal(await status("DELETE", a.admin, `/v1/admin/roles/${deskManager}`), 404);
    assert.equal((await give(a, a.ids.manager, deskManager)).statusCode, 404);
  });

  test("another workspace has its own roles and cannot use these", async () => {
    assert.deepEqual((await call("GET", b.admin, "/v1/admin/roles")).json().roles, []);
    assert.equal(await status("PUT", b.admin, `/v1/admin/roles/${readOnly}`, { name: "Taken", permissions: ALL_PERMISSIONS }), 404);
    assert.equal(await status("DELETE", b.admin, `/v1/admin/roles/${readOnly}`), 404);
    assert.equal((await give(b, b.ids.plain, readOnly)).statusCode, 404, "a role from another workspace cannot be handed out");
    assert.equal(await status("POST", b.admin, "/v1/admin/roles", { name: "Read only", permissions: [] }), 201, "the same name is free elsewhere");
    assert.equal(await status("GET", a.admin, "/v1/admin/roles"), 200);
    assert.equal((await call("GET", a.admin, "/v1/admin/roles")).json().roles.length, 1);
  });
});
