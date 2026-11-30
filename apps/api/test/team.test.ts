import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { createPool, loadRootEnv, requireEnv, type Pool } from "@logaxp/db";
import { sendStaffInvitation } from "../../worker/src/sendStaffInvitation.ts";
import type { OutboundEmail } from "../../worker/src/email.ts";
import { loadConfig, type Config } from "../src/config.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// How a company builds its team: invitations, roles, removal, and queues.
// Needs a migrated database: pnpm db:up && pnpm db:migrate.

loadRootEnv();

interface Fixture extends Provisioned {
  slug: string;
  apiKey: string;
  adminEmail: string;
  agentEmail: string;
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

const cookieOf = (response: { cookies: { name: string; value: string }[] }) =>
  `lxp_staff=${response.cookies.find((cookie) => cookie.name === "lxp_staff")!.value}`;

async function staffCookie(slug: string, email: string, password = PASSWORD): Promise<string> {
  const signIn = await app.inject({ method: "POST", url: "/v1/staff/sessions", payload: { workspace: slug, email, password } });
  assert.equal(signIn.statusCode, 204, signIn.body);
  return cookieOf(signIn);
}

async function provision(label: string): Promise<Fixture> {
  const suffix = randomBytes(4).toString("hex");
  const slug = `team-${label}-${suffix}`;
  const adminEmail = `admin-${suffix}@${label}.test`;
  const agentEmail = `agent-${suffix}@${label}.test`;
  const apiKey = `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`;
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Team ${label.toUpperCase()}`,
    ticketPrefix: label === "a" ? "TMA" : "TMB",
    staff: [
      { email: adminEmail, displayName: "Admin", role: "admin", password: PASSWORD },
      { email: agentEmail, displayName: "Agent", role: "agent", password: PASSWORD },
    ],
    application: { name: `App ${label}`, slug: `app-${label}`, contextFields: [] },
    sandboxApiKey: apiKey,
    secretsKey: requireEnv("SECRETS_KEY"),
  });
  return {
    ...provisioned,
    slug,
    apiKey,
    adminEmail,
    agentEmail,
    admin: await staffCookie(slug, adminEmail),
    agent: await staffCookie(slug, agentEmail),
  };
}

const call = (method: "GET" | "POST" | "PATCH" | "DELETE", cookie: string | null, url: string, payload?: object) =>
  app.inject({ method, url, headers: cookie ? { cookie } : {}, ...(payload ? { payload } : {}) });

interface People {
  members: { id: string; email: string; role: string; display_name: string; deactivated_at: string | null; is_you: boolean }[];
  invitations: { id: string; email: string; role: string }[];
}
const people = async (fixture: Fixture): Promise<People> => (await call("GET", fixture.admin, "/v1/admin/people")).json();

/** Invites an address and returns the invitation and the link token from the email the worker would send. */
async function invite(fixture: Fixture, email: string, role = "agent") {
  const created = await call("POST", fixture.admin, "/v1/admin/invitations", { email, role });
  assert.equal(created.statusCode, 201, created.body);
  const id: string = created.json().id;
  return { id, ...(await emailed(fixture, id)) };
}

async function emailed(fixture: Fixture, invitationId: string) {
  const sent: OutboundEmail[] = [];
  await sendStaffInvitation(appPool, { send: async (message) => void sent.push(message) }, config.webOrigin, {
    workspaceId: fixture.workspaceId,
    invitationId,
  });
  const token = sent[0] ? /\/invite#token=(\S+)/.exec(sent[0].text)![1]! : null;
  return { email: sent[0] ?? null, token };
}

const lookup = (token: string) => call("POST", null, "/v1/staff/invitations/lookup", { token });
const accept = (token: string, body: object = {}) =>
  call("POST", null, "/v1/staff/invitations/accept", { token, display_name: "New Teammate", ...body });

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

describe("who may manage the team", () => {
  test("an agent cannot, and nobody can without a session", async () => {
    const attempts = [
      () => call("GET", a.agent, "/v1/admin/people"),
      () => call("POST", a.agent, "/v1/admin/invitations", { email: "x@example.com", role: "admin" }),
      () => call("GET", a.agent, "/v1/admin/queues"),
      () => call("POST", a.agent, "/v1/admin/queues", { name: "Mine" }),
    ];
    for (const attempt of attempts) assert.equal((await attempt()).statusCode, 403);
    assert.equal((await call("GET", null, "/v1/admin/people")).statusCode, 401);
  });

  test("workspace B's administrator cannot see or touch workspace A's people and invitations", async () => {
    const invitation = await invite(a, `guest-${unique()}@example.com`);
    const theirs = await people(b);
    assert.ok(!JSON.stringify(theirs).includes(a.adminEmail));
    assert.ok(!theirs.invitations.some((entry) => entry.id === invitation.id));

    const agentOfA = (await people(a)).members.find((member) => member.email === a.agentEmail)!;
    assert.equal((await call("DELETE", b.admin, `/v1/admin/invitations/${invitation.id}`)).statusCode, 404);
    assert.equal((await call("POST", b.admin, `/v1/admin/invitations/${invitation.id}/resend`)).statusCode, 404);
    assert.equal((await call("PATCH", b.admin, `/v1/admin/members/${agentOfA.id}`, { role: "admin" })).statusCode, 404);
    assert.equal((await people(a)).members.find((member) => member.id === agentOfA.id)!.role, "agent");
    assert.equal((await lookup(invitation.token!)).statusCode, 200, "A's invitation still works");
  });
});

describe("invitations", () => {
  test("a new person accepts, joins with the invited role, and the link is used up", async () => {
    const email = `new-${unique()}@example.com`;
    const invitation = await invite(a, email);
    assert.equal(invitation.email!.to, email);
    assert.match(invitation.email!.subject, /Admin invited you to Team A/);

    const shown = await lookup(invitation.token!);
    assert.deepEqual(shown.json(), { workspace: { name: "Team A" }, email, role: "agent", needs_password: true, name: null });

    assert.equal((await accept(invitation.token!)).statusCode, 422, "a new person must choose a password");
    assert.equal((await accept(invitation.token!, { password: "short" })).statusCode, 400);
    const password = `joined-${unique()}-pw`;
    const joined = await accept(invitation.token!, { password, display_name: "  Zainab  " });
    assert.equal(joined.statusCode, 204, joined.body);

    const me = (await call("GET", cookieOf(joined), "/v1/staff/me")).json();
    assert.equal(me.display_name, "Zainab");
    assert.equal(me.role, "agent");
    assert.equal(me.workspace.name, "Team A");

    assert.equal((await lookup(invitation.token!)).statusCode, 404);
    assert.equal((await accept(invitation.token!, { password })).statusCode, 404, "the link works once");
    await staffCookie(a.slug, email, password);
    assert.ok(!(await people(a)).invitations.some((entry) => entry.email === email), "no longer pending");
  });

  test("someone who already has an account joins without a new password and keeps the old one", async () => {
    const invitation = await invite(a, b.agentEmail, "admin");
    assert.equal((await lookup(invitation.token!)).json().needs_password, false);
    const joined = await accept(invitation.token!, { password: "an-attacker-chosen-password" });
    assert.equal(joined.statusCode, 204, joined.body);
    assert.equal((await call("GET", cookieOf(joined), "/v1/staff/me")).json().role, "admin");

    await staffCookie(b.slug, b.agentEmail, PASSWORD);
    const wrong = await app.inject({
      method: "POST",
      url: "/v1/staff/sessions",
      payload: { workspace: a.slug, email: b.agentEmail, password: "an-attacker-chosen-password" },
    });
    assert.equal(wrong.statusCode, 401, "the password typed while accepting was ignored");
  });

  test("inviting again replaces the link, and a revoked invitation stops working", async () => {
    const email = `again-${unique()}@example.com`;
    const first = await invite(a, email);
    const second = await invite(a, email, "admin");
    assert.equal(second.id, first.id, "one open invitation per address");
    assert.equal((await lookup(first.token!)).statusCode, 404);
    assert.equal((await lookup(second.token!)).json().role, "admin");

    assert.equal((await call("POST", a.admin, `/v1/admin/invitations/${second.id}/resend`)).statusCode, 204);
    const resent = await emailed(a, second.id);
    assert.equal((await lookup(second.token!)).statusCode, 404, "resending makes a new link");
    assert.equal((await lookup(resent.token!)).statusCode, 200);

    assert.equal((await call("DELETE", a.admin, `/v1/admin/invitations/${second.id}`)).statusCode, 204);
    assert.equal((await lookup(resent.token!)).statusCode, 404);
    assert.equal((await accept(resent.token!, { password: "long-enough-password" })).statusCode, 404);
    assert.equal((await emailed(a, second.id)).email, null, "nothing is sent for a revoked invitation");
  });

  test("an existing teammate cannot be invited, and a bad address is refused", async () => {
    const duplicate = await call("POST", a.admin, "/v1/admin/invitations", { email: a.agentEmail.toUpperCase(), role: "agent" });
    assert.equal(duplicate.statusCode, 409, duplicate.body);
    assert.equal((await call("POST", a.admin, "/v1/admin/invitations", { email: "not-an-address", role: "agent" })).statusCode, 400);
    assert.equal((await call("POST", a.admin, "/v1/admin/invitations", { email: "x@example.com", role: "owner" })).statusCode, 400);
  });

  test("a whole list at once: previewed first, then invited, each line with its reason, into their queues", async () => {
    const queueName = `Billing ${unique()}`;
    const billing = await call("POST", a.admin, "/v1/admin/queues", { name: queueName });
    assert.equal(billing.statusCode, 201, billing.body);
    const queue = { id: (billing.json() as { id: string }).id, name: queueName };
    const waiting = `waiting-${unique()}@example.com`;
    await invite(a, waiting);
    const fresh = Array.from({ length: 3 }, () => `bulk-${unique()}@example.com`);
    const rows = [
      { email: fresh[0], name: "Ada Brooks", queues: [queue.name.toUpperCase()] },
      { email: ` ${fresh[1]!.toUpperCase()} `, role: "Administrator" },
      { email: fresh[2], name: "Sam Ortiz" },
      { email: fresh[0] },
      { email: "not an address" },
      { email: a.agentEmail },
      { email: waiting },
      { email: `q-${unique()}@example.com`, queues: ["Nowhere"] },
      { email: `r-${unique()}@example.com`, role: "owner" },
    ];
    assert.equal((await call("POST", a.agent, "/v1/admin/invitations/bulk", { rows })).statusCode, 403);
    assert.equal((await call("POST", a.admin, "/v1/admin/invitations/bulk", { rows, team_ids: [b.workspaceId] })).statusCode, 422, "a queue from nowhere");

    const preview = await call("POST", a.admin, "/v1/admin/invitations/bulk", { rows, dry_run: true });
    assert.equal(preview.statusCode, 200, preview.body);
    const outcomes = (preview.json().rows as { outcome: string }[]).map((row) => row.outcome);
    assert.deepEqual(outcomes, ["invite", "invite", "invite", "listed_twice", "invalid_email", "already_member", "already_invited", "unknown_queue", "bad_role"]);
    assert.equal(preview.json().rows[1].role, "admin");
    assert.ok(!(await people(a)).invitations.some((entry) => fresh.includes(entry.email)), "a preview saves nothing");

    const sent = await call("POST", a.admin, "/v1/admin/invitations/bulk", { rows, dry_run: false });
    assert.deepEqual([sent.json().invited, sent.json().left_out], [3, 6]);
    const pending = (await people(a)).invitations as unknown as { id: string; email: string; name: string | null; role: string; queues: string[] }[];
    const ada = pending.find((entry) => entry.email === fresh[0])!;
    assert.deepEqual([ada.name, ada.queues, pending.find((entry) => entry.email === fresh[1])!.role], ["Ada Brooks", [queue.name], "admin"]);

    // The emails go out steadily: queued for later, not all at once.
    const queued = await ownerPool.query<{ later: number }>(
      `SELECT count(*) FILTER (WHERE j.run_at > now())::int AS later
         FROM graphile_worker._private_jobs j JOIN graphile_worker._private_tasks t ON t.id = j.task_id
        WHERE t.identifier = 'send_staff_invitation' AND j.payload->>'invitationId' = ANY ($1)`,
      [pending.filter((entry) => fresh.includes(entry.email)).map((entry) => entry.id)],
    );
    assert.ok(queued.rows[0]!.later >= 2, "all but the first are spaced out");

    // Ada joins: her name is offered, and she lands in Billing.
    const link = await emailed(a, ada.id);
    assert.equal((await lookup(link.token!)).json().name, "Ada Brooks");
    // The email is laid out: a button carries the link, which is not printed in the HTML, and her queue is named.
    const html = link.email!.html!;
    const url = `${config.webOrigin}/invite#token=${link.token}`;
    assert.match(html, /Accept invitation/);
    assert.equal(html.split(url).length - 1, 1, "the link appears once, behind the button");
    assert.ok(html.includes(`href="${url}"`));
    assert.ok(html.includes(queue.name), "the queue she joins is named");
    assert.match(link.email!.text, /Accept invitation:\n\S+\/invite#token=/, "plain text still carries the link");
    const joined = await accept(link.token!, { display_name: "Ada Brooks", password: `ada-${unique()}-password` });
    assert.equal(joined.statusCode, 204, joined.body);
    const overview = (await call("GET", a.admin, "/v1/admin/queues")).json() as { queues: { id: string; member_ids: string[] }[]; members: { id: string; display_name: string }[] };
    const adaId = overview.members.find((member) => member.display_name === "Ada Brooks")!.id;
    assert.ok(overview.queues.find((entry) => entry.id === queue.id)!.member_ids.includes(adaId), "she is in the queue she was invited to");

    // Everyone still waiting gets a fresh link.
    const again = await call("POST", a.admin, "/v1/admin/invitations/resend-waiting");
    assert.ok(again.json().sent >= 3, again.body);
  });
});

