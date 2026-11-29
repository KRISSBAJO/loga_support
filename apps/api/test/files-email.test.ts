import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { SignJWT } from "jose";
import {
  attachmentStorageKey,
  createPool,
  EMAIL_REPLY_MARKER,
  loadRootEnv,
  LocalDiskStore,
  notificationMessageId,
  replyAddress,
  requireEnv,
  withWorkspace,
  type Pool,
} from "@logaxp/db";
import { deliverNotification } from "../../worker/src/deliverNotification.ts";
import type { OutboundEmail } from "../../worker/src/email.ts";
import { QUARANTINE_TEST_MARKER, scanAttachment, standInScanner } from "../../worker/src/scanAttachment.ts";
import { loadConfig, type Config } from "../src/config.ts";
import { signedDownloadUrl } from "../src/lib/attachmentLinks.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";
import { parseReplyAddress, stripQuotedReply } from "../src/services/inboundEmail.ts";

// Attachments and reply by email.
// Needs a migrated database: pnpm db:up && pnpm db:migrate.

loadRootEnv();

interface Fixture extends Provisioned {
  slug: string;
  host: string;
  apiKey: string;
  admin: string;
  agent: string;
}

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(6).toString("hex");
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(64)]);
const FLAGGED = Buffer.from(`report\n${QUARANTINE_TEST_MARKER}\n`);

let config: Config;
let ownerPool: Pool;
let appPool: Pool;
let app: FastifyInstance;
let store: LocalDiskStore;
let storeDir: string;
let filesHost: string;
let a: Fixture;
let b: Fixture;

async function staffCookie(slug: string, email: string): Promise<string> {
  const signIn = await app.inject({ method: "POST", url: "/v1/staff/sessions", payload: { workspace: slug, email, password: PASSWORD } });
  assert.equal(signIn.statusCode, 204, signIn.body);
  return `lxp_staff=${signIn.cookies.find((cookie) => cookie.name === "lxp_staff")!.value}`;
}

