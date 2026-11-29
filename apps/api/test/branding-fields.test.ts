import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { createPool, loadRootEnv, requireEnv, type Pool } from "@logaxp/db";
import { loadConfig, type Config } from "../src/config.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";
import { MAX_LOGO_BYTES } from "../src/services/branding.ts";

// A workspace making the product its own: branding its customers see, and the
// custom fields its team records on requests.
// Needs a migrated database: pnpm db:up && pnpm db:migrate.

loadRootEnv();

interface Fixture extends Provisioned {
  host: string;
  apiKey: string;
  admin: string;
  agent: string;
}

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(6).toString("hex");
let config: Config;
let ownerPool: Pool;
let appPool: Pool;
let app: FastifyInstance;
let a: Fixture;
let b: Fixture;

// Enough of each file for its type to be recognised from its bytes.
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(64)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(64)]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

async function provision(label: string): Promise<Fixture> {
  const suffix = randomBytes(4).toString("hex");
  const slug = `brand-${label}-${suffix}`;
  const apiKey = `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`;
  const emails = { admin: `admin-${suffix}@${label}.test`, agent: `agent-${suffix}@${label}.test` };
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Brand ${label.toUpperCase()}`,
    ticketPrefix: label === "a" ? "BRA" : "BRB",
    staff: [
      { email: emails.admin, displayName: "Admin", role: "admin", password: PASSWORD },
      { email: emails.agent, displayName: "Agent", role: "agent", password: PASSWORD },
    ],
    application: { name: `App ${label}`, slug: `app-${label}`, contextFields: [] },
    sandboxApiKey: apiKey,
    secretsKey: requireEnv("SECRETS_KEY"),
  });
  const cookie = async (email: string) => {
    const signIn = await app.inject({ method: "POST", url: "/v1/staff/sessions", payload: { workspace: slug, email, password: PASSWORD } });
    assert.equal(signIn.statusCode, 204, signIn.body);
    return `lxp_staff=${signIn.cookies.find((entry) => entry.name === "lxp_staff")!.value}`;
  };
  return { ...provisioned, host: `${slug}.${config.portalBaseDomain}`, apiKey, admin: await cookie(emails.admin), agent: await cookie(emails.agent) };
}

const call = (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", cookie: string | null, url: string, payload?: object) =>
  app.inject({ method, url, headers: cookie ? { cookie } : {}, ...(payload ? { payload } : {}) });
const uploadLogo = (cookie: string, data: Buffer) =>
  app.inject({ method: "POST", url: "/v1/admin/branding/logo", headers: { cookie, "content-type": "application/octet-stream" }, payload: data });
const portal = (fixture: Fixture, url: string) => app.inject({ url, headers: { host: fixture.host } });
const brandOf = async (fixture: Fixture) => (await portal(fixture, "/v1/portal/info")).json().workspace.brand;

async function createTicket(fixture: Fixture, extra: object = {}) {
  return app.inject({
    method: "POST",
    url: "/v1/tickets",
    headers: { authorization: `Bearer ${fixture.apiKey}`, "idempotency-key": unique() },
    payload: {
      customer: { external_user_id: `user-${unique()}`, email: `c-${unique()}@example.com`, name: "Customer" },
      subject: "A question",
      body: "Something to ask.",
      ...extra,
    },
  });
}
const detail = async (fixture: Fixture, ticketId: string) => (await call("GET", fixture.agent, `/v1/agent/tickets/${ticketId}`)).json();
const valueOf = (ticket: { fields: { key: string; value: unknown }[] }, key: string) => ticket.fields.find((field) => field.key === key)?.value;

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

describe("branding", () => {
  test("only an administrator can change it, and it shows in that workspace's help center only", async () => {
    assert.equal((await call("GET", a.agent, "/v1/admin/branding")).statusCode, 403);
    assert.equal((await call("PUT", a.agent, "/v1/admin/branding", { color: "#7c3aed" })).statusCode, 403);
    assert.deepEqual(await brandOf(a), { color: null, greeting: null, logo_url: null });

    const saved = await call("PUT", a.admin, "/v1/admin/branding", { color: "#7C3AED", greeting: "  How can we help with your booking?  " });
    assert.equal(saved.statusCode, 204, saved.body);
    assert.deepEqual(await brandOf(a), { color: "#7c3aed", greeting: "How can we help with your booking?", logo_url: null });
    assert.deepEqual(await brandOf(b), { color: null, greeting: null, logo_url: null }, "another workspace is untouched");

    const info = await portal(a, "/v1/portal/info");
    assert.equal(info.headers["access-control-allow-origin"], "*", "the widget can read it from the company's own site");
  });

  test("a colour must be a colour, a greeting must be short, and both can be cleared", async () => {
    for (const color of ["purple", "#fff", "#12345g", "javascript:alert(1)", "#7c3aed; background:url(x)"]) {
      assert.equal((await call("PUT", a.admin, "/v1/admin/branding", { color })).statusCode, 400, color);
    }
    assert.equal((await call("PUT", a.admin, "/v1/admin/branding", { greeting: "x".repeat(81) })).statusCode, 400);
    assert.equal((await call("PUT", a.admin, "/v1/admin/branding", { color: null, greeting: "" })).statusCode, 204);
    assert.deepEqual(await brandOf(a), { color: null, greeting: null, logo_url: null });
  });

  test("a logo is an image, judged by its bytes, served from its own workspace's help center", async () => {
    assert.equal((await uploadLogo(a.agent, PNG)).statusCode, 403);
    assert.equal((await uploadLogo(a.admin, SVG)).statusCode, 415, "SVG can carry script");
    assert.equal((await uploadLogo(a.admin, Buffer.from("just some text"))).statusCode, 415);
    assert.equal((await uploadLogo(a.admin, Buffer.concat([PNG, Buffer.alloc(MAX_LOGO_BYTES)]))).statusCode, 413);
    assert.equal((await brandOf(a)).logo_url, null, "nothing was stored");

    assert.equal((await uploadLogo(a.admin, PNG)).statusCode, 204);
    const first: string = (await brandOf(a)).logo_url;
    assert.match(first, /^\/v1\/portal\/logo\?v=[0-9a-f]{12}$/);
    const served = await portal(a, first);
    assert.equal(served.statusCode, 200);
    assert.equal(served.headers["content-type"], "image/png");
    assert.equal(served.headers["x-content-type-options"], "nosniff");
    assert.ok(served.rawPayload.equals(PNG));
    assert.equal((await portal(b, "/v1/portal/logo")).statusCode, 404, "B's help center has no logo, and cannot serve A's");

    assert.equal((await uploadLogo(a.admin, JPEG)).statusCode, 204);
    const second: string = (await brandOf(a)).logo_url;
    assert.notEqual(second, first, "a new logo has a new address, so no browser shows the old one");
    assert.equal((await portal(a, second)).headers["content-type"], "image/jpeg");
    const preview = await call("GET", a.admin, "/v1/admin/branding/logo");
    assert.ok(preview.rawPayload.equals(JPEG), "the administrator's preview is the same image");

    assert.equal((await call("DELETE", a.admin, "/v1/admin/branding/logo")).statusCode, 204);
    assert.equal((await brandOf(a)).logo_url, null);
    assert.equal((await portal(a, "/v1/portal/logo")).statusCode, 404);
  });
});

describe("custom fields", () => {
  const defineFields = async (fixture: Fixture) => {
    for (const field of [
      { label: "Order number", type: "text" },
      { label: "Priority", type: "select", options: ["Low", "Normal", "High"] },
      { label: "Refund amount", type: "number" },
      { label: "Needs callback", type: "checkbox" },
      { label: "Follow up on", type: "date" },
    ]) {
      const created = await call("POST", fixture.admin, "/v1/admin/fields", field);
      assert.equal(created.statusCode, 201, created.body);
    }
  };
  const setFields = (fixture: Fixture, ticketId: string, values: object, cookie = fixture.agent) =>
    call("PUT", cookie, `/v1/agent/tickets/${ticketId}/fields`, { values });

  test("an administrator defines them; an agent fills them in on a request", async () => {
    assert.equal((await call("POST", a.agent, "/v1/admin/fields", { label: "Mine", type: "text" })).statusCode, 403);
    await defineFields(a);
    const listed = (await call("GET", a.admin, "/v1/admin/fields")).json().fields;
    assert.deepEqual(listed.map((field: { key: string }) => field.key), ["order_number", "priority", "refund_amount", "needs_callback", "follow_up_on"]);

    const ticketId: string = (await createTicket(a)).json().id;
    assert.deepEqual((await detail(a, ticketId)).fields.map((field: { value: unknown }) => field.value), [null, null, null, null, null]);

    const saved = await setFields(a, ticketId, {
      order_number: " OMS-48213 ",
      priority: "High",
      refund_amount: 49.5,
      needs_callback: true,
      follow_up_on: "2026-12-05",
    });
    assert.equal(saved.statusCode, 204, saved.body);
    const ticket = await detail(a, ticketId);
    assert.deepEqual(
      ["order_number", "priority", "refund_amount", "needs_callback", "follow_up_on"].map((key) => valueOf(ticket, key)),
      ["OMS-48213", "High", 49.5, true, "2026-12-05"],
    );

    assert.equal((await setFields(a, ticketId, { priority: null, order_number: "" })).statusCode, 204);
    const cleared = await detail(a, ticketId);
    assert.deepEqual([valueOf(cleared, "priority"), valueOf(cleared, "order_number"), valueOf(cleared, "refund_amount")], [null, null, 49.5]);
  });

  test("a value of the wrong kind, or for a field that does not exist, is refused", async () => {
    const ticketId: string = (await createTicket(a)).json().id;
    const refused: [object, string][] = [
      [{ priority: "Urgent" }, "invalid_field_value"],
      [{ refund_amount: "lots" }, "invalid_field_value"],
      [{ needs_callback: "yes" }, "invalid_field_value"],
      [{ follow_up_on: "next week" }, "invalid_field_value"],
      [{ order_number: 12345 }, "invalid_field_value"],
      [{ shoe_size: 9 }, "unknown_field"],
    ];
    for (const [values, code] of refused) {
      const response = await setFields(a, ticketId, values);
      assert.equal(response.statusCode, 422, JSON.stringify(values));
      assert.equal(response.json().error.code, code);
    }
    // One bad value refuses the whole change.
    assert.equal((await setFields(a, ticketId, { order_number: "OK-1", priority: "Urgent" })).statusCode, 422);
    assert.equal(valueOf(await detail(a, ticketId), "order_number"), null);
  });

  test("the application can set fields when it creates a request, and a bad one creates nothing", async () => {
    const created = await createTicket(a, { fields: { priority: "Normal", order_number: "OMS-1" } });
    assert.equal(created.statusCode, 201, created.body);
    const ticket = await detail(a, created.json().id);
    assert.deepEqual([valueOf(ticket, "priority"), valueOf(ticket, "order_number")], ["Normal", "OMS-1"]);

    const before = (await ownerPool.query("SELECT count(*)::int AS n FROM tickets WHERE workspace_id = $1", [a.workspaceId])).rows[0].n;
    const refused = await createTicket(a, { fields: { priority: "Whenever" } });
    assert.equal(refused.statusCode, 422, refused.body);
    const after = (await ownerPool.query("SELECT count(*)::int AS n FROM tickets WHERE workspace_id = $1", [a.workspaceId])).rows[0].n;
    assert.equal(after, before, "no request was created");
  });

  test("names cannot collide, a choice field needs choices, and archiving hides a field without losing its values", async () => {
    assert.equal((await call("POST", a.admin, "/v1/admin/fields", { label: "Priority", type: "text" })).statusCode, 409);
    assert.equal((await call("POST", a.admin, "/v1/admin/fields", { label: "Region", type: "select", options: [] })).statusCode, 422);
    assert.equal((await call("POST", a.admin, "/v1/admin/fields", { label: "!!!", type: "text" })).statusCode, 422);

    const ticketId: string = (await createTicket(a, { fields: { order_number: "KEEP-ME" } })).json().id;
    const field = (await call("GET", a.admin, "/v1/admin/fields")).json().fields.find((entry: { key: string }) => entry.key === "order_number");
    assert.equal((await call("PATCH", a.admin, `/v1/admin/fields/${field.id}`, { archived: true })).statusCode, 204);
    assert.equal(valueOf(await detail(a, ticketId), "order_number"), undefined, "an archived field is not shown");
    assert.equal((await setFields(a, ticketId, { order_number: "X" })).statusCode, 422, "or settable");

    assert.equal((await call("PATCH", a.admin, `/v1/admin/fields/${field.id}`, { archived: false, label: "Order no." })).statusCode, 204);
    const restored = await detail(a, ticketId);
    assert.equal(valueOf(restored, "order_number"), "KEEP-ME");
    assert.equal(restored.fields.find((entry: { key: string }) => entry.key === "order_number").label, "Order no.");
  });

  test("workspace B has its own fields: it cannot see, change or use workspace A's", async () => {
    const mine = (await call("GET", a.admin, "/v1/admin/fields")).json().fields[0];
    assert.deepEqual((await call("GET", b.admin, "/v1/admin/fields")).json().fields, []);
    assert.equal((await call("PATCH", b.admin, `/v1/admin/fields/${mine.id}`, { label: "Taken" })).statusCode, 404);

    const theirs: string = (await createTicket(b)).json().id;
    assert.deepEqual((await detail(b, theirs)).fields, []);
    assert.equal((await setFields(b, theirs, { priority: "High" })).statusCode, 422);
    assert.equal((await createTicket(b, { fields: { priority: "High" } })).statusCode, 422);

    // Even with a field of the same name of its own, B cannot set it on A's request.
    assert.equal((await call("POST", b.admin, "/v1/admin/fields", { label: "Priority", type: "select", options: ["High"] })).statusCode, 201);
    const ours: string = (await createTicket(a)).json().id;
    assert.equal((await setFields(a, ours, { priority: "High" }, b.agent)).statusCode, 404);
    assert.equal(valueOf(await detail(a, ours), "priority"), null, "A's request is unchanged");
  });

  test("erasing a customer clears what was recorded on their requests", async () => {
    const ticketId: string = (await createTicket(a, { fields: { order_number: "PERSONAL-99" } })).json().id;
    const contactId: string = (await detail(a, ticketId)).contact_id;
    assert.equal((await call("POST", a.admin, `/v1/admin/contacts/${contactId}/erase`, {})).statusCode, 200);
    const { rows } = await ownerPool.query<{ custom_fields: object }>("SELECT custom_fields FROM tickets WHERE id = $1", [ticketId]);
    assert.deepEqual(rows[0]!.custom_fields, {});
  });
});
