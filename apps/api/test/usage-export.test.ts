import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { createObjectStore, createPool, loadRootEnv, requireEnv, type ObjectStore, type Pool } from "@logaxp/db";
import { buildWorkspaceExport, purgeExpiredExports, readExportArchive } from "../../worker/src/buildWorkspaceExport.ts";
import { loadConfig, type Config } from "../src/config.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// What a workspace has used this month, and taking all of its data away.
// Needs a migrated database: pnpm db:up && pnpm db:migrate.

loadRootEnv();

interface Fixture extends Provisioned {
  apiKey: string;
  adminEmail: string;
  admin: string;
  agent: string;
}

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(6).toString("hex");
let config: Config;
let ownerPool: Pool;
let appPool: Pool;
let store: ObjectStore;
let app: FastifyInstance;
let a: Fixture;
let b: Fixture;

async function provision(label: string): Promise<Fixture> {
  const suffix = randomBytes(4).toString("hex");
  const slug = `usage-${label}-${suffix}`;
  const apiKey = `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`;
  const emails = { admin: `admin-${suffix}@${label}.test`, agent: `agent-${suffix}@${label}.test` };
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Usage ${label.toUpperCase()}`,
    ticketPrefix: label === "a" ? "USA" : "USB",
    staff: [
      { email: emails.admin, displayName: "Admin", role: "admin", password: PASSWORD },
      { email: emails.agent, displayName: "Agent", role: "agent", password: PASSWORD },
    ],
    application: { name: `App ${label}`, slug: `app-${label}`, contextFields: [{ key: "order_ref", label: "Order", valueType: "string" }] },
    sandboxApiKey: apiKey,
    secretsKey: requireEnv("SECRETS_KEY"),
  });
  const cookie = async (email: string) => {
    const signIn = await app.inject({ method: "POST", url: "/v1/staff/sessions", payload: { workspace: slug, email, password: PASSWORD } });
    assert.equal(signIn.statusCode, 204, signIn.body);
    return `lxp_staff=${signIn.cookies.find((entry) => entry.name === "lxp_staff")!.value}`;
  };
  return { ...provisioned, apiKey, adminEmail: emails.admin, admin: await cookie(emails.admin), agent: await cookie(emails.agent) };
}

const call = (method: "GET" | "POST", cookie: string | null, url: string, payload?: object) =>
  app.inject({ method, url, headers: cookie ? { cookie } : {}, ...(payload ? { payload } : {}) });

async function createTicket(fixture: Fixture, subject: string, body = "Something to ask."): Promise<string> {
  const created = await app.inject({
    method: "POST",
    url: "/v1/tickets",
    headers: { authorization: `Bearer ${fixture.apiKey}`, "idempotency-key": unique() },
    payload: {
      customer: { external_user_id: `user-${unique()}`, email: `c-${unique()}@example.com`, name: "Chidi Customer" },
      subject,
      body,
      context: { order_ref: "ORD-7781" },
    },
  });
  assert.equal(created.statusCode, 201, created.body);
  return created.json().id;
}
const say = (fixture: Fixture, ticketId: string, body: string, visibility: "public" | "internal") =>
  call("POST", fixture.agent, `/v1/agent/tickets/${ticketId}/messages`, { body, visibility });
const usage = async (fixture: Fixture) => (await call("GET", fixture.admin, "/v1/admin/usage")).json();

before(async () => {
  config = {
    ...loadConfig(),
    rateLimits: { global: 100_000, signIn: 100_000, createTicket: 100_000, portalSignIn: 100_000, upload: 100_000, signup: 100_000, ai: 100_000 },
  };
  ownerPool = createPool(requireEnv("DATABASE_OWNER_URL"));
  appPool = createPool(requireEnv("DATABASE_APP_URL"));
  store = createObjectStore();
  app = await buildApp(appPool, config, { store });
  a = await provision("a");
  b = await provision("b");
});

after(async () => {
  await app.close();
  await appPool.end();
  await ownerPool.end();
});

describe("usage", () => {
  test("counts what this workspace did this month, and nothing of another's", async () => {
    assert.equal((await call("GET", a.agent, "/v1/admin/usage")).statusCode, 403);
    const empty = await usage(a);
    assert.deepEqual([empty.seats.active, empty.seats.admins, empty.seats.agents], [2, 1, 1]);
    assert.equal(empty.requests.this_month, 0);
    assert.equal(empty.requests.history.length, 6, "six months of history, with empty months included");
    assert.equal(empty.requests.history.at(-1).month, new Date().toISOString().slice(0, 7));

    const first = await createTicket(a, "First question");
    await createTicket(a, "Second question");
    await say(a, first, "We are looking into it.", "public");
    await say(a, first, "Check with the warehouse.", "internal");
    await call("POST", a.admin, "/v1/admin/invitations", { email: `new-${unique()}@example.com`, role: "agent" });
    await createTicket(b, "Somebody else's question");

    const now = await usage(a);
    assert.deepEqual([now.requests.this_month, now.requests.open_now, now.requests.history.at(-1).requests], [2, 2, 2]);
    assert.deepEqual(now.messages, { from_customers: 2, replies: 1, notes: 1, by_channel: [{ channel: "api", messages: 2 }] });
    assert.deepEqual(now.customers, { total: 2, new_this_month: 2 });
    assert.equal(now.seats.invited, 1);
    assert.equal(now.storage.bytes, 0);
    assert.ok(Date.parse(now.period.ends_at) > Date.now() && Date.parse(now.period.starts_at) <= Date.now());

    assert.equal((await usage(b)).requests.this_month, 1, "B sees only its own");
  });
});

describe("export", () => {
  const exportsOf = async (fixture: Fixture) => (await call("GET", fixture.admin, "/v1/admin/exports")).json().exports;

  test("an administrator takes the workspace's data away, without its secrets or anyone else's data", async () => {
    const ticketId = await createTicket(a, "Refund for order 7781", "Please refund my order.");
    await say(a, ticketId, "Refund approved by finance.", "internal");
    await createTicket(b, "A private matter in workspace B", "This belongs to B only.");

    assert.equal((await call("POST", a.agent, "/v1/admin/exports")).statusCode, 403);
    const started = await call("POST", a.admin, "/v1/admin/exports");
    assert.equal(started.statusCode, 202, started.body);
    const exportId: string = started.json().id;
    assert.equal((await call("POST", a.admin, "/v1/admin/exports")).statusCode, 409, "one at a time");
    assert.equal((await call("GET", a.admin, `/v1/admin/exports/${exportId}/download`)).statusCode, 404, "not before it is ready");

    assert.equal(await buildWorkspaceExport(appPool, store, { workspaceId: a.workspaceId, exportId }), "ready");
    assert.equal(await buildWorkspaceExport(appPool, store, { workspaceId: a.workspaceId, exportId }), "skipped", "it is built once");

    const listed = (await exportsOf(a))[0];
    assert.equal(listed.status, "ready");
    assert.ok(listed.size_bytes > 0);
    assert.ok(listed.counts.requests >= 1 && listed.counts.messages >= 2 && listed.counts.staff === 2);

    assert.equal((await call("GET", a.agent, `/v1/admin/exports/${exportId}/download`)).statusCode, 403);
    assert.equal((await call("GET", b.admin, `/v1/admin/exports/${exportId}/download`)).statusCode, 404, "not by another workspace");
    assert.ok(!(await exportsOf(b)).some((entry: { id: string }) => entry.id === exportId));

    const download = await call("GET", a.admin, `/v1/admin/exports/${exportId}/download`);
    assert.equal(download.statusCode, 200);
    assert.equal(download.headers["content-type"], "application/zip");
    assert.match(String(download.headers["content-disposition"]), /^attachment; filename="usage-a-[0-9a-f]+-export-\d{4}-\d{2}-\d{2}\.zip"$/);
    assert.equal(download.headers["cache-control"], "no-store");

    const archive = readExportArchive(download.rawPayload);
    assert.ok(archive["README.txt"]!.includes("API keys, signing secrets, webhook secrets and passwords are not included"));
    const everything = Object.values(archive).join("\n");

    // The workspace's own data is all there, notes included.
    const requests = JSON.parse(archive["data/requests.json"]!);
    const mine = requests.find((request: { id: string }) => request.id === ticketId);
    assert.equal(mine.subject, "Refund for order 7781");
    assert.deepEqual(mine.verified_context.fields, { order_ref: "ORD-7781" });
    const messages = JSON.parse(archive["data/messages.json"]!).filter((message: { request_id: string }) => message.request_id === ticketId);
    assert.deepEqual(
      messages.map((message: { visibility: string; body: string }) => [message.visibility, message.body]),
      [
        ["public", "Please refund my order."],
        ["internal", "Refund approved by finance."],
      ],
    );
    assert.ok(JSON.parse(archive["data/staff.json"]!).some((person: { email: string }) => person.email === a.adminEmail));
    assert.ok(JSON.parse(archive["data/customers.json"]!).some((customer: { name: string }) => customer.name === "Chidi Customer"));

    // Nothing that is the platform's, and nothing that is another workspace's.
    assert.ok(!everything.includes(a.apiKey), "no API key");
    assert.ok(!everything.includes(a.sandboxSigning.secret), "no signing secret");
    for (const forbidden of ["secret_hash", "secret_ciphertext", "password_hash", "token_hash"]) {
      assert.ok(!everything.includes(forbidden), `no ${forbidden}`);
    }
    assert.ok(!everything.includes("workspace B"), "none of B's requests");
    assert.ok(!everything.includes(b.workspaceId), "nor its ID");
  });

  test("the file is deleted when its week is up, and the record of it stays", async () => {
    const [latest] = await exportsOf(a);
    await ownerPool.query("UPDATE workspace_exports SET expires_at = now() - interval '1 minute' WHERE id = $1", [latest.id]);
    assert.equal((await call("GET", a.admin, `/v1/admin/exports/${latest.id}/download`)).statusCode, 404, "an expired export cannot be downloaded");

    assert.ok((await purgeExpiredExports(appPool, store)) >= 1);
    const after = (await exportsOf(a)).find((entry: { id: string }) => entry.id === latest.id);
    assert.equal(after.status, "expired");
    await assert.rejects(store.get(`${a.workspaceId}/${latest.id}`), "the file is gone from storage");

    // With nothing pending, a new export can be started.
    assert.equal((await call("POST", a.admin, "/v1/admin/exports")).statusCode, 202);
  });
});
