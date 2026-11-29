import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { SignJWT } from "jose";
import { createPool, DAILY_RUN_LIMIT, loadRootEnv, matches, requireEnv, runTimedAutomations, type Pool } from "@logaxp/db";
import { loadConfig, type Config } from "../src/config.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// Automation rules: what they do when a request arrives, when a customer
// replies and when the team has waited long enough; test mode, which changes
// nothing; and loop protection, which stops a rule going round for ever.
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
  agentId: string;
}
let config: Config;
let ownerPool: Pool;
let appPool: Pool;
let app: FastifyInstance;
let a: Fixture;
let b: Fixture;

type Method = "GET" | "POST" | "PUT" | "DELETE";
const staff = (method: Method, cookie: string, url: string, payload?: object, desk?: "customer" | "employee") =>
  app.inject({ method, url, headers: { cookie, ...(desk ? { "x-desk": desk } : {}) }, ...(payload ? { payload } : {}) });

async function provision(label: string): Promise<Fixture> {
  const suffix = randomBytes(4).toString("hex");
  const slug = `auto-${label}-${suffix}`;
  const emails = { admin: `admin-${suffix}@auto.test`, agent: `agent-${suffix}@auto.test` };
  const apiKey = `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`;
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Auto ${label}`,
    ticketPrefix: label === "a" ? "AUA" : "AUB",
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
    host: `${slug}.${config.portalBaseDomain}`,
    admin: await cookie(emails.admin),
    agent: await cookie(emails.agent),
    agentId: provisioned.memberships[emails.agent]!,
  };
}

interface Opened {
  id: string;
  reference: string;
  user: string;
}
async function open(fixture: Fixture, subject: string, extra: { category?: string; body?: string } = {}): Promise<Opened> {
  const user = `user-${unique()}`;
  const created = await app.inject({
    method: "POST",
    url: "/v1/tickets",
    headers: { authorization: `Bearer ${fixture.apiKey}`, "idempotency-key": unique() },
    payload: { customer: { external_user_id: user, email: `${user}@example.com` }, subject, body: extra.body ?? "Please help.", ...(extra.category ? { category: extra.category } : {}) },
  });
  assert.equal(created.statusCode, 201, created.body);
  return { ...created.json(), user };
}

/** The customer writes again, from the help center. */
async function customerReplies(fixture: Fixture, request: Opened, body: string) {
  const token = await new SignJWT({ email: `${request.user}@example.com` })
    .setProtectedHeader({ alg: "HS256", kid: fixture.sandboxSigning.keyId })
    .setSubject(request.user)
    .setJti(unique() + unique())
    .setExpirationTime("5m")
    .sign(new TextEncoder().encode(fixture.sandboxSigning.secret));
  const signIn = await app.inject({ method: "POST", url: "/v1/portal/session", headers: { host: fixture.host }, payload: { identity_token: token } });
  const cookie = `lxp_portal=${signIn.cookies.find((entry) => entry.name === "lxp_portal")!.value}`;
  const sent = await app.inject({ method: "POST", url: `/v1/portal/requests/${request.reference}/messages`, headers: { host: fixture.host, cookie }, payload: { body } });
  assert.equal(sent.statusCode, 201, sent.body);
}

const rule = (extra: object = {}) => ({
  name: "A rule",
  enabled: true,
  mode: "live",
  trigger: "request_created",
  conditions: {},
  actions: [{ type: "add_note", body: "Seen by automation." }],
  ...extra,
});
const save = async (fixture: Fixture, body: object) => {
  const made = await staff("POST", fixture.admin, "/v1/admin/automations", body);
  assert.equal(made.statusCode, 201, made.body);
  return made.json() as { id: string };
};
const detail = async (fixture: Fixture, id: string) => (await staff("GET", fixture.agent, `/v1/agent/tickets/${id}`)).json();
const runs = async (fixture: Fixture, ruleId: string) =>
  ((await staff("GET", fixture.admin, `/v1/admin/automations/${ruleId}/runs`)).json().runs as { outcome: string; reference: string; actions: { done?: boolean; why?: string }[] }[]);
const messages = async (ticketId: string) =>
  (await ownerPool.query<{ author_type: string; visibility: string; body: string }>("SELECT author_type, visibility, body FROM messages WHERE ticket_id = $1 ORDER BY seq", [ticketId])).rows;
const clearRules = (fixture: Fixture) => ownerPool.query("DELETE FROM automation_rules WHERE workspace_id = $1", [fixture.workspaceId]);

let payments: string;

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
  const queue = await ownerPool.query<{ id: string }>("INSERT INTO teams (workspace_id, name, desk) VALUES ($1, 'Payments', 'customer') RETURNING id", [a.workspaceId]);
  payments = queue.rows[0]!.id;
});

after(async () => {
  await app.close();
  await appPool.end();
  await ownerPool.end();
});

describe("conditions", () => {
  const facts = { category: "payment", application_id: "app-1", organization_id: null, team_id: null, subject: "Charged twice", latest: "My card was charged two times." };
  test("every stated condition must hold; a rule with none matches everything", () => {
    assert.equal(matches({}, facts), true);
    assert.equal(matches({ topic: "payment" }, facts), true);
    assert.equal(matches({ topic: "refund" }, facts), false);
    assert.equal(matches({ topic: "payment", application_id: "app-2" }, facts), false);
    assert.equal(matches({ organization_id: "org-1" }, facts), false, "a request with no organization is in none");
    assert.equal(matches({ contains: "refund, CHARGED" }, facts), true, "any of the phrases, in the subject or the message, whatever the case");
    assert.equal(matches({ contains: "two times" }, facts), true);
    assert.equal(matches({ contains: "invoice , receipt" }, facts), false);
  });
});

describe("setting rules up", () => {
  test("only an administrator can, and a rule that could never work is refused", async () => {
    assert.equal((await staff("GET", a.agent, "/v1/admin/automations")).statusCode, 403);
    assert.equal((await staff("POST", a.agent, "/v1/admin/automations", rule())).statusCode, 403);

    const refuse = async (body: object, status: number) => assert.equal((await staff("POST", a.admin, "/v1/admin/automations", body)).statusCode, status, JSON.stringify(body));
    await refuse(rule({ actions: [] }), 400);
    await refuse(rule({ actions: [{ type: "delete_everything" }] }), 400);
    await refuse(rule({ conditions: { priority: "high" } }), 400);
    await refuse(rule({ trigger: "waiting_on_customer" }), 422);
    await refuse(rule({ wait_hours: 24 }), 422);
    await refuse(rule({ actions: [{ type: "set_queue", team_id: "00000000-0000-4000-8000-000000000000" }] }), 422);
    await refuse(rule({ actions: [{ type: "assign", membership_id: b.agentId }] }), 422);
    await refuse(rule({ actions: [{ type: "resolve", reason: "Done" }, { type: "resolve", reason: "Again" }] }), 422);

    const listed = (await staff("GET", a.admin, "/v1/admin/automations")).json();
    assert.deepEqual(listed.rules, []);
    assert.deepEqual(listed.options.teams.map((team: { name: string }) => team.name).includes("Payments"), true);
    assert.equal(listed.options.members.length, 2);
  });
});

describe("when a request arrives", () => {
  test("a matching rule routes, assigns, notes and replies; a request that does not match is left alone", async () => {
    await clearRules(a);
    const made = await save(
      a,
      rule({
        name: "Payment problems",
        conditions: { topic: "payment", contains: "charged, refund" },
        actions: [
          { type: "set_queue", team_id: payments },
          { type: "assign", membership_id: a.agentId },
          { type: "add_note", body: "Check the payment provider's dashboard first." },
          { type: "send_reply", body: "Thanks. Our payments team has your request." },
        ],
      }),
    );

    const hit = await open(a, "Charged twice", { category: "payment" });
    const miss = await open(a, "Charged for parking", { category: "venue" });

    const seen = await detail(a, hit.id);
    assert.equal(seen.team_name, "Payments");
    assert.equal(seen.assignee_name, "Agent");
    // An automatic reply is not the team's answer: the request still waits on the team, with its clock running.
    assert.equal(seen.waiting_on, "team");
    assert.equal(seen.first_response_at, null);
    assert.ok(seen.next_response_due_at);

    assert.deepEqual((await messages(hit.id)).slice(1), [
      { author_type: "system", visibility: "internal", body: "Check the payment provider's dashboard first." },
      { author_type: "system", visibility: "public", body: "Thanks. Our payments team has your request." },
    ]);
    assert.equal((await ownerPool.query("SELECT 1 FROM notifications WHERE ticket_id = $1", [hit.id])).rowCount, 1, "the customer is emailed the reply");
    const history = await ownerPool.query<{ type: string }>("SELECT type FROM ticket_events WHERE ticket_id = $1 AND actor_type = 'system' ORDER BY id", [hit.id]);
    assert.deepEqual(history.rows.map((row) => row.type), ["ticket.assigned", "ticket.assigned", "message.created", "message.created", "automation.applied"]);

    assert.equal((await detail(a, miss.id)).team_name, null);
    assert.equal((await messages(miss.id)).length, 1);

    const log = await runs(a, made.id);
    assert.deepEqual(log.map((run) => [run.outcome, run.reference]), [["applied", hit.reference]]);
    assert.ok(log[0]!.actions.every((action) => action.done));
    assert.equal((await staff("GET", a.admin, "/v1/admin/automations")).json().rules[0].applied_7d, 1);
  });

  test("in test mode a rule records what it would do and changes nothing", async () => {
    await clearRules(a);
    const made = await save(a, rule({ name: "Trial", mode: "test", actions: [{ type: "resolve", reason: "Auto-closed" }, { type: "send_reply", body: "Closed." }] }));
    const request = await open(a, "Anything");

    assert.equal((await detail(a, request.id)).status, "open");
    assert.equal((await messages(request.id)).length, 1);
    assert.equal((await ownerPool.query("SELECT 1 FROM notifications WHERE ticket_id = $1", [request.id])).rowCount, 0);
    assert.deepEqual((await runs(a, made.id)).map((run) => run.outcome), ["would_apply"]);
    const listed = (await staff("GET", a.admin, "/v1/admin/automations")).json().rules[0];
    assert.equal(listed.would_apply_7d, 1);
    assert.equal(listed.applied_7d, 0);

    // Switched off, it does not even look.
    assert.equal((await staff("PUT", a.admin, `/v1/admin/automations/${made.id}`, rule({ name: "Trial", mode: "live", enabled: false }))).statusCode, 200);
    await open(a, "Another");
    assert.equal((await runs(a, made.id)).length, 1);
  });

  test("an action that can no longer be done is skipped and said so, and the rest still happen", async () => {
    await clearRules(a);
    const gone = await ownerPool.query<{ id: string }>("INSERT INTO teams (workspace_id, name, desk) VALUES ($1, 'Temporary', 'customer') RETURNING id", [a.workspaceId]);
    const made = await save(a, rule({ actions: [{ type: "set_queue", team_id: gone.rows[0]!.id }, { type: "add_note", body: "Still noted." }] }));
    await ownerPool.query("DELETE FROM teams WHERE id = $1", [gone.rows[0]!.id]);

    const request = await open(a, "After the queue was deleted");
    assert.equal((await messages(request.id)).at(-1)!.body, "Still noted.");
    const [run] = await runs(a, made.id);
    assert.deepEqual(run!.actions.map((action) => action.done), [false, true]);
    assert.match(run!.actions[0]!.why!, /no longer exists/);
  });
});

describe("loop protection", () => {
  test("a rule answers a customer's reply once an hour, however many times they write", async () => {
    await clearRules(a);
    const made = await save(a, rule({ name: "Acknowledge", trigger: "customer_replied", actions: [{ type: "send_reply", body: "We have your message." }] }));
    const request = await open(a, "Out of office loop");

    // An auto-responder on the customer's side answers every email it gets.
    for (let round = 0; round < 4; round += 1) await customerReplies(a, request, `I am out of the office (${round}).`);

    const automatic = (await messages(request.id)).filter((message) => message.author_type === "system");
    assert.equal(automatic.length, 1, "one automatic reply, not four");
    assert.deepEqual((await runs(a, made.id)).map((run) => run.outcome).sort(), ["applied", "skipped_loop", "skipped_loop", "skipped_loop"]);
    assert.equal((await staff("GET", a.admin, "/v1/admin/automations")).json().rules[0].stopped_7d, 3);

    // An hour later it may answer once more.
    await ownerPool.query("UPDATE automation_runs SET created_at = created_at - interval '61 minutes' WHERE ticket_id = $1", [request.id]);
    await customerReplies(a, request, "Back now.");
    assert.equal((await messages(request.id)).filter((message) => message.author_type === "system").length, 2);
  });

  test("automation acts on one request at most ten times a day, whatever the rules", async () => {
    await clearRules(a);
    const request = await open(a, "Many rules");
    const made = await save(a, rule({ name: "Eager", trigger: "customer_replied" }));
    // Ten things automation already did to this request today, by other rules.
    const other = await save(a, rule({ name: "Other", enabled: false }));
    await ownerPool.query(
      `INSERT INTO automation_runs (workspace_id, rule_id, ticket_id, trigger, outcome, created_at)
       SELECT $1, $2, $3, 'customer_replied', 'applied', now() - interval '2 hours' FROM generate_series(1, $4)`,
      [a.workspaceId, other.id, request.id, DAILY_RUN_LIMIT],
    );
    await customerReplies(a, request, "Hello again.");
    assert.deepEqual((await runs(a, made.id)).map((run) => run.outcome), ["skipped_loop"]);
    assert.equal((await messages(request.id)).filter((message) => message.author_type === "system").length, 0);
  });
});

describe("when the team has waited for the customer", () => {
  test("a reminder goes once for each wait, and a later rule resolves the request", async () => {
    await clearRules(a);
    const remind = await save(a, rule({ name: "Remind", trigger: "waiting_on_customer", wait_hours: 48, actions: [{ type: "send_reply", body: "Do you still need help?" }] }));
    const close = await save(a, rule({ name: "Close", trigger: "waiting_on_customer", wait_hours: 120, actions: [{ type: "resolve", reason: "No reply from customer" }] }));

    const request = await open(a, "Gone quiet");
    const untouched = await open(a, "Still waiting on us");
    assert.equal((await staff("POST", a.agent, `/v1/agent/tickets/${request.id}/messages`, { body: "Which order?", visibility: "public" })).statusCode, 201);

    await runTimedAutomations(appPool);
    assert.equal((await runs(a, remind.id)).length, 0, "not long enough yet");

    const age = (hours: number) => ownerPool.query("UPDATE messages SET created_at = now() - make_interval(hours => $2) WHERE ticket_id = $1 AND author_type = 'staff'", [request.id, hours]);
    await age(50);
    await runTimedAutomations(appPool);
    await runTimedAutomations(appPool);
    assert.deepEqual((await runs(a, remind.id)).map((run) => run.outcome), ["applied"], "once, however often the sweep runs");
    assert.equal((await messages(request.id)).at(-1)!.body, "Do you still need help?");
    assert.equal((await detail(a, request.id)).status, "open");

    await age(121);
    await runTimedAutomations(appPool);
    const closed = await detail(a, request.id);
    assert.equal(closed.status, "resolved");
    assert.equal(closed.resolution_reason, "No reply from customer");
    assert.equal((await runs(a, close.id)).length, 1);
    assert.equal((await detail(a, untouched.id)).status, "open", "a request waiting on the team is never touched");

    // The customer answers, reopening it; the team asks again: a new wait, so the reminder may go again.
    await customerReplies(a, request, "Sorry, order 4412.");
    assert.equal((await staff("POST", a.agent, `/v1/agent/tickets/${request.id}/messages`, { body: "And the date?", visibility: "public" })).statusCode, 201);
    // In the test the earlier runs happened seconds ago; in life they were days before this new question.
    await ownerPool.query("UPDATE automation_runs SET created_at = now() - interval '200 hours' WHERE ticket_id = $1", [request.id]);
    await age(50);
    await runTimedAutomations(appPool);
    assert.equal((await runs(a, remind.id)).length, 2);
  });
});

describe("whose rules they are", () => {
  test("another workspace and the other desk neither see them nor are acted on by them", async () => {
    await clearRules(a);
    const made = await save(a, rule({ name: "Ours", actions: [{ type: "add_note", body: "Workspace A only." }] }));

    assert.deepEqual((await staff("GET", b.admin, "/v1/admin/automations")).json().rules, []);
    assert.equal((await staff("PUT", b.admin, `/v1/admin/automations/${made.id}`, rule())).statusCode, 404);
    assert.equal((await staff("DELETE", b.admin, `/v1/admin/automations/${made.id}`)).statusCode, 404);
    assert.equal((await staff("GET", b.admin, `/v1/admin/automations/${made.id}/runs`)).statusCode, 404);
    const theirs = await open(b, "Their request");
    assert.equal((await messages(theirs.id)).length, 1);

    assert.equal((await staff("POST", a.admin, "/v1/admin/employee-desk/enable")).statusCode, 204);
    assert.deepEqual((await staff("GET", a.admin, "/v1/admin/automations", undefined, "employee")).json().rules, []);
    assert.equal((await staff("POST", a.admin, "/v1/admin/automations", rule({ conditions: { team_id: payments } }), "employee")).statusCode, 422, "a customer queue is not on the employee desk");

    assert.equal((await staff("DELETE", a.admin, `/v1/admin/automations/${made.id}`)).statusCode, 204);
    const after = await open(a, "After the rule was deleted");
    assert.equal((await messages(after.id)).length, 1);
    assert.equal((await app.inject({ method: "GET", url: "/v1/admin/automations" })).statusCode, 401);
  });
});
