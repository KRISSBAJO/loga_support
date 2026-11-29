import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { SignJWT } from "jose";
import { createPool, loadRootEnv, recordSlaBreaches, requireEnv, withWorkspace, type Pool } from "@logaxp/db";
import { loadConfig, type Config } from "../src/config.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// Service targets counted in working time: the arithmetic, how a request's
// two clocks start, stop and carry on, and how a missed target is recorded.
// Needs a migrated database: pnpm db:up && pnpm db:migrate.

loadRootEnv();

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(5).toString("hex");

interface Fixture extends Provisioned {
  slug: string;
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

const call = (method: "GET" | "PUT" | "POST", cookie: string, url: string, payload?: object) =>
  app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });

async function provision(label: string): Promise<Fixture> {
  const suffix = randomBytes(4).toString("hex");
  const slug = `sla-${label}-${suffix}`;
  const emails = { admin: `admin-${suffix}@sla.test`, agent: `agent-${suffix}@sla.test` };
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `SLA ${label}`,
    ticketPrefix: label === "a" ? "SLA" : "SLB",
    staff: [
      { email: emails.admin, displayName: "Admin", role: "admin", password: PASSWORD },
      { email: emails.agent, displayName: "Agent", role: "agent", password: PASSWORD },
    ],
    application: { name: "App", slug: "app", contextFields: [] },
    sandboxApiKey: `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`,
    secretsKey: requireEnv("SECRETS_KEY"),
  });
  const cookie = async (email: string) => {
    const signIn = await app.inject({ method: "POST", url: "/v1/staff/sessions", payload: { workspace: slug, email, password: PASSWORD } });
    assert.equal(signIn.statusCode, 204, signIn.body);
    return `lxp_staff=${signIn.cookies.find((entry) => entry.name === "lxp_staff")!.value}`;
  };
  return { ...provisioned, slug, host: `${slug}.${config.portalBaseDomain}`, admin: await cookie(emails.admin), agent: await cookie(emails.agent) };
}

const WEEK = { mon: [["09:00", "17:00"]], tue: [["09:00", "17:00"]], wed: [["09:00", "17:00"]], thu: [["09:00", "17:00"]], fri: [["09:00", "17:00"]] };
const settings = (extra: object = {}) => ({
  timezone: "Africa/Lagos",
  hours: WEEK,
  response_target_minutes: 60,
  resolution_target_minutes: 480,
  holidays: [],
  ...extra,
});
const save = (fixture: Fixture, body: object) => call("PUT", fixture.admin, "/v1/admin/sla", body);

/** Working time added to a moment, as the workspace's own calendar counts it. Times are written in the workspace's zone. */
async function add(fixture: Fixture, zone: string, local: string, minutes: number): Promise<string> {
  const { rows } = await withWorkspace(appPool, fixture.workspaceId, (tx) =>
    tx.query<{ due: string }>(
      "SELECT to_char(add_business_minutes($1::timestamp AT TIME ZONE $2, $3) AT TIME ZONE $2, 'YYYY-MM-DD HH24:MI') AS due",
      [local, zone, minutes],
    ),
  );
  return rows[0]!.due;
}
async function between(fixture: Fixture, zone: string, from: string, to: string): Promise<number> {
  const { rows } = await withWorkspace(appPool, fixture.workspaceId, (tx) =>
    tx.query<{ minutes: number }>("SELECT business_minutes_between($1::timestamp AT TIME ZONE $3, $2::timestamp AT TIME ZONE $3) AS minutes", [from, to, zone]),
  );
  return rows[0]!.minutes;
}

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

