import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { SignJWT } from "jose";
import { createPool, loadRootEnv, recordSlaBreaches, requireEnv, type Pool } from "@logaxp/db";
import { loadConfig, type Config } from "../src/config.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// Reports: every count comes from the request history, can be opened to the
// requests behind it, and never includes another workspace or another desk.
// Needs a migrated database: pnpm db:up && pnpm db:migrate.

loadRootEnv();

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(5).toString("hex");

interface Fixture extends Provisioned {
  slug: string;
  host: string;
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

const call = (method: "GET" | "POST", cookie: string, url: string, payload?: object) =>
  app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });

async function provision(label: string): Promise<Fixture> {
  const suffix = randomBytes(4).toString("hex");
  const slug = `rep-${label}-${suffix}`;
  const emails = { admin: `admin-${suffix}@reports.test`, agent: `agent-${suffix}@reports.test` };
  const apiKey = `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`;
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Reports ${label}`,
    ticketPrefix: label === "a" ? "REA" : "REB",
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

/** A request opened by the company's own backend for one of its users. */
async function open(fixture: Fixture, user: string, subject: string, category?: string): Promise<{ id: string; reference: string }> {
  const created = await app.inject({
    method: "POST",
    url: "/v1/tickets",
    headers: { authorization: `Bearer ${fixture.apiKey}`, "idempotency-key": unique() },
    payload: { customer: { external_user_id: user, email: `${user}@example.com` }, subject, body: "Please help.", ...(category ? { category } : {}) },
  });
  assert.equal(created.statusCode, 201, created.body);
  return created.json();
}

/** The same user, signed in to the help center. */
async function customer(fixture: Fixture, user: string) {
  const token = await new SignJWT({ email: `${user}@example.com` })
    .setProtectedHeader({ alg: "HS256", kid: fixture.sandboxSigning.keyId })
    .setSubject(user)
    .setJti(unique() + unique())
    .setExpirationTime("5m")
    .sign(new TextEncoder().encode(fixture.sandboxSigning.secret));
  const signIn = await app.inject({ method: "POST", url: "/v1/portal/session", headers: { host: fixture.host }, payload: { identity_token: token } });
  assert.equal(signIn.statusCode, 204, signIn.body);
  return `lxp_portal=${signIn.cookies.find((entry) => entry.name === "lxp_portal")!.value}`;
}

const report = async (fixture: Fixture, query = "") => {
  const response = await call("GET", fixture.agent, `/v1/agent/reports${query}`);
  assert.equal(response.statusCode, 200, response.body);
  return response.json();
};
const behind = async (fixture: Fixture, metric: string) => {
  const response = await call("GET", fixture.agent, `/v1/agent/reports/requests?metric=${metric}`);
  assert.equal(response.statusCode, 200, response.body);
  return (response.json().requests as { reference: string }[]).map((request) => request.reference);
};
const sendTransactions = (key: string | null, payload: object) =>
  app.inject({ method: "PUT", url: "/v1/transactions", headers: key ? { authorization: `Bearer ${key}` } : {}, payload });

const today = () => new Date().toISOString().slice(0, 10);

let first: { id: string; reference: string };
let second: { id: string; reference: string };
let third: { id: string; reference: string };
let elsewhere: { id: string; reference: string };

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

describe("what a report counts", () => {
  test("received, answered, resolved and reopened, from the history, for this workspace only", async () => {
    const empty = await report(a);
    assert.equal(empty.totals.received, 0);
    assert.equal(empty.totals.first_reply_median_minutes, null, "nothing answered yet, so no time to show");
    assert.equal(empty.days.length, 30, "the last 30 days when no dates are given");
    assert.equal(empty.range.to, today());

    first = await open(a, "user-1", "Charged twice", "payment");
    second = await open(a, "user-2", "Refund not received", "payment");
    third = await open(a, "user-3", "Cannot sign in");
    elsewhere = await open(b, "user-9", "Another company's request", "payment");

    assert.equal((await call("POST", a.agent, `/v1/agent/tickets/${first.id}/messages`, { body: "Looking into it.", visibility: "public" })).statusCode, 201);
    assert.equal((await call("POST", a.agent, `/v1/agent/tickets/${first.id}/messages`, { body: "Bank says pending.", visibility: "internal" })).statusCode, 201);
    assert.equal((await call("POST", a.agent, `/v1/agent/tickets/${first.id}/resolve`, { resolution_reason: "Refunded" })).statusCode, 204);

    const now = await report(a);
    assert.equal(now.totals.received, 3);
    assert.equal(now.totals.resolved, 1);
    assert.equal(now.totals.reopened, 0);
    assert.equal(now.totals.first_replies, 1);
    assert.equal(now.totals.first_replies_on_time, 1);
    assert.equal(now.totals.first_reply_median_minutes, 0, "answered within the minute");
    assert.equal(now.totals.resolution_median_minutes, 0);
    assert.deepEqual(now.previous.received, 0, "the 30 days before were empty");
    assert.deepEqual(now.days.at(-1), { day: today(), received: 3, resolved: 1 });
    assert.deepEqual(now.open_now, { open: 2, unassigned: 2, overdue: 0, waiting_on_customer: 0 });

    assert.deepEqual(now.by_source.map((slice: { name: string; requests: number }) => [slice.name, slice.requests]), [["Shop", 3]]);
    assert.deepEqual(now.by_topic.map((slice: { name: string | null; requests: number }) => [slice.name, slice.requests]), [["payment", 2], [null, 1]]);
    assert.deepEqual(now.resolution_reasons, [{ name: "Refunded", requests: 1 }]);
    // An internal note is not a reply.
    assert.deepEqual(now.people.map((person: { name: string; replies: number; resolved: number }) => [person.name, person.replies, person.resolved]), [["Agent", 1, 1]]);

    // The customer writes again: the request is reopened, and that is counted.
    const reply = await app.inject({
      method: "POST",
      url: `/v1/portal/requests/${first.reference}/messages`,
      headers: { host: a.host, cookie: await customer(a, "user-1") },
      payload: { body: "The refund never arrived." },
    });
    assert.equal(reply.statusCode, 201, reply.body);
    assert.equal((await report(a)).totals.reopened, 1);

    const other = await report(b);
    assert.equal(other.totals.received, 1);
    assert.equal(other.totals.resolved, 0);
    assert.deepEqual(other.people, []);
  });

  test("a missed target is counted, and a late first reply is not on time", async () => {
    await ownerPool.query("UPDATE tickets SET next_response_due_at = now() - interval '1 hour' WHERE id = $1", [second.id]);
    await recordSlaBreaches(appPool);

    assert.equal((await report(a)).totals.response_missed, 1);
    assert.equal((await report(b)).totals.response_missed, 0);

    assert.equal((await call("POST", a.agent, `/v1/agent/tickets/${second.id}/messages`, { body: "Sorry for the wait.", visibility: "public" })).statusCode, 201);
    const now = await report(a);
    assert.equal(now.totals.first_replies, 2);
    assert.equal(now.totals.first_replies_on_time, 1);
  });

  test("each count opens to the requests behind it", async () => {
    assert.deepEqual((await behind(a, "received")).sort(), [first.reference, second.reference, third.reference].sort());
    assert.deepEqual(await behind(a, "resolved"), [first.reference]);
    assert.deepEqual(await behind(a, "reopened"), [first.reference]);
    assert.deepEqual(await behind(a, "response_missed"), [second.reference]);
    assert.deepEqual(await behind(a, "resolution_missed"), []);
    assert.deepEqual(await behind(b, "received"), [elsewhere.reference]);

    assert.equal((await call("GET", a.agent, "/v1/agent/reports/requests?metric=everything")).statusCode, 400);
    assert.equal((await call("GET", a.agent, "/v1/agent/reports/requests")).statusCode, 400);
  });

  test("a chosen period, in whole days, with its limits", async () => {
    const past = await report(a, "?from=2020-01-01&to=2020-01-31");
    assert.equal(past.totals.received, 0);
    assert.equal(past.days.length, 31);
    assert.deepEqual(past.range, { from: "2020-01-01", to: "2020-01-31", timezone: "UTC" });

    assert.equal((await report(a, "?days=7")).days.length, 7);
    assert.equal((await report(a, `?from=${today()}&to=${today()}`)).totals.received, 3);

    assert.equal((await call("GET", a.agent, "/v1/agent/reports?from=2020-02-01&to=2020-01-01")).statusCode, 422);
    assert.equal((await call("GET", a.agent, "/v1/agent/reports?from=2020-01-01&to=2022-01-01")).statusCode, 422, "more than a year");
    assert.equal((await call("GET", a.agent, "/v1/agent/reports?days=0")).statusCode, 400);
    assert.equal((await call("GET", a.agent, "/v1/agent/reports?from=yesterday")).statusCode, 400);
    assert.equal((await app.inject({ method: "GET", url: "/v1/agent/reports" })).statusCode, 401);
  });
});

describe("requests per 1,000 transactions", () => {
  test("the connected application says how busy it was, and the report divides", async () => {
    assert.deepEqual((await report(a)).per_thousand, [], "nothing to divide by until the application reports");

    assert.equal((await sendTransactions(null, { day: today(), count: 10 })).statusCode, 401);
    assert.equal((await sendTransactions(a.apiKey, { day: today(), count: -1 })).statusCode, 400);
    assert.equal((await sendTransactions(a.apiKey, { day: "2999-01-01", count: 10 })).statusCode, 422);

    assert.equal((await sendTransactions(a.apiKey, { day: today(), count: 500 })).statusCode, 204);
    // Sending the day again replaces it.
    assert.equal((await sendTransactions(a.apiKey, { day: today(), count: 2000 })).statusCode, 204);

    assert.deepEqual((await report(a)).per_thousand, [
      { application: "Shop", environment: "sandbox", transactions: 2000, days_reported: 1, requests: 3, per_thousand: 1.5 },
    ]);
    assert.deepEqual((await report(b)).per_thousand, [], "another workspace's volume is its own");
  });
});

describe("a report stays inside its desk", () => {
  test("a request on the employee desk is not counted on the customer desk", async () => {
    await ownerPool.query("UPDATE tickets SET desk = 'employee' WHERE id = $1", [third.id]);

    assert.equal((await report(a)).totals.received, 2);
    assert.ok(!(await behind(a, "received")).includes(third.reference));
    // This agent was never given the employee desk.
    const asked = await app.inject({ method: "GET", url: "/v1/agent/reports", headers: { cookie: a.agent, "x-desk": "employee" } });
    assert.equal(asked.statusCode, 403);
    assert.equal(asked.json().error.code, "desk_not_allowed");
  });
});

test("report pagination keeps older events reachable while newer events arrive", async () => {
  const ticket = await open(b, "pagination", "Report pagination");
  const insertEvents = (count: number) => ownerPool.query(
    "INSERT INTO ticket_events (workspace_id,ticket_id,type,actor_type) SELECT workspace_id,id,'ticket.reopened','system' FROM tickets CROSS JOIN generate_series(1,$2::int) WHERE id=$1",
    [ticket.id, count],
  );
  await insertEvents(501);
  const path = "/v1/agent/reports/requests?metric=reopened";
  const first = (await call("GET", b.agent, path)).json();
  assert.equal(first.requests.length, 500);
  assert.equal(first.next_cursor, first.requests[499].event_id);
  await insertEvents(1);
  const second = (await call("GET", b.agent, path + "&before=" + first.next_cursor)).json();
  assert.equal(second.requests.filter((row: {id:string}) => row.id === ticket.id).length, 1);
  assert.equal(second.next_cursor, null);
  assert.ok(BigInt(second.requests[0].event_id) < BigInt(first.next_cursor));
  assert.equal((await call("GET", b.agent, path + "&before=invalid")).statusCode, 400);
});

test("inbox and search reach ticket 101 across tied sort keys", async () => {
  const marker = "pagination" + unique();
  const ids: string[] = [];
  for (let i=0; i<101; i++) ids.push((await open(b, marker, marker)).id);
  await ownerPool.query("UPDATE tickets SET updated_at='2026-10-01 12:00:00.123456+00',next_response_due_at=null WHERE id=ANY($1::uuid[])", [ids]);
  for (const path of ["/v1/agent/tickets?view=all", "/v1/agent/search?q=" + marker]) {
    const page = (await call("GET", b.agent, path)).json();
    assert.equal(page.tickets.length,100);
    assert.ok(page.next_cursor);
    const second = await call("GET", b.agent, path + "&cursor=" + page.next_cursor);
    assert.equal(second.statusCode,200,second.body);
    const combined = [...page.tickets,...second.json().tickets].map(row=>row.id);
    assert.equal(new Set(combined).size,combined.length);
    assert.ok(ids.every(id=>combined.includes(id)));
  }
});
