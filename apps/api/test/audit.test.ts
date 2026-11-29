import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { createPool, loadRootEnv, requireEnv, withWorkspace, type Pool } from "@logaxp/db";
import { loadConfig, type Config } from "../src/config.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// The audit log, as a security reviewer would test it: administrators can
// read, narrow and export it; nobody can change it; taking a copy is itself
// recorded; and one workspace never sees another's.
// Needs a migrated database: pnpm db:up && pnpm db:migrate.

loadRootEnv();

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;

interface Fixture extends Provisioned {
  slug: string;
  admin: string;
  agent: string;
  agentId: string;
}
let config: Config;
let ownerPool: Pool;
let appPool: Pool;
let app: FastifyInstance;
let a: Fixture;
let b: Fixture;

const get = (cookie: string, url: string) => app.inject({ method: "GET", url, headers: { cookie } });
const post = (cookie: string, url: string, payload: object) => app.inject({ method: "POST", url, headers: { cookie }, payload });

// A name a spreadsheet would run as a formula if it were written out as it is.
const FORMULA_NAME = "=SUM(1+1)";

async function provision(label: string): Promise<Fixture> {
  const suffix = randomBytes(4).toString("hex");
  const slug = `audit-${label}-${suffix}`;
  const emails = { admin: `admin-${suffix}@audit.test`, agent: `agent-${suffix}@audit.test` };
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Audit ${label}`,
    ticketPrefix: label === "a" ? "ADA" : "ADB",
    staff: [
      { email: emails.admin, displayName: "Admin", role: "admin", password: PASSWORD },
      { email: emails.agent, displayName: label === "a" ? FORMULA_NAME : "Agent", role: "agent", password: PASSWORD },
    ],
    application: { name: "Shop", slug: "shop", contextFields: [] },
    sandboxApiKey: `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`,
    secretsKey: requireEnv("SECRETS_KEY"),
  });
  const cookie = async (email: string) => {
    const signIn = await app.inject({ method: "POST", url: "/v1/staff/sessions", payload: { workspace: slug, email, password: PASSWORD } });
    assert.equal(signIn.statusCode, 204, signIn.body);
    return `lxp_staff=${signIn.cookies.find((entry) => entry.name === "lxp_staff")!.value}`;
  };
  return { ...provisioned, slug, admin: await cookie(emails.admin), agent: await cookie(emails.agent), agentId: provisioned.memberships[emails.agent]! };
}

interface Entry {
  id: string;
  action: string;
  actor_type: string;
  actor_name: string | null;
  data: Record<string, unknown>;
}
const log = async (fixture: Fixture, query = "") => {
  const response = await get(fixture.admin, `/v1/admin/audit${query}`);
  assert.equal(response.statusCode, 200, response.body);
  return response.json() as { entries: Entry[]; next: string | null; facets: { kinds: string[]; people: { id: string; name: string }[]; timezone: string } };
};
const actions = (entries: Entry[]) => entries.map((entry) => entry.action);
const today = () => new Date().toISOString().slice(0, 10);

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
  // Things worth a line in the log, by two different people.
  assert.equal((await post(a.agent, "/v1/agent/organizations", { name: "Acme Audit Ltd" })).statusCode, 201);
  assert.equal((await post(a.admin, "/v1/agent/incidents", { title: "Outage" })).statusCode, 201);
  assert.equal((await post(a.admin, "/v1/agent/articles", { title: "Refunds" })).statusCode, 201);
});

after(async () => {
  await app.close();
  await appPool.end();
  await ownerPool.end();
});

describe("reading the audit log", () => {
  test("administrators only", async () => {
    assert.equal((await get(a.agent, "/v1/admin/audit")).statusCode, 403);
    assert.equal((await get(a.agent, "/v1/admin/audit/export")).statusCode, 403);
    assert.equal((await app.inject({ method: "GET", url: "/v1/admin/audit" })).statusCode, 401);
    assert.equal((await app.inject({ method: "GET", url: "/v1/admin/audit/export" })).statusCode, 401);
  });

  test("newest first, with who did it, and it can be narrowed", async () => {
    const all = await log(a);
    assert.deepEqual(actions(all.entries).slice(0, 2), ["article.created", "organization.created"]);
    assert.ok(actions(all.entries).includes("staff.signed_in"));
    assert.ok(actions(all.entries).includes("workspace.provisioned"));
    const organization = all.entries.find((entry) => entry.action === "organization.created")!;
    assert.equal(organization.actor_name, FORMULA_NAME);
    assert.equal(organization.data.name, "Acme Audit Ltd");
    assert.equal(all.next, null);
    assert.ok(all.facets.kinds.includes("organization") && all.facets.kinds.includes("staff"));
    assert.deepEqual(all.facets.people.map((person) => person.name).sort(), ["=SUM(1+1)", "Admin"]);

    // By kind, by exact action, by person, by day.
    assert.deepEqual(actions((await log(a, "?action=organization")).entries), ["organization.created"]);
    assert.deepEqual([...new Set(actions((await log(a, "?action=staff.signed_in")).entries))], ["staff.signed_in"]);
    assert.deepEqual(actions((await log(a, `?actor=${a.agentId}`)).entries).sort(), ["organization.created", "staff.signed_in"]);
    assert.ok((await log(a, `?from=${today()}&to=${today()}`)).entries.length >= 5);
    assert.deepEqual((await log(a, "?from=2031-01-01")).entries, []);
    assert.deepEqual((await log(a, "?to=2020-01-01")).entries, []);
    // A kind is a whole word: "staff" does not also mean "staff_anything", and a wildcard is not one.
    assert.deepEqual((await log(a, "?action=organizatio")).entries, []);

    assert.equal((await get(a.admin, "/v1/admin/audit?from=2031-02-01&to=2031-01-01")).statusCode, 422);
    assert.equal((await get(a.admin, "/v1/admin/audit?action=%25")).statusCode, 400);
    assert.equal((await get(a.admin, "/v1/admin/audit?actor=someone")).statusCode, 400);
  });

  test("a long log comes a page at a time", async () => {
    await ownerPool.query(
      `INSERT INTO audit_log (workspace_id, actor_type, action, data)
       SELECT $1, 'system', 'test.filler', jsonb_build_object('n', n) FROM generate_series(1, 150) n`,
      [a.workspaceId],
    );
    const first = await log(a, "?action=test");
    assert.equal(first.entries.length, 100);
    assert.equal(first.entries[0]!.data.n, 150);
    assert.ok(first.next);
    const second = await log(a, `?action=test&before=${first.next}`);
    assert.equal(second.entries.length, 50);
    assert.equal(second.entries.at(-1)!.data.n, 1);
    assert.equal(second.next, null);
  });
});

describe("taking a copy", () => {
  test("the export is CSV, oldest first, safe to open in a spreadsheet, and is itself recorded", async () => {
    const response = await get(a.admin, `/v1/admin/audit/export?action=organization&from=${today()}`);
    assert.equal(response.statusCode, 200, response.body);
    assert.match(response.headers["content-type"] as string, /^text\/csv/);
    assert.match(response.headers["content-disposition"] as string, /attachment; filename="audit-log-from-\d{4}-\d{2}-\d{2}\.csv"/);

    const lines = response.body.trimEnd().split("\r\n");
    assert.equal(lines[0], "entry,time_utc,actor_type,actor,actor_id,action,target_type,target_id,details");
    assert.equal(lines.length, 2);
    const row = lines[1]!;
    assert.match(row, /^\d+,\d{4}-\d{2}-\d{2}T[\d:.]+Z,staff,'=SUM\(1\+1\),/, "a name that looks like a formula is written as text");
    assert.ok(row.includes(',organization.created,organization,'));
    assert.ok(row.endsWith('"{""name"":""Acme Audit Ltd"",""domains"":[]}"'), row);

    const whole = (await get(a.admin, "/v1/admin/audit/export")).body.trimEnd().split("\r\n");
    assert.ok(whole.length > 150);
    assert.ok(whole[1]!.includes("workspace.provisioned"), "the oldest entry comes first");

    const latest = (await log(a)).entries.slice(0, 2);
    assert.deepEqual(actions(latest), ["audit.exported", "audit.exported"]);
    assert.equal(latest[0]!.actor_name, "Admin");
    assert.equal(latest[1]!.data.entries, 1);
    assert.equal(latest[1]!.data.action, "organization");
  });
});

describe("what a reviewer would try", () => {
  test("the application cannot change or remove an entry", async () => {
    const attempt = (sql: string) => withWorkspace(appPool, a.workspaceId, (tx) => tx.query(sql));
    await assert.rejects(attempt("UPDATE audit_log SET action = 'nothing.happened'"), /permission denied/);
    await assert.rejects(attempt("DELETE FROM audit_log"), /permission denied/);
    await assert.rejects(attempt("TRUNCATE audit_log"), /permission denied/);
  });

  test("one workspace never reads another's log", async () => {
    const theirs = await log(b);
    assert.ok(theirs.entries.length >= 3);
    assert.ok(!JSON.stringify(theirs).includes("Acme Audit Ltd"));
    assert.ok(!actions(theirs.entries).includes("test.filler"));
    assert.deepEqual(theirs.facets.people.map((person) => person.name).sort(), ["Admin", "Agent"]);
    // Asking for another workspace's person finds nothing rather than their entries.
    assert.deepEqual((await log(b, `?actor=${a.agentId}`)).entries, []);
    const copy = (await get(b.admin, "/v1/admin/audit/export")).body;
    assert.ok(!copy.includes("Acme Audit Ltd") && !copy.includes("SUM("));
  });
});