describe("setting working hours and targets", () => {
  test("only an administrator can, and the settings are checked", async () => {
    assert.equal((await call("GET", a.agent, "/v1/admin/sla")).statusCode, 403);
    assert.equal((await call("PUT", a.agent, "/v1/admin/sla", settings())).statusCode, 403);

    const fresh = (await call("GET", a.admin, "/v1/admin/sla")).json();
    assert.equal(fresh.timezone, "UTC");
    assert.deepEqual(fresh.hours, {}, "a new workspace counts every hour");
    assert.equal(fresh.resolution_target_minutes, null);

    const unknownZone = await save(a, settings({ timezone: "Mars/Olympus" }));
    assert.equal(unknownZone.statusCode, 422);
    assert.equal(unknownZone.json().error.code, "unknown_timezone");
    const backwards = await save(a, settings({ hours: { mon: [["17:00", "09:00"]] } }));
    assert.equal(backwards.statusCode, 422);
    assert.equal(backwards.json().error.code, "invalid_hours");
    assert.equal((await save(a, settings({ hours: { mon: [["09:00", "13:00"], ["12:00", "17:00"]] } }))).statusCode, 422, "overlapping hours");
    assert.equal((await save(a, settings({ hours: { mon: [["9am", "5pm"]] } }))).statusCode, 400);
    assert.equal((await save(a, settings({ response_target_minutes: 0 }))).statusCode, 400);

    const saved = await save(a, settings({ holidays: [{ day: "2031-01-01", name: "New Year's Day" }] }));
    assert.equal(saved.statusCode, 200, saved.body);
    assert.equal(saved.json().timezone, "Africa/Lagos");
    assert.deepEqual(saved.json().hours.mon, [["09:00", "17:00"]]);
    assert.deepEqual(saved.json().holidays, [{ day: "2031-01-01", name: "New Year's Day" }]);
    assert.ok(saved.json().example.response_due_at, "it says when a request arriving now would be due");

    // The other workspace's calendar is its own.
    assert.deepEqual((await call("GET", b.admin, "/v1/admin/sla")).json().hours, {});
  });
});

describe("counting working time", () => {
  test("nights, weekends and holidays do not count", async () => {
    const zone = "Africa/Lagos";
    // 2031-01-03 is a Friday.
    assert.equal(await add(a, zone, "2031-01-03 10:00", 60), "2031-01-03 11:00", "within the day");
    assert.equal(await add(a, zone, "2031-01-03 16:30", 60), "2031-01-06 09:30", "Friday evening carries to Monday");
    assert.equal(await add(a, zone, "2031-01-04 12:00", 30), "2031-01-06 09:30", "Saturday starts on Monday");
    assert.equal(await add(a, zone, "2031-01-06 07:00", 15), "2031-01-06 09:15", "before opening starts at opening");
    assert.equal(await add(a, zone, "2031-01-06 20:00", 15), "2031-01-07 09:15", "after closing starts next morning");
    assert.equal(await add(a, zone, "2031-01-06 09:00", 480), "2031-01-06 17:00", "a full day ends at closing");
    assert.equal(await add(a, zone, "2031-01-06 09:00", 481), "2031-01-07 09:01");
    assert.equal(await add(a, zone, "2031-01-06 09:00", 960), "2031-01-07 17:00", "two full days");
    // New Year's Day 2031 is a Wednesday and a holiday here.
    assert.equal(await add(a, zone, "2030-12-31 16:30", 60), "2031-01-02 09:30", "the holiday is skipped");

    assert.equal(await between(a, zone, "2031-01-03 16:00", "2031-01-06 10:00"), 120, "an hour on Friday and an hour on Monday");
    assert.equal(await between(a, zone, "2031-01-04 00:00", "2031-01-05 23:59"), 0, "a weekend holds no working time");
    assert.equal(await between(a, zone, "2030-12-31 09:00", "2031-01-02 17:00"), 960, "the holiday is not counted");
    assert.equal(await between(a, zone, "2031-01-06 12:00", "2031-01-06 11:00"), 0, "never negative");
  });

  test("a lunch break, a clock change and a team with no set hours", async () => {
    // Split hours: closed 13:00 to 14:00.
    assert.equal((await save(a, settings({ hours: { mon: [["09:00", "13:00"], ["14:00", "17:00"]] } }))).statusCode, 200);
    assert.equal(await add(a, "Africa/Lagos", "2031-01-06 12:30", 60), "2031-01-06 14:30");

    // Clocks go forward in New York on Sunday 9 March 2031: Monday 9:30 is still 9:30 on the wall.
    assert.equal((await save(a, settings({ timezone: "America/New_York" }))).statusCode, 200);
    assert.equal(await add(a, "America/New_York", "2031-03-07 16:30", 60), "2031-03-10 09:30");

    // Workspace B never set hours: every minute counts.
    assert.equal(await add(b, "UTC", "2031-01-04 23:30", 60), "2031-01-05 00:30");
    assert.equal(await between(b, "UTC", "2031-01-04 00:00", "2031-01-05 00:00"), 1440);

    assert.equal((await save(a, settings())).statusCode, 200);
  });
});

