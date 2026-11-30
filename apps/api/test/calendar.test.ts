import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { createPool, loadRootEnv, requireEnv, type Pool } from "@logaxp/db";
import { loadConfig, type Config } from "../src/config.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// The desk's calendar: what comes due, who is on call and away, closed days,
// planned work, incidents and alerts, between two times. Read as the person
// asking, so what they cannot open is not on it. And a private feed for a
// calendar app, holding only the person's own turns and reminders.
// Needs a migrated database: pnpm db:up && pnpm db:migrate.

loadRootEnv();

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(4).toString("hex");
const DAY = 86_400_000;

type Who = "admin" | "tunde" | "kemi";
interface Fixture extends Provisioned {
  slug: string;
  apiKey: string;
  cookie: Record<Who, string>;
  id: Record<Who, string>;
}
let config: Config;
let ownerPool: Pool;
let appPool: Pool;
let app: FastifyInstance;
let a: Fixture;
let b: Fixture;

type Method = "GET" | "POST" | "DELETE" | "PUT";
const call = (method: Method, cookie: string, url: string, payload?: object) => app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
const as = (who: Who, fixture = a) => ({
  get: (url: string) => call("GET", fixture.cookie[who], url),
  post: (url: string, payload?: object) => call("POST", fixture.cookie[who], url, payload ?? {}),
  delete: (url: string) => call("DELETE", fixture.cookie[who], url),
});
interface Item {
  kind: string;
  id: string;
  at?: string;
  from?: string;
  to?: string | null;
  late?: boolean;
  title?: string;
  ticket?: { id: string; reference: string; queue: { name: string; color: string } | null; mine: boolean };
  person?: { id: string; name: string };
  until?: string;
}
interface Calendar {
  timezone: string;
  holidays: { day: string; name: string }[];
  items: Item[];
  on_call: { schedule_name: string; membership_id: string; name: string; from: string; to: string; cover: boolean }[];
  people: { id: string; name: string }[];
  queues: { name: string; color: string }[];
}
const window = (fromOffset = -1, days = 7) => {
  const from = new Date(Date.now() + fromOffset * DAY);
  const to = new Date(from.getTime() + days * DAY);
  return `from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`;
};
const calendar = async (who: Who, fixture = a, query = window()): Promise<Calendar> => {
  const found = await as(who, fixture).get(`/v1/agent/calendar?${query}`);
  assert.equal(found.statusCode, 200, found.body);
  return found.json();
};
async function ticket(fixture: Fixture, subject: string): Promise<string> {
  const created = await app.inject({
    method: "POST",
    url: "/v1/tickets",
    headers: { authorization: `Bearer ${fixture.apiKey}`, "idempotency-key": unique() },
    payload: { customer: { external_user_id: `user-${unique()}`, email: `${unique()}@example.com`, name: "Ada Customer" }, subject, body: "It stopped working this morning." },
  });
  assert.equal(created.statusCode, 201, created.body);
  return created.json().id;
}

