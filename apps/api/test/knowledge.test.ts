import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { SignJWT } from "jose";
import { createPool, loadRootEnv, requireEnv, type Pool } from "@logaxp/db";
import type { OutboundEmail } from "../../worker/src/email.ts";
import { sendSignInLink } from "../../worker/src/sendSignInLink.ts";
import { loadConfig, type Config } from "../src/config.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// The knowledge base: the team writes, publishes and withdraws articles; a
// signed-in reader finds published ones and says whether they helped; and
// neither another workspace nor the other desk ever sees them.
// Needs a migrated database: pnpm db:up && pnpm db:migrate.

loadRootEnv();

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(5).toString("hex");

interface Fixture extends Provisioned {
  slug: string;
  apiKey: string;
  helpHost: string;
  teamHost: string;
  admin: string;
  agent: string;
}
let config: Config;
let ownerPool: Pool;
let appPool: Pool;
let app: FastifyInstance;
let a: Fixture;
let b: Fixture;

type Method = "GET" | "POST" | "PATCH" | "DELETE";
const staff = (method: Method, cookie: string, url: string, payload?: object, desk?: "customer" | "employee") =>
  app.inject({ method, url, headers: { cookie, ...(desk ? { "x-desk": desk } : {}) }, ...(payload ? { payload } : {}) });
const portal = (method: Method, host: string, cookie: string | null, url: string, payload?: object) =>
  app.inject({ method, url, headers: { host, ...(cookie ? { cookie } : {}) }, ...(payload ? { payload } : {}) });

