import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { SignJWT } from "jose";
import { createPool, loadRootEnv, LocalDiskStore, requireEnv, type Pool } from "@logaxp/db";
import { buildWorkspaceExport, readExportArchive } from "../../worker/src/buildWorkspaceExport.ts";
import type { OutboundEmail } from "../../worker/src/email.ts";
import { notifyApprover } from "../../worker/src/notifyApprover.ts";
import { notifyStaff } from "../../worker/src/notifyStaff.ts";
import { scanAttachment, standInScanner } from "../../worker/src/scanAttachment.ts";
import { sendSignInLink } from "../../worker/src/sendSignInLink.ts";
import type { AiClient, AiRequest } from "../src/ai/types.ts";
import { loadConfig, type Config } from "../src/config.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// Release 3b: two desks in one workspace, and the wall between them.
//
// The release gate (BUILD_SPEC.md section 17):
//   1. A customer's booking issue is resolved with verified context.
//   2. An employee requests a laptop, their manager approves, IT records delivery.
//   3. The customer-support agent cannot find the laptop request by inbox,
//      search, notification, attachment link or AI.
//   4. The laptop request is visible only to its requester, its approver
//      (summary only) and the IT staff for that service.
// Needs a migrated database: pnpm db:up && pnpm db:migrate.

loadRootEnv();

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(5).toString("hex");
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(64)]);
// Words that appear only in the employee's request, so finding them anywhere else is a leak.
const LAPTOP_WORDS = `ZEPHYRBOOK-${unique()}`;
const HR_WORDS = `GRIEVANCE-${unique()}`;

let config: Config;
let ownerPool: Pool;
let appPool: Pool;
let app: FastifyInstance;
let store: LocalDiskStore;
let storeDir: string;

const aiSent: AiRequest[] = [];
const ai: AiClient = {
  available: true,
  providers: ["fake"],
  async complete(request) {
    aiSent.push(request);
    return { text: "A summary.", provider: "fake", model: "fake-1", inputTokens: 10, outputTokens: 5 };
  },
};

interface World extends Provisioned {
  slug: string;
  apiKey: string;
  helpHost: string;
  teamHost: string;
  /** Staff session cookies. */
  admin: string;
  support: string;
  it: string;
  hr: string;
  ids: { admin: string; support: string; it: string; hr: string };
}
let w: World;

type Method = "GET" | "POST" | "PATCH" | "DELETE";
/** A staff call. `desk` is the desk the person is working in; without it, the server picks their default. */
const staff = (method: Method, cookie: string, url: string, payload?: object, desk?: "customer" | "employee") =>
  app.inject({ method, url, headers: { cookie, ...(desk ? { "x-desk": desk } : {}) }, ...(payload ? { payload } : {}) });
const onEmployeeDesk = (method: Method, cookie: string, url: string, payload?: object) => staff(method, cookie, url, payload, "employee");
/** A call from the employee portal (or, with `host`, the customer help center). */
const portal = (method: Method, cookie: string | null, url: string, payload?: object, host = w.teamHost) =>
  app.inject({ method, url, headers: { host, ...(cookie ? { cookie } : {}) }, ...(payload ? { payload } : {}) });

async function staffCookie(slug: string, email: string): Promise<string> {
  const signIn = await app.inject({ method: "POST", url: "/v1/staff/sessions", payload: { workspace: slug, email, password: PASSWORD } });
  assert.equal(signIn.statusCode, 204, signIn.body);
  return `lxp_staff=${signIn.cookies.find((cookie) => cookie.name === "lxp_staff")!.value}`;
}

interface Overview {
  enabled: boolean;
  portal_url: string;
  services: { id: string; name: string; confidential: boolean; requires_approval: boolean; staff_ids: string[] }[];
  employees: { id: string; name: string; email: string; manager_id: string | null }[];
}
const overview = async (): Promise<Overview> => (await staff("GET", w.admin, "/v1/admin/employee-desk")).json();
const serviceCalled = async (name: string) => (await overview()).services.find((service) => service.name === name)!;

/** Adds an employee and signs them in to the employee portal the way they would: by a link in an email. */
async function employee(name: string, extra: object = {}) {
  const email = `${name.toLowerCase()}-${unique()}@staff.test`;
  const added = await staff("POST", w.admin, "/v1/admin/employees", { name, email, ...extra });
  assert.equal(added.statusCode, 201, added.body);
  const id: string = added.json().id;
  return { id, email, cookie: await employeeCookie(id) };
}

