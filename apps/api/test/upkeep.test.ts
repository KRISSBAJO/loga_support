import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import {
  attachmentStorageKey,
  createPool,
  loadRootEnv,
  recheckCustomDomains,
  requireEnv,
  sweepAbandonedUploads,
  type ObjectStore,
  type Pool,
} from "@logaxp/db";
import { loadConfig, type Config } from "../src/config.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// Upkeep: a proven custom domain whose record goes missing, uploads nobody
// sent, and the list of sites allowed to embed the widget.
// Needs a migrated database: pnpm db:up && pnpm db:migrate.

loadRootEnv();

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(5).toString("hex");

const dns = new Map<string, string[][]>();
let down = false;
const lookup = async (name: string) => {
  if (down) throw Object.assign(new Error("queryTxt ETIMEOUT"), { code: "ETIMEOUT" });
  const found = dns.get(name);
  if (!found) throw Object.assign(new Error("queryTxt ENOTFOUND"), { code: "ENOTFOUND" });
  return found;
};

class MemoryStore implements ObjectStore {
  files = new Map<string, Buffer>();
  async put(key: string, data: Buffer) {
    this.files.set(key, data);
  }
  async get(key: string) {
    const found = this.files.get(key);
    if (!found) throw new Error("no such file");
    return found;
  }
  async delete(key: string) {
    this.files.delete(key);
  }
}
const store = new MemoryStore();

interface Fixture extends Provisioned {
  slug: string;
  host: string;
  admin: string;
  agent: string;
  ticketId: string;
}
let config: Config;
let ownerPool: Pool;
let appPool: Pool;
let app: FastifyInstance;
let a: Fixture;
let b: Fixture;

const call = (method: "GET" | "PUT" | "POST" | "DELETE", cookie: string, url: string, payload?: object) =>
  app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
const info = (host: string) => app.inject({ url: "/v1/portal/info", headers: { host } });
const domainOf = async (fixture: Fixture) => (await call("GET", fixture.admin, "/v1/admin/domain")).json().domain;

