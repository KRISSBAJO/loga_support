import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { createPool, loadRootEnv, requireEnv, type Pool } from "@logaxp/db";
import { loadConfig, type Config } from "../src/config.ts";
import { createStaffSession } from "../src/lib/auth.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// Directory sync: a company's identity provider adds people to the team and
// takes them off it, with a token of its own and nothing more than that.
// Needs a migrated database: pnpm db:up && pnpm db:migrate.

loadRootEnv();

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(4).toString("hex");
const SCIM = "/v1/scim/v2";

interface Fixture extends Provisioned {
  slug: string;
  admin: string;
  agent: string;
  adminId: string;
  agentId: string;
  token: string;
}
let config: Config;
let ownerPool: Pool;
let appPool: Pool;
let app: FastifyInstance;
let a: Fixture;
let b: Fixture;

const staff = (method: "GET" | "POST" | "DELETE", cookie: string, url: string) => app.inject({ method, url, headers: { cookie } });
/** A call as the identity provider makes it: its token, and its own kind of JSON. */
const scim = (token: string | null, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: object) =>
  app.inject({
    method,
    url: `${SCIM}${path}`,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/scim+json" } : {}) },
    ...(body ? { payload: JSON.stringify(body) } : {}),
  });
const person = (email: string, extra: object = {}) => ({
  schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
  userName: email,
  name: { givenName: "Ada", familyName: "Obi" },
  emails: [{ value: email, primary: true }],
  active: true,
  ...extra,
});
const row = async (id: string) =>
  (await ownerPool.query<{ role: string; active: boolean; display_name: string; scim_managed: boolean; scim_external_id: string | null }>(
    "SELECT role, deactivated_at IS NULL AS active, display_name, scim_managed, scim_external_id FROM staff_memberships WHERE id = $1",
    [id],
  )).rows[0]!;

