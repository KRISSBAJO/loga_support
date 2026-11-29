import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { applyRetention, attachmentStorageKey, createPool, loadRootEnv, PURGED_SUBJECT, requireEnv, type ObjectStore, type Pool } from "@logaxp/db";
import { loadConfig, type Config } from "../src/config.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// Configurable retention: what a period removes and what it leaves, the day's
// grace before a new period acts, and that a workspace with no period loses
// nothing. Needs a migrated database: pnpm db:up && pnpm db:migrate.

loadRootEnv();

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(5).toString("hex");

/** Stored files, in memory, remembering what was deleted. */
class MemoryStore implements ObjectStore {
  files = new Map<string, Buffer>();
  deleted: string[] = [];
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
    this.deleted.push(key);
  }
}
const store = new MemoryStore();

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

const get = (cookie: string, url: string) => app.inject({ method: "GET", url, headers: { cookie } });
const put = (cookie: string, url: string, payload: object) => app.inject({ method: "PUT", url, headers: { cookie }, payload });

async function provision(label: string): Promise<Fixture> {
  const suffix = randomBytes(4).toString("hex");
  const slug = `keep-${label}-${suffix}`;
  const emails = { admin: `admin-${suffix}@keep.test`, agent: `agent-${suffix}@keep.test` };
  const apiKey = `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`;
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Keep ${label}`,
    ticketPrefix: label === "a" ? "KPA" : "KPB",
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

/** A request from `user`, optionally closed and last touched `monthsAgo` months ago. */
async function request(fixture: Fixture, user: string, subject: string, closedMonthsAgo?: number): Promise<string> {
  const created = await app.inject({
    method: "POST",
    url: "/v1/tickets",
    headers: { authorization: `Bearer ${fixture.apiKey}`, "idempotency-key": unique() },
    payload: { customer: { external_user_id: user, email: `${user}@example.com`, name: `Name of ${user}` }, subject, body: `Secret words from ${user}.` },
  });
  assert.equal(created.statusCode, 201, created.body);
  const id: string = created.json().id;
  if (closedMonthsAgo !== undefined) {
    await ownerPool.query(
      `UPDATE tickets SET status = 'closed', resolved_at = now() - make_interval(months => $2), reopen_until = NULL,
              created_at = now() - make_interval(months => $2), updated_at = now() - make_interval(months => $2)
        WHERE id = $1`,
      [id, closedMonthsAgo],
    );
  }
  return id;
}

/** A file on a request's first message, as an upload would leave it. */
async function attach(fixture: Fixture, ticketId: string): Promise<string> {
  const id = randomUUID();
  const key = attachmentStorageKey(fixture.workspaceId, id);
  await store.put(key, Buffer.from("a private document"));
  await ownerPool.query(
    `INSERT INTO attachments (id, workspace_id, ticket_id, message_id, uploaded_by_contact_id, filename, content_type, size_bytes, sha256, storage_key, scan_status)
     SELECT $1, t.workspace_id, t.id, m.id, t.contact_id, 'passport.pdf', 'application/pdf', 18, repeat('a', 64), $3, 'clean'
       FROM tickets t JOIN messages m ON m.ticket_id = t.id WHERE t.id = $2 LIMIT 1`,
    [id, ticketId, key],
  );
  return key;
}

const row = async (ticketId: string) =>
  (
    await ownerPool.query<{ subject: string; purged_at: Date | null; bodies: (string | null)[]; email: string | null; name: string | null; erased: boolean }>(
      `SELECT t.subject, t.purged_at, c.email::text AS email, c.display_name AS name, (c.erased_at IS NOT NULL) AS erased,
              ARRAY(SELECT m.body FROM messages m WHERE m.ticket_id = t.id ORDER BY m.seq) AS bodies
         FROM tickets t JOIN contacts c ON c.id = t.contact_id WHERE t.id = $1`,
      [ticketId],
    )
  ).rows[0]!;
const settings = async (fixture: Fixture) => (await get(fixture.admin, "/v1/admin/retention")).json();
const startedADayAgo = (fixture: Fixture) => ownerPool.query("UPDATE workspaces SET retention_updated_at = now() - interval '25 hours' WHERE id = $1", [fixture.workspaceId]);

let old: string;
let oldFile: string;
let recent: string;
let stillOpen: string;
let oldOfTwo: string;
let openOfTwo: string;
let elsewhere: string;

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

  old = await request(a, "xena", "Refund for a 2025 order", 13);
  oldFile = await attach(a, old);
  recent = await request(a, "yusuf", "Closed last month", 1);
  stillOpen = await request(a, "zara", "Never answered");
  await ownerPool.query("UPDATE tickets SET updated_at = now() - interval '3 years', created_at = now() - interval '3 years' WHERE id = $1", [stillOpen]);
  oldOfTwo = await request(a, "wale", "An old question", 20);
  openOfTwo = await request(a, "wale", "A new question");
  elsewhere = await request(b, "xena", "Another company's old request", 30);
});

after(async () => {
  await app.close();
  await appPool.end();
  await ownerPool.end();
});

describe("setting a retention period", () => {
  test("administrators only; nothing is kept short until someone says so", async () => {
    assert.equal((await get(a.agent, "/v1/admin/retention")).statusCode, 403);
    assert.equal((await put(a.agent, "/v1/admin/retention", { months: 12 })).statusCode, 403);
    assert.equal((await app.inject({ method: "GET", url: "/v1/admin/retention" })).statusCode, 401);

    const fresh = await settings(a);
    assert.equal(fresh.months, null);
    assert.equal(fresh.due, null);
    assert.equal(fresh.removed, 0);

    assert.equal((await put(a.admin, "/v1/admin/retention", { months: 0 })).statusCode, 400);
    assert.equal((await put(a.admin, "/v1/admin/retention", { months: 121 })).statusCode, 400);
    assert.equal((await get(a.admin, "/v1/admin/retention/preview?months=0")).statusCode, 400);
  });

  test("a preview says what a period would remove, and changes nothing", async () => {
    assert.equal((await get(a.admin, "/v1/admin/retention/preview?months=12")).json().requests, 2);
    assert.equal((await get(a.admin, "/v1/admin/retention/preview?months=18")).json().requests, 1);
    assert.equal((await get(a.admin, "/v1/admin/retention/preview?months=1")).json().requests, 3);
    assert.equal((await get(a.admin, "/v1/admin/retention/preview?months=36")).json().requests, 0, "an open request is never due, however old");
    assert.equal((await row(old)).purged_at, null);
  });

  test("a new period waits a day before it removes anything", async () => {
    const saved = await put(a.admin, "/v1/admin/retention", { months: 12 });
    assert.equal(saved.statusCode, 200, saved.body);
    assert.equal(saved.json().months, 12);
    assert.equal(saved.json().due.requests, 2);
    const wait = Date.parse(saved.json().takes_effect_at) - Date.now();
    assert.ok(wait > 23 * 3_600_000 && wait <= 24 * 3_600_000, `takes effect in ${wait} ms`);

    assert.deepEqual(await applyRetention(appPool, store), { requests: 0, files: 0, customers: 0 });
    assert.equal((await row(old)).purged_at, null);

    // Saving the same period again does not restart the wait.
    const again = await put(a.admin, "/v1/admin/retention", { months: 12 });
    assert.equal(again.json().updated_at, saved.json().updated_at);
  });
});

describe("what the period removes", () => {
  test("the content of requests closed longer ago than the period, their files, and customers with nothing left", async () => {
    await startedADayAgo(a);
    assert.deepEqual(await applyRetention(appPool, store), { requests: 2, files: 1, customers: 1 });

    const gone = await row(old);
    assert.equal(gone.subject, PURGED_SUBJECT);
    assert.ok(gone.purged_at);
    assert.deepEqual(gone.bodies, [null], "what was written is removed, not hidden");
    assert.equal((await ownerPool.query("SELECT 1 FROM attachments WHERE ticket_id = $1", [old])).rowCount, 0);
    assert.deepEqual(store.deleted, [oldFile]);
    assert.equal(store.files.has(oldFile), false);
    // Their only request is gone, so they are forgotten: no name, no address, no way to sign in.
    assert.deepEqual([gone.email, gone.name, gone.erased], [null, null, true]);
    assert.equal((await ownerPool.query("SELECT 1 FROM contact_identities i JOIN tickets t ON t.contact_id = i.contact_id WHERE t.id = $1", [old])).rowCount, 0);

    // A customer with something still open keeps their name; only the old request is emptied.
    assert.equal((await row(oldOfTwo)).subject, PURGED_SUBJECT);
    const kept = await row(openOfTwo);
    assert.equal(kept.subject, "A new question");
    assert.deepEqual([kept.email, kept.erased], ["wale@example.com", false]);
    assert.deepEqual(kept.bodies, ["Secret words from wale."]);

    // Closed too recently, or not closed at all: untouched.
    assert.deepEqual((await row(recent)).bodies, ["Secret words from yusuf."]);
    assert.equal((await row(stillOpen)).purged_at, null);
    assert.equal((await row(stillOpen)).email, "zara@example.com");
  });

  test("the request's row and history stay, and what happened is recorded without naming anyone", async () => {
    const seen = (await get(a.agent, `/v1/agent/tickets/${old}`)).json();
    assert.equal(seen.subject, PURGED_SUBJECT);
    assert.equal(seen.messages[0].redacted, true);
    assert.equal(seen.customer_erased, true);

    const history = await ownerPool.query<{ type: string }>("SELECT type FROM ticket_events WHERE ticket_id = $1 ORDER BY id", [old]);
    assert.deepEqual(history.rows.map((entry) => entry.type), ["ticket.created", "ticket.purged"]);

    const audit = await ownerPool.query<{ actor_type: string; data: object }>("SELECT actor_type, data FROM audit_log WHERE workspace_id = $1 AND action = 'retention.applied'", [a.workspaceId]);
    assert.deepEqual(audit.rows, [{ actor_type: "system", data: { months: 12, requests: 2, files: 1, customers: 1 } }]);
    assert.ok(!JSON.stringify(audit.rows).includes("xena"));

    const now = await settings(a);
    assert.equal(now.removed, 2);
    assert.equal(now.due.requests, 0);
  });

  test("running again removes nothing more, and a workspace with no period loses nothing", async () => {
    assert.deepEqual(await applyRetention(appPool, store), { requests: 0, files: 0, customers: 0 });
    const theirs = await row(elsewhere);
    assert.equal(theirs.purged_at, null);
    assert.deepEqual(theirs.bodies, ["Secret words from xena."]);
    assert.equal(theirs.email, "xena@example.com", "the same user id in another workspace is another person");
    assert.equal((await settings(b)).months, null);
  });

  test("switching it off keeps everything from then on, and each change is in the audit log", async () => {
    assert.equal((await put(a.admin, "/v1/admin/retention", { months: 1 })).json().due.requests, 1);
    const off = await put(a.admin, "/v1/admin/retention", { months: null });
    assert.equal(off.json().months, null);
    assert.equal(off.json().takes_effect_at, null);
    await startedADayAgo(a);
    assert.deepEqual(await applyRetention(appPool, store), { requests: 0, files: 0, customers: 0 });
    assert.deepEqual((await row(recent)).bodies, ["Secret words from yusuf."]);

    const changes = await ownerPool.query<{ data: object }>("SELECT data FROM audit_log WHERE workspace_id = $1 AND action = 'retention.updated' ORDER BY id", [a.workspaceId]);
    assert.deepEqual(changes.rows.map((entry) => entry.data), [
      { from_months: "keep", to_months: 12 },
      { from_months: 12, to_months: 1 },
      { from_months: 1, to_months: "keep" },
    ]);
  });
});
