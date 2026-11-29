import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { createPool, loadRootEnv, requireEnv, type Pool } from "@logaxp/db";
import { loadConfig, type Config } from "../src/config.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// Customer organizations: how a request finds its company (the application
// names it, the sender's email domain, or an agent), what the team sees, and
// that none of it crosses to another workspace or the employee desk.
// Needs a migrated database: pnpm db:up && pnpm db:migrate.

loadRootEnv();

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(5).toString("hex");

interface Fixture extends Provisioned {
  slug: string;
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

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
const staff = (method: Method, cookie: string, url: string, payload?: object, desk?: "customer" | "employee") =>
  app.inject({ method, url, headers: { cookie, ...(desk ? { "x-desk": desk } : {}) }, ...(payload ? { payload } : {}) });

async function provision(label: string): Promise<Fixture> {
  const suffix = randomBytes(4).toString("hex");
  const slug = `org-${label}-${suffix}`;
  const emails = { admin: `admin-${suffix}@org.test`, agent: `agent-${suffix}@org.test` };
  const apiKey = `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`;
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Orgs ${label}`,
    ticketPrefix: label === "a" ? "ORA" : "ORB",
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
  return { ...provisioned, slug, apiKey, admin: await cookie(emails.admin), agent: await cookie(emails.agent) };
}

/** A request from one of the company's users, as its backend sends it. */
async function open(fixture: Fixture, email: string, organization?: { external_id: string; name: string }): Promise<string> {
  const created = await app.inject({
    method: "POST",
    url: "/v1/tickets",
    headers: { authorization: `Bearer ${fixture.apiKey}`, "idempotency-key": unique() },
    payload: {
      customer: { external_user_id: `user-${email}`, email, name: email.split("@")[0], ...(organization ? { organization } : {}) },
      subject: "Invoice question",
      body: "Could you resend last month's invoice?",
    },
  });
  assert.equal(created.statusCode, 201, created.body);
  return created.json().id;
}

const detail = async (fixture: Fixture, id: string) => (await staff("GET", fixture.agent, `/v1/agent/tickets/${id}`)).json();
const organization = async (fixture: Fixture, id: string) => (await staff("GET", fixture.agent, `/v1/agent/organizations/${id}`)).json();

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

let acme: string;

describe("setting up an organization", () => {
  test("a name, its email domains and notes, each checked", async () => {
    const create = (body: object) => staff("POST", a.agent, "/v1/agent/organizations", body);
    assert.equal((await create({ name: "" })).statusCode, 400);
    assert.equal((await create({ name: "Everyone", domains: ["gmail.com"] })).json().error.code, "public_domain");
    assert.equal((await create({ name: "Typo", domains: ["not a domain"] })).json().error.code, "invalid_domain");

    const made = await create({ name: "Acme", domains: [" @Acme.com ", "acme.com", "acme.co.uk"], notes: "Renewal in March." });
    assert.equal(made.statusCode, 201, made.body);
    acme = made.json().id;
    assert.deepEqual(made.json().domains, ["acme.com", "acme.co.uk"], "tidied and without repeats");
    assert.equal(made.json().people, 0);

    assert.equal((await create({ name: "acme" })).json().error.code, "name_taken");
    const clash = await create({ name: "Acme Europe", domains: ["acme.co.uk"] });
    assert.equal(clash.statusCode, 409);
    assert.equal(clash.json().error.code, "domain_taken");
    assert.equal((await staff("GET", a.agent, "/v1/agent/organizations")).json().organizations.length, 1, "a refused organization is not left behind");
  });
});

describe("how a request finds its organization", () => {
  test("by the sender's email domain, and others are left alone", async () => {
    const first = await open(a, "dana@acme.com");
    const second = await open(a, "eli@acme.co.uk");
    const outsider = await open(a, "sam@elsewhere.example");

    assert.deepEqual((await detail(a, first)).organization, { id: acme, name: "Acme", notes: "Renewal in March.", other_open: 1 });
    assert.equal((await detail(a, second)).organization.name, "Acme");
    assert.equal((await detail(a, outsider)).organization, null);

    const seen = await organization(a, acme);
    assert.equal(seen.people, 2);
    assert.equal(seen.open_requests, 2);
    assert.deepEqual(seen.members.map((person: { email: string }) => person.email).sort(), ["dana@acme.com", "eli@acme.co.uk"]);
    assert.equal(seen.recent.length, 2);
  });

  test("people who wrote in before their domain was listed are placed when it is", async () => {
    const early = await open(a, "kim@globex.io");
    assert.equal((await detail(a, early)).organization, null);

    const globex = await staff("POST", a.agent, "/v1/agent/organizations", { name: "Globex", domains: ["globex.io"] });
    assert.equal(globex.statusCode, 201, globex.body);
    assert.equal(globex.json().people, 1);
    assert.equal(globex.json().requests, 1);
    assert.equal((await detail(a, early)).organization.name, "Globex");

    // Adding a domain later does the same.
    const late = await open(a, "lee@globex.co");
    const widened = await staff("PATCH", a.agent, `/v1/agent/organizations/${globex.json().id}`, { domains: ["globex.io", "globex.co"] });
    assert.equal(widened.statusCode, 200, widened.body);
    assert.equal(widened.json().people, 2);
    assert.equal((await detail(a, late)).organization.name, "Globex");
  });

  test("the connected application can name the company itself", async () => {
    const first = await open(a, "pat@personal.example", { external_id: "cust_77", name: "Initech" });
    const second = await open(a, "ray@other.example", { external_id: "cust_77", name: "Initech Ltd" });
    const one = (await detail(a, first)).organization;
    assert.equal(one.name, "Initech");
    assert.equal((await detail(a, second)).organization.id, one.id, "the same id is the same company, whatever it is called");
    assert.equal((await organization(a, one.id)).people, 2);

    // What the application says outranks the email domain.
    const moved = await open(a, "dana@acme.com", { external_id: "cust_77", name: "Initech" });
    assert.equal((await detail(a, moved)).organization.id, one.id);
    assert.equal((await organization(a, acme)).people, 1);

    // A company the team already has by that name is kept apart, not merged by guesswork.
    const twin = await open(a, "zed@third.example", { external_id: "cust_9", name: "Acme" });
    assert.equal((await detail(a, twin)).organization.name, "Acme (cust_9)");
  });

  test("an agent can move a customer, and their requests go with them", async () => {
    const id = await open(a, "sam@elsewhere.example");
    const contact = (await detail(a, id)).contact_id;
    const set = (organizationId: string | null, cookie = a.agent) => staff("PUT", cookie, `/v1/agent/contacts/${contact}/organization`, { organization_id: organizationId });

    assert.equal((await set(acme)).statusCode, 204);
    assert.equal((await detail(a, id)).organization.name, "Acme");
    const all = await ownerPool.query("SELECT 1 FROM tickets WHERE contact_id = $1 AND organization_id = $2", [contact, acme]);
    assert.equal(all.rowCount, 2, "their earlier request moved too");

    assert.equal((await set(null)).statusCode, 204);
    assert.equal((await detail(a, id)).organization, null);
    assert.equal((await set("00000000-0000-4000-8000-000000000000")).statusCode, 404);
    assert.equal((await set(acme, b.agent)).statusCode, 404, "another workspace cannot touch this customer");
  });
});

describe("working with organizations", () => {
  test("searching, renaming, and reporting by organization", async () => {
    const found = (await staff("GET", a.agent, "/v1/agent/organizations?q=globex.co")).json().organizations;
    assert.deepEqual(found.map((item: { name: string }) => item.name), ["Globex"]);
    assert.equal((await staff("GET", a.agent, "/v1/agent/organizations?q=%25")).json().organizations.length, 0, "a wildcard is just a character");

    const renamed = await staff("PATCH", a.agent, `/v1/agent/organizations/${acme}`, { name: "Acme Corp", notes: null });
    assert.equal(renamed.json().name, "Acme Corp");
    assert.equal(renamed.json().notes, null);
    assert.deepEqual(renamed.json().domains, ["acme.com", "acme.co.uk"], "what was not sent is kept");
    assert.equal((await staff("PATCH", a.agent, `/v1/agent/organizations/${acme}`, { name: "Globex" })).json().error.code, "name_taken");

    const report = (await staff("GET", a.agent, "/v1/agent/reports")).json();
    const byName = Object.fromEntries(report.by_organization.map((slice: { name: string; requests: number }) => [slice.name, slice.requests]));
    assert.equal(byName["Globex"], 2);
    assert.equal(byName["Initech"], 4, "two people named by the application, and both of the requests of the one who moved");
    assert.ok(!("null" in byName), "requests from people in no organization are not a slice");
  });

  test("only an administrator deletes, and the people and requests stay", async () => {
    const globex = (await staff("GET", a.agent, "/v1/agent/organizations?q=Globex")).json().organizations[0];
    assert.equal((await staff("DELETE", a.agent, `/v1/agent/organizations/${globex.id}`)).statusCode, 403);
    assert.equal((await staff("DELETE", a.admin, `/v1/agent/organizations/${globex.id}`)).statusCode, 204);
    assert.equal((await staff("GET", a.agent, `/v1/agent/organizations/${globex.id}`)).statusCode, 404);
    const kept = await ownerPool.query("SELECT count(*)::int AS n FROM tickets t JOIN contacts c ON c.id = t.contact_id WHERE c.email LIKE '%@globex.%' AND t.organization_id IS NULL AND t.workspace_id = $1", [a.workspaceId]);
    assert.equal(kept.rows[0].n, 2);
  });

  test("another workspace and the employee desk have none of it", async () => {
    assert.deepEqual((await staff("GET", b.agent, "/v1/agent/organizations")).json().organizations, []);
    assert.equal((await staff("GET", b.agent, `/v1/agent/organizations/${acme}`)).statusCode, 404);
    assert.equal((await staff("PATCH", b.admin, `/v1/agent/organizations/${acme}`, { name: "Taken" })).statusCode, 404);
    assert.equal((await staff("DELETE", b.admin, `/v1/agent/organizations/${acme}`)).statusCode, 404);

    // The same domain and the same application id mean nothing across workspaces.
    const theirs = await open(b, "dana@acme.com");
    assert.equal((await detail(b, theirs)).organization, null);
    assert.equal((await staff("POST", b.agent, "/v1/agent/organizations", { name: "Acme", domains: ["acme.com"] })).statusCode, 201);
    assert.equal((await organization(a, acme)).name, "Acme Corp");

    assert.equal((await staff("POST", a.admin, "/v1/admin/employee-desk/enable")).statusCode, 204);
    assert.equal((await staff("GET", a.admin, "/v1/agent/organizations", undefined, "employee")).statusCode, 404);
    assert.equal((await app.inject({ method: "GET", url: "/v1/agent/organizations" })).statusCode, 401);
  });
});
