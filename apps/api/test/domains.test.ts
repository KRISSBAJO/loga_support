import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { createPool, loadRootEnv, requireEnv, type Pool } from "@logaxp/db";
import { sendSignInLink } from "../../worker/src/sendSignInLink.ts";
import type { OutboundEmail } from "../../worker/src/email.ts";
import { loadConfig, type Config } from "../src/config.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// Custom domains: a name serves nothing until the workspace has shown it is
// theirs, one name serves one workspace, and links follow it once it does.
// Needs a migrated database: pnpm db:up && pnpm db:migrate.

loadRootEnv();

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(5).toString("hex");

/** DNS, as the test says it is. A name with no entry does not exist. */
const dns = new Map<string, string[][]>();
const lookup = async (name: string) => {
  const found = dns.get(name);
  if (!found) throw Object.assign(new Error("queryTxt ENOTFOUND"), { code: "ENOTFOUND" });
  return found;
};

interface Fixture extends Provisioned {
  slug: string;
  apiKey: string;
  host: string;
  admin: string;
  agent: string;
}
let config: Config;
let ownerPool: Pool;
let appPool: Pool;
let app: FastifyInstance;
let a: Fixture;
let b: Fixture;
const name = `help.acme-${unique()}.example`;

const call = (method: "GET" | "PUT" | "POST" | "DELETE", cookie: string, url: string, payload?: object) =>
  app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
const info = (host: string) => app.inject({ url: "/v1/portal/info", headers: { host } });
const record = (overview: { domain: { records: { type: string; name: string; value: string }[] } }, type: string) =>
  overview.domain.records.find((entry) => entry.type === type)!;