async function provision(label: string): Promise<Fixture> {
  const suffix = randomBytes(4).toString("hex");
  const slug = `keep-up-${label}-${suffix}`;
  const emails = { admin: `admin-${suffix}@upkeep.test`, agent: `agent-${suffix}@upkeep.test` };
  const apiKey = `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`;
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Upkeep ${label}`,
    ticketPrefix: label === "a" ? "UPA" : "UPB",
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
  const created = await app.inject({
    method: "POST",
    url: "/v1/tickets",
    headers: { authorization: `Bearer ${apiKey}`, "idempotency-key": unique() },
    payload: { customer: { external_user_id: "ada", email: "ada@example.com", name: "Ada" }, subject: "Hello", body: "Where is my order?" },
  });
  assert.equal(created.statusCode, 201, created.body);
  return { ...provisioned, slug, host: `${slug}.${config.portalBaseDomain}`, admin: await cookie(emails.admin), agent: await cookie(emails.agent), ticketId: created.json().id };
}

/** A stored file as an upload leaves it, `hoursAgo` old, attached to the request's first message or to nothing. */
async function upload(fixture: Fixture, hoursAgo: number, attached: boolean): Promise<string> {
  const id = randomUUID();
  const key = attachmentStorageKey(fixture.workspaceId, id);
  await store.put(key, Buffer.from("a file"));
  await ownerPool.query(
    `INSERT INTO attachments (id, workspace_id, ticket_id, message_id, uploaded_by_contact_id, filename, content_type, size_bytes, sha256, storage_key, scan_status, created_at)
     SELECT $1, t.workspace_id, CASE WHEN $4 THEN t.id END, CASE WHEN $4 THEN m.id END, t.contact_id, 'photo.png', 'image/png', 6, repeat('a', 64), $3, 'clean',
            now() - make_interval(hours => $5)
       FROM tickets t JOIN messages m ON m.ticket_id = t.id WHERE t.id = $2 LIMIT 1`,
    [id, fixture.ticketId, key, attached, hoursAgo],
  );
  return key;
}

before(async () => {
  config = {
    ...loadConfig(),
    rateLimits: { global: 100_000, signIn: 100_000, createTicket: 100_000, portalSignIn: 100_000, upload: 100_000, signup: 100_000, ai: 100_000 },
  };
  ownerPool = createPool(requireEnv("DATABASE_OWNER_URL"));
  appPool = createPool(requireEnv("DATABASE_APP_URL"));
  app = await buildApp(appPool, config, { txtLookup: lookup, store });
  a = await provision("a");
  b = await provision("b");
});

after(async () => {
  await app?.close();
  await appPool?.end();
  await ownerPool?.end();
});

describe("a proven custom domain is looked at again", () => {
  const name = `help.upkeep-${unique()}.example`;
  const record = `_logasupport.${name}`;
  const agedBy = (days: number) => ownerPool.query("UPDATE custom_domains SET missing_since = missing_since - make_interval(days => $2) WHERE workspace_id = $1", [a.workspaceId, days]);

  test("its record being there, or DNS not answering, changes nothing", async () => {
    const claimed = (await call("PUT", a.admin, "/v1/admin/domain", { hostname: name })).json().domain;
    dns.set(record, [[claimed.records[0].value]]);
    assert.ok((await call("POST", a.admin, "/v1/admin/domain/verify")).json().domain.verified_at);

    assert.equal(await recheckCustomDomains(appPool, lookup), 0);
    down = true;
    assert.equal(await recheckCustomDomains(appPool, lookup), 0);
    down = false;
    const still = await domainOf(a);
    assert.ok(still.verified_at);
    assert.equal(still.missing_since, null);
    assert.equal(still.last_check_error, null);
  });

  test("a missing record is a warning first, and the domain keeps serving", async () => {
    dns.delete(record);
    assert.equal(await recheckCustomDomains(appPool, lookup), 0);
    const warned = await domainOf(a);
    assert.ok(warned.verified_at);
    assert.ok(warned.missing_since);
    assert.match(warned.last_check_error, /gone missing/);
    assert.equal((await info(name)).statusCode, 200);

    // Two days on it is still only a warning, counted from when it was first missed.
    await agedBy(2);
    assert.equal(await recheckCustomDomains(appPool, lookup), 0);
    assert.ok((await domainOf(a)).verified_at);
  });

  test("putting the record back clears the warning, from the daily look or from the page", async () => {
    dns.set(record, [[(await domainOf(a)).records[0].value]]);
    const checked = (await call("POST", a.admin, "/v1/admin/domain/verify")).json().domain;
    assert.ok(checked.verified_at);
    assert.equal(checked.missing_since, null);
    assert.equal(checked.last_check_error, null);

    dns.delete(record);
    await recheckCustomDomains(appPool, lookup);
    assert.ok((await domainOf(a)).missing_since);
    dns.set(record, [[checked.records[0].value]]);
    await recheckCustomDomains(appPool, lookup);
    assert.equal((await domainOf(a)).missing_since, null);
  });

  test("after three days missing the domain stops serving and the name is free", async () => {
    dns.delete(record);
    await recheckCustomDomains(appPool, lookup);
    await agedBy(3);
    assert.equal(await recheckCustomDomains(appPool, lookup), 1);

    const lapsed = await domainOf(a);
    assert.equal(lapsed.verified_at, null);
    assert.equal(lapsed.missing_since, null);
    assert.match(lapsed.last_check_error, /stopped serving/);
    assert.equal((await info(name)).statusCode, 404);
    assert.equal((await info(a.host)).statusCode, 200);
    assert.equal(await recheckCustomDomains(appPool, lookup), 0);

    const audit = await ownerPool.query<{ actor_type: string }>("SELECT actor_type FROM audit_log WHERE workspace_id = $1 AND action = 'domain.lapsed'", [a.workspaceId]);
    assert.deepEqual(audit.rows, [{ actor_type: "system" }]);

    // Whoever does control the name can now take it.
    const taken = (await call("PUT", b.admin, "/v1/admin/domain", { hostname: name })).json().domain;
    dns.set(record, [[taken.records[0].value]]);
    assert.ok((await call("POST", b.admin, "/v1/admin/domain/verify")).json().domain.verified_at);
    assert.equal((await info(name)).json().workspace.name, "Upkeep b");
  });
});

describe("uploads nobody sent", () => {
  test("are removed after a day, with their stored files; anything sent or recent is kept", async () => {
    const abandoned = await upload(a, 30, false);
    const fresh = await upload(a, 2, false);
    const sent = await upload(a, 30, true);
    const elsewhere = await upload(b, 30, false);

    const removed = await sweepAbandonedUploads(appPool, store);
    assert.ok(removed >= 2, "at least the two old unsent files went");

    const left = await ownerPool.query<{ storage_key: string }>("SELECT storage_key FROM attachments WHERE storage_key = ANY ($1)", [[abandoned, fresh, sent, elsewhere]]);
    assert.deepEqual(left.rows.map((row) => row.storage_key).sort(), [fresh, sent].sort());
    assert.equal(store.files.has(abandoned), false);
    assert.equal(store.files.has(elsewhere), false);
    assert.equal(store.files.has(fresh), true);
    assert.equal(store.files.has(sent), true);

    assert.equal(await sweepAbandonedUploads(appPool, store), 0);
  });
});

describe("sites allowed to embed the widget", () => {
  test("any site by default, and only someone who manages settings may change that", async () => {
    assert.deepEqual((await call("GET", a.admin, "/v1/admin/widget")).json(), { sites: null });
    assert.equal((await info(a.host)).json().widget_sites, null);
    assert.equal((await call("GET", a.agent, "/v1/admin/widget")).statusCode, 403);
    assert.equal((await call("PUT", a.agent, "/v1/admin/widget", { sites: ["https://www.acme.example"] })).statusCode, 403);
  });

  test("a list is kept as origins, and the help center is told it", async () => {
    const saved = await call("PUT", a.admin, "/v1/admin/widget", {
      sites: [" https://www.acme.example/pricing?x=1 ", "shop.acme.example", "http://localhost:3000", "HTTPS://WWW.ACME.EXAMPLE"],
    });
    assert.equal(saved.statusCode, 200, saved.body);
    const sites = ["https://www.acme.example", "https://shop.acme.example", "http://localhost:3000"];
    assert.deepEqual(saved.json().sites, sites);
    assert.deepEqual((await info(a.host)).json().widget_sites, sites);
    // Another workspace's widget is untouched.
    assert.equal((await info(b.host)).json().widget_sites, null);

    const audit = await ownerPool.query<{ data: { sites: string[] } }>("SELECT data FROM audit_log WHERE workspace_id = $1 AND action = 'widget.updated'", [a.workspaceId]);
    assert.deepEqual(audit.rows.map((row) => row.data.sites), [sites]);
  });

  test("what is not a site is refused, and so is an empty list", async () => {
    for (const sites of [["http://www.acme.example"], ["ftp://acme.example"], ["acme"], ["https://"], []]) {
      const refused = await call("PUT", a.admin, "/v1/admin/widget", { sites });
      assert.equal(refused.statusCode, 422, `${JSON.stringify(sites)}: ${refused.body}`);
      assert.equal(refused.json().error.code, "invalid_site");
    }
  });

  test("allowing any site again clears the list", async () => {
    assert.deepEqual((await call("PUT", a.admin, "/v1/admin/widget", { sites: null })).json(), { sites: null });
    assert.equal((await info(a.host)).json().widget_sites, null);
  });
});