describe("roles and removal", () => {
  test("an administrator changes a role but never their own access", async () => {
    const list = await people(a);
    const self = list.members.find((member) => member.is_you)!;
    const agent = list.members.find((member) => member.email === a.agentEmail)!;
    assert.equal((await call("PATCH", a.admin, `/v1/admin/members/${self.id}`, { role: "agent" })).statusCode, 422);
    assert.equal((await call("PATCH", a.admin, `/v1/admin/members/${self.id}`, { active: false })).statusCode, 422);

    assert.equal((await call("PATCH", a.admin, `/v1/admin/members/${agent.id}`, { role: "admin" })).statusCode, 204);
    assert.equal((await call("GET", a.agent, "/v1/admin/people")).statusCode, 200, "the new role applies at once");
    assert.equal((await call("PATCH", a.admin, `/v1/admin/members/${agent.id}`, { role: "agent" })).statusCode, 204);
    assert.equal((await call("GET", a.agent, "/v1/admin/people")).statusCode, 403);
  });

  test("a removed teammate is signed out at once and can be brought back", async () => {
    const email = `leaver-${unique()}@example.com`;
    const invitation = await invite(a, email);
    const password = `leaver-${unique()}-pw`;
    const session = cookieOf(await accept(invitation.token!, { password }));
    const member = (await people(a)).members.find((entry) => entry.email === email)!;

    assert.equal((await call("PATCH", a.admin, `/v1/admin/members/${member.id}`, { active: false })).statusCode, 204);
    assert.equal((await call("GET", session, "/v1/staff/me")).statusCode, 401);
    const signIn = await app.inject({ method: "POST", url: "/v1/staff/sessions", payload: { workspace: a.slug, email, password } });
    assert.equal(signIn.statusCode, 401, "and cannot sign back in");
    assert.ok(!(await call("GET", a.agent, "/v1/agent/members")).body.includes(member.id), "no longer offered as an owner");

    assert.equal((await call("PATCH", a.admin, `/v1/admin/members/${member.id}`, { active: true })).statusCode, 204);
    await staffCookie(a.slug, email, password);
  });
});