async function employeeCookie(employeeId: string, host = w.teamHost) {
  const contact = await ownerPool.query<{ contact_id: string }>("SELECT contact_id FROM employees WHERE id = $1", [employeeId]);
  const sent: OutboundEmail[] = [];
  await sendSignInLink(
    appPool,
    { send: async (message) => void sent.push(message) },
    { scheme: "http", baseDomain: config.portalBaseDomain, employeeBaseDomain: config.employeePortalBaseDomain },
    { workspaceId: w.workspaceId, contactId: contact.rows[0]!.contact_id, desk: "employee" },
  );
  const link = /(http\S+)/.exec(sent[0]!.text)![1]!;
  // The link opens the employee portal, not the customer help center.
  assert.equal(new URL(link).host, w.teamHost);
  const token = new URLSearchParams(new URL(link).hash.slice(1)).get("token")!;
  const signIn = await portal("POST", null, "/v1/portal/session", { login_token: token }, host);
  if (signIn.statusCode !== 204) return `refused:${signIn.statusCode}`;
  return `lxp_portal=${signIn.cookies.find((entry) => entry.name === "lxp_portal")!.value}`;
}

const inbox = async (cookie: string, desk?: "customer" | "employee") =>
  (await staff("GET", cookie, "/v1/agent/tickets", undefined, desk)).json().tickets as { id: string; reference: string }[];
const ticketIdOf = async (reference: string) =>
  (await ownerPool.query<{ id: string }>("SELECT id FROM tickets WHERE reference = $1", [reference])).rows[0]!.id;

before(async () => {
  config = {
    ...loadConfig(),
    rateLimits: { global: 100_000, signIn: 100_000, createTicket: 100_000, portalSignIn: 100_000, upload: 100_000, signup: 100_000, ai: 100_000 },
  };
  ownerPool = createPool(requireEnv("DATABASE_OWNER_URL"));
  appPool = createPool(requireEnv("DATABASE_APP_URL"));
  storeDir = await mkdtemp(join(tmpdir(), "logaxp-two-desks-"));
  store = new LocalDiskStore(storeDir);
  app = await buildApp(appPool, config, { ai, store });

  const suffix = randomBytes(4).toString("hex");
  const slug = `desks-${suffix}`;
  const apiKey = `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`;
  const emails = {
    admin: `admin-${suffix}@desks.test`,
    support: `support-${suffix}@desks.test`,
    it: `it-${suffix}@desks.test`,
    hr: `hr-${suffix}@desks.test`,
  };
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: "Two Desks",
    ticketPrefix: "TWD",
    staff: [
      { email: emails.admin, displayName: "Ada Admin", role: "admin", password: PASSWORD },
      { email: emails.support, displayName: "Sam Support", role: "agent", password: PASSWORD },
      { email: emails.it, displayName: "Ife IT", role: "agent", password: PASSWORD },
      { email: emails.hr, displayName: "Hauwa HR", role: "agent", password: PASSWORD },
    ],
    application: { name: "Bookings", slug: "bookings", contextFields: [{ key: "booking_ref", label: "Booking", valueType: "string" }] },
    sandboxApiKey: apiKey,
    secretsKey: requireEnv("SECRETS_KEY"),
  });
  w = {
    ...provisioned,
    slug,
    apiKey,
    helpHost: `${slug}.${config.portalBaseDomain}`,
    teamHost: `${slug}.${config.employeePortalBaseDomain}`,
    admin: await staffCookie(slug, emails.admin),
    support: await staffCookie(slug, emails.support),
    it: await staffCookie(slug, emails.it),
    hr: await staffCookie(slug, emails.hr),
    ids: {
      admin: provisioned.memberships[emails.admin]!,
      support: provisioned.memberships[emails.support]!,
      it: provisioned.memberships[emails.it]!,
      hr: provisioned.memberships[emails.hr]!,
    },
  };
});

after(async () => {
  await app.close();
  await appPool.end();
  await ownerPool.end();
  await rm(storeDir, { recursive: true, force: true });
});

