import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { createPool, loadRootEnv, requireEnv, type Pool } from "@logaxp/db";
import { loadConfig, type Config } from "../src/config.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// The home summary: one call that says what is waiting for a person, what is
// on fire, who is on call, what they were told and why their phone is quiet.
// It shows only what that person could open anyway, and nothing of another
// workspace's.
// Needs a migrated database: pnpm db:up && pnpm db:migrate.

loadRootEnv();

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(4).toString("hex");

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

type Method = "GET" | "POST" | "PATCH" | "PUT";
const call = (method: Method, cookie: string, url: string, payload?: object) => app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
const as = (who: Who, fixture = a) => ({
  get: (url: string) => call("GET", fixture.cookie[who], url),
  post: (url: string, payload?: object) => call("POST", fixture.cookie[who], url, payload ?? {}),
  put: (url: string, payload: object) => call("PUT", fixture.cookie[who], url, payload),
  patch: (url: string, payload: object) => call("PATCH", fixture.cookie[who], url, payload),
});
interface Home {
  me: { membership_id: string; display_name: string; first_name: string };
  workspace: { name: string; timezone: string };
  counts: { mine: number; waiting: number; unassigned: number; due_soon: number; unread: number; alerts: number };
  next: { id: string; reference: string; subject: string; customer_name: string; due: string | null; next_response_due_at: string | null }[];
  unassigned: { id: string; subject: string }[];
  alerts: { id: string; title: string; severity: string; app_name: string }[];
  on_call: { me: { schedule_name: string; until: string }[]; others: { schedule_name: string; name: string | null }[] };
  activity: { kind: string; where: { type: string } | null }[];
  channels: { id: string; name: string; unread: number }[];
  quiet: { dnd_now: boolean; dnd_until: string | null; quiet_now: boolean; quiet_to: string | null };
}
const home = async (who: Who, fixture = a): Promise<Home> => {
  const found = await as(who, fixture).get("/v1/agent/home");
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
  const slug = `home-${label}-${suffix}`;
  const people: Who[] = ["admin", "tunde", "kemi"];
  const email = (who: Who) => `${who}-${suffix}@home.test`;
  const apiKey = `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`;
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Home ${label}`,
    ticketPrefix: label === "a" ? "HMA" : "HMB",
    staff: people.map((who) => ({ email: email(who), displayName: who === "tunde" ? "Tunde Bello" : who, role: who === "admin" ? ("admin" as const) : ("agent" as const), password: PASSWORD })),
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

describe("the home summary", () => {
  test("a quiet day says so", async () => {
    const quiet = await home("tunde");
    assert.deepEqual([quiet.me.display_name, quiet.me.first_name, quiet.workspace.name], ["Tunde Bello", "Tunde", "Home a"]);
    assert.deepEqual(quiet.counts, { mine: 0, waiting: 0, unassigned: 0, due_soon: 0, unread: 0, alerts: 0 });
    assert.deepEqual([quiet.next, quiet.unassigned, quiet.alerts, quiet.activity, quiet.channels, quiet.on_call], [[], [], [], [], [], { me: [], others: [] }]);
    assert.deepEqual(quiet.quiet, { dnd_now: false, dnd_until: null, quiet_now: false, quiet_to: null });
    assert.equal((await app.inject({ method: "GET", url: "/v1/agent/home" })).statusCode, 401);
  });

  test("what is mine and waiting comes most pressing first, with how soon it is due", async () => {
    const late = await ticket(a, "Card was charged twice");
    const soon = await ticket(a, "Cannot reset my password");
    const calm = await ticket(a, "How do I export my data?");
    const nobody = await ticket(a, "Is there a student discount?");
    const hers = await ticket(a, "Invoice has the wrong address");
    for (const id of [late, soon, calm]) assert.equal((await as("tunde").post(`/v1/agent/tickets/${id}/assign`, { assignee_id: a.id.tunde })).statusCode < 300, true);
    assert.equal((await as("kemi").post(`/v1/agent/tickets/${hers}/assign`, { assignee_id: a.id.kemi })).statusCode < 300, true);
    await ownerPool.query("UPDATE tickets SET waiting_on = 'team', next_response_due_at = CASE id WHEN $1 THEN now() - interval '10 minutes' WHEN $2 THEN now() + interval '20 minutes' WHEN $3 THEN now() + interval '5 hours' END WHERE id = ANY($4::uuid[])", [late, soon, calm, [late, soon, calm]]);

    const mine = await home("tunde");
    assert.deepEqual(mine.next.map((entry) => [entry.subject, entry.due]), [["Card was charged twice", "overdue"], ["Cannot reset my password", "soon"], ["How do I export my data?", "later"]]);
    assert.deepEqual([mine.next[0]!.customer_name, mine.next[0]!.reference.startsWith("HMA-")], ["Ada Customer", true]);
    assert.deepEqual([mine.counts.mine, mine.counts.waiting, mine.counts.due_soon, mine.counts.unassigned], [3, 3, 2, 1]);
    assert.deepEqual(mine.unassigned.map((entry) => entry.id), [nobody]);

    // Once it is the customer's turn, it is still mine but no longer "next".
    await ownerPool.query("UPDATE tickets SET waiting_on = 'customer' WHERE id = $1", [calm]);
    const after = await home("tunde");
    assert.deepEqual([after.counts.mine, after.counts.waiting, after.next.length], [3, 2, 2]);
    // Someone else's home is their own.
    assert.deepEqual((await home("kemi")).counts.mine, 1);
  });

  test("an alert nobody is on, who is on call, what I was told, and why my phone is quiet", async () => {
    const channel = (await as("admin").post("/v1/agent/channels", { name: `ops-${unique()}` })).json().id as string;
    const source = (await as("admin").post("/v1/admin/integrations", { kind: "monitoring", name: "Grafana", channel_ids: [channel] })).json();
    const fired = await app.inject({
      method: "POST",
      url: "/v1/app-events",
      headers: { authorization: `Bearer ${source.secret}` },
      payload: { receiver: "x", status: "firing", alerts: [{ status: "firing", labels: { alertname: "Down", severity: "critical", service: "api" }, annotations: { summary: "API is down" }, startsAt: new Date().toISOString(), endsAt: "0001-01-01T00:00:00Z", fingerprint: unique() }] },
    });
    const alertId = fired.json().results[0].alert_id as string;
    const rota = await as("admin").post("/v1/admin/oncall/schedules", { name: "Primary", shift_days: 7, member_ids: [a.id.tunde] });
    assert.equal(rota.statusCode, 201, rota.body);
    await as("admin").post("/v1/admin/oncall/schedules", { name: "Secondary", shift_days: 7, member_ids: [a.id.kemi] });
    assert.equal((await as("tunde").post(`/v1/agent/channels/${channel}/join`)).statusCode, 204);
    await as("kemi").post(`/v1/agent/channels/${channel}/posts`, { body: `@[Tunde Bello](member:${a.id.tunde}) can you look at this?` });
    assert.equal((await as("tunde").put("/v1/staff/notifications/settings", { dnd_minutes: 30 })).statusCode, 200);

    const mine = await home("tunde");
    assert.deepEqual(mine.alerts.map((alert) => [alert.id, alert.title, alert.severity, alert.app_name]), [[alertId, "API is down", "critical", "Grafana"]]);
    assert.equal(mine.counts.alerts, 1);
    assert.deepEqual(mine.on_call.me.map((entry) => entry.schedule_name), ["Primary"]);
    assert.ok(new Date(mine.on_call.me[0]!.until).getTime() > Date.now());
    assert.deepEqual(mine.on_call.others.map((entry) => [entry.schedule_name, entry.name]), [["Secondary", "kemi"]]);
    assert.deepEqual([mine.counts.unread, mine.activity.map((entry) => [entry.kind, entry.where?.type])], [1, [["mention", "channel"]]]);
    assert.ok(mine.channels.some((entry) => entry.id === channel && entry.unread > 0));
    assert.deepEqual([mine.quiet.dnd_now, Boolean(mine.quiet.dnd_until)], [true, true]);

    // Acknowledged: it leaves Home. A muted channel is not offered either.
    assert.equal((await as("tunde").post(`/v1/agent/alerts/${alertId}/acknowledge`)).statusCode, 200);
    assert.equal((await as("tunde").put(`/v1/agent/channels/${channel}/notify`, { notify: "none" })).statusCode, 204);
    const calm = await home("tunde");
    assert.deepEqual([calm.alerts, calm.counts.alerts], [[], 0]);
    assert.ok(calm.channels.every((entry) => entry.id !== channel));

    // None of it reaches another workspace.
    const other = await home("tunde", b);
    assert.deepEqual([other.counts, other.alerts, other.on_call, other.next], [{ mine: 0, waiting: 0, unassigned: 0, due_soon: 0, unread: 0, alerts: 0 }, [], { me: [], others: [] }, []]);
  });
});

describe("a colour for each queue", () => {
  type Queue = { id: string; name: string; color: string; is_fallback: boolean };
  const queues = async (): Promise<Queue[]> => (await as("admin").get("/v1/admin/queues")).json().queues;

  test("a new queue takes the colour used least, the catch-all is grey, and an administrator can change it", async () => {
    assert.deepEqual((await queues()).map((queue) => [queue.name, queue.color]), [["General", "slate"]]);
    const made: string[] = [];
    for (const name of ["Payments", "Events", "Access"]) {
      const created = await as("admin").post("/v1/admin/queues", { name });
      assert.equal(created.statusCode, 201, created.body);
      made.push(created.json().id);
    }
    const colours = (await queues()).filter((queue) => !queue.is_fallback).sort((x, y) => made.indexOf(x.id) - made.indexOf(y.id)).map((queue) => queue.color);
    assert.deepEqual(colours, ["plum", "blue", "teal"], "each its own, in the palette's order");

    const chosen = await as("admin").post("/v1/admin/queues", { name: "Billing", color: "rose" });
    assert.equal(chosen.statusCode, 201, chosen.body);
    assert.equal((await as("admin").patch(`/v1/admin/queues/${made[0]}`, { color: "green" })).statusCode, 204);
    assert.equal((await as("admin").patch(`/v1/admin/queues/${made[0]}`, { color: "magenta" })).statusCode, 400);
    assert.equal((await as("tunde").patch(`/v1/admin/queues/${made[0]}`, { color: "amber" })).statusCode, 403);
    const now = Object.fromEntries((await queues()).map((queue) => [queue.name, queue.color]));
    assert.deepEqual([now.Payments, now.Billing, now.General], ["green", "rose", "slate"]);
  });

  test("every request carries its queue's colour, in the list, the counts and the home summary", async () => {
    const list = (await as("tunde").get("/v1/agent/tickets?view=all")).json().tickets as { team_name: string | null; team_color: string | null }[];
    assert.ok(list.length > 0 && list.every((entry) => entry.team_name === "General" && entry.team_color === "slate"));
    const counts = (await as("tunde").get("/v1/agent/inbox-counts")).json().teams as { name: string; color: string }[];
    assert.equal(counts.find((team) => team.name === "Payments")!.color, "green");
    const mine = (await as("tunde").get("/v1/agent/home")).json().next as { team_color: string }[];
    assert.ok(mine.length > 0 && mine.every((entry) => entry.team_color === "slate"));
  });
});