describe("queues", () => {
  interface Queues {
    queues: { id: string; name: string; is_fallback: boolean; open_count: number; member_ids: string[]; categories: string[] }[];
    members: { id: string }[];
  }
  const queues = async (fixture: Fixture): Promise<Queues> => (await call("GET", fixture.admin, "/v1/admin/queues")).json();
  const queueNamed = async (fixture: Fixture, name: string) => (await queues(fixture)).queues.find((queue) => queue.name === name);

  async function ticketQueue(fixture: Fixture, category?: string): Promise<{ id: string; team_id: string | null }> {
    const created = await app.inject({
      method: "POST",
      url: "/v1/tickets",
      headers: { authorization: `Bearer ${fixture.apiKey}`, "idempotency-key": unique() },
      payload: {
        customer: { external_user_id: `user-${unique()}`, email: `c-${unique()}@example.com`, name: "Customer" },
        subject: "A question",
        body: "Something to ask.",
        ...(category ? { category } : {}),
      },
    });
    assert.equal(created.statusCode, 201, created.body);
    const id: string = created.json().id;
    return { id, team_id: (await call("GET", fixture.admin, `/v1/agent/tickets/${id}`)).json().team_id };
  }

  test("a company creates the queues its business needs, and topics route requests to them", async () => {
    const agent = (await people(a)).members.find((member) => member.email === a.agentEmail)!;
    const created = await call("POST", a.admin, "/v1/admin/queues", {
      name: "Admissions",
      description: "Applications, fees and enrolment",
      member_ids: [agent.id],
      categories: ["Tuition fees", "enrolment"],
    });
    assert.equal(created.statusCode, 201, created.body);
    const admissions = (await queueNamed(a, "Admissions"))!;
    assert.deepEqual(admissions.categories, ["enrolment", "tuition_fees"], "topics are stored as the keys an application sends");
    assert.deepEqual(admissions.member_ids, [agent.id]);

    assert.equal((await ticketQueue(a, "tuition_fees")).team_id, admissions.id);
    assert.equal((await ticketQueue(a, "something_else")).team_id, null, "with no catch-all queue yet, unmatched requests have no queue");

    const general = await call("POST", a.admin, "/v1/admin/queues", { name: "General", fallback: true });
    assert.equal(general.statusCode, 201, general.body);
    assert.equal((await ticketQueue(a)).team_id, general.json().id, "the catch-all queue takes what no topic matches");
    assert.equal((await queueNamed(a, "Admissions"))!.open_count, 1);
  });

  test("names and topics cannot collide, and a topic must be usable", async () => {
    assert.equal((await call("POST", a.admin, "/v1/admin/queues", { name: "admissions" })).statusCode, 409);
    assert.equal((await call("POST", a.admin, "/v1/admin/queues", { name: "Finance", categories: ["Tuition fees"] })).statusCode, 409);
    assert.equal((await queueNamed(a, "Finance")), undefined, "a refused queue is not half-created");
    assert.equal((await call("POST", a.admin, "/v1/admin/queues", { name: "Finance", categories: ["!!!"] })).statusCode, 422);
    assert.equal((await call("POST", a.admin, "/v1/admin/queues", { name: "   " })).statusCode, 400);
  });

  test("a queue is renamed, handed the catch-all job, and removed without losing its requests", async () => {
    const admissions = (await queueNamed(a, "Admissions"))!;
    const general = (await queueNamed(a, "General"))!;
    assert.equal((await call("PATCH", a.admin, `/v1/admin/queues/${admissions.id}`, { name: "Admissions office", member_ids: [] })).statusCode, 204);
    const renamed = (await queueNamed(a, "Admissions office"))!;
    assert.deepEqual(renamed.member_ids, []);
    assert.deepEqual(renamed.categories, ["enrolment", "tuition_fees"], "what was not sent is not changed");

    assert.equal((await call("DELETE", a.admin, `/v1/admin/queues/${general.id}`)).statusCode, 422, "the catch-all queue cannot be removed");
    const routed = await ticketQueue(a, "enrolment");
    const removed = await call("DELETE", a.admin, `/v1/admin/queues/${renamed.id}`);
    assert.equal(removed.statusCode, 200, removed.body);
    assert.equal(removed.json().moved, 2);
    assert.equal((await call("GET", a.admin, `/v1/agent/tickets/${routed.id}`)).json().team_id, general.id);
    assert.equal((await ticketQueue(a, "enrolment")).team_id, general.id, "its topics no longer route anywhere special");

    const other = await call("POST", a.admin, "/v1/admin/queues", { name: "Front desk" });
    assert.equal((await call("PATCH", a.admin, `/v1/admin/queues/${other.json().id}`, { fallback: true })).statusCode, 204);
    const after = await queues(a);
    assert.deepEqual(after.queues.filter((queue) => queue.is_fallback).map((queue) => queue.name), ["Front desk"], "exactly one catch-all");
  });

  test("workspace B cannot see, change or staff workspace A's queues", async () => {
    const frontDesk = (await queueNamed(a, "Front desk"))!;
    assert.ok(!(await queues(b)).queues.some((queue) => queue.id === frontDesk.id));
    assert.equal((await call("PATCH", b.admin, `/v1/admin/queues/${frontDesk.id}`, { name: "Taken" })).statusCode, 404);
    assert.equal((await call("DELETE", b.admin, `/v1/admin/queues/${frontDesk.id}`)).statusCode, 404);

    const outsider = (await people(a)).members[0]!;
    const mine = await call("POST", b.admin, "/v1/admin/queues", { name: "B queue", member_ids: [outsider.id] });
    assert.equal(mine.statusCode, 201, mine.body);
    assert.deepEqual((await queueNamed(b, "B queue"))!.member_ids, [], "another workspace's people cannot be added");
  });
});
