import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { createPool, loadRootEnv, requireEnv, warnOfDueResponses, type NotifyStaffPayload, type Pool } from "@logaxp/db";
import type { OutboundEmail } from "../../worker/src/email.ts";
import { notifyStaff } from "../../worker/src/notifyStaff.ts";
import { loadConfig, type Config } from "../src/config.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// Service targets by queue and by priority, and the warning before a reply is
// late. Needs a migrated database: pnpm db:up && pnpm db:migrate.

loadRootEnv();

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(5).toString("hex");

interface Fixture extends Provisioned {
  slug: string;
  apiKey: string;
  admin: string;
  agent: string;
  agentId: string;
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
  const slug = `rules-${label}-${suffix}`;
  const emails = { admin: `admin-${suffix}@rules.test`, agent: `agent-${suffix}@rules.test` };
  const apiKey = `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`;
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Rules ${label}`,
    ticketPrefix: label === "a" ? "RUA" : "RUB",
    staff: [
      { email: emails.admin, displayName: "Admin", role: "admin", password: PASSWORD },
      { email: emails.agent, displayName: "Agent", role: "agent", password: PASSWORD },
    ],
    teams: [
      { name: "Payments", members: [emails.agent], routes: ["payment"] },
      { name: "General", isFallback: true, members: [emails.agent] },
    ],
    application: { name: "App", slug: "app", contextFields: [] },
    sandboxApiKey: apiKey,
    secretsKey: requireEnv("SECRETS_KEY"),
  });
  const cookie = async (email: string) => {
    const signIn = await app.inject({ method: "POST", url: "/v1/staff/sessions", payload: { workspace: slug, email, password: PASSWORD } });
    assert.equal(signIn.statusCode, 204, signIn.body);
    return `lxp_staff=${signIn.cookies.find((entry) => entry.name === "lxp_staff")!.value}`;
  };
  return { ...provisioned, slug, apiKey, admin: await cookie(emails.admin), agent: await cookie(emails.agent), agentId: provisioned.memberships[emails.agent]! };
}

// No working hours, so every minute counts and a target can be read straight off the clock.
const settings = (extra: object = {}) => ({ timezone: "UTC", hours: {}, response_target_minutes: 240, resolution_target_minutes: 2_880, holidays: [], ...extra });
const save = (fixture: Fixture, extra: object = {}) => call("PUT", fixture.admin, "/v1/admin/sla", settings(extra));

async function create(fixture: Fixture, extra: object = {}) {
  const created = await app.inject({
    method: "POST",
    url: "/v1/tickets",
    headers: { authorization: `Bearer ${fixture.apiKey}`, "idempotency-key": unique() },
    payload: { customer: { external_user_id: `user-${unique()}`, email: `${unique()}@example.com`, name: "Ada" }, subject: "Help", body: "Please help.", ...extra },
  });
  return created;
}
const id = async (fixture: Fixture, extra: object = {}): Promise<string> => {
  const created = await create(fixture, extra);
  assert.equal(created.statusCode, 201, created.body);
  return created.json().id;
};
/** Minutes from now until each of a request's due times, to the nearest minute. */
async function due(ticketId: string) {
  const { rows } = await ownerPool.query<{ response: number | null; resolution: number | null; priority: string }>(
    `SELECT round(extract(epoch FROM next_response_due_at - now()) / 60)::int AS response,
            round(extract(epoch FROM resolution_due_at - now()) / 60)::int AS resolution, priority
       FROM tickets WHERE id = $1`,
    [ticketId],
  );
  return rows[0]!;
}
const queued = async (ticketId: string) =>
  (
    await ownerPool.query(
      `SELECT j.payload FROM graphile_worker._private_jobs j JOIN graphile_worker._private_tasks t ON t.id = j.task_id
        WHERE t.identifier = 'notify_staff' AND j.payload->>'ticketId' = $1`,
      [ticketId],
    )
  ).rows.map((row) => row.payload as NotifyStaffPayload);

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
  assert.equal((await save(a)).statusCode, 200);
  assert.equal((await save(b)).statusCode, 200);
});

after(async () => {
  await app?.close();
  await appPool?.end();
  await ownerPool?.end();
});

describe("a request's priority", () => {
  test("is normal unless the connected application says otherwise, and is shown to agents", async () => {
    const plain = await id(a);
    const pressing = await id(a, { priority: "urgent" });
    assert.equal((await due(plain)).priority, "normal");
    assert.equal((await call("GET", a.agent, `/v1/agent/tickets/${pressing}`)).json().priority, "urgent");
    const listed = (await call("GET", a.agent, "/v1/agent/tickets?view=all")).json().tickets as { id: string; priority: string }[];
    assert.equal(listed.find((ticket) => ticket.id === pressing)!.priority, "urgent");

    const refused = await create(a, { priority: "critical" });
    assert.ok(refused.statusCode === 400 || refused.statusCode === 422, refused.body);
  });

  test("can be changed by an agent, which is recorded in the request's history", async () => {
    const ticket = await id(a);
    assert.equal((await call("POST", a.agent, `/v1/agent/tickets/${ticket}/priority`, { priority: "high" })).statusCode, 204);
    assert.equal((await due(ticket)).priority, "high");
    // Saying the same again is not a change.
    assert.equal((await call("POST", a.agent, `/v1/agent/tickets/${ticket}/priority`, { priority: "high" })).statusCode, 204);
    const events = await ownerPool.query<{ data: object }>("SELECT data FROM ticket_events WHERE ticket_id = $1 AND type = 'ticket.priority_changed'", [ticket]);
    assert.deepEqual(events.rows.map((row) => row.data), [{ from: "normal", to: "high" }]);

    assert.equal((await call("POST", a.agent, `/v1/agent/tickets/${ticket}/priority`, { priority: "whenever" })).statusCode, 400);
    // Another workspace's agent cannot reach it.
    assert.equal((await call("POST", b.agent, `/v1/agent/tickets/${ticket}/priority`, { priority: "low" })).statusCode, 404);
  });
});

describe("targets for a queue or a priority", () => {
  const rules = () => [
    { team_id: a.teams.Payments!, priority: null, response_target_minutes: 60, resolution_target_minutes: 600 },
    { team_id: null, priority: "urgent", response_target_minutes: 15, resolution_target_minutes: null },
  ];

  test("only someone who manages settings sets them, and what makes no sense is refused", async () => {
    assert.equal((await call("PUT", a.agent, "/v1/admin/sla", settings({ rules: rules() }))).statusCode, 403);
    const bad: object[][] = [
      [{ team_id: a.teams.Payments!, priority: "high", response_target_minutes: 30, resolution_target_minutes: null }],
      [{ team_id: null, priority: null, response_target_minutes: 30, resolution_target_minutes: null }],
      [rules()[1]!, rules()[1]!],
      [{ team_id: b.teams.Payments!, priority: null, response_target_minutes: 30, resolution_target_minutes: null }],
    ];
    for (const attempt of bad) {
      const refused = await save(a, { rules: attempt });
      assert.equal(refused.statusCode, 422, refused.body);
      assert.equal(refused.json().error.code, "invalid_rule");
    }
    assert.deepEqual((await call("GET", a.admin, "/v1/admin/sla")).json().rules, []);
  });

  test("are saved, listed with the most pressing first, and left alone when a save does not mention them", async () => {
    const saved = await save(a, { rules: rules() });
    assert.equal(saved.statusCode, 200, saved.body);
    const listed = saved.json().rules as { priority: string | null; team_name: string | null; response_target_minutes: number }[];
    assert.deepEqual(listed.map((rule) => [rule.priority, rule.team_name, rule.response_target_minutes]), [["urgent", null, 15], [null, "Payments", 60]]);

    assert.equal((await save(a)).statusCode, 200);
    assert.equal((await call("GET", a.admin, "/v1/admin/sla")).json().rules.length, 2);
    // They are this workspace's alone.
    assert.deepEqual((await call("GET", b.admin, "/v1/admin/sla")).json().rules, []);
  });

  test("a new request is due by its priority's target, else its queue's, else the workspace's", async () => {
    assert.deepEqual(await due(await id(a)), { response: 240, resolution: 2_880, priority: "normal" });
    assert.deepEqual(await due(await id(a, { category: "payment" })), { response: 60, resolution: 600, priority: "normal" });
    // The priority's rule wins over the queue's, and has no resolution target of its own.
    assert.deepEqual(await due(await id(a, { category: "payment", priority: "urgent" })), { response: 15, resolution: null, priority: "urgent" });
    // In a workspace with no rules, everything is on the workspace's own target.
    assert.deepEqual(await due(await id(b, { category: "payment", priority: "urgent" })), { response: 240, resolution: 2_880, priority: "urgent" });
  });

  test("raising the priority, or moving to a quicker queue, brings the due times forward; nothing pushes them back", async () => {
    const ticket = await id(a);
    await call("POST", a.agent, `/v1/agent/tickets/${ticket}/priority`, { priority: "urgent" });
    const raised = await due(ticket);
    assert.equal(raised.response, 15);
    assert.equal(raised.resolution, 2_880, "the urgent rule sets no resolution target, so the one in force stays");

    await call("POST", a.agent, `/v1/agent/tickets/${ticket}/priority`, { priority: "low" });
    assert.equal((await due(ticket)).response, 15, "lowering it does not move the deadline away");

    const moved = await id(a);
    assert.equal((await call("POST", a.agent, `/v1/agent/tickets/${moved}/assign`, { team_id: a.teams.Payments })).statusCode, 204);
    assert.deepEqual(await due(moved), { response: 60, resolution: 600, priority: "normal" });
    await call("POST", a.agent, `/v1/agent/tickets/${moved}/assign`, { team_id: a.teams.General });
    assert.equal((await due(moved)).response, 60);
  });

  test("a request with no reply owed, or already closed, is left alone", async () => {
    const answered = await id(a);
    await call("POST", a.agent, `/v1/agent/tickets/${answered}/claim`);
    await call("POST", a.agent, `/v1/agent/tickets/${answered}/messages`, { body: "On it.", visibility: "public" });
    assert.equal((await due(answered)).response, null);
    await call("POST", a.agent, `/v1/agent/tickets/${answered}/priority`, { priority: "urgent" });
    assert.equal((await due(answered)).response, null, "no reply is owed, so none becomes due");

    const done = await id(a);
    await call("POST", a.agent, `/v1/agent/tickets/${done}/resolve`, { resolution_reason: "Done" });
    const before = await due(done);
    await call("POST", a.agent, `/v1/agent/tickets/${done}/priority`, { priority: "urgent" });
    assert.deepEqual({ ...(await due(done)), priority: "x" }, { ...before, priority: "x" });
  });
});

describe("a warning before a reply is late", () => {
  const soon = (ticketId: string, minutes: number) =>
    ownerPool.query("UPDATE tickets SET next_response_due_at = now() + make_interval(mins => $2) WHERE id = $1", [ticketId, minutes]);
  const warnings = async (ticketId: string) => (await ownerPool.query("SELECT 1 FROM ticket_events WHERE ticket_id = $1 AND type = 'sla.response_warning'", [ticketId])).rowCount;

  test("is given only where a workspace asks for it", async () => {
    const ticket = await id(a);
    await soon(ticket, 10);
    await warnOfDueResponses(appPool);
    assert.equal(await warnings(ticket), 0, "no warning time is set yet");

    assert.equal((await save(a, { warning_minutes: 3 })).statusCode, 400, "less than five minutes is not a warning");
    const saved = await save(a, { warning_minutes: 30 });
    assert.equal(saved.json().warning_minutes, 30);
    // A save that does not mention it leaves it as it was.
    assert.equal((await save(a)).json().warning_minutes, 30);
  });

  test("is given once for each due time, to the request's owner if they want it", async () => {
    const owned = await id(a);
    const unowned = await id(a);
    const far = await id(a);
    const elsewhere = await id(b);
    await call("POST", a.agent, `/v1/agent/tickets/${owned}/claim`);
    for (const ticket of [owned, unowned, elsewhere]) await soon(ticket, 20);

    await warnOfDueResponses(appPool);
    assert.equal(await warnings(owned), 1);
    assert.equal(await warnings(unowned), 1, "it is in the history even with nobody to tell");
    assert.equal(await warnings(far), 0, "not within the warning time");
    assert.equal(await warnings(elsewhere), 0, "that workspace has not asked for warnings");
    assert.deepEqual((await queued(owned)).filter((job) => job.kind === "due_soon").map((job) => job.membershipId), [a.agentId]);
    assert.equal((await queued(unowned)).filter((job) => job.kind === "due_soon").length, 0);

    await warnOfDueResponses(appPool);
    assert.equal(await warnings(owned), 1, "not twice for the same due time");
    // A new due time, as after the customer writes again, can be warned about again.
    await soon(owned, 25);
    await warnOfDueResponses(appPool);
    assert.equal(await warnings(owned), 2);

    // The email names the request and carries none of what the customer wrote.
    const sent: OutboundEmail[] = [];
    const transport = { send: async (email: OutboundEmail) => void sent.push(email) };
    const job = { workspaceId: a.workspaceId, membershipId: a.agentId, ticketId: owned, kind: "due_soon" as const };
    await notifyStaff(appPool, transport, config.webOrigin, job);
    assert.equal(sent.length, 1);
    assert.match(sent[0]!.subject, /A reply on your ticket is due soon/);
    assert.doesNotMatch(sent[0]!.text, /Please help/);

    // Turned off, or answered in the meantime: nothing is sent.
    assert.equal((await call("PUT", a.agent, "/v1/staff/preferences", { notify_assigned: true, notify_customer_reply: true, notify_due_soon: false })).statusCode, 204);
    await notifyStaff(appPool, transport, config.webOrigin, job);
    assert.equal(sent.length, 1);
    await call("PUT", a.agent, "/v1/staff/preferences", { notify_assigned: true, notify_customer_reply: true, notify_due_soon: true });
    await call("POST", a.agent, `/v1/agent/tickets/${owned}/messages`, { body: "Here is your answer.", visibility: "public" });
    await notifyStaff(appPool, transport, config.webOrigin, job);
    assert.equal(sent.length, 1);
  });
});