async function provision(label: string): Promise<Fixture> {
  const suffix = randomBytes(4).toString("hex");
  const slug = `dom-${label}-${suffix}`;
  const emails = { admin: `admin-${suffix}@dom.test`, agent: `agent-${suffix}@dom.test` };
  const apiKey = `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`;
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Domain ${label}`,
    ticketPrefix: label === "a" ? "DMA" : "DMB",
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

before(async () => {
  config = {
    ...loadConfig(),
    rateLimits: { global: 100_000, signIn: 100_000, createTicket: 100_000, portalSignIn: 100_000, upload: 100_000, signup: 100_000, ai: 100_000 },
  };
  ownerPool = createPool(requireEnv("DATABASE_OWNER_URL"));
  appPool = createPool(requireEnv("DATABASE_APP_URL"));
  app = await buildApp(appPool, config, { txtLookup: lookup });
  a = await provision("a");
  b = await provision("b");
});

after(async () => {
  await app?.close();
  await appPool?.end();
  await ownerPool?.end();
});

describe("custom domains", () => {
  test("a workspace starts with none, and only someone who manages settings may look", async () => {
    const none = await call("GET", a.admin, "/v1/admin/domain");
    assert.equal(none.statusCode, 200, none.body);
    assert.equal(none.json().domain, null);
    assert.equal(none.json().default_url, `${config.portalScheme}://${a.host}`);

    assert.equal((await call("GET", a.agent, "/v1/admin/domain")).statusCode, 403);
    assert.equal((await call("PUT", a.agent, "/v1/admin/domain", { hostname: name })).statusCode, 403);
    assert.equal((await call("POST", a.admin, "/v1/admin/domain/verify")).statusCode, 404);
  });

  test("a name that is not a domain, or is one of this service's own, is refused", async () => {
    const own = config.portalBaseDomain.replace(/:\d+$/, "");
    for (const hostname of ["https://help.acme.example", "help.acme.example/support", "acme", "help..example", "10.0.0.1", `evil.${own}`, own]) {
      const refused = await call("PUT", a.admin, "/v1/admin/domain", { hostname });
      assert.equal(refused.statusCode, 422, `${hostname}: ${refused.body}`);
      assert.equal(refused.json().error.code, "invalid_domain");
    }
  });

  test("a claimed name serves nothing until it is shown to be theirs", async () => {
    const claimed = await call("PUT", a.admin, "/v1/admin/domain", { hostname: ` ${name.toUpperCase()}. ` });
    assert.equal(claimed.statusCode, 200, claimed.body);
    const overview = claimed.json();
    assert.equal(overview.domain.hostname, name);
    assert.equal(overview.domain.verified_at, null);
    assert.equal(record(overview, "TXT").name, `_logasupport.${name}`);
    assert.match(record(overview, "TXT").value, /^logasupport-verify=[0-9a-f]{40}$/);
    assert.equal(record(overview, "CNAME").name, name);
    assert.equal(record(overview, "CNAME").value, `${a.slug}.${config.portalBaseDomain.replace(/:\d+$/, "")}`);

    assert.equal((await info(name)).statusCode, 404);
    // The address the staff are shown is still the one they were given.
    assert.equal((await call("GET", a.admin, "/v1/staff/me")).json().help_center_url, `${config.portalScheme}://${a.host}`);
  });

  test("the check says what is missing, and passes only on the exact value", async () => {
    const value = record((await call("GET", a.admin, "/v1/admin/domain")).json(), "TXT").value;

    const missing = (await call("POST", a.admin, "/v1/admin/domain/verify")).json();
    assert.equal(missing.domain.verified_at, null);
    assert.match(missing.domain.last_check_error, /No TXT record was found/);
    assert.ok(missing.domain.last_checked_at);

    dns.set(`_logasupport.${name}`, [["logasupport-verify=somebody-else"], ["v=spf1 -all"]]);
    const wrong = (await call("POST", a.admin, "/v1/admin/domain/verify")).json();
    assert.equal(wrong.domain.verified_at, null);
    assert.match(wrong.domain.last_check_error, /different value/);
    assert.equal((await info(name)).statusCode, 404);

    // A long TXT value arrives in pieces.
    dns.set(`_logasupport.${name}`, [["v=spf1 -all"], [value.slice(0, 25), value.slice(25)]]);
    const shown = (await call("POST", a.admin, "/v1/admin/domain/verify")).json();
    assert.ok(shown.domain.verified_at);
    assert.equal(shown.domain.last_check_error, null);

    const actions = await ownerPool.query<{ action: string; data: { domain: string } }>(
      "SELECT action, data FROM audit_log WHERE workspace_id = $1 AND action LIKE 'domain.%' ORDER BY id",
      [a.workspaceId],
    );
    assert.deepEqual(actions.rows.map((entry) => entry.action), ["domain.added", "domain.verified"]);
    assert.equal(actions.rows[1]!.data.domain, name);
  });

  test("once shown, the name is that workspace's help center, and the given address still works", async () => {
    for (const host of [name, `${name}:4301`, name.toUpperCase()]) {
      const served = await info(host);
      assert.equal(served.statusCode, 200, `${host}: ${served.body}`);
      assert.equal(served.json().workspace.name, "Domain a");
      assert.equal(served.json().desk, "customer");
    }
    assert.equal((await info(a.host)).json().workspace.name, "Domain a");
    assert.equal((await info(`other.${name}`)).statusCode, 404);
    assert.equal((await info(`${name}.evil.example`)).statusCode, 404);

    // A write from another site's page is still refused on the workspace's own name.
    const foreign = await app.inject({ method: "POST", url: "/v1/portal/sign-in-link", headers: { host: name, origin: "https://evil.example" }, payload: { email: "x@example.com" } });
    assert.equal(foreign.statusCode, 403);
  });

  test("links to the help center follow the domain; the employee portal's do not", async () => {
    assert.equal((await call("GET", a.admin, "/v1/staff/me")).json().help_center_url, `${config.portalScheme}://${name}:4301`);

    const created = await app.inject({
      method: "POST",
      url: "/v1/tickets",
      headers: { authorization: `Bearer ${a.apiKey}`, "idempotency-key": unique() },
      payload: { customer: { external_user_id: "ada", email: "ada@example.com", name: "Ada" }, subject: "Hello", body: "Where is my order?" },
    });
    assert.equal(created.statusCode, 201, created.body);
    const contact = await ownerPool.query<{ contact_id: string }>("SELECT contact_id FROM tickets WHERE id = $1", [created.json().id]);
    const linkFor = async (desk: "customer" | "employee") => {
      const sent: OutboundEmail[] = [];
      await sendSignInLink(
        appPool,
        { send: async (message) => void sent.push(message) },
        { scheme: "https", baseDomain: "help.example.net", employeeBaseDomain: "team.example.net" },
        { workspaceId: a.workspaceId, contactId: contact.rows[0]!.contact_id, desk },
      );
      return new URL(/(http\S+)/.exec(sent[0]!.text)![1]!);
    };
    const customerLink = await linkFor("customer");
    assert.equal(customerLink.host, name);
    assert.equal((await linkFor("employee")).host, `${a.slug}.team.example.net`);

    // And the link signs the customer in there.
    const token = new URLSearchParams(customerLink.hash.slice(1)).get("token")!;
    const signIn = await app.inject({ method: "POST", url: "/v1/portal/session", headers: { host: name }, payload: { login_token: token } });
    assert.equal(signIn.statusCode, 204, signIn.body);
    const cookie = `lxp_portal=${signIn.cookies.find((entry) => entry.name === "lxp_portal")!.value}`;
    const mine = await app.inject({ url: "/v1/portal/requests", headers: { host: name, cookie } });
    assert.equal(mine.statusCode, 200, mine.body);
    assert.equal(mine.json().requests.length, 1);
  });

  test("a second workspace cannot take a name that is already shown to be another's", async () => {
    const claimed = await call("PUT", b.admin, "/v1/admin/domain", { hostname: name });
    assert.equal(claimed.statusCode, 200, claimed.body);
    const theirs = record(claimed.json(), "TXT").value;
    assert.notEqual(theirs, record((await call("GET", a.admin, "/v1/admin/domain")).json(), "TXT").value);

    // Even with their own record published beside the first.
    dns.set(`_logasupport.${name}`, [...dns.get(`_logasupport.${name}`)!, [theirs]]);
    const refused = await call("POST", b.admin, "/v1/admin/domain/verify");
    assert.equal(refused.statusCode, 409, refused.body);
    assert.equal(refused.json().error.code, "domain_in_use");
    assert.equal((await call("GET", b.admin, "/v1/admin/domain")).json().domain.verified_at, null);
    assert.equal((await info(name)).json().workspace.name, "Domain a");

    assert.equal((await call("DELETE", b.admin, "/v1/admin/domain")).statusCode, 204);
    assert.equal((await call("GET", b.admin, "/v1/admin/domain")).json().domain, null);
    assert.ok((await call("GET", a.admin, "/v1/admin/domain")).json().domain.verified_at);
  });

  test("changing the name starts again, and removing it gives the name up", async () => {
    const other = `support.acme-${unique()}.example`;
    const changed = (await call("PUT", a.admin, "/v1/admin/domain", { hostname: other })).json();
    assert.equal(changed.domain.hostname, other);
    assert.equal(changed.domain.verified_at, null);
    assert.equal((await info(name)).statusCode, 404);
    assert.equal((await info(other)).statusCode, 404);

    dns.set(`_logasupport.${other}`, [[record(changed, "TXT").value]]);
    assert.ok((await call("POST", a.admin, "/v1/admin/domain/verify")).json().domain.verified_at);
    assert.equal((await info(other)).statusCode, 200);

    assert.equal((await call("DELETE", a.admin, "/v1/admin/domain")).statusCode, 204);
    assert.equal((await info(other)).statusCode, 404);
    assert.equal((await call("GET", a.admin, "/v1/staff/me")).json().help_center_url, `${config.portalScheme}://${a.host}`);
    assert.equal((await info(a.host)).statusCode, 200);

    // The name is free again: the second workspace can now show it is theirs.
    const taken = (await call("PUT", b.admin, "/v1/admin/domain", { hostname: other })).json();
    dns.set(`_logasupport.${other}`, [[record(taken, "TXT").value]]);
    assert.ok((await call("POST", b.admin, "/v1/admin/domain/verify")).json().domain.verified_at);
    assert.equal((await info(other)).json().workspace.name, "Domain b");
  });
});