async function provision(label: string): Promise<Fixture> {
  const suffix = unique();
  const slug = `scim-${label}-${suffix}`;
  const emails = { admin: `admin-${suffix}@scim.test`, agent: `agent-${suffix}@scim.test` };
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Scim ${label}`,
    ticketPrefix: label === "a" ? "SCA" : "SCB",
    staff: [
      { email: emails.admin, displayName: "Admin", role: "admin", password: PASSWORD },
      { email: emails.agent, displayName: "Agent", role: "agent", password: PASSWORD },
    ],
    application: { name: "App", slug: "app", contextFields: [] },
    sandboxApiKey: `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`,
    secretsKey: requireEnv("SECRETS_KEY"),
  });
  const cookie = async (email: string) => {
    const entered = await app.inject({ method: "POST", url: "/v1/staff/sessions", payload: { workspace: slug, email, password: PASSWORD } });
    assert.equal(entered.statusCode, 204, entered.body);
    return `lxp_staff=${entered.cookies.find((entry) => entry.name === "lxp_staff")!.value}`;
  };
  const admin = await cookie(emails.admin);
  const made = await staff("POST", admin, "/v1/admin/scim/token");
  assert.equal(made.statusCode, 200, made.body);
  return { ...provisioned, slug, admin, agent: await cookie(emails.agent), adminId: provisioned.memberships[emails.admin]!, agentId: provisioned.memberships[emails.agent]!, token: made.json().secret };
}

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
  await app?.close();
  await appPool?.end();
  await ownerPool?.end();
});

describe("the directory's token", () => {
  test("is an administrator's to make, shown once, and replaced by a new one", async () => {
    assert.equal((await staff("GET", a.agent, "/v1/admin/scim")).statusCode, 403);
    assert.equal((await staff("POST", a.agent, "/v1/admin/scim/token")).statusCode, 403);

    assert.match(a.token, /^lxp_scim_/);
    const overview = (await staff("GET", a.admin, "/v1/admin/scim")).json();
    assert.equal(overview.base_url, `${config.webOrigin}${SCIM}`);
    assert.ok(overview.token.created_at);
    assert.doesNotMatch(JSON.stringify(overview), /lxp_scim_/, "the token is never shown again");
    const stored = await ownerPool.query<{ token_hash: string }>("SELECT token_hash FROM scim_tokens WHERE workspace_id = $1", [a.workspaceId]);
    assert.notEqual(stored.rows[0]!.token_hash, a.token);

    const old = a.token;
    a.token = (await staff("POST", a.admin, "/v1/admin/scim/token")).json().secret;
    assert.equal((await scim(old, "GET", "/Users")).statusCode, 401, "the old token stops working at once");
    assert.equal((await scim(a.token, "GET", "/Users")).statusCode, 200);
  });

  test("is needed for everything, and reaches one workspace only", async () => {
    for (const token of [null, "nonsense", `lxp_scim_${"x".repeat(43)}`]) {
      const refused = await scim(token, "GET", "/Users");
      assert.equal(refused.statusCode, 401);
      assert.deepEqual(refused.json().schemas, ["urn:ietf:params:scim:api:messages:2.0:Error"]);
      assert.equal(refused.json().status, "401");
    }
    const mine = (await scim(a.token, "GET", "/Users")).json();
    assert.equal(mine.totalResults, 2);
    assert.deepEqual(mine.Resources.map((entry: { id: string }) => entry.id).sort(), [a.adminId, a.agentId].sort());
    // Another workspace's person does not exist for this token.
    assert.equal((await scim(a.token, "GET", `/Users/${b.agentId}`)).statusCode, 404);
    assert.equal((await scim(a.token, "PATCH", `/Users/${b.agentId}`, { Operations: [{ op: "replace", value: { active: false } }] })).statusCode, 404);
    assert.equal((await row(b.agentId)).active, true);

    const about = await scim(a.token, "GET", "/ServiceProviderConfig");
    assert.equal(about.json().patch.supported, true);
    assert.match(String(about.headers["content-type"]), /application\/scim\+json/);
  });
});

describe("the directory adds people", () => {
  const email = `ada-${unique()}@acme.example`;
  let id: string;

  test("as agents, who are then on the team", async () => {
    const created = await scim(a.token, "POST", "/Users", person(email, { externalId: "00u-ada" }));
    assert.equal(created.statusCode, 201, created.body);
    const user = created.json();
    id = user.id;
    assert.deepEqual([user.userName, user.displayName, user.active, user.externalId], [email, "Ada Obi", true, "00u-ada"]);
    assert.equal(created.headers.location, `${config.webOrigin}${SCIM}/Users/${id}`);
    assert.deepEqual(await row(id), { role: "agent", active: true, display_name: "Ada Obi", scim_managed: true, scim_external_id: "00u-ada" });
    assert.equal((await staff("GET", a.admin, "/v1/admin/scim")).json().managed, 1);

    // Not in any other workspace.
    assert.equal((await scim(b.token, "GET", `/Users?filter=${encodeURIComponent(`userName eq "${email}"`)}`)).json().totalResults, 0);
  });

  test("once: a second time is a conflict, and what is not an email address is refused", async () => {
    const again = await scim(a.token, "POST", "/Users", person(email));
    assert.equal(again.statusCode, 409);
    assert.equal(again.json().scimType, "uniqueness");
    const bad = await scim(a.token, "POST", "/Users", { userName: "ada", name: { givenName: "Ada" } });
    assert.equal(bad.statusCode, 400);
    assert.equal(bad.json().scimType, "invalidValue");
  });

  test("and can be found again by email or by the directory's own identifier", async () => {
    const find = async (filter: string) => (await scim(a.token, "GET", `/Users?filter=${encodeURIComponent(filter)}`)).json();
    assert.deepEqual((await find(`userName eq "${email.toUpperCase()}"`)).Resources.map((entry: { id: string }) => entry.id), [id]);
    assert.deepEqual((await find('externalId eq "00u-ada"')).Resources.map((entry: { id: string }) => entry.id), [id]);
    assert.equal((await find('userName eq "nobody@acme.example"')).totalResults, 0);
    const unsupported = await scim(a.token, "GET", `/Users?filter=${encodeURIComponent('title co "manager"')}`);
    assert.equal(unsupported.statusCode, 400);
    assert.equal(unsupported.json().scimType, "invalidFilter");

    const page = (await scim(a.token, "GET", "/Users?startIndex=2&count=1")).json();
    assert.deepEqual([page.totalResults, page.startIndex, page.itemsPerPage, page.Resources.length], [3, 2, 1, 1]);
  });

  test("it renames them, and cannot change their email address", async () => {
    const renamed = await scim(a.token, "PUT", `/Users/${id}`, person(email, { name: { givenName: "Adaeze", familyName: "Obi" } }));
    assert.equal(renamed.statusCode, 200, renamed.body);
    assert.equal(renamed.json().displayName, "Adaeze Obi");
    const moved = await scim(a.token, "PUT", `/Users/${id}`, person("someone-else@acme.example"));
    assert.equal(moved.statusCode, 400);
    assert.equal(moved.json().scimType, "mutability");
    assert.equal((await scim(a.token, "PATCH", `/Users/${id}`, { Operations: [{ op: "replace", path: "displayName", value: "Ada O." }] })).json().displayName, "Ada O.");
  });

  test("removing them in the directory removes them here at once and signs them out", async () => {
    const user = await ownerPool.query<{ staff_user_id: string }>("SELECT staff_user_id FROM staff_memberships WHERE id = $1", [id]);
    const session = await createStaffSession(appPool, { staffUserId: user.rows[0]!.staff_user_id, workspaceId: a.workspaceId, membershipId: id });
    const cookie = `lxp_staff=${session.token}`;
    assert.equal((await staff("GET", cookie, "/v1/staff/me")).statusCode, 200);

    // As Okta says it.
    const off = await scim(a.token, "PATCH", `/Users/${id}`, { schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"], Operations: [{ op: "replace", value: { active: false } }] });
    assert.equal(off.statusCode, 200, off.body);
    assert.equal(off.json().active, false);
    assert.equal((await staff("GET", cookie, "/v1/staff/me")).statusCode, 401);
    assert.equal((await row(id)).active, false);

    // As Microsoft Entra says it: a path, and the word as text.
    const on = await scim(a.token, "PATCH", `/Users/${id}`, { Operations: [{ op: "Replace", path: "active", value: "True" }] });
    assert.equal(on.json().active, true);
    assert.equal((await staff("GET", cookie, "/v1/staff/me")).statusCode, 401, "restoring them does not bring an old session back");

    assert.equal((await scim(a.token, "DELETE", `/Users/${id}`)).statusCode, 204);
    assert.equal((await row(id)).active, false);
    assert.equal((await scim(a.token, "GET", `/Users/${id}`)).json().active, false, "still known, so the directory can restore them");
    assert.equal((await scim(a.token, "DELETE", "/Users/not-an-id")).statusCode, 404);

    const audit = await ownerPool.query<{ action: string; by: string }>(
      "SELECT action, data->>'by' AS by FROM audit_log WHERE workspace_id = $1 AND target_id = $2 ORDER BY id",
      [a.workspaceId, id],
    );
    assert.deepEqual(audit.rows.map((entry) => entry.action), ["staff.provisioned", "member.removed", "member.restored", "member.removed"]);
    assert.ok(audit.rows.every((entry) => entry.by === "directory sync"));
  });
});

describe("what the directory cannot do", () => {
  test("it cannot remove the workspace's last administrator, or make one", async () => {
    const refused = await scim(a.token, "PATCH", `/Users/${a.adminId}`, { Operations: [{ op: "replace", value: { active: false } }] });
    assert.equal(refused.statusCode, 400);
    assert.match(refused.json().detail, /last administrator/);
    assert.equal((await scim(a.token, "DELETE", `/Users/${a.adminId}`)).statusCode, 400);
    assert.equal((await row(a.adminId)).active, true);
    // An agent who was invited by hand can be removed by it: the directory is in charge of who is on the team.
    assert.equal((await scim(a.token, "PATCH", `/Users/${a.agentId}`, { Operations: [{ op: "replace", value: { active: false } }] })).json().active, false);

    // Whatever it sends about roles is ignored.
    const made = await scim(a.token, "POST", "/Users", { ...person(`boss-${unique()}@acme.example`), roles: [{ value: "admin" }], userType: "admin" });
    assert.equal(made.statusCode, 201);
    assert.equal((await row(made.json().id)).role, "agent");
  });

  test("switching it off stops the token; the people it added stay", async () => {
    assert.equal((await staff("DELETE", a.admin, "/v1/admin/scim")).statusCode, 204);
    assert.equal((await scim(a.token, "GET", "/Users")).statusCode, 401);
    assert.equal((await staff("GET", a.admin, "/v1/admin/scim")).json().token, null);
    assert.ok((await ownerPool.query("SELECT 1 FROM staff_memberships WHERE workspace_id = $1 AND scim_managed", [a.workspaceId])).rowCount! >= 2);
    // The other workspace's token is untouched.
    assert.equal((await scim(b.token, "GET", "/Users")).statusCode, 200);
  });
});
