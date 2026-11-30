import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { createPool, loadRootEnv, remindApprovers, requireEnv, type NotifyApproverPayload, type Pool } from "@logaxp/db";
import type { OutboundEmail } from "../../worker/src/email.ts";
import { notifyApprover } from "../../worker/src/notifyApprover.ts";
import { sendSignInLink } from "../../worker/src/sendSignInLink.ts";
import { loadConfig, type Config } from "../src/config.ts";
import { provisionWorkspace } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// Employee desk: importing a list of employees, handing approvals to a
// colleague while away, and reminding an approver who has not answered.
// Needs a migrated database: pnpm db:up && pnpm db:migrate.

loadRootEnv();

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(4).toString("hex");

let config: Config;
let ownerPool: Pool;
let appPool: Pool;
let app: FastifyInstance;
let w: { workspaceId: string; slug: string; teamHost: string; admin: string; agent: string };
let other: { workspaceId: string; admin: string };

type Method = "GET" | "POST" | "PUT" | "PATCH";
const staff = (method: Method, cookie: string, url: string, payload?: object) =>
  app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
const portal = (method: Method, cookie: string, url: string, payload?: object) =>
  app.inject({ method, url, headers: { host: w.teamHost, cookie }, ...(payload ? { payload } : {}) });

interface Person {
  id: string;
  name: string;
  email: string;
  department: string | null;
  manager_id: string | null;
  delegate_id: string | null;
  delegate_until: string | null;
}
const people = async (cookie = w.admin): Promise<Person[]> => (await staff("GET", cookie, "/v1/admin/employee-desk")).json().employees;
const person = async (email: string) => (await people()).find((entry) => entry.email === email)!;
const laptop = async (): Promise<string> =>
  ((await staff("GET", w.admin, "/v1/admin/employee-desk")).json().services as { id: string; name: string }[]).find((service) => service.name === "New laptop or equipment")!.id;
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

/** Signs an employee in to the portal the way they would: by a link in an email. */
async function signIn(employeeId: string): Promise<string> {
  const contact = await ownerPool.query<{ contact_id: string }>("SELECT contact_id FROM employees WHERE id = $1", [employeeId]);
  const sent: OutboundEmail[] = [];
  await sendSignInLink(
    appPool,
    { send: async (message) => void sent.push(message) },
    { scheme: "http", baseDomain: config.portalBaseDomain, employeeBaseDomain: config.employeePortalBaseDomain },
    { workspaceId: w.workspaceId, contactId: contact.rows[0]!.contact_id, desk: "employee" },
  );
  const token = new URLSearchParams(new URL(/(http\S+)/.exec(sent[0]!.text)![1]!).hash.slice(1)).get("token")!;
  const entered = await app.inject({ method: "POST", url: "/v1/portal/session", headers: { host: w.teamHost }, payload: { login_token: token } });
  assert.equal(entered.statusCode, 204, entered.body);
  return `lxp_portal=${entered.cookies.find((entry) => entry.name === "lxp_portal")!.value}`;
}
/** Asks for a laptop as this employee, and returns the approval it waits on. */
async function ask(cookie: string, what: string) {
  const asked = await portal("POST", cookie, "/v1/portal/service-requests", { service_id: await laptop(), values: { what, why: "For work." } });
  assert.equal(asked.statusCode, 201, asked.body);
  const { rows } = await ownerPool.query<{ id: string; approver: string; from: string | null; ticket_id: string }>(
    `SELECT a.id, a.approver_employee_id AS approver, a.delegated_from_employee_id AS "from", a.ticket_id
       FROM approvals a JOIN tickets t ON t.id = a.ticket_id WHERE t.reference = $1`,
    [asked.json().reference],
  );
  return rows[0]!;
}
const approverOf = async (approvalId: string) =>
  (await ownerPool.query<{ approver: string; from: string | null }>('SELECT approver_employee_id AS approver, delegated_from_employee_id AS "from" FROM approvals WHERE id = $1', [approvalId])).rows[0]!;
const queuedFor = async (approvalId: string) =>
  (
    await ownerPool.query(
      `SELECT j.payload FROM graphile_worker._private_jobs j JOIN graphile_worker._private_tasks t ON t.id = j.task_id
        WHERE t.identifier = 'notify_approver' AND j.payload->>'approvalId' = $1 ORDER BY j.id`,
      [approvalId],
    )
  ).rows.map((row) => row.payload as NotifyApproverPayload);