async function provision(label: string): Promise<Fixture> {
  const suffix = unique();
  const slug = `cal-${label}-${suffix}`;
  const people: Who[] = ["admin", "tunde", "kemi"];
  const email = (who: Who) => `${who}-${suffix}@cal.test`;
  const apiKey = `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`;
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Cal ${label}`,
    ticketPrefix: label === "a" ? "CLA" : "CLB",
    staff: people.map((who) => ({ email: email(who), displayName: who, role: who === "admin" ? ("admin" as const) : ("agent" as const), password: PASSWORD })),
    teams: [{ name: "General", isFallback: true, members: [email("tunde"), email("kemi")] }],
    application: { name: "App", slug: "app", contextFields: [] },
    sandboxApiKey: apiKey,
    secretsKey: requireEnv("SECRETS_KEY"),
  });
  const cookie = {} as Record<Who, string>;
  const id = {} as Record<Who, string>;
  for (const who of people) {
    const entered = await app.inject({ method: "POST", url: "/v1/staff/sessions", payload: { workspace: slug, email: email(who), password: PASSWORD } });
    assert.equal(entered.statusCode, 204, entered.body);
    cookie[who] = `lxp_staff=${entered.cookies.find((entry) => entry.name === "lxp_staff")!.value}`;
    id[who] = provisioned.memberships[email(who)]!;
  }
  return { ...provisioned, slug, apiKey, cookie, id };
}

before(async () => {
  config = { ...loadConfig(), rateLimits: { global: 100_000, signIn: 100_000, createTicket: 100_000, portalSignIn: 100_000, upload: 100_000, signup: 100_000, ai: 100_000, appEvents: 100_000 } };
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

describe("the calendar", () => {
  test("asks for a sensible window, and only of someone signed in", async () => {
    assert.equal((await app.inject({ method: "GET", url: `/v1/agent/calendar?${window()}` })).statusCode, 401);
    assert.equal((await as("tunde").get(`/v1/agent/calendar?${window(0, 90)}`)).statusCode, 400);
    const from = new Date().toISOString();
    assert.equal((await as("tunde").get(`/v1/agent/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(from)}`)).statusCode, 400);
  });

  test("shows replies and resolutions coming due, late ones marked, with their queue and whether they are mine", async () => {
    const soon = await ticket(a, "Card was charged twice");
    const late = await ticket(a, "Cannot reset my password");
    const far = await ticket(a, "Refund for next month");
    await as("tunde").post(`/v1/agent/tickets/${soon}/assign`, { assignee_id: a.id.tunde });
    await ownerPool.query(
      `UPDATE tickets SET waiting_on = 'team', next_response_due_at = CASE id WHEN $1 THEN now() + interval '3 hours' WHEN $2 THEN now() - interval '2 hours' ELSE now() + interval '40 days' END,
              resolution_due_at = CASE id WHEN $1 THEN now() + interval '2 days' ELSE NULL END WHERE id = ANY($3::uuid[])`,
      [soon, late, [soon, late, far]],
    );
    const seen = await calendar("tunde");
    const kinds = seen.items.filter((item) => item.ticket).map((item) => [item.kind, item.ticket!.id, Boolean(item.late), item.ticket!.mine]);
    assert.deepEqual(new Set(kinds.map((entry) => JSON.stringify(entry))), new Set([
      JSON.stringify(["reply_due", soon, false, true]),
      JSON.stringify(["resolution_due", soon, false, true]),
      JSON.stringify(["reply_due", late, true, false]),
    ]));
    assert.equal(seen.items.find((item) => item.ticket?.id === soon)!.ticket!.queue!.name, "General");
    assert.ok(!seen.items.some((item) => item.ticket?.id === far), "outside the window");
    // Once it is the customer's turn there is no reply owed.
    await ownerPool.query("UPDATE tickets SET waiting_on = 'customer' WHERE id = $1", [late]);
    assert.ok(!(await calendar("tunde")).items.some((item) => item.kind === "reply_due" && item.ticket?.id === late));
  });

  test("shows my reminders and nobody else's", async () => {
    const id = await ticket(a, "Follow up on the invoice");
    const at = new Date(Date.now() + 26 * 3_600_000).toISOString();
    assert.equal((await as("kemi").post("/v1/agent/reminders", { ticket_id: id, due_at: at, note: "Chase finance" })).statusCode, 201);
    const hers = (await calendar("kemi")).items.filter((item) => item.kind === "reminder");
    assert.equal(hers.length, 1);
    assert.match(hers[0]!.title!, /^CLA-/);
    assert.ok(!(await calendar("tunde")).items.some((item) => item.kind === "reminder"));
  });

  test("shows who is on call, cover over their turn, who is away, closed days, planned work, incidents and alerts", async () => {
    const rota = await as("admin").post("/v1/admin/oncall/schedules", { name: "Primary", shift_days: 1, member_ids: [a.id.tunde, a.id.kemi] });
    assert.equal(rota.statusCode, 201, rota.body);
    const coverFrom = new Date(Date.now() + 2 * DAY).toISOString();
    const coverTo = new Date(Date.now() + 2 * DAY + 4 * 3_600_000).toISOString();
    assert.equal((await as("admin").post(`/v1/admin/oncall/schedules/${rota.json().id}/overrides`, { membership_id: a.id.admin, starts_at: coverFrom, ends_at: coverTo, reason: "Swap" })).statusCode, 201);
    await ownerPool.query("UPDATE staff_memberships SET away_until = current_date + 3 WHERE id = $1", [a.id.kemi]);
    const holiday = new Date(Date.now() + 2 * DAY).toISOString().slice(0, 10);
    await ownerPool.query("INSERT INTO holidays (workspace_id, day, name) VALUES ($1, $2, 'Founders day')", [a.workspaceId, holiday]);
    const source = (await as("admin").post("/v1/admin/integrations", { kind: "monitoring", name: "Grafana" })).json();
    await as("admin").post(`/v1/admin/integrations/${source.id}/maintenance`, { starts_at: new Date(Date.now() + DAY).toISOString(), ends_at: new Date(Date.now() + DAY + 3_600_000).toISOString(), reason: "Database upgrade" });
    assert.equal((await as("tunde").post("/v1/agent/incidents", { title: "Exports failing" })).statusCode, 201);
    await app.inject({
      method: "POST",
      url: "/v1/app-events",
      headers: { authorization: `Bearer ${source.secret}` },
      payload: { receiver: "x", status: "firing", alerts: [{ status: "firing", labels: { alertname: "Down", severity: "critical" }, annotations: { summary: "API is down" }, startsAt: new Date().toISOString(), endsAt: "0001-01-01T00:00:00Z", fingerprint: unique() }] },
    });

    const seen = await calendar("tunde");
    const turns = seen.on_call.filter((turn) => turn.schedule_name === "Primary");
    assert.ok(turns.filter((turn) => !turn.cover).length >= 7, "a turn a day across the week");
    assert.ok(new Set(turns.filter((turn) => !turn.cover).map((turn) => turn.name)).size === 2, "they take turns");
    assert.deepEqual(turns.filter((turn) => turn.cover).map((turn) => [turn.name, turn.from]), [["admin", new Date(coverFrom).toISOString()]]);
    assert.deepEqual(seen.items.filter((item) => item.kind === "away").map((item) => item.person!.name), ["kemi"]);
    assert.ok(seen.holidays.some((day) => day.day === holiday && day.name === "Founders day"));
    assert.ok(seen.items.some((item) => item.kind === "planned_work" && item.title === "Grafana: planned work"));
    assert.ok(seen.items.some((item) => item.kind === "incident" && item.title === "Exports failing" && item.to === null));
    assert.ok(seen.items.some((item) => item.kind === "alert" && item.title === "API is down"));
    assert.deepEqual(seen.people.map((person) => person.name).sort(), ["admin", "kemi", "tunde"]);
    assert.equal(seen.queues[0]!.name, "General");
  });

  test("another workspace's calendar has none of it", async () => {
    const theirs = await calendar("tunde", b);
    assert.deepEqual([theirs.items, theirs.on_call, theirs.holidays], [[], [], []]);
  });

  test("history says how each past day went, by the workspace's clock", async () => {
    const found = await as("admin").get(`/v1/agent/calendar/history?${window(-6, 7)}`);
    assert.equal(found.statusCode, 200, found.body);
    const days = found.json().days as { day: string; received: number; resolved: number; missed: number }[];
    assert.ok(days.length >= 7 && days.length <= 8);
    // The four requests made above, on today's line.
    assert.equal(days.reduce((sum, day) => sum + day.received, 0), 4, JSON.stringify(days));
  });
});

describe("the calendar feed", () => {
  test("is a private address that holds my own turns and reminders, named without anyone's words, and stops when replaced", async () => {
    assert.deepEqual((await as("tunde").get("/v1/staff/calendar-feed")).json(), { enabled: false, created_at: null });
    const made = await as("tunde").post("/v1/staff/calendar-feed");
    assert.equal(made.statusCode, 201, made.body);
    const url = new URL(made.json().url as string);
    assert.match(url.pathname, /^\/v1\/calendar\/feed\/cal_[\w-]+\.ics$/);
    assert.equal((await as("tunde").get("/v1/staff/calendar-feed")).json().enabled, true);

    const id = await ticket(a, "Secret words in the subject");
    await as("tunde").post("/v1/agent/reminders", { ticket_id: id, due_at: new Date(Date.now() + 3 * DAY).toISOString() });
    const feed = await app.inject({ method: "GET", url: url.pathname });
    assert.equal(feed.statusCode, 200);
    assert.match(String(feed.headers["content-type"]), /^text\/calendar/);
    assert.match(feed.body, /^BEGIN:VCALENDAR\r\n/);
    assert.match(feed.body, /SUMMARY:On call: Primary/);
    assert.match(feed.body, /SUMMARY:Reminder: CLA-/);
    assert.ok(!feed.body.includes("Secret words"), "a reference, not the customer's subject");
    assert.ok(!feed.body.includes("admin") || !/SUMMARY:Covering/.test(feed.body), "nobody else's cover");

    const replaced = await as("tunde").post("/v1/staff/calendar-feed");
    assert.equal((await app.inject({ method: "GET", url: url.pathname })).statusCode, 404, "the old address stops");
    assert.equal((await app.inject({ method: "GET", url: new URL(replaced.json().url).pathname })).statusCode, 200);
    assert.equal((await as("tunde").delete("/v1/staff/calendar-feed")).statusCode, 204);
    assert.equal((await app.inject({ method: "GET", url: new URL(replaced.json().url).pathname })).statusCode, 404);
    assert.equal((await app.inject({ method: "GET", url: "/v1/calendar/feed/cal_invented.ics" })).statusCode, 404);
  });

  test("stops for someone who has left", async () => {
    const made = await as("kemi").post("/v1/staff/calendar-feed");
    await ownerPool.query("UPDATE staff_memberships SET deactivated_at = now() WHERE id = $1", [a.id.kemi]);
    assert.equal((await app.inject({ method: "GET", url: new URL(made.json().url).pathname })).statusCode, 404);
    await ownerPool.query("UPDATE staff_memberships SET deactivated_at = NULL WHERE id = $1", [a.id.kemi]);
  });
});