describe("turning the employee desk on", () => {
  test("it does not exist until an administrator turns it on, and an agent cannot", async () => {
    assert.equal((await portal("GET", null, "/v1/portal/info")).statusCode, 404, "no employee portal yet");
    assert.equal((await onEmployeeDesk("GET", w.admin, "/v1/agent/tickets")).statusCode, 403, "nobody has the desk yet");
    assert.equal((await staff("POST", w.support, "/v1/admin/employee-desk/enable")).statusCode, 403);
    assert.equal((await staff("PATCH", w.admin, `/v1/admin/members/${w.ids.it}`, { desks: ["employee"] })).statusCode, 422, "no desk to give");

    assert.equal((await staff("POST", w.admin, "/v1/admin/employee-desk/enable")).statusCode, 204);
    assert.equal((await staff("POST", w.admin, "/v1/admin/employee-desk/enable")).statusCode, 204, "turning it on twice changes nothing");

    const info = await portal("GET", null, "/v1/portal/info");
    assert.equal(info.statusCode, 200);
    assert.equal(info.json().desk, "employee");
    assert.equal((await portal("GET", null, "/v1/portal/info", undefined, w.helpHost)).json().desk, "customer");

    const set = await overview();
    assert.equal(set.enabled, true);
    assert.equal(set.portal_url, `${config.portalScheme}://${w.teamHost}`);
    assert.equal(set.services.length, 3, "three services to start from");

    const me = (await staff("GET", w.admin, "/v1/staff/me")).json();
    assert.deepEqual([...me.desks].sort(), ["customer", "employee"], "the administrator who turned it on has both desks");
    assert.equal(me.desk, "customer");
    assert.equal((await onEmployeeDesk("GET", w.admin, "/v1/staff/me")).json().desk, "employee");
    assert.deepEqual((await staff("GET", w.support, "/v1/staff/me")).json().desks, ["customer"], "nobody else got it");
  });

  test("desk access is given per person, and services name their own staff", async () => {
    assert.equal((await staff("PATCH", w.admin, `/v1/admin/members/${w.ids.it}`, { desks: [] })).statusCode, 400);
    for (const id of [w.ids.it, w.ids.hr]) {
      assert.equal((await staff("PATCH", w.admin, `/v1/admin/members/${id}`, { desks: ["employee"] })).statusCode, 204);
    }
    assert.equal((await staff("GET", w.it, "/v1/staff/me")).json().desk, "employee", "someone with one desk works there");
    assert.equal((await staff("GET", w.it, "/v1/agent/tickets", undefined, "customer")).statusCode, 403, "and not in the other");

    const laptop = await serviceCalled("New laptop or equipment");
    const broken = await serviceCalled("Something is not working");
    const hr = await serviceCalled("Speak to HR in confidence");
    // Sam is not on the employee desk, so naming them on a service does nothing.
    assert.equal((await staff("PATCH", w.admin, `/v1/admin/services/${laptop.id}`, { staff_ids: [w.ids.it, w.ids.support] })).statusCode, 204);
    assert.deepEqual((await serviceCalled("New laptop or equipment")).staff_ids, [w.ids.it]);
    assert.equal((await staff("PATCH", w.admin, `/v1/admin/services/${broken.id}`, { staff_ids: [w.ids.it] })).statusCode, 204);
    assert.equal((await staff("PATCH", w.admin, `/v1/admin/services/${hr.id}`, { staff_ids: [w.ids.hr] })).statusCode, 204);

    // A confidential case cannot also be sent to a manager to decide.
    const both = await staff("PATCH", w.admin, `/v1/admin/services/${hr.id}`, { requires_approval: true });
    assert.equal(both.statusCode, 422);
    assert.equal(both.json().error.code, "confidential_approval");
    assert.equal((await serviceCalled("Speak to HR in confidence")).requires_approval, false, "and nothing was changed");

    assert.equal((await staff("POST", w.support, "/v1/admin/services", { name: "Mine" })).statusCode, 403);
    assert.equal((await staff("POST", w.admin, "/v1/admin/services", { name: "New laptop or equipment" })).statusCode, 409);
  });
});