async function workspace(label: string) {
  const suffix = unique();
  const slug = `emp-${label}-${suffix}`;
  const emails = { admin: `admin-${suffix}@emp.test`, agent: `agent-${suffix}@emp.test` };
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Employees ${label}`,
    ticketPrefix: label === "a" ? "EMA" : "EMB",
    staff: [
      { email: emails.admin, displayName: "Admin", role: "admin", password: PASSWORD },
      { email: emails.agent, displayName: "Agent", role: "agent", password: PASSWORD },
    ],
    application: { name: "App", slug: "app", contextFields: [] },
    sandboxApiKey: `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`,
    secretsKey: requireEnv("SECRETS_KEY"),
  });
  const cookie = async (email: string) => {
    const entered = await app.inject({ method: "POST", url: "/v1/staff/sessions", payload: { workspace: slug, email, password: PASSWORD } });
    assert.equal(entered.statusCode, 204, entered.body);
    return `lxp_staff=${entered.cookies.find((entry) => entry.name === "lxp_staff")!.value}`;
  };
  const admin = await cookie(emails.admin);
  assert.equal((await staff("POST", admin, "/v1/admin/employee-desk/enable")).statusCode, 204);
  return { workspaceId: provisioned.workspaceId, slug, teamHost: `${slug}.${config.employeePortalBaseDomain}`, admin, agent: await cookie(emails.agent) };
}

before(async () => {
  config = {
    ...loadConfig(),
    rateLimits: { global: 100_000, signIn: 100_000, createTicket: 100_000, portalSignIn: 100_000, upload: 100_000, signup: 100_000, ai: 100_000 },
  };
  ownerPool = createPool(requireEnv("DATABASE_OWNER_URL"));
  appPool = createPool(requireEnv("DATABASE_APP_URL"));
  app = await buildApp(appPool, config);
  w = await workspace("a");
  other = await workspace("b");
});

after(async () => {
  await app?.close();
  await appPool?.end();
  await ownerPool?.end();
});

const tag = unique();
const mail = (name: string) => `${name}-${tag}@staff.test`;

describe("importing employees", () => {
  const file = () => [
    { name: "Grace Adeyemi", email: mail("grace"), department: "Operations" },
    { name: " Femi Okoro ", email: mail("FEMI").toUpperCase(), department: "Terminals", manager_email: mail("grace") },
    { name: "Mei Tanaka", email: mail("mei"), manager_email: mail("grace") },
  ];

  test("only an administrator may, and a file with a mistake changes nothing", async () => {
    assert.equal((await staff("POST", w.agent, "/v1/admin/employees/import", { rows: file() })).statusCode, 403);

    const refused = await staff("POST", w.admin, "/v1/admin/employees/import", {
      rows: [
        ...file(),
        { name: "", email: mail("nobody") },
        { name: "Bad Address", email: "not-an-address" },
        { name: "Grace Again", email: mail("grace") },
        { name: "Lost Report", email: mail("lost"), manager_email: "boss@elsewhere.test" },
        { name: "Own Boss", email: mail("own"), manager_email: mail("own") },
      ],
    });
    assert.equal(refused.statusCode, 422, refused.body);
    assert.equal(refused.json().error.code, "import_problems");
    const problems = refused.json().error.details.problems as { line: number; message: string }[];
    assert.deepEqual(problems.map((problem) => problem.line).sort((x, y) => x - y), [4, 5, 6, 7, 8]);
    assert.match(problems.find((problem) => problem.line === 7)!.message, /not in the file and is not already listed/);
    assert.deepEqual(await people(), [], "nothing was imported");
  });

  test("a clean file adds everyone, with their managers", async () => {
    const imported = await staff("POST", w.admin, "/v1/admin/employees/import", { rows: file() });
    assert.equal(imported.statusCode, 200, imported.body);
    assert.deepEqual(imported.json(), { added: 3, updated: 0 });

    const grace = await person(mail("grace"));
    const femi = await person(mail("femi"));
    assert.equal(femi.name, "Femi Okoro");
    assert.equal(femi.department, "Terminals");
    assert.equal(femi.manager_id, grace.id);
    assert.equal((await person(mail("mei"))).manager_id, grace.id);
    assert.equal(grace.manager_id, null);
    // Another workspace has none of them.
    assert.deepEqual(await people(other.admin), []);
  });

  test("sending a file again brings people up to date and adds only who is new", async () => {
    const again = await staff("POST", w.admin, "/v1/admin/employees/import", {
      rows: [
        { name: "Femi Okoro", email: mail("femi"), department: "Crew" },
        { name: "Ola Bassey", email: mail("ola"), department: "Crew", manager_email: mail("femi") },
      ],
    });
    assert.deepEqual(again.json(), { added: 1, updated: 1 });
    const femi = await person(mail("femi"));
    assert.equal(femi.department, "Crew");
    assert.equal(femi.manager_id, (await person(mail("grace"))).id, "a line with no manager leaves the one already set");
    assert.equal((await person(mail("ola"))).manager_id, femi.id, "a manager may be someone already listed");
    assert.equal((await people()).length, 4);

    const audit = await ownerPool.query<{ data: object }>("SELECT data FROM audit_log WHERE workspace_id = $1 AND action = 'employees.imported' ORDER BY id", [w.workspaceId]);
    assert.deepEqual(audit.rows.map((row) => row.data), [{ added: 3, updated: 0 }, { added: 1, updated: 1 }]);
  });

  test("a whole company's list goes in one go", async () => {
    const rows = Array.from({ length: 5000 }, (_, index) => ({
      name: `Person ${index}`,
      email: mail(`big${index}`),
      department: `Dept ${index % 12}`,
      manager_email: index < 10 ? null : mail(`big${index % 10}`),
    }));
    const started = Date.now();
    const imported = await staff("POST", w.admin, "/v1/admin/employees/import", { rows });
    assert.equal(imported.statusCode, 200, imported.body);
    assert.deepEqual(imported.json(), { added: 5000, updated: 0 });
    console.log(`5000 employees imported in ${Date.now() - started} ms`);
    assert.equal((await staff("POST", w.admin, "/v1/admin/employees/import", { rows: [...rows, { name: "One Too Many", email: mail("extra") }] })).statusCode, 400, "5,000 at most");
  });
});

describe("handing approvals to a colleague while away", () => {
  let grace: Person;
  let femi: Person;
  let mei: Person;
  let ola: Person;
  let cookies: { grace: string; femi: string; mei: string; ola: string };
  let waiting: Awaited<ReturnType<typeof ask>>;

  before(async () => {
    [grace, femi, mei, ola] = await Promise.all([person(mail("grace")), person(mail("femi")), person(mail("mei")), person(mail("ola"))]);
    cookies = { grace: await signIn(grace.id), femi: await signIn(femi.id), mei: await signIn(mei.id), ola: await signIn(ola.id) };
    // Waiting for Grace before she goes away.
    waiting = await ask(cookies.mei, "A headset");
    assert.equal(waiting.approver, grace.id);
  });

  test("what makes no sense is refused", async () => {
    const mine = (await portal("GET", cookies.grace, "/v1/portal/delegation")).json();
    assert.equal(mine.delegate, null);
    assert.ok(mine.people.some((entry: { id: string }) => entry.id === femi.id));
    assert.ok(!mine.people.some((entry: { id: string }) => entry.id === grace.id), "not herself");

    for (const body of [
      { delegate_id: grace.id, until: day(7) },
      { delegate_id: femi.id, until: day(-1) },
      { delegate_id: femi.id, until: day(500) },
      { delegate_id: femi.id },
      { delegate_id: "00000000-0000-4000-8000-000000000000", until: day(7) },
    ]) {
      const refused = await portal("PUT", cookies.grace, "/v1/portal/delegation", body);
      assert.equal(refused.statusCode, 422, `${JSON.stringify(body)}: ${refused.body}`);
    }
    assert.equal((await approverOf(waiting.id)).approver, grace.id);
  });

  test("what is already waiting, and what comes next, goes to the colleague, who is told whose decision it is", async () => {
    const set = await portal("PUT", cookies.grace, "/v1/portal/delegation", { delegate_id: femi.id, until: day(7) });
    assert.equal(set.statusCode, 200, set.body);
    assert.deepEqual([set.json().delegate.id, set.json().until], [femi.id, day(7)]);
    assert.equal((await person(mail("grace"))).delegate_id, femi.id, "an administrator can see it");

    assert.deepEqual(await approverOf(waiting.id), { approver: femi.id, from: grace.id });
    assert.equal((await queuedFor(waiting.id)).length, 2, "the colleague is told about what moved");
    const next = await ask(cookies.mei, "A second monitor");
    assert.deepEqual([next.approver, next.from], [femi.id, grace.id]);

    const femis = (await portal("GET", cookies.femi, "/v1/portal/approvals")).json().approvals as { id: string; on_behalf_of: string | null }[];
    assert.deepEqual(femis.map((entry) => entry.on_behalf_of), ["Grace Adeyemi", "Grace Adeyemi"]);
    assert.deepEqual((await portal("GET", cookies.grace, "/v1/portal/approvals")).json().approvals, []);

    const sent: OutboundEmail[] = [];
    await notifyApprover(appPool, { send: async (email) => void sent.push(email) }, { scheme: "http", baseDomain: config.portalBaseDomain, employeeBaseDomain: config.employeePortalBaseDomain }, { workspaceId: w.workspaceId, approvalId: next.id });
    assert.equal(sent[0]!.to, mail("femi"));
    assert.match(sent[0]!.text, /deciding this for Grace Adeyemi, who is away/);

    // The colleague decides, and the request moves on.
    assert.equal((await portal("POST", cookies.femi, `/v1/portal/approvals/${next.id}/decision`, { decision: "approved" })).statusCode, 204);
    assert.equal((await portal("POST", cookies.grace, `/v1/portal/approvals/${waiting.id}/decision`, { decision: "approved" })).statusCode, 404, "it is no longer hers to decide");
  });

  test("nobody approves their own request through a stand-in", async () => {
    // Femi reports to Grace, and Grace's approvals are with Femi: his own request still goes to her.
    const own = await ask(cookies.femi, "A new chair");
    assert.deepEqual([own.approver, own.from], [grace.id, null]);
  });

  test("it ends on its last day, or when it is taken back; what moved stays where it is", async () => {
    await ownerPool.query("UPDATE employees SET approvals_delegate_until = current_date - 1 WHERE id = $1", [grace.id]);
    assert.equal((await ask(cookies.mei, "A keyboard")).approver, grace.id);
    assert.equal((await portal("GET", cookies.grace, "/v1/portal/delegation")).json().delegate, null);
    assert.equal((await approverOf(waiting.id)).approver, femi.id);

    // An administrator can set it for someone, and take it back.
    assert.equal((await staff("PUT", w.agent, `/v1/admin/employees/${grace.id}/delegation`, { delegate_id: ola.id, until: day(3) })).statusCode, 403);
    assert.equal((await staff("PUT", w.admin, `/v1/admin/employees/${grace.id}/delegation`, { delegate_id: ola.id, until: day(3) })).statusCode, 204);
    assert.equal((await ask(cookies.mei, "A mouse")).approver, ola.id);
    assert.equal((await staff("PUT", w.admin, `/v1/admin/employees/${grace.id}/delegation`, { delegate_id: null })).statusCode, 204);
    assert.equal((await ask(cookies.mei, "A desk lamp")).approver, grace.id);
    // Another workspace's administrator cannot touch it.
    assert.equal((await staff("PUT", other.admin, `/v1/admin/employees/${grace.id}/delegation`, { delegate_id: null })).statusCode, 404);
  });
});

describe("an approver who has not answered", () => {
  test("is reminded once a day, three times, and no more", async () => {
    const mei = await person(mail("mei"));
    const approval = await ask(await signIn(mei.id), "A laptop bag");
    const aged = (hours: number) =>
      ownerPool.query("UPDATE approvals SET created_at = created_at - make_interval(hours => $2), reminded_at = reminded_at - make_interval(hours => $2) WHERE id = $1", [approval.id, hours]);
    const reminders = async () => (await ownerPool.query<{ n: number }>("SELECT reminders AS n FROM approvals WHERE id = $1", [approval.id])).rows[0]!.n;
    // Only this approval is old enough to matter; the others in this file were made a moment ago.
    await remindApprovers(appPool);
    assert.equal(await reminders(), 0, "not within the first day");

    for (const expected of [1, 2, 3]) {
      await aged(25);
      await remindApprovers(appPool);
      assert.equal(await reminders(), expected);
      await remindApprovers(appPool);
      assert.equal(await reminders(), expected, "once a day, not once an hour");
    }
    await aged(25);
    await remindApprovers(appPool);
    assert.equal(await reminders(), 3, "three is the most");

    const jobs = await queuedFor(approval.id);
    assert.deepEqual(jobs.map((job) => job.reminder ?? false), [false, true, true, true]);
    const events = await ownerPool.query("SELECT 1 FROM ticket_events WHERE ticket_id = $1 AND type = 'approval.reminded'", [approval.ticket_id]);
    assert.equal(events.rowCount, 3);

    const sent: OutboundEmail[] = [];
    await notifyApprover(appPool, { send: async (email) => void sent.push(email) }, { scheme: "http", baseDomain: config.portalBaseDomain, employeeBaseDomain: config.employeePortalBaseDomain }, jobs[1]!);
    assert.match(sent[0]!.subject, /^Still waiting for your decision/);
  });

  test("is left alone once they have decided", async () => {
    const grace = await person(mail("grace"));
    const mei = await person(mail("mei"));
    const approval = await ask(await signIn(mei.id), "A phone case");
    assert.equal((await portal("POST", await signIn(grace.id), `/v1/portal/approvals/${approval.id}/decision`, { decision: "declined", note: "Not this quarter." })).statusCode, 204);
    await ownerPool.query("UPDATE approvals SET created_at = created_at - interval '3 days' WHERE id = $1", [approval.id]);
    await remindApprovers(appPool);
    assert.equal((await ownerPool.query<{ n: number }>("SELECT reminders AS n FROM approvals WHERE id = $1", [approval.id])).rows[0]!.n, 0);
  });
});