async function provision(label: string): Promise<Fixture> {
  const suffix = randomBytes(4).toString("hex");
  const slug = `files-${label}-${suffix}`;
  const apiKey = `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`;
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Files ${label.toUpperCase()}`,
    ticketPrefix: label === "a" ? "FLA" : "FLB",
    staff: [
      { email: `admin-${suffix}@${label}.test`, displayName: "Admin", role: "admin", password: PASSWORD },
      { email: `agent-${suffix}@${label}.test`, displayName: "Agent", role: "agent", password: PASSWORD },
    ],
    application: { name: `App ${label}`, slug: `app-${label}`, contextFields: [] },
    sandboxApiKey: apiKey,
    secretsKey: requireEnv("SECRETS_KEY"),
  });
  return {
    ...provisioned,
    slug,
    host: `${slug}.${config.portalBaseDomain}`,
    apiKey,
    admin: await staffCookie(slug, `admin-${suffix}@${label}.test`),
    agent: await staffCookie(slug, `agent-${suffix}@${label}.test`),
  };
}

const get = (cookie: string, url: string) => app.inject({ url, headers: { cookie } });
const post = (cookie: string, url: string, payload: object = {}) => app.inject({ method: "POST", url, headers: { cookie }, payload });
const portalGet = (fixture: Fixture, cookie: string, url: string) => app.inject({ url, headers: { host: fixture.host, cookie } });
const portalPost = (fixture: Fixture, cookie: string, url: string, payload: object) =>
  app.inject({ method: "POST", url, headers: { host: fixture.host, cookie }, payload });

function upload(url: string, headers: Record<string, string>, data: Buffer, filename = "screenshot.png") {
  return app.inject({
    method: "POST",
    url: `${url}?filename=${encodeURIComponent(filename)}`,
    headers: { ...headers, "content-type": "application/octet-stream" },
    payload: data,
  });
}
const agentUpload = (cookie: string, data: Buffer, filename?: string) => upload("/v1/agent/attachments", { cookie }, data, filename);
const customerUpload = (fixture: Fixture, cookie: string, data: Buffer, filename?: string) =>
  upload("/v1/portal/attachments", { host: fixture.host, cookie }, data, filename);

const scan = (fixture: Fixture, attachmentId: string) =>
  scanAttachment(appPool, store, standInScanner, { workspaceId: fixture.workspaceId, attachmentId });

/** Follows a signed link the way a browser would: to the attachment host, with no cookies. */
function download(url: string, host = filesHost) {
  const parsed = new URL(url);
  return app.inject({ url: parsed.pathname + parsed.search, headers: { host } });
}

interface Customer {
  cookie: string;
  email: string;
  sub: string;
}

async function customer(fixture: Fixture): Promise<Customer> {
  const sub = `user-${unique()}`;
  const email = `${sub}@example.com`;
  const token = await new SignJWT({ email, name: "Ada Obi" })
    .setProtectedHeader({ alg: "HS256", kid: fixture.sandboxSigning.keyId })
    .setSubject(sub)
    .setJti(unique() + unique())
    .setExpirationTime("5m")
    .sign(new TextEncoder().encode(fixture.sandboxSigning.secret));
  const signIn = await app.inject({ method: "POST", url: "/v1/portal/session", headers: { host: fixture.host }, payload: { identity_token: token } });
  assert.equal(signIn.statusCode, 204, signIn.body);
  return { cookie: `lxp_portal=${signIn.cookies.find((entry) => entry.name === "lxp_portal")!.value}`, email, sub };
}

/** A request filed by a customer, with the agent-side ticket ID. */
async function request(fixture: Fixture, who: Customer, extra: object = {}) {
  const created = await portalPost(fixture, who.cookie, "/v1/portal/requests", { subject: "Help please", body: "It broke.", ...extra });
  assert.equal(created.statusCode, 201, created.body);
  const reference: string = created.json().reference;
  const ticketId: string = (await get(fixture.agent, `/v1/agent/search?q=${reference}`)).json().tickets[0].id;
  return { reference, ticketId };
}

before(async () => {
  config = {
    ...loadConfig(),
    rateLimits: { global: 100_000, signIn: 100_000, createTicket: 100_000, portalSignIn: 100_000, upload: 100_000, signup: 100_000, ai: 100_000 },
  };
  filesHost = new URL(config.attachmentsBaseUrl).host;
  storeDir = await mkdtemp(join(tmpdir(), "logaxp-attachments-"));
  store = new LocalDiskStore(storeDir);
  ownerPool = createPool(requireEnv("DATABASE_OWNER_URL"));
  appPool = createPool(requireEnv("DATABASE_APP_URL"));
  app = await buildApp(appPool, config, { store });
  a = await provision("a");
  b = await provision("b");
});

after(async () => {
  await app.close();
  await appPool.end();
  await ownerPool.end();
  await rm(storeDir, { recursive: true, force: true });
});

describe("uploading", () => {
  test("the type comes from the file's bytes and the name is made safe", async () => {
    const plain = await agentUpload(a.agent, PNG, "../../etc/shot.png");
    assert.equal(plain.statusCode, 201, plain.body);
    assert.deepEqual(
      { ...plain.json<Record<string, unknown>>(), id: undefined },
      { id: undefined, filename: "shot.png", content_type: "image/png", size_bytes: PNG.length, scan_status: "pending" },
    );

    // A PNG called .exe is a PNG; a web page is stored as plain text and can never run.
    assert.equal((await agentUpload(a.agent, PNG, "invoice.exe")).json().filename, "invoice.exe.png");
    const page = await agentUpload(a.agent, Buffer.from("<html><script>alert(1)</script></html>"), "page.html");
    assert.equal(page.json().content_type, "text/plain; charset=utf-8");
    assert.equal(page.json().filename, "page.html.txt");
  });

  test("unknown binary types, empty files and oversized files are refused", async () => {
    const zip = await agentUpload(a.agent, Buffer.concat([Buffer.from("PK\u0003\u0004"), randomBytes(40)]), "archive.zip");
    assert.equal(zip.statusCode, 422);
    assert.equal(zip.json().error.code, "unsupported_file_type");
    assert.equal((await agentUpload(a.agent, Buffer.alloc(0))).statusCode, 422);
    assert.equal((await agentUpload(a.agent, Buffer.alloc(10 * 1024 * 1024 + 1, 0x41))).statusCode, 413);
    assert.equal((await upload("/v1/agent/attachments", {}, PNG)).statusCode, 401);
  });
});

describe("downloading", () => {
  test("nothing downloads before it is scanned; a clean file downloads from the attachment host only", async () => {
    const id: string = (await agentUpload(a.agent, PNG)).json().id;
    const early = await get(a.agent, `/v1/agent/attachments/${id}/link`);
    assert.equal(early.statusCode, 409);
    assert.equal(early.json().error.code, "attachment_not_ready");

    assert.equal(await scan(a, id), "clean");
    const link = await get(a.agent, `/v1/agent/attachments/${id}/link`);
    assert.equal(link.statusCode, 200, link.body);
    const { url } = link.json();
    assert.ok(url.startsWith(`${config.attachmentsBaseUrl}/a/${id}?`));

    const file = await download(url);
    assert.equal(file.statusCode, 200);
    assert.ok(file.rawPayload.equals(PNG));
    assert.equal(file.headers["content-type"], "image/png");
    assert.equal(file.headers["content-disposition"], 'attachment; filename="screenshot.png"');
    assert.equal(file.headers["x-content-type-options"], "nosniff");
    assert.match(String(file.headers["content-security-policy"]), /sandbox/);

    // The same link on the app's own host, where sessions live, does nothing.
    assert.equal((await download(url, "localhost:4300")).statusCode, 404);
    // And the attachment host serves nothing but downloads.
    assert.equal((await app.inject({ url: "/v1/agent/tickets", headers: { host: filesHost, cookie: a.agent } })).statusCode, 404);
  });

  test("a link that is altered, expired or signed for another workspace is refused", async () => {
    const id: string = (await agentUpload(a.agent, PNG)).json().id;
    await scan(a, id);
    const { url } = (await get(a.agent, `/v1/agent/attachments/${id}/link`)).json();

    const tampered = new URL(url);
    tampered.searchParams.set("exp", String(Number(tampered.searchParams.get("exp")) + 3600));
    assert.equal((await download(tampered.toString())).statusCode, 403);

    const options = { baseUrl: config.attachmentsBaseUrl, secretsKey: config.secretsKey };
    const expired = signedDownloadUrl(options, a.workspaceId, id, Date.now() - 10 * 60 * 1000);
    assert.equal((await download(expired.url)).statusCode, 403);

    // Correctly signed, but for workspace B: A's file is not visible there.
    const wrongWorkspace = signedDownloadUrl(options, b.workspaceId, id);
    assert.equal((await download(wrongWorkspace.url)).statusCode, 404);
  });

  test("a file the scanner blocks is quarantined and its bytes are destroyed", async () => {
    const id: string = (await agentUpload(a.agent, FLAGGED, "test.txt")).json().id;
    assert.equal(await scan(a, id), "quarantined");
    const link = await get(a.agent, `/v1/agent/attachments/${id}/link`);
    assert.equal(link.statusCode, 403);
    assert.equal(link.json().error.code, "attachment_quarantined");
    await assert.rejects(store.get(attachmentStorageKey(a.workspaceId, id)));
    // A link made before the verdict stops working too.
    const stale = signedDownloadUrl({ baseUrl: config.attachmentsBaseUrl, secretsKey: config.secretsKey }, a.workspaceId, id);
    assert.equal((await download(stale.url)).statusCode, 403);
  });
});

describe("who can reach a file", () => {
  test("a file takes its message's audience: a team-only note's file never reaches the customer", async () => {
    const ada = await customer(a);
    const { reference, ticketId } = await request(a, ada);
    const noteFile: string = (await agentUpload(a.agent, PNG, "internal.png")).json().id;
    const replyFile: string = (await agentUpload(a.agent, PNG, "for-customer.png")).json().id;
    await Promise.all([scan(a, noteFile), scan(a, replyFile)]);

    const note = await post(a.agent, `/v1/agent/tickets/${ticketId}/messages`, { body: "See file", visibility: "internal", attachment_ids: [noteFile] });
    const reply = await post(a.agent, `/v1/agent/tickets/${ticketId}/messages`, { body: "Here you go", visibility: "public", attachment_ids: [replyFile] });
    assert.deepEqual([note.statusCode, reply.statusCode], [201, 201]);

    const desk = (await get(a.agent, `/v1/agent/tickets/${ticketId}`)).json();
    assert.equal(desk.messages[1].attachments[0].filename, "internal.png");
    assert.equal(desk.messages[2].attachments[0].filename, "for-customer.png");

    const seen = await portalGet(a, ada.cookie, `/v1/portal/requests/${reference}`);
    assert.ok(!seen.body.includes(noteFile) && !seen.body.includes("internal.png"));
    assert.equal(seen.json().messages[1].attachments[0].id, replyFile);

    assert.equal((await portalGet(a, ada.cookie, `/v1/portal/attachments/${replyFile}/link`)).statusCode, 200);
    assert.equal((await portalGet(a, ada.cookie, `/v1/portal/attachments/${noteFile}/link`)).statusCode, 404);
  });

  test("another customer, another workspace and another uploader get nothing", async () => {
    const ada = await customer(a);
    const ben = await customer(a);
    const fileId: string = (await customerUpload(a, ada.cookie, PNG, "receipt.png")).json().id;
    await scan(a, fileId);

    // Only the uploader can attach an upload that has not been sent yet.
    const { reference: bensRequest } = await request(a, ben);
    const stolen = await portalPost(a, ben.cookie, `/v1/portal/requests/${bensRequest}/messages`, { body: "mine now", attachment_ids: [fileId] });
    assert.equal(stolen.statusCode, 422);
    assert.equal(stolen.json().error.code, "unknown_attachment");

    const { reference, ticketId } = await request(a, ada, { attachment_ids: [fileId] });
    assert.equal((await portalGet(a, ada.cookie, `/v1/portal/requests/${reference}`)).json().messages[0].attachments[0].id, fileId);
    assert.equal((await get(a.agent, `/v1/agent/tickets/${ticketId}`)).json().messages[0].attachments.length, 1);

    assert.equal((await portalGet(a, ada.cookie, `/v1/portal/attachments/${fileId}/link`)).statusCode, 200);
    assert.equal((await portalGet(a, ben.cookie, `/v1/portal/attachments/${fileId}/link`)).statusCode, 404);
    assert.equal((await get(a.agent, `/v1/agent/attachments/${fileId}/link`)).statusCode, 200);
    assert.equal((await get(b.agent, `/v1/agent/attachments/${fileId}/link`)).statusCode, 404);

    // An attached file cannot be attached again, and B cannot attach A's file to B's ticket.
    const again = await portalPost(a, ada.cookie, `/v1/portal/requests/${reference}/messages`, { body: "again", attachment_ids: [fileId] });
    assert.equal(again.statusCode, 422);
    const bTicket = (await app.inject({
      method: "POST",
      url: "/v1/tickets",
      headers: { authorization: `Bearer ${b.apiKey}`, "idempotency-key": unique() },
      payload: { customer: { external_user_id: "u" }, subject: "s", body: "b" },
    })).json().id;
    const crossed = await post(b.agent, `/v1/agent/tickets/${bTicket}/messages`, { body: "x", visibility: "public", attachment_ids: [fileId] });
    assert.equal(crossed.statusCode, 422);
  });

  test("redacting a message and erasing a customer destroy their files", async () => {
    const ada = await customer(a);
    const first: string = (await customerUpload(a, ada.cookie, PNG)).json().id;
    const second: string = (await customerUpload(a, ada.cookie, PNG)).json().id;
    const unsent: string = (await customerUpload(a, ada.cookie, PNG)).json().id;
    await Promise.all([scan(a, first), scan(a, second), scan(a, unsent)]);
    const { reference, ticketId } = await request(a, ada, { attachment_ids: [first] });
    await portalPost(a, ada.cookie, `/v1/portal/requests/${reference}/messages`, { body: "more", attachment_ids: [second] });

    const detail = (await get(a.agent, `/v1/agent/tickets/${ticketId}`)).json();
    const redact = await post(a.agent, `/v1/agent/tickets/${ticketId}/messages/${detail.messages[1].id}/redact`);
    assert.equal(redact.statusCode, 204, redact.body);
    await assert.rejects(store.get(attachmentStorageKey(a.workspaceId, second)));
    assert.equal((await get(a.agent, `/v1/agent/attachments/${second}/link`)).statusCode, 404);
    assert.ok((await store.get(attachmentStorageKey(a.workspaceId, first))).equals(PNG), "other files are untouched");

    const erased = await post(a.admin, `/v1/admin/contacts/${detail.contact_id}/erase`);
    assert.equal(erased.statusCode, 200, erased.body);
    for (const id of [first, unsent]) await assert.rejects(store.get(attachmentStorageKey(a.workspaceId, id)));
    const rows = await withWorkspace(appPool, a.workspaceId, (tx) =>
      tx.query("SELECT 1 FROM attachments WHERE id = ANY($1::uuid[])", [[first, second, unsent]]),
    );
    assert.equal(rows.rowCount, 0);
  });
});

describe("reading an emailed reply", () => {
  test("keeps what the sender wrote and drops the quoted original and signature", () => {
    const cases: [string, string][] = [
      ["Yes please.\n\nOn Sat, 28 Nov 2026 at 16:00, Support <s@example.com> wrote:\n> earlier text", "Yes please."],
      ["Works now, thanks!\n\nOn Sat, 28 Nov 2026 at 16:00, Omoshow Support\n<support@example.com> wrote:\n> earlier", "Works now, thanks!"],
      [`Line one\nLine two\n\n> ${EMAIL_REPLY_MARKER}\n> Hi Ada`, "Line one\nLine two"],
      ["The 5th.\n-- \nAda Obi\nDirector", "The 5th."],
      ["Still broken\n\nSent from my iPhone", "Still broken"],
      ["Reply\r\n\r\n-----Original Message-----\r\nFrom: x", "Reply"],
      ["See below\n\nFrom: Support <s@example.com>\nSent: Saturday\nTo: Ada", "See below"],
      ["Just the reply, nothing quoted.", "Just the reply, nothing quoted."],
      ["> only a quote\n> nothing new", ""],
    ];
    for (const [input, expected] of cases) assert.equal(stripQuotedReply(input), expected, JSON.stringify(input));
  });

  test("a reply address names one workspace and one ticket, on our domain only", () => {
    const token = "0123456789abcdef0123456789abcdef";
    assert.deepEqual(parseReplyAddress(`Ada <Omoshow+${token}@Reply.Localhost>`, "reply.localhost"), { slug: "omoshow", token });
    for (const bad of [`omoshow+${token}@evil.example`, `omoshow@reply.localhost`, `omoshow+short@reply.localhost`, `+${token}@reply.localhost`]) {
      assert.equal(parseReplyAddress(bad, "reply.localhost"), null, bad);
    }
  });
});

describe("reply by email", () => {
  const inbound = (payload: object, secret = config.inboundEmailSecret) =>
    app.inject({ method: "POST", url: "/v1/inbound/email", headers: { authorization: `Bearer ${secret}` }, payload });

  async function ticketWithReply(fixture: Fixture) {
    const who = await customer(fixture);
    const { reference, ticketId } = await request(fixture, who);
    await post(fixture.agent, `/v1/agent/tickets/${ticketId}/messages`, { body: "Which date was it?", visibility: "public" });
    const token = await withWorkspace(appPool, fixture.workspaceId, (tx) =>
      tx.query<{ reply_token: string }>("SELECT reply_token FROM tickets WHERE id = $1", [ticketId]),
    );
    const to = replyAddress(fixture.slug, token.rows[0]!.reply_token, config.inboundEmailDomain);
    const email = (overrides: object = {}) => ({
      message_id: `<${unique()}@mail.example.com>`,
      from: `Ada Obi <${who.email}>`,
      to: [to],
      subject: "Re: Help please",
      text: "It was the 5th.\n\nOn Sat, 28 Nov 2026, Support wrote:\n> Which date was it?",
      verdicts: { dmarc: "pass" },
      ...overrides,
    });
    const messages = async () => (await get(fixture.agent, `/v1/agent/tickets/${ticketId}`)).json().messages as { body: string; channel: string }[];
    return { who, reference, ticketId, to, email, messages };
  }

  test("the customer's reply joins the same timeline, stripped, and the original is kept", async () => {
    const t = await ticketWithReply(a);
    const first = t.email();
    const response = await inbound(first);
    assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual(response.json(), { outcome: "accepted", reopened: false });

    const messages = await t.messages();
    assert.equal(messages.length, 3);
    assert.deepEqual([messages[2]!.body, messages[2]!.channel], ["It was the 5th.", "email"]);
    assert.equal((await get(a.agent, `/v1/agent/tickets/${t.ticketId}`)).json().waiting_on, "team");
    assert.equal((await portalGet(a, t.who.cookie, `/v1/portal/requests/${t.reference}`)).json().messages.length, 3);

    const original = await withWorkspace(appPool, a.workspaceId, (tx) =>
      tx.query("SELECT body_text, outcome FROM inbound_emails WHERE provider_message_id = $1", [first.message_id]),
    );
    assert.match(original.rows[0].body_text, /> Which date was it\?/);
    assert.equal(original.rows[0].outcome, "accepted");

    // The provider delivering the same email again changes nothing.
    assert.deepEqual((await inbound(first)).json(), { outcome: "duplicate" });
    assert.equal((await t.messages()).length, 3);
  });

  test("email from anyone else, failed authentication, and automatic replies never become messages", async () => {
    const t = await ticketWithReply(a);
    const cases: [object, object][] = [
      [{ from: "someone.else@example.com" }, { outcome: "rejected", reason: "unknown_sender" }],
      [{ verdicts: { dmarc: "fail" } }, { outcome: "rejected", reason: "failed_authentication" }],
      [{ verdicts: { spam: true } }, { outcome: "rejected", reason: "failed_authentication" }],
      [{ headers: { "Auto-Submitted": "auto-replied" } }, { outcome: "auto_reply" }],
      [{ subject: "Automatic reply: Help please" }, { outcome: "auto_reply" }],
      [{ headers: { Precedence: "bulk" } }, { outcome: "auto_reply" }],
      [{ text: "> Which date was it?" }, { outcome: "rejected", reason: "empty" }],
    ];
    for (const [overrides, expected] of cases) {
      const response = await inbound(t.email(overrides));
      assert.deepEqual(response.json(), expected, JSON.stringify(overrides));
    }
    assert.equal((await t.messages()).length, 2);
  });

  test("mail that names no ticket, another workspace or the wrong secret goes nowhere", async () => {
    const t = await ticketWithReply(a);
    const token = t.to.split("+")[1]!.split("@")[0]!;
    const unroutable = [
      replyAddress(a.slug, "0".repeat(32), config.inboundEmailDomain),
      // A's token under B's name: the token is only looked up inside B.
      replyAddress(b.slug, token, config.inboundEmailDomain),
      `${a.slug}+${token}@somewhere-else.example`,
      "support@example.com",
    ];
    for (const to of unroutable) assert.deepEqual((await inbound(t.email({ to: [to] }))).json(), { outcome: "unroutable" }, to);
    assert.equal((await inbound(t.email(), "wrong-secret")).statusCode, 401);
    assert.equal((await app.inject({ method: "POST", url: "/v1/inbound/email", payload: t.email() })).statusCode, 401);
    assert.equal((await t.messages()).length, 2);
  });

  test("an emailed reply reopens a resolved request, and is refused once it is closed", async () => {
    const t = await ticketWithReply(a);
    await post(a.agent, `/v1/agent/tickets/${t.ticketId}/resolve`, { resolution_reason: "Answered" });
    assert.deepEqual((await inbound(t.email())).json(), { outcome: "accepted", reopened: true });
    assert.equal((await get(a.agent, `/v1/agent/tickets/${t.ticketId}`)).json().status, "open");

    await post(a.agent, `/v1/agent/tickets/${t.ticketId}/resolve`, { resolution_reason: "Answered" });
    await withWorkspace(appPool, a.workspaceId, (tx) =>
      tx.query("UPDATE tickets SET reopen_until = now() - interval '1 minute' WHERE id = $1", [t.ticketId]),
    );
    assert.deepEqual((await inbound(t.email())).json(), { outcome: "rejected", reason: "request_closed" });
  });
});

describe("notification emails and bounces", () => {
  const sent: OutboundEmail[] = [];
  const transport = { send: async (email: OutboundEmail) => void sent.push(email) };
  const portal = { scheme: "http", baseDomain: "help.localhost:4301" };

  async function reply(fixture: Fixture, ticketId: string, body: string) {
    const created = await post(fixture.agent, `/v1/agent/tickets/${ticketId}/messages`, { body, visibility: "public" });
    const notification = await withWorkspace(appPool, fixture.workspaceId, (tx) =>
      tx.query<{ id: string }>("SELECT id FROM notifications WHERE message_id = $1", [created.json().id]),
    );
    const notificationId = notification.rows[0]!.id;
    await deliverNotification(appPool, transport, portal, config.inboundEmailDomain, { workspaceId: fixture.workspaceId, notificationId });
    return notificationId;
  }

  test("a notification can be replied to, and a bounce stops further email and tells the agent", async () => {
    const who = await customer(a);
    const { ticketId } = await request(a, who);
    const notificationId = await reply(a, ticketId, "Could you send the date?");

    const email = sent.at(-1)!;
    assert.equal(email.to, who.email);
    assert.deepEqual(parseReplyAddress(email.replyTo!, config.inboundEmailDomain)?.slug, a.slug);
    assert.equal(email.messageId, notificationMessageId(notificationId, a.slug, config.inboundEmailDomain));
    assert.ok(email.text.startsWith(EMAIL_REPLY_MARKER));
    let detail = (await get(a.agent, `/v1/agent/tickets/${ticketId}`)).json();
    assert.equal(detail.messages.at(-1).delivery.status, "sent");

    const events = (payload: object) =>
      app.inject({ method: "POST", url: "/v1/inbound/email-events", headers: { authorization: `Bearer ${config.inboundEmailSecret}` }, payload });
    // A's notification reported under B's name is not B's to fail.
    const crossed = await events({ type: "bounce", message_id: notificationMessageId(notificationId, b.slug, config.inboundEmailDomain) });
    assert.deepEqual(crossed.json(), { recorded: false });

    const bounced = await events({ type: "bounce", message_id: email.messageId, reason: "550 mailbox does not exist" });
    assert.deepEqual(bounced.json(), { recorded: true });
    detail = (await get(a.agent, `/v1/agent/tickets/${ticketId}`)).json();
    assert.equal(detail.messages.at(-1).delivery.status, "failed");
    assert.equal(detail.messages.at(-1).delivery.error, "Bounced: 550 mailbox does not exist");
    assert.equal(detail.customer_email_undeliverable, true);

    const before = sent.length;
    await reply(a, ticketId, "Are you still there?");
    assert.equal(sent.length, before, "no email is sent to an address that bounced");
    detail = (await get(a.agent, `/v1/agent/tickets/${ticketId}`)).json();
    assert.equal(detail.messages.at(-1).delivery.status, "suppressed");
  });
});