describe("a request's two clocks", () => {
  async function customer(fixture: Fixture) {
    const sub = `user-${unique()}`;
    const token = await new SignJWT({ email: `${sub}@example.com`, name: "Ada Obi" })
      .setProtectedHeader({ alg: "HS256", kid: fixture.sandboxSigning.keyId })
      .setSubject(sub)
      .setJti(unique() + unique())
      .setExpirationTime("5m")
      .sign(new TextEncoder().encode(fixture.sandboxSigning.secret));
    const signIn = await app.inject({ method: "POST", url: "/v1/portal/session", headers: { host: fixture.host }, payload: { identity_token: token } });
    assert.equal(signIn.statusCode, 204, signIn.body);
    return `lxp_portal=${signIn.cookies.find((entry) => entry.name === "lxp_portal")!.value}`;
  }
  const portalPost = (fixture: Fixture, cookie: string, url: string, payload: object) =>
    app.inject({ method: "POST", url, headers: { host: fixture.host, cookie }, payload });
  const row = async (reference: string) =>
    (
      await ownerPool.query<{
        id: string;
        created_at: Date;
        next_response_due_at: Date | null;
        resolution_due_at: Date | null;
        resolution_remaining_minutes: number | null;
        response_breached_at: Date | null;
        resolution_breached_at: Date | null;
      }>(
        `SELECT id, created_at, next_response_due_at, resolution_due_at, resolution_remaining_minutes, response_breached_at, resolution_breached_at
           FROM tickets WHERE reference = $1`,
        [reference],
      )
    ).rows[0]!;
  const expected = async (fixture: Fixture, from: Date, minutes: number) =>
    (await withWorkspace(appPool, fixture.workspaceId, (tx) => tx.query<{ due: Date }>("SELECT add_business_minutes($1, $2) AS due", [from, minutes]))).rows[0]!.due;

  test("both start in working time; the resolution clock stops while waiting for the customer and carries on after", async () => {
    const ada = await customer(a);
    const created = await portalPost(a, ada, "/v1/portal/requests", { subject: "Refund", body: "Please refund me." });
    assert.equal(created.statusCode, 201, created.body);
    const reference: string = created.json().reference;

    const started = await row(reference);
    assert.equal(started.next_response_due_at!.getTime(), (await expected(a, started.created_at, 60)).getTime(), "an hour of working time to answer");
    assert.equal(started.resolution_due_at!.getTime(), (await expected(a, started.created_at, 480)).getTime(), "eight working hours to resolve");

    const detail = (await call("GET", a.agent, `/v1/agent/tickets/${started.id}`)).json();
    assert.deepEqual(detail.sla, { timezone: "Africa/Lagos", working_hours: true, response_target_minutes: 60, resolution_target_minutes: 480 });
    assert.equal(detail.resolution_paused, false);

    // The team answers: nothing is owed, and the resolution clock stops with its time kept.
    assert.equal((await call("POST", a.agent, `/v1/agent/tickets/${started.id}/messages`, { body: "Which booking?", visibility: "public" })).statusCode, 201);
    const waiting = await row(reference);
    assert.equal(waiting.next_response_due_at, null);
    assert.equal(waiting.resolution_due_at, null);
    assert.ok(waiting.resolution_remaining_minutes! >= 478 && waiting.resolution_remaining_minutes! <= 480, `kept ${waiting.resolution_remaining_minutes}`);
    assert.equal((await call("GET", a.agent, `/v1/agent/tickets/${started.id}`)).json().resolution_paused, true);
    // An internal note changes neither clock.
    assert.equal((await call("POST", a.agent, `/v1/agent/tickets/${started.id}/messages`, { body: "Chasing.", visibility: "internal" })).statusCode, 201);
    assert.equal((await row(reference)).resolution_remaining_minutes, waiting.resolution_remaining_minutes);

    // The customer answers: an hour to reply again, and resolution carries on with what was left.
    const before = new Date();
    assert.equal((await portalPost(a, ada, `/v1/portal/requests/${reference}/messages`, { body: "Booking 20417." })).statusCode, 201);
    const resumed = await row(reference);
    assert.ok(resumed.next_response_due_at);
    assert.equal(resumed.resolution_remaining_minutes, null);
    const carried = await expected(a, before, waiting.resolution_remaining_minutes!);
    assert.ok(Math.abs(resumed.resolution_due_at!.getTime() - carried.getTime()) < 2 * 60_000, "the time spent waiting on the customer was not charged");

    // Resolved, then reopened by the customer: a fresh resolution target.
    assert.equal((await call("POST", a.agent, `/v1/agent/tickets/${started.id}/resolve`, { resolution_reason: "Refunded" })).statusCode, 204);
    assert.equal((await row(reference)).next_response_due_at, null);
    assert.equal((await portalPost(a, ada, `/v1/portal/requests/${reference}/messages`, { body: "It has not arrived." })).statusCode, 201);
    const reopened = await row(reference);
    const fresh = await expected(a, new Date(), 480);
    assert.ok(Math.abs(reopened.resolution_due_at!.getTime() - fresh.getTime()) < 2 * 60_000);
  });

  test("a missed target is recorded once, in the request's history, and only for its own workspace", async () => {
    const created = await portalPost(a, await customer(a), "/v1/portal/requests", { subject: "Late", body: "Hello?" });
    const reference: string = created.json().reference;
    const other = await portalPost(b, await customer(b), "/v1/portal/requests", { subject: "On time", body: "Hello." });
    const { id } = await row(reference);

    await recordSlaBreaches(appPool);
    assert.equal((await row(reference)).response_breached_at, null, "not late yet");

    // Time passes: both targets are now behind us.
    const responseDue = new Date(Date.now() - 30 * 60_000);
    await ownerPool.query("UPDATE tickets SET next_response_due_at = $2, resolution_due_at = $3 WHERE id = $1", [id, responseDue, new Date(Date.now() - 60_000)]);
    assert.ok((await recordSlaBreaches(appPool)) >= 2);
    const late = await row(reference);
    assert.equal(late.response_breached_at!.getTime(), responseDue.getTime(), "stamped with when it was due, not when it was noticed");
    assert.ok(late.resolution_breached_at);

    const events = async () =>
      (await ownerPool.query<{ type: string; data: { first_response?: boolean } }>("SELECT type, data FROM ticket_events WHERE ticket_id = $1 AND type LIKE 'sla.%' ORDER BY id", [id])).rows;
    assert.deepEqual((await events()).map((event) => event.type), ["sla.response_breached", "sla.resolution_breached"]);
    assert.equal((await events())[0]!.data.first_response, true);
    await recordSlaBreaches(appPool);
    assert.equal((await events()).length, 2, "recorded once");

    // The agent sees it; workspace B's request is untouched.
    const detail = (await call("GET", a.agent, `/v1/agent/tickets/${id}`)).json();
    assert.ok(detail.response_breached_at && detail.resolution_breached_at);
    assert.equal((await row(other.json().reference)).response_breached_at, null);

    // Answering late does not erase that it was late.
    assert.equal((await call("POST", a.agent, `/v1/agent/tickets/${id}/messages`, { body: "Sorry for the wait.", visibility: "public" })).statusCode, 201);
    assert.ok((await row(reference)).response_breached_at);
  });
});