async function provision(label: string): Promise<Fixture> {
  const suffix = randomBytes(4).toString("hex");
  const slug = `kb-${label}-${suffix}`;
  const emails = { admin: `admin-${suffix}@kb.test`, agent: `agent-${suffix}@kb.test` };
  const apiKey = `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`;
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Knowledge ${label}`,
    ticketPrefix: label === "a" ? "KBA" : "KBB",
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
  return {
    ...provisioned,
    slug,
    apiKey,
    helpHost: `${slug}.${config.portalBaseDomain}`,
    teamHost: `${slug}.${config.employeePortalBaseDomain}`,
    admin: await cookie(emails.admin),
    agent: await cookie(emails.agent),
  };
}

/** A customer signed in to the help center. */
async function customer(fixture: Fixture, user = `user-${unique()}`) {
  const token = await new SignJWT({ email: `${user}@example.com` })
    .setProtectedHeader({ alg: "HS256", kid: fixture.sandboxSigning.keyId })
    .setSubject(user)
    .setJti(unique() + unique())
    .setExpirationTime("5m")
    .sign(new TextEncoder().encode(fixture.sandboxSigning.secret));
  const signIn = await portal("POST", fixture.helpHost, null, "/v1/portal/session", { identity_token: token });
  assert.equal(signIn.statusCode, 204, signIn.body);
  return `lxp_portal=${signIn.cookies.find((entry) => entry.name === "lxp_portal")!.value}`;
}

/** An employee signed in to the employee portal, by a link in an email. */
async function employee(fixture: Fixture) {
  const added = await staff("POST", fixture.admin, "/v1/admin/employees", { name: "Bola Ade", email: `bola-${unique()}@kb.test` });
  assert.equal(added.statusCode, 201, added.body);
  const contact = await ownerPool.query<{ contact_id: string }>("SELECT contact_id FROM employees WHERE id = $1", [added.json().id]);
  const sent: OutboundEmail[] = [];
  await sendSignInLink(
    appPool,
    { send: async (message) => void sent.push(message) },
    { scheme: "http", baseDomain: config.portalBaseDomain, employeeBaseDomain: config.employeePortalBaseDomain },
    { workspaceId: fixture.workspaceId, contactId: contact.rows[0]!.contact_id, desk: "employee" },
  );
  const link = /(http\S+)/.exec(sent[0]!.text)![1]!;
  const token = new URLSearchParams(new URL(link).hash.slice(1)).get("token")!;
  const signIn = await portal("POST", fixture.teamHost, null, "/v1/portal/session", { login_token: token });
  assert.equal(signIn.statusCode, 204, signIn.body);
  return `lxp_portal=${signIn.cookies.find((entry) => entry.name === "lxp_portal")!.value}`;
}

const titles = (response: { json: () => { articles: { title: string }[] } }) => response.json().articles.map((article) => article.title);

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

let refund: { id: string; slug: string };
let ada: string;

describe("writing articles", () => {
  test("an article is a draft until it is published, and its address survives a rename", async () => {
    assert.equal((await staff("POST", a.agent, "/v1/agent/articles", { title: "" })).statusCode, 400);

    const created = await staff("POST", a.agent, "/v1/agent/articles", {
      title: "How do I get a refund?",
      body: "## Refunds\n\nRefunds reach your bank within **5 working days**.",
      section: "Payments",
    });
    assert.equal(created.statusCode, 201, created.body);
    refund = created.json();
    assert.equal(refund.slug, "how-do-i-get-a-refund");
    assert.equal(created.json().status, "draft");
    assert.equal(created.json().updated_by, "Agent");

    // The same title again gets its own address.
    const twin = await staff("POST", a.agent, "/v1/agent/articles", { title: "How do I get a refund?" });
    assert.equal(twin.json().slug, "how-do-i-get-a-refund-2");
    // An article with nothing in it cannot be published.
    const empty = await staff("PATCH", a.agent, `/v1/agent/articles/${twin.json().id}`, { status: "published" });
    assert.equal(empty.statusCode, 422);
    assert.equal(empty.json().error.code, "article_empty");

    ada = await customer(a);
    assert.deepEqual(titles(await portal("GET", a.helpHost, ada, "/v1/portal/articles")), [], "a draft is not in the help center");
    assert.equal((await portal("GET", a.helpHost, ada, `/v1/portal/articles/${refund.slug}`)).statusCode, 404);

    const published = await staff("PATCH", a.agent, `/v1/agent/articles/${refund.id}`, { status: "published" });
    assert.equal(published.statusCode, 200, published.body);
    assert.ok(published.json().published_at);
    assert.deepEqual(titles(await portal("GET", a.helpHost, ada, "/v1/portal/articles")), ["How do I get a refund?"]);

    const renamed = await staff("PATCH", a.agent, `/v1/agent/articles/${refund.id}`, { title: "Getting a refund", section: null });
    assert.equal(renamed.json().slug, refund.slug, "the address does not change");
    assert.equal(renamed.json().section, null);
    const read = await portal("GET", a.helpHost, ada, `/v1/portal/articles/${refund.slug}`);
    assert.equal(read.statusCode, 200, read.body);
    assert.equal(read.json().title, "Getting a refund");
    assert.match(read.json().body, /5 working days/);
    assert.equal(read.json().your_feedback, null);
    assert.equal(read.json().id, undefined, "the portal is not told internal ids");

    assert.equal((await staff("PATCH", a.agent, `/v1/agent/articles/${refund.id}`, {})).statusCode, 400);
    assert.equal((await staff("GET", a.agent, "/v1/agent/articles/00000000-0000-4000-8000-000000000000")).statusCode, 404);
  });

  test("only an administrator deletes; anyone on the team can unpublish", async () => {
    const extra = (await staff("POST", a.agent, "/v1/agent/articles", { title: "Old policy", body: "No longer true." })).json();
    assert.equal((await staff("PATCH", a.agent, `/v1/agent/articles/${extra.id}`, { status: "published" })).statusCode, 200);
    assert.equal((await staff("DELETE", a.agent, `/v1/agent/articles/${extra.id}`)).statusCode, 403);

    assert.equal((await staff("PATCH", a.agent, `/v1/agent/articles/${extra.id}`, { status: "draft" })).json().published_at, null);
    assert.equal((await portal("GET", a.helpHost, ada, `/v1/portal/articles/${extra.slug}`)).statusCode, 404, "withdrawn from the help center");

    assert.equal((await staff("DELETE", a.admin, `/v1/agent/articles/${extra.id}`)).statusCode, 204);
    assert.equal((await staff("GET", a.agent, `/v1/agent/articles/${extra.id}`)).statusCode, 404);

    const log = await ownerPool.query<{ action: string }>("SELECT action FROM audit_log WHERE target_id = $1 ORDER BY created_at, action", [extra.id]);
    assert.deepEqual(log.rows.map((row) => row.action).sort(), ["article.created", "article.deleted", "article.published", "article.unpublished"]);
  });
});

describe("reading in the help center", () => {
  test("search finds the closest article from an everyday sentence", async () => {
    for (const [title, body] of [
      ["Changing the name on a booking", "Open your booking and choose Edit attendee."],
      ["Where is my ticket email?", "Check your spam folder, then ask us to resend the ticket."],
    ] as const) {
      const made = (await staff("POST", a.agent, "/v1/agent/articles", { title, body })).json();
      assert.equal((await staff("PATCH", a.agent, `/v1/agent/articles/${made.id}`, { status: "published" })).statusCode, 200);
    }

    const found = await portal("GET", a.helpHost, ada, `/v1/portal/articles?q=${encodeURIComponent("I paid but never received my ticket")}`);
    assert.equal(titles(found)[0], "Where is my ticket email?");
    assert.ok(!found.body.includes("##"), "the excerpt is plain text");
    assert.deepEqual(titles(await portal("GET", a.helpHost, ada, "/v1/portal/articles?q=refun")), ["Getting a refund"], "matches from the start of a word");
    assert.deepEqual(titles(await portal("GET", a.helpHost, ada, "/v1/portal/articles?q=the")), [], "a common word alone finds nothing");
    assert.deepEqual(titles(await portal("GET", a.helpHost, ada, `/v1/portal/articles?q=${encodeURIComponent("'); DROP TABLE articles; --")}`)), []);

    // The team's own search covers drafts too.
    assert.deepEqual(titles(await staff("GET", a.agent, "/v1/agent/articles?q=refund")).sort(), ["Getting a refund", "How do I get a refund?"]);
    assert.equal(titles(await staff("GET", a.agent, "/v1/agent/articles")).length, 4);
  });

  test("a reader says whether it helped, once, and reads are counted", async () => {
    const rate = (cookie: string, helpful: boolean) => portal("POST", a.helpHost, cookie, `/v1/portal/articles/${refund.slug}/feedback`, { helpful });
    assert.equal((await rate(ada, true)).statusCode, 204);
    assert.equal((await rate(ada, false)).statusCode, 204, "changing your mind replaces your answer");
    assert.equal((await rate(await customer(a), true)).statusCode, 204);
    assert.equal((await portal("GET", a.helpHost, ada, `/v1/portal/articles/${refund.slug}`)).json().your_feedback, false);

    const seen = (await staff("GET", a.agent, `/v1/agent/articles/${refund.id}`)).json();
    assert.equal(seen.helpful, 1);
    assert.equal(seen.unhelpful, 1);
    assert.equal(seen.view_count, 2);

    assert.equal((await portal("POST", a.helpHost, ada, "/v1/portal/articles/no-such-article/feedback", { helpful: true })).statusCode, 404);
  });

  test("it takes a signed-in reader", async () => {
    assert.equal((await portal("GET", a.helpHost, null, "/v1/portal/articles")).statusCode, 401);
    assert.equal((await portal("GET", a.helpHost, null, `/v1/portal/articles/${refund.slug}`)).statusCode, 401);
    assert.equal((await app.inject({ method: "GET", url: "/v1/agent/articles" })).statusCode, 401);
  });
});

describe("whose knowledge it is", () => {
  test("another workspace sees none of it", async () => {
    assert.deepEqual(titles(await staff("GET", b.agent, "/v1/agent/articles")), []);
    assert.equal((await staff("GET", b.agent, `/v1/agent/articles/${refund.id}`)).statusCode, 404);
    assert.equal((await staff("PATCH", b.admin, `/v1/agent/articles/${refund.id}`, { title: "Taken over" })).statusCode, 404);
    assert.equal((await staff("DELETE", b.admin, `/v1/agent/articles/${refund.id}`)).statusCode, 404);

    const stranger = await customer(b);
    assert.deepEqual(titles(await portal("GET", b.helpHost, stranger, "/v1/portal/articles")), []);
    assert.equal((await portal("GET", b.helpHost, stranger, `/v1/portal/articles/${refund.slug}`)).statusCode, 404);
    // A session from one help center is nothing to another.
    assert.equal((await portal("GET", b.helpHost, ada, "/v1/portal/articles")).statusCode, 401);

    // The same address is free in a different workspace.
    assert.equal((await staff("POST", b.agent, "/v1/agent/articles", { title: "How do I get a refund?" })).json().slug, "how-do-i-get-a-refund");
  });

  test("each desk has its own articles", async () => {
    assert.equal((await staff("POST", a.admin, "/v1/admin/employee-desk/enable")).statusCode, 204);
    const bola = await employee(a);

    const vpn = await staff("POST", a.admin, "/v1/agent/articles", { title: "Connecting to the VPN", body: "Install the client, then sign in." }, "employee");
    assert.equal(vpn.statusCode, 201, vpn.body);
    assert.equal((await staff("PATCH", a.admin, `/v1/agent/articles/${vpn.json().id}`, { status: "published" }, "employee")).statusCode, 200);

    // Employees read theirs, customers read theirs.
    assert.deepEqual(titles(await portal("GET", a.teamHost, bola, "/v1/portal/articles")), ["Connecting to the VPN"]);
    assert.equal((await portal("GET", a.teamHost, bola, `/v1/portal/articles/${refund.slug}`)).statusCode, 404);
    assert.ok(!titles(await portal("GET", a.helpHost, ada, "/v1/portal/articles")).includes("Connecting to the VPN"));
    assert.equal((await portal("GET", a.helpHost, ada, `/v1/portal/articles/${vpn.json().slug}`)).statusCode, 404);
    assert.deepEqual(titles(await portal("GET", a.helpHost, ada, "/v1/portal/articles?q=vpn")), []);

    // The team sees the desk it is working in.
    assert.deepEqual(titles(await staff("GET", a.admin, "/v1/agent/articles", undefined, "employee")), ["Connecting to the VPN"]);
    assert.ok(!titles(await staff("GET", a.admin, "/v1/agent/articles")).includes("Connecting to the VPN"));
    assert.equal((await staff("GET", a.admin, `/v1/agent/articles/${vpn.json().id}`)).statusCode, 404, "not from the customer desk");
    // An agent without the employee desk cannot reach it at all.
    assert.equal((await staff("GET", a.agent, "/v1/agent/articles", undefined, "employee")).statusCode, 403);
  });
});

test("the application FAQ feed exposes only its published customer articles and follows edits", async () => {
  const url = "/v1/knowledge/faq";
  const read = (key: string) => app.inject({ url, headers: { authorization: `Bearer ${key}` } });
  async function write(fixture: Fixture, title: string, section: string, desk?: "employee") {
    const response = await staff("POST", fixture.admin, "/v1/agent/articles", { title, section, body: "A short answer." }, desk);
    assert.equal(response.statusCode, 201, response.body);
    return response.json().id;
  }
  const update = (fixture: Fixture, id: string, changes: object, desk?: "employee") =>
    staff("PATCH", fixture.admin, `/v1/agent/articles/${id}`, changes, desk);

  assert.equal((await app.inject({ url })).statusCode, 401);
  const faq = await write(a, "Ticket questions", "Shop FAQs");
  assert.equal((await read(a.apiKey)).statusCode, 200);
  assert.deepEqual((await read(a.apiKey)).json().articles, []);

  assert.equal((await update(a, faq, { status: "published" })).statusCode, 200);
  const sameDesk = await write(a, "Different product FAQ", "Another-product FAQs");
  assert.equal((await update(a, sameDesk, { status: "published" })).statusCode, 200);
  const internal = await write(a, "Internal FAQ", "Shop FAQs", "employee");
  assert.equal((await update(a, internal, { status: "published" }, "employee")).statusCode, 200);
  const other = await write(b, "Other workspace FAQ", "Shop FAQs");
  assert.equal((await update(b, other, { status: "published" })).statusCode, 200);
  assert.deepEqual((await read(a.apiKey)).json(), {
    articles: [{ slug: "ticket-questions", title: "Ticket questions", body: "A short answer." }],
  });
  assert.deepEqual(titles(await read(b.apiKey)), ["Other workspace FAQ"]);

  assert.equal((await update(a, faq, { title: "Finding tickets", body: "The updated answer." })).statusCode, 200);
  assert.deepEqual((await read(a.apiKey)).json().articles, [
    { slug: "ticket-questions", title: "Finding tickets", body: "The updated answer." },
  ]);
  assert.equal((await update(a, faq, { section: "Shop archive" })).statusCode, 200);
  assert.deepEqual((await read(a.apiKey)).json().articles, []);
  assert.equal((await update(a, faq, { section: "Shop FAQs", status: "draft" })).statusCode, 200);
  assert.deepEqual((await read(a.apiKey)).json().articles, []);
});
