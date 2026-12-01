import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { SignJWT } from "jose";
import { createPool, loadRootEnv, requireEnv, type Pool } from "@logaxp/db";
import { loadConfig, type Config } from "../src/config.ts";
import { generateApiKey } from "../src/lib/secrets.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";
import { askForRating } from "../../worker/src/askForRating.ts";
import type { OutboundEmail } from "../../worker/src/email.ts";

// Customer ratings: resolving a request asks its customer, once, by email; a
// link per score opens the help center's rating page; the desk sees the
// rating on the request and in Reports.

loadRootEnv();

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(6).toString("hex");

interface Fixture extends Provisioned {
  slug: string;
  host: string;
  cookie: { admin: string; agent: string };
}

let config: Config;
let ownerPool: Pool;
let appPool: Pool;
let app: FastifyInstance;
let a: Fixture;
let b: Fixture;

const sent: OutboundEmail[] = [];
const transport = { send: async (email: OutboundEmail) => void sent.push(email) };
const portal = { scheme: "https", baseDomain: "help.localhost:4301", employeeBaseDomain: "team.localhost:4301" };

async function provision(label: string): Promise<Fixture> {
  const suffix = unique();
  const slug = `ratings-${label}-${suffix}`;
  const email = { admin: `admin-${suffix}@ratings.test`, agent: `agent-${suffix}@ratings.test` };
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Ratings ${label.toUpperCase()}`,
    ticketPrefix: label === "a" ? "RTA" : "RTB",
    staff: [
      { email: email.admin, displayName: "Ada Admin", role: "admin", password: PASSWORD },
      { email: email.agent, displayName: "Tunde Agent", role: "agent", password: PASSWORD },
    ],
    teams: [{ name: "Payments", isFallback: true, members: [email.agent] }],
    application: { name: "App", slug: "app", contextFields: [] },
    sandboxApiKey: generateApiKey("sandbox").key,
    secretsKey: requireEnv("SECRETS_KEY"),
  });
  const cookie = {} as Fixture["cookie"];
  for (const who of ["admin", "agent"] as const) {
    const entered = await app.inject({ method: "POST", url: "/v1/staff/sessions", payload: { workspace: slug, email: email[who], password: PASSWORD } });
    assert.equal(entered.statusCode, 204, entered.body);
    cookie[who] = `lxp_staff=${entered.cookies.find((entry) => entry.name === "lxp_staff")!.value}`;
  }
  return { ...provisioned, slug, host: `${slug}.${config.portalBaseDomain}`, cookie };
}

async function signInCustomer(fixture: Fixture, who = "ada"): Promise<string> {
  const token = await new SignJWT({ email: `${who}-${unique()}@example.com`, name: `${who} Obi` })
    .setProtectedHeader({ alg: "HS256", kid: fixture.sandboxSigning.keyId })
    .setSubject(`user-${who}-${unique()}`)
    .setIssuedAt()
    .setExpirationTime("5m")
    .setJti(unique())
    .sign(new TextEncoder().encode(fixture.sandboxSigning.secret));
  const response = await app.inject({ method: "POST", url: "/v1/portal/session", headers: { host: fixture.host }, payload: { identity_token: token } });
  assert.equal(response.statusCode, 204, response.body);
  return `lxp_portal=${response.cookies.find((cookie) => cookie.name === "lxp_portal")!.value}`;
}

const staff = (fixture: Fixture, who: "admin" | "agent" = "agent") => ({
  get: (url: string) => app.inject({ url, headers: { cookie: fixture.cookie[who] } }),
  post: (url: string, payload: object = {}) => app.inject({ method: "POST", url, headers: { cookie: fixture.cookie[who] }, payload }),
  put: (url: string, payload: object) => app.inject({ method: "PUT", url, headers: { cookie: fixture.cookie[who] }, payload }),
});
const customer = (fixture: Fixture, cookie: string) => ({
  get: (url: string) => app.inject({ url, headers: { host: fixture.host, cookie } }),
  post: (url: string, payload: object) => app.inject({ method: "POST", url, headers: { host: fixture.host, cookie }, payload }),
});
const publicPage = (fixture: Fixture) => ({
  get: (url: string) => app.inject({ url, headers: { host: fixture.host } }),
  post: (url: string, payload: object) => app.inject({ method: "POST", url, headers: { host: fixture.host }, payload }),
});

/** A request from a new customer, taken and resolved by the agent. Returns what the rating needs. */
async function resolvedRequest(fixture: Fixture) {
  const cookie = await signInCustomer(fixture);
  const created = await customer(fixture, cookie).post("/v1/portal/requests", { subject: "Refund not received", body: "Please help." });
  assert.equal(created.statusCode, 201, created.body);
  const reference: string = created.json().reference;
  const ticketId: string = (await staff(fixture).get(`/v1/agent/search?q=${reference}`)).json().tickets[0].id;
  const me = (await staff(fixture).get("/v1/staff/me")).json();
  assert.equal((await staff(fixture).post(`/v1/agent/tickets/${ticketId}/assign`, { assignee_id: me.membership_id ?? me.id })).statusCode < 300, true);
  const resolved = await staff(fixture).post(`/v1/agent/tickets/${ticketId}/resolve`, { resolution_reason: "Refund sent" });
  assert.ok(resolved.statusCode < 300, resolved.body);
  const rating = await ownerPool.query<{ id: string }>("SELECT id FROM satisfaction_ratings WHERE ticket_id = $1", [ticketId]);
  return { cookie, reference, ticketId, ratingId: rating.rows[0]?.id };
}

/** Runs the worker's job and returns the token from the "Great" link in the email it sent. */
async function emailFor(fixture: Fixture, ratingId: string) {
  const before = sent.length;
  const outcome = await askForRating(appPool, transport, portal, { workspaceId: fixture.workspaceId, ratingId });
  assert.equal(outcome, "sent");
  const email = sent[before]!;
  const links = [...email.text.matchAll(/https:\/\/\S+\/rate#rating=([A-Za-z0-9_-]+)&score=(\d)/g)];
  return { email, links, token: links[0]![1]! };
}

before(async () => {
  config = { ...loadConfig(), rateLimits: { global: 100_000, signIn: 100_000, createTicket: 100_000, portalSignIn: 100_000, upload: 100_000, signup: 100_000, ai: 100_000 } };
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

describe("asking", () => {
  test("resolving a request asks its customer once, by an email with five links, and keeps only the token's hash", async () => {
    const { reference, ratingId } = await resolvedRequest(a);
    assert.ok(ratingId, "a rating is waiting to be asked for");
    const queued = await ownerPool.query<{ run_at: Date }>(
      `SELECT j.run_at FROM graphile_worker._private_jobs j JOIN graphile_worker._private_tasks t ON t.id = j.task_id
        WHERE t.identifier = 'ask_for_rating' AND j.payload ->> 'ratingId' = $1`,
      [ratingId],
    );
    assert.equal(queued.rows.length, 1);
    assert.ok(queued.rows[0]!.run_at.getTime() > Date.now() + 25 * 60_000, "half an hour later");

    const { email, links, token } = await emailFor(a, ratingId!);
    assert.match(email.subject, new RegExp(`How did we do\\? \\[${reference}\\]`));
    assert.deepEqual(links.map((link) => link[2]), ["1", "2", "3", "4", "5"]);
    assert.ok(email.html?.includes("Great") && email.html.includes("Very bad"));
    assert.match(email.text, /resolved by Tunde Agent/);
    const stored = await ownerPool.query<{ token_hash: string; sent_at: Date | null }>("SELECT token_hash, sent_at FROM satisfaction_ratings WHERE id = $1", [ratingId]);
    assert.ok(stored.rows[0]!.sent_at && stored.rows[0]!.token_hash !== token);

    assert.equal(await askForRating(appPool, transport, portal, { workspaceId: a.workspaceId, ratingId: ratingId! }), "skipped", "never twice");
  });

  test("not when the request was reopened before the email went, nor when the workspace stopped asking", async () => {
    const reopened = await resolvedRequest(a);
    await ownerPool.query("UPDATE tickets SET status = 'open' WHERE id = $1", [reopened.ticketId]);
    assert.equal(await askForRating(appPool, transport, portal, { workspaceId: a.workspaceId, ratingId: reopened.ratingId! }), "skipped");

    assert.equal((await staff(a).put("/v1/admin/ratings", { ask_for_ratings: false })).statusCode, 403, "an agent cannot change it");
    const off = await staff(a, "admin").put("/v1/admin/ratings", { ask_for_ratings: false });
    assert.deepEqual(off.json(), { ask_for_ratings: false });
    const quiet = await resolvedRequest(a);
    assert.equal(quiet.ratingId, undefined, "nobody is asked");
    assert.deepEqual((await staff(a, "admin").put("/v1/admin/ratings", { ask_for_ratings: true })).json(), { ask_for_ratings: true });
    assert.deepEqual((await staff(a, "admin").get("/v1/admin/ratings")).json(), { ask_for_ratings: true });
  });
});

describe("rating", () => {
  test("from the email's link, without signing in: a score, then a comment, then a change of mind", async () => {
    const { reference, ticketId, ratingId } = await resolvedRequest(a);
    const { token } = await emailFor(a, ratingId!);
    const page = publicPage(a);

    const shown = await page.get(`/v1/portal/ratings/${token}`);
    assert.equal(shown.statusCode, 200, shown.body);
    assert.deepEqual([shown.json().reference, shown.json().score, shown.json().open], [reference, null, true]);

    assert.equal((await page.post(`/v1/portal/ratings/${token}`, { score: 5 })).json().score, 5);
    const commented = (await page.post(`/v1/portal/ratings/${token}`, { score: 5, comment: "  Quick and kind.  " })).json();
    assert.deepEqual([commented.score, commented.comment], [5, "Quick and kind."]);
    const changed = (await page.post(`/v1/portal/ratings/${token}`, { score: 4 })).json();
    assert.deepEqual([changed.score, changed.comment], [4, "Quick and kind."], "a score alone keeps the comment");
    assert.equal((await page.post(`/v1/portal/ratings/${token}`, { score: 4, comment: "" })).json().comment, null);

    assert.equal((await page.post(`/v1/portal/ratings/${token}`, { score: 6 })).statusCode, 400);
    assert.equal((await page.get(`/v1/portal/ratings/${"x".repeat(43)}`)).statusCode, 404);
    assert.equal((await publicPage(b).get(`/v1/portal/ratings/${token}`)).statusCode, 404, "another workspace's help center knows nothing of it");

    const desk = (await staff(a).get(`/v1/agent/tickets/${ticketId}/rating`)).json().rating;
    assert.deepEqual([desk.score, desk.label, desk.agent.name, desk.queue.name], [4, "Good", "Tunde Agent", "Payments"]);
    const history = await ownerPool.query<{ n: number }>("SELECT count(*)::int AS n FROM ticket_events WHERE ticket_id = $1 AND type = 'ticket.rated'", [ticketId]);
    assert.ok(history.rows[0]!.n >= 3);
  });

  test("from the request in the help center, only by its own customer and only once it is resolved", async () => {
    const { cookie, reference, ratingId } = await resolvedRequest(a);
    const detail = (await customer(a, cookie).get(`/v1/portal/requests/${reference}`)).json();
    assert.deepEqual([detail.rating.score, detail.rating.open], [null, true], "offered on the request before any email");
    const rated = await customer(a, cookie).post(`/v1/portal/requests/${reference}/rating`, { score: 2, comment: "Took a week." });
    assert.deepEqual([rated.statusCode, rated.json().score], [200, 2]);

    const stranger = await signInCustomer(a, "kemi");
    assert.equal((await customer(a, stranger).post(`/v1/portal/requests/${reference}/rating`, { score: 5 })).statusCode, 404);
    const open = await customer(a, stranger).post("/v1/portal/requests", { subject: "Still open", body: "Hello" });
    assert.equal((await customer(a, stranger).post(`/v1/portal/requests/${open.json().reference}/rating`, { score: 5 })).statusCode, 404);
    assert.equal((await customer(a, stranger).get(`/v1/portal/requests/${open.json().reference}`)).json().rating, null);

    // Once rated, the email is not sent at all.
    assert.equal(await askForRating(appPool, transport, portal, { workspaceId: a.workspaceId, ratingId: ratingId! }), "skipped");
  });

  test("no longer after 30 days", async () => {
    const { ratingId } = await resolvedRequest(a);
    const { token } = await emailFor(a, ratingId!);
    await ownerPool.query("UPDATE satisfaction_ratings SET sent_at = now() - interval '31 days' WHERE id = $1", [ratingId]);
    assert.equal((await publicPage(a).get(`/v1/portal/ratings/${token}`)).json().open, false);
    const late = await publicPage(a).post(`/v1/portal/ratings/${token}`, { score: 5 });
    assert.deepEqual([late.statusCode, late.json().error.code], [409, "rating_closed"]);
  });
});

describe("reports", () => {
  test("the score is the share of answers that were Good or Great, by person and queue, with what customers wrote", async () => {
    const report = (await staff(a, "admin").get("/v1/agent/reports?days=7")).json().satisfaction;
    // Earlier tests left a 4 (comment removed) and a 2 with a comment.
    assert.ok(report.answered >= 2, JSON.stringify(report));
    assert.equal(report.score, Math.round((report.good / report.answered) * 100));
    assert.deepEqual(report.by_score.map((row: { score: number }) => row.score), [1, 2, 3, 4, 5]);
    assert.equal(report.by_person[0].name, "Tunde Agent");
    assert.equal(report.by_queue[0].name, "Payments");
    assert.ok(report.recent.some((row: { comment: string | null; label: string }) => row.comment === "Took a week." && row.label === "Bad"));
    const other = (await staff(b, "admin").get("/v1/agent/reports?days=7")).json().satisfaction;
    assert.deepEqual([other.answered, other.score], [0, null], "each workspace its own");
  });
});