describe("the release gate", () => {
  let bookingTicket: string;
  let laptopReference: string;
  let laptopTicket: string;
  let laptopFile: string;
  let hrReference: string;
  let hrTicket: string;
  let manager: Awaited<ReturnType<typeof employee>>;
  let tunde: Awaited<ReturnType<typeof employee>>;
  let colleague: Awaited<ReturnType<typeof employee>>;

  test("1. a customer's booking issue is resolved with verified context", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/v1/tickets",
      headers: { authorization: `Bearer ${w.apiKey}`, "idempotency-key": unique() },
      payload: {
        customer: { external_user_id: `user-${unique()}`, email: `amara-${unique()}@example.com`, name: "Amara Obi" },
        subject: "Charged twice for my booking",
        body: "I was charged twice.",
        context: { booking_ref: "BK-20417" },
      },
    });
    assert.equal(created.statusCode, 201, created.body);
    bookingTicket = created.json().id;

    assert.ok((await inbox(w.support)).some((ticket) => ticket.id === bookingTicket));
    const detail = (await staff("GET", w.support, `/v1/agent/tickets/${bookingTicket}`)).json();
    assert.match(JSON.stringify(detail), /BK-20417/, "the agent sees the verified booking");
    assert.equal(detail.employee, null, "a customer's request has no employee part");

    assert.equal((await staff("POST", w.support, `/v1/agent/tickets/${bookingTicket}/messages`, { body: "Refunded the second charge.", visibility: "public" })).statusCode, 201);
    assert.equal((await staff("POST", w.support, `/v1/agent/tickets/${bookingTicket}/resolve`, { resolution_reason: "Refunded" })).statusCode, 204);

    // The employee desk's staff do not see customers' requests either.
    assert.ok(!(await inbox(w.it)).some((ticket) => ticket.id === bookingTicket));
    assert.equal((await staff("GET", w.it, `/v1/agent/tickets/${bookingTicket}`)).statusCode, 404);
  });

  test("2. an employee asks for a laptop, their manager approves, IT records delivery", async () => {
    manager = await employee("Bola", { department: "Operations" });
    tunde = await employee("Tunde", { department: "Operations", manager_id: manager.id });
    colleague = await employee("Chidi", { department: "Finance" });

    const catalog = (await portal("GET", tunde.cookie, "/v1/portal/services")).json().services as { id: string; name: string; fields: { key: string }[] }[];
    assert.equal(catalog.length, 3);
    assert.ok(!JSON.stringify(catalog).includes(w.ids.it), "the catalog does not say who handles what");
    const laptop = catalog.find((service) => service.name === "New laptop or equipment")!;

    // A screenshot of the quote goes with it.
    const uploaded = await app.inject({
      method: "POST",
      url: "/v1/portal/attachments?filename=quote.png",
      headers: { host: w.teamHost, cookie: tunde.cookie, "content-type": "application/octet-stream" },
      payload: PNG,
    });
    assert.equal(uploaded.statusCode, 201, uploaded.body);
    laptopFile = uploaded.json().id;
    await scanAttachment(appPool, store, standInScanner, { workspaceId: w.workspaceId, attachmentId: laptopFile });

    // The form is the service's own: a missing answer is refused, and a free-form request is not offered.
    const missing = await portal("POST", tunde.cookie, "/v1/portal/service-requests", { service_id: laptop.id, values: { what: LAPTOP_WORDS } });
    assert.equal(missing.statusCode, 422);
    assert.equal(missing.json().error.code, "answer_required");
    assert.equal((await portal("POST", tunde.cookie, "/v1/portal/requests", { subject: "Laptop", body: "Please." })).statusCode, 422);

    const asked = await portal("POST", tunde.cookie, "/v1/portal/service-requests", {
      service_id: laptop.id,
      values: { what: LAPTOP_WORDS, why: "My current one will not start.", needed_by: "2026-12-10" },
      attachment_ids: [laptopFile],
    });
    assert.equal(asked.statusCode, 201, asked.body);
    assert.equal(asked.json().needs_approval, true);
    laptopReference = asked.json().reference;
    laptopTicket = await ticketIdOf(laptopReference);

    // IT sees it waiting; no work has been set out yet.
    assert.ok((await inbox(w.it)).some((ticket) => ticket.id === laptopTicket));
    const waiting = (await staff("GET", w.it, `/v1/agent/tickets/${laptopTicket}`)).json();
    assert.equal(waiting.employee.service.name, "New laptop or equipment");
    assert.equal(waiting.employee.approval.status, "pending");
    assert.equal(waiting.employee.approval.approver, "Bola");
    assert.equal(waiting.employee.requester.department, "Operations");
    assert.deepEqual(waiting.employee.tasks, []);
    assert.equal((await portal("GET", tunde.cookie, `/v1/portal/requests/${laptopReference}/progress`)).json().approval.status, "pending");

    // The manager is told by email: who and which service, not what was written.
    const queued = await ownerPool.query<{ payload: { workspaceId: string; approvalId: string } }>(
      `SELECT j.payload FROM graphile_worker._private_jobs j JOIN graphile_worker._private_tasks t ON t.id = j.task_id
        WHERE t.identifier = 'notify_approver' AND j.payload->>'workspaceId' = $1`,
      [w.workspaceId],
    );
    assert.equal(queued.rows.length, 1);
    const emails: OutboundEmail[] = [];
    await notifyApprover(
      appPool,
      { send: async (message) => void emails.push(message) },
      { scheme: "http", baseDomain: config.portalBaseDomain, employeeBaseDomain: config.employeePortalBaseDomain },
      queued.rows[0]!.payload,
    );
    assert.equal(emails[0]!.to, manager.email);
    assert.match(emails[0]!.text, /Tunde/);
    assert.ok(!emails[0]!.text.includes(LAPTOP_WORDS));
    assert.ok(emails[0]!.text.includes(`http://${w.teamHost}/sign-in#`));

    // Only the manager can decide, and only once.
    const waitingOnBola = (await portal("GET", manager.cookie, "/v1/portal/approvals")).json().approvals;
    assert.equal(waitingOnBola.length, 1);
    const approvalId: string = waitingOnBola[0].id;
    assert.equal((await portal("GET", tunde.cookie, "/v1/portal/approvals")).json().approvals.length, 0);
    assert.equal((await portal("GET", manager.cookie, "/v1/portal/me")).json().approvals_waiting, 1);
    assert.equal((await portal("POST", tunde.cookie, `/v1/portal/approvals/${approvalId}/decision`, { decision: "approved" })).statusCode, 404, "not by the requester");
    assert.equal((await portal("POST", colleague.cookie, `/v1/portal/approvals/${approvalId}/decision`, { decision: "approved" })).statusCode, 404, "not by a colleague");
    assert.equal((await portal("POST", manager.cookie, `/v1/portal/approvals/${approvalId}/decision`, { decision: "approved", note: "Go ahead." })).statusCode, 204);
    assert.equal((await portal("POST", manager.cookie, `/v1/portal/approvals/${approvalId}/decision`, { decision: "declined" })).statusCode, 404, "decided once");
    assert.equal((await portal("GET", manager.cookie, "/v1/portal/approvals")).json().approvals.length, 0);

    // Approval sets out the work. IT does it, tells the employee and closes the request.
    const approved = (await staff("GET", w.it, `/v1/agent/tickets/${laptopTicket}`)).json();
    assert.equal(approved.employee.approval.status, "approved");
    assert.deepEqual(approved.employee.tasks.map((task: { title: string }) => task.title), ["Order it", "Set it up", "Hand it over"]);
    for (const task of approved.employee.tasks as { id: string }[]) {
      assert.equal((await staff("PATCH", w.it, `/v1/agent/tasks/${task.id}`, { done: true, assignee_id: w.ids.it })).statusCode, 204);
    }
    const extra = await staff("POST", w.it, `/v1/agent/tickets/${laptopTicket}/tasks`, { title: "Record the serial number", due_on: "2026-12-12" });
    assert.equal(extra.statusCode, 201, extra.body);
    assert.equal((await staff("DELETE", w.it, `/v1/agent/tasks/${extra.json().id}`)).statusCode, 204);

    assert.equal((await staff("POST", w.it, `/v1/agent/tickets/${laptopTicket}/messages`, { body: "Your laptop is on your desk.", visibility: "public" })).statusCode, 201);
    assert.equal((await staff("POST", w.it, `/v1/agent/tickets/${laptopTicket}/resolve`, { resolution_reason: "Delivered" })).statusCode, 204);

    const progress = (await portal("GET", tunde.cookie, `/v1/portal/requests/${laptopReference}/progress`)).json();
    assert.equal(progress.approval.status, "approved");
    assert.deepEqual(progress.tasks, { total: 3, done: 3 });
    const mine = (await portal("GET", tunde.cookie, `/v1/portal/requests/${laptopReference}`)).json();
    assert.match(JSON.stringify(mine), /Approved by Bola/);
    assert.match(JSON.stringify(mine), /on your desk/);
  });

  test("3. the customer-support agent cannot find the laptop request by inbox, search, notification, attachment link or AI", async () => {
    // Inbox: not in theirs, and the other desk is closed to them.
    assert.ok(!(await inbox(w.support)).some((ticket) => ticket.id === laptopTicket));
    for (const view of ["mine", "unassigned", "waiting_on_customer"]) {
      const listed = (await staff("GET", w.support, `/v1/agent/tickets?view=${view}`)).json().tickets as { id: string }[];
      assert.ok(!listed.some((ticket) => ticket.id === laptopTicket), view);
    }
    assert.equal((await onEmployeeDesk("GET", w.support, "/v1/agent/tickets")).statusCode, 403);
    assert.equal((await staff("GET", w.support, "/v1/agent/tickets?desk=employee")).statusCode, 403);

    // Search: by its reference and by its words.
    assert.deepEqual((await staff("GET", w.support, `/v1/agent/search?q=${laptopReference}`)).json().tickets, []);
    assert.deepEqual((await staff("GET", w.support, `/v1/agent/search?q=${LAPTOP_WORDS}`)).json().tickets, []);
    assert.equal((await staff("GET", w.it, `/v1/agent/search?q=${LAPTOP_WORDS}`)).json().tickets.length, 1, "IT finds it");

    // By its address, for someone who somehow has the ID.
    assert.equal((await staff("GET", w.support, `/v1/agent/tickets/${laptopTicket}`)).statusCode, 404);
    assert.equal((await staff("POST", w.support, `/v1/agent/tickets/${laptopTicket}/messages`, { body: "Hello?", visibility: "internal" })).statusCode, 404);
    assert.equal((await staff("POST", w.support, `/v1/agent/tickets/${laptopTicket}/claim`)).statusCode, 404);
    assert.equal((await staff("POST", w.support, `/v1/agent/tickets/${laptopTicket}/presence`, { state: "viewing" })).statusCode, 404);
    assert.equal((await staff("POST", w.support, `/v1/agent/tickets/${laptopTicket}/tasks`, { title: "Peek" })).statusCode, 404);
    const events = (await staff("GET", w.support, "/v1/agent/events")).json().events as { ticket_id: string }[];
    assert.ok(!events.some((event) => event.ticket_id === laptopTicket), "nor in the stream of what changed");
    assert.ok(events.some((event) => event.ticket_id === bookingTicket));

    // Attachment link.
    assert.equal((await staff("GET", w.support, `/v1/agent/attachments/${laptopFile}/link`)).statusCode, 404);
    assert.equal((await staff("GET", w.it, `/v1/agent/attachments/${laptopFile}/link`)).statusCode, 200, "IT can open the file");

    // AI: refused before anything is sent to a model.
    const before = aiSent.length;
    assert.equal((await staff("POST", w.support, `/v1/agent/tickets/${laptopTicket}/ai/summary`)).statusCode, 404);
    assert.equal((await staff("POST", w.support, `/v1/agent/tickets/${laptopTicket}/ai/draft`)).statusCode, 404);
    assert.equal(aiSent.length, before);

    // Notification: it cannot be given to them, and a forged job would send nothing.
    const give = await staff("POST", w.it, `/v1/agent/tickets/${laptopTicket}/assign`, { assignee_id: w.ids.support });
    assert.equal(give.statusCode, 422);
    assert.ok(!(await staff("GET", w.it, "/v1/agent/members")).json().members.some((member: { id: string }) => member.id === w.ids.support));
    const emails: OutboundEmail[] = [];
    await ownerPool.query("UPDATE tickets SET assignee_id = $2 WHERE id = $1", [laptopTicket, w.ids.support]);
    await notifyStaff(appPool, { send: async (message) => void emails.push(message) }, config.webOrigin, {
      workspaceId: w.workspaceId,
      membershipId: w.ids.support,
      ticketId: laptopTicket,
      kind: "assigned",
    });
    await ownerPool.query("UPDATE tickets SET assignee_id = NULL WHERE id = $1", [laptopTicket]);
    assert.deepEqual(emails, []);
  });

  test("4. the laptop request is visible only to its requester, its approver (summary only) and the IT staff for that service", async () => {
    // Another employee-desk agent who is not on the service: Hauwa handles HR, not equipment.
    assert.ok(!(await inbox(w.hr)).some((ticket) => ticket.id === laptopTicket));
    assert.equal((await staff("GET", w.hr, `/v1/agent/tickets/${laptopTicket}`)).statusCode, 404);
    assert.deepEqual((await staff("GET", w.hr, `/v1/agent/search?q=${LAPTOP_WORDS}`)).json().tickets, []);
    assert.equal((await staff("GET", w.hr, `/v1/agent/attachments/${laptopFile}/link`)).statusCode, 404);

    // Another employee.
    assert.equal((await portal("GET", colleague.cookie, `/v1/portal/requests/${laptopReference}`)).statusCode, 404);
    assert.equal((await portal("GET", colleague.cookie, `/v1/portal/requests/${laptopReference}/progress`)).statusCode, 404);
    assert.equal((await portal("GET", colleague.cookie, `/v1/portal/attachments/${laptopFile}/link`)).statusCode, 404);
    assert.deepEqual((await portal("GET", colleague.cookie, "/v1/portal/requests")).json().requests, []);

    // The approver had the summary and nothing more: not the conversation, not the file, not even its reference.
    const next = await portal("POST", tunde.cookie, "/v1/portal/service-requests", {
      service_id: (await serviceCalled("New laptop or equipment")).id,
      values: { what: "A second monitor", why: "For the reports." },
    });
    assert.equal(next.statusCode, 201, next.body);
    const summary = (await portal("GET", manager.cookie, "/v1/portal/approvals")).json().approvals[0];
    assert.deepEqual(Object.keys(summary).sort(), ["answers", "created_at", "department", "id", "on_behalf_of", "requester", "service"]);
    assert.equal(summary.requester, "Tunde");
    assert.ok(!JSON.stringify(summary).includes(next.json().reference));
    assert.equal((await portal("GET", manager.cookie, `/v1/portal/requests/${laptopReference}`)).statusCode, 404);
    assert.equal((await portal("GET", manager.cookie, `/v1/portal/attachments/${laptopFile}/link`)).statusCode, 404);
    assert.deepEqual((await portal("GET", manager.cookie, "/v1/portal/requests")).json().requests, []);
    // Declining closes the request and tells the requester why.
    assert.equal((await portal("POST", manager.cookie, `/v1/portal/approvals/${summary.id}/decision`, { decision: "declined", note: "Not this quarter." })).statusCode, 204);
    const declined = (await portal("GET", tunde.cookie, `/v1/portal/requests/${next.json().reference}`)).json();
    assert.match(JSON.stringify(declined), /Declined by Bola/);
    assert.match(JSON.stringify(declined), /Not this quarter/);

    // The requester sees their own; IT sees it; an administrator on the employee desk sees it, and on the customer desk does not.
    assert.equal((await portal("GET", tunde.cookie, `/v1/portal/requests/${laptopReference}`)).statusCode, 200);
    assert.equal((await staff("GET", w.it, `/v1/agent/tickets/${laptopTicket}`)).statusCode, 200);
    assert.equal((await onEmployeeDesk("GET", w.admin, `/v1/agent/tickets/${laptopTicket}`)).statusCode, 200);
    assert.equal((await staff("GET", w.admin, `/v1/agent/tickets/${laptopTicket}`)).statusCode, 404);
    assert.ok(!(await inbox(w.admin)).some((ticket) => ticket.id === laptopTicket));
  });

  test("a confidential case is for the staff named on its service, and nobody else", async () => {
    const hr = await serviceCalled("Speak to HR in confidence");
    const asked = await portal("POST", tunde.cookie, "/v1/portal/service-requests", { service_id: hr.id, values: { about: HR_WORDS } });
    assert.equal(asked.statusCode, 201, asked.body);
    assert.equal(asked.json().needs_approval, false);
    hrReference = asked.json().reference;
    hrTicket = await ticketIdOf(hrReference);

    assert.equal((await staff("GET", w.hr, `/v1/agent/tickets/${hrTicket}`)).statusCode, 200);
    assert.equal((await staff("GET", w.hr, `/v1/agent/tickets/${hrTicket}`)).json().employee.service.confidential, true);
    // Not IT, not the customer desk, and not an administrator: being in charge of the workspace does not open it.
    for (const cookie of [w.it, w.support]) {
      assert.equal((await staff("GET", cookie, `/v1/agent/tickets/${hrTicket}`)).statusCode, 404);
    }
    assert.equal((await onEmployeeDesk("GET", w.admin, `/v1/agent/tickets/${hrTicket}`)).statusCode, 404);
    assert.ok(!(await inbox(w.admin, "employee")).some((ticket) => ticket.id === hrTicket));
    assert.deepEqual((await onEmployeeDesk("GET", w.admin, `/v1/agent/search?q=${HR_WORDS}`)).json().tickets, []);
    // Nor can it be handed to someone who is not on the service.
    assert.equal((await staff("POST", w.hr, `/v1/agent/tickets/${hrTicket}/assign`, { assignee_id: w.ids.it })).statusCode, 422);
    assert.equal((await staff("POST", w.hr, `/v1/agent/tickets/${hrTicket}/assign`, { assignee_id: w.ids.admin })).statusCode, 422);

    // The manager is not told and has nothing to decide.
    assert.equal((await portal("GET", manager.cookie, "/v1/portal/approvals")).json().approvals.length, 0);
  });

  test("a workspace export holds the laptop request and leaves the confidential case out", async () => {
    const started = await staff("POST", w.admin, "/v1/admin/exports");
    assert.equal(started.statusCode, 202, started.body);
    const exportId: string = started.json().id;
    assert.equal(await buildWorkspaceExport(appPool, store, { workspaceId: w.workspaceId, exportId }), "ready");
    const download = await staff("GET", w.admin, `/v1/admin/exports/${exportId}/download`);
    assert.equal(download.statusCode, 200);
    const everything = Object.values(readExportArchive(download.rawPayload)).join("\n");
    assert.ok(everything.includes(laptopReference) && everything.includes(LAPTOP_WORDS));
    assert.ok(!everything.includes(hrReference), "not its reference");
    assert.ok(!everything.includes(HR_WORDS), "not a word of it");
    assert.ok(!everything.includes(hrTicket), "not even a trace in the events");
  });

  test("the two front doors do not open onto each other", async () => {
    // A customer, signed in through the company's own application.
    const sub = `user-${unique()}`;
    const token = await new SignJWT({ email: `${sub}@example.com`, name: "Amara Obi" })
      .setProtectedHeader({ alg: "HS256", kid: w.sandboxSigning.keyId })
      .setSubject(sub)
      .setJti(unique() + unique())
      .setExpirationTime("5m")
      .sign(new TextEncoder().encode(w.sandboxSigning.secret));
    // The employee portal does not take a customer application's word for who someone is.
    assert.equal((await portal("POST", null, "/v1/portal/session", { identity_token: token })).statusCode, 401);
    const signIn = await portal("POST", null, "/v1/portal/session", { identity_token: token }, w.helpHost);
    assert.equal(signIn.statusCode, 204, signIn.body);
    const customer = `lxp_portal=${signIn.cookies.find((entry) => entry.name === "lxp_portal")!.value}`;

    // Their help-center session is nothing on the employee portal, and the employee routes are not on the help center.
    assert.equal((await portal("GET", customer, "/v1/portal/me")).statusCode, 401);
    assert.equal((await portal("GET", customer, "/v1/portal/services")).statusCode, 401);
    assert.equal((await portal("GET", customer, "/v1/portal/services", undefined, w.helpHost)).statusCode, 404);
    assert.equal((await portal("GET", customer, `/v1/portal/requests/${laptopReference}`, undefined, w.helpHost)).statusCode, 404);
    assert.equal((await portal("GET", customer, "/v1/portal/approvals", undefined, w.helpHost)).statusCode, 404);

    // An employee's session is nothing on the help center, and their link does not open it.
    assert.equal((await portal("GET", tunde.cookie, "/v1/portal/me", undefined, w.helpHost)).statusCode, 401);
    assert.equal(await employeeCookie(tunde.id, w.helpHost), "refused:401");

    // Someone who has left is signed out at once and cannot get back in.
    assert.equal((await staff("PATCH", w.admin, `/v1/admin/employees/${colleague.id}`, { active: false })).statusCode, 204);
    assert.equal((await portal("GET", colleague.cookie, "/v1/portal/me")).statusCode, 401);
    assert.equal(await employeeCookie(colleague.id), "refused:401");
  });

  test("taking the desk away from someone closes it to them", async () => {
    assert.equal((await staff("PATCH", w.admin, `/v1/admin/members/${w.ids.it}`, { desks: ["customer"] })).statusCode, 204);
    assert.equal((await staff("GET", w.it, `/v1/agent/tickets/${laptopTicket}`)).statusCode, 404);
    assert.equal((await onEmployeeDesk("GET", w.it, "/v1/agent/tickets")).statusCode, 403);
    assert.ok(!(await serviceCalled("New laptop or equipment")).staff_ids.includes(w.ids.it), "and takes them off its services");
    assert.equal((await staff("GET", w.it, `/v1/agent/tickets/${bookingTicket}`)).statusCode, 200, "they now work the customer desk");
  });
});
