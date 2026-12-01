import "./env.ts";
import assert from "node:assert/strict";
import { createECDH, randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { createPool, decryptAsBrowser, encryptForBrowser, generateVapidKeys, isPushEndpoint, loadRootEnv, notifyPerson, requireEnv, sendDigests, type NotifyOptions, type Pool } from "@logaxp/db";
import { loadConfig, type Config } from "../src/config.ts";
import { StreamHub, type StreamEvent } from "../src/lib/stream.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// Notifications that reach people. One thing that happens to a person is one
// line in their Activity, one notification, and one recorded outcome for each
// way it was sent or kept back. What is pushed says what happened and where,
// never what was written. A person's devices, settings and record are theirs alone.
// Needs a migrated database: pnpm db:up && pnpm db:migrate.

loadRootEnv();

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(4).toString("hex");

type Who = "admin" | "tunde" | "kemi" | "eng";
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
let hub: StreamHub;
let a: Fixture;
let b: Fixture;
let options: NotifyOptions;

// ---- Stand-ins for the push services and for email ----
interface Pushed {
  url: string;
  headers: Record<string, string>;
  body: Buffer | string;
}
const pushed: Pushed[] = [];
let pushStatus = 201;
const pushFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  const body = init?.body instanceof Uint8Array ? Buffer.from(init.body) : String(init?.body ?? "");
  pushed.push({ url, headers: init?.headers as Record<string, string>, body });
  if (url.includes("exp.host")) return new Response(JSON.stringify({ data: { status: "ok", id: "ticket-1" } }), { status: 200, headers: { "content-type": "application/json" } });
  return new Response(null, { status: pushStatus });
}) as typeof fetch;
const emails: { to: string; subject: string; text: string }[] = [];

/** A browser, as far as push goes: a pair of keys and a secret, and an address at its maker's push service. */
function browser() {
  const ecdh = createECDH("prime256v1");
  const publicKey = ecdh.generateKeys();
  const auth = randomBytes(16);
  return {
    privateKey: ecdh.getPrivateKey(),
    publicKey,
    auth,
    subscription: { endpoint: `https://fcm.googleapis.com/fcm/send/${unique()}${unique()}`, keys: { p256dh: publicKey.toString("base64url"), auth: auth.toString("base64url") } },
  };
}
type Browser = ReturnType<typeof browser>;
const read = (sent: Pushed, to: Browser) => JSON.parse(decryptAsBrowser(sent.body as Buffer, to).toString("utf8")) as { title: string; url: string; tag: string };

type Method = "GET" | "POST" | "PATCH" | "DELETE" | "PUT";
const call = (method: Method, cookie: string, url: string, payload?: object) => app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
const as = (who: Who, fixture = a) => ({
  get: (url: string) => call("GET", fixture.cookie[who], url),
  post: (url: string, payload?: object) => call("POST", fixture.cookie[who], url, payload ?? {}),
  put: (url: string, payload: object) => call("PUT", fixture.cookie[who], url, payload),
  delete: (url: string) => call("DELETE", fixture.cookie[who], url),
});
const at = (who: Who, fixture = a) => `@[${who}](member:${fixture.id[who]})`;

async function channelNamed(who: Who, name: string, extra: object = {}): Promise<string> {
  const made = await as(who).post("/v1/agent/channels", { name, ...extra });
  assert.equal(made.statusCode, 201, made.body);
  return made.json().id;
}
async function say(who: Who, channelId: string, body: string, extra: object = {}): Promise<string> {
  const posted = await as(who).post(`/v1/agent/channels/${channelId}/posts`, { body, ...extra });
  assert.equal(posted.statusCode, 201, posted.body);
  return posted.json().id;
}
/** The newest unread line in someone's Activity. */
const newest = async (who: Who, fixture = a) =>
  (await ownerPool.query<{ id: string; kind: string }>("SELECT id::text AS id, kind FROM activity_items WHERE membership_id = $1 AND read_at IS NULL ORDER BY updated_at DESC, id DESC LIMIT 1", [fixture.id[who]])).rows[0]!;
const tell = (activityId: string, fixture = a) => notifyPerson(appPool, options, { workspaceId: fixture.workspaceId, activityId });
interface Sent {
  id: string;
  kind: string;
  title: string;
  url: string;
  urgent: boolean;
  opened_at: string | null;
  deliveries: { route: string; status: string; reason: string | null; device: string | null }[];
}
const record = async (who: Who, fixture = a): Promise<Sent[]> => (await as(who, fixture).get("/v1/staff/notifications")).json().notifications;
const settings = async (who: Who) => (await as(who).get("/v1/staff/notifications/settings")).json();
const add = async (who: Who, device: object) => {
  const added = await as(who).post("/v1/staff/devices", device);
  assert.equal(added.statusCode, 201, added.body);
  return added.json().id as string;
};
/** Starts each test from nothing unread and nothing sent. */
async function fresh(...people: Who[]) {
  for (const who of people) await as(who).post("/v1/agent/activity/read", { all: true });
  pushed.length = 0;
  emails.length = 0;
  pushStatus = 201;
}

async function provision(label: string): Promise<Fixture> {
  const suffix = unique();
  const slug = `ntf-${label}-${suffix}`;
  const people: Who[] = ["admin", "tunde", "kemi", "eng"];
  const email = (who: Who) => `${who}-${suffix}@ntf.test`;
  const apiKey = `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`;
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Ntf ${label}`,
    ticketPrefix: label === "a" ? "NTA" : "NTB",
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
  const vapid = { ...generateVapidKeys(), subject: "mailto:ops@ntf.test" };
  config = { ...loadConfig(), push: vapid, rateLimits: { global: 100_000, signIn: 100_000, createTicket: 100_000, portalSignIn: 100_000, upload: 100_000, signup: 100_000, ai: 100_000, appEvents: 100_000 } };
  ownerPool = createPool(requireEnv("DATABASE_OWNER_URL"));
  appPool = createPool(requireEnv("DATABASE_APP_URL"));
  hub = new StreamHub();
  await hub.start(requireEnv("DATABASE_APP_URL"));
  app = await buildApp(appPool, config, { hub, pushFetch });
  options = {
    webOrigin: config.webOrigin,
    vapid,
    fetch: pushFetch,
    sendEmail: async (email) => {
      emails.push({ to: email.to, subject: email.subject, text: email.text });
    },
  };
  a = await provision("a");
  b = await provision("b");
});

after(async () => {
  await app?.close();
  await hub?.stop();
  await appPool?.end();
  await ownerPool?.end();
});

describe("what is pushed to a browser", () => {
  test("only that browser can read it", () => {
    const mine = browser();
    const theirs = browser();
    const sealed = encryptForBrowser(Buffer.from("tunde mentioned you in #general"), mine.subscription.keys.p256dh, mine.subscription.keys.auth);
    assert.equal(decryptAsBrowser(sealed, mine).toString("utf8"), "tunde mentioned you in #general");
    assert.ok(!sealed.includes(Buffer.from("mentioned")), "nothing readable on the way");
    assert.throws(() => decryptAsBrowser(sealed, theirs), "another browser's keys do not open it");
  });

  test("this server sends only to the browser makers' push services", () => {
    assert.ok(isPushEndpoint("https://fcm.googleapis.com/fcm/send/abc"));
    assert.ok(isPushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/abc"));
    assert.ok(isPushEndpoint("https://web.push.apple.com/abc"));
    for (const bad of ["http://fcm.googleapis.com/x", "https://169.254.169.254/latest", "https://googleapis.com.evil.example/x", "https://user@fcm.googleapis.com/x", "https://localhost:5432/", "not a url"]) {
      assert.equal(isPushEndpoint(bad), false, bad);
    }
  });
});

describe("where a person can be reached", () => {
  test("a browser and a phone are added once each, and are their owner's alone", async () => {
    const chrome = browser();
    const before = await settings("eng");
    assert.deepEqual([before.devices, before.digest, before.quiet_from, before.dnd_now, before.urgent_breaks_quiet], [[], "off", null, false, true]);
    assert.equal(before.push.web_public_key, config.push!.publicKey, "what a browser needs to subscribe");

    const first = await add("eng", { kind: "web", subscription: chrome.subscription, label: "Chrome on Windows" });
    assert.equal(await add("eng", { kind: "web", subscription: chrome.subscription }), first, "the same browser again is the same device");
    await add("eng", { kind: "expo", token: `ExponentPushToken[${unique()}${unique()}abcd]`, label: "Pixel 9" });
    assert.deepEqual((await settings("eng")).devices.map((device: { kind: string; label: string }) => [device.kind, device.label]), [["web", "Chrome on Windows"], ["expo", "Pixel 9"]]);

    // Not somewhere this server will be made to call.
    assert.equal((await as("eng").post("/v1/staff/devices", { kind: "web", subscription: { ...chrome.subscription, endpoint: "https://internal.example/hook" } })).statusCode, 422);
    assert.equal((await as("eng").post("/v1/staff/devices", { kind: "expo", token: "not-a-token" })).statusCode, 422);

    // Nobody else sees it or removes it, in this workspace or another.
    assert.deepEqual((await settings("tunde")).devices, []);
    assert.equal((await as("tunde").delete(`/v1/staff/devices/${first}`)).statusCode, 204);
    assert.equal((await as("admin", b).delete(`/v1/staff/devices/${first}`)).statusCode, 204);
    assert.equal((await settings("eng")).devices.length, 2);
    assert.equal((await as("eng").delete(`/v1/staff/devices/${first}`)).statusCode, 204);
    assert.equal((await settings("eng")).devices.length, 1);
  });

  test("a test message goes to my own devices and says how it went", async () => {
    await fresh("eng");
    const sent = await as("eng").post("/v1/staff/notifications/test");
    assert.equal(sent.statusCode, 200, sent.body);
    assert.deepEqual([sent.json().sent, sent.json().deliveries.map((d: { route: string; status: string }) => [d.route, d.status])], [1, [["push_mobile", "sent"]]]);
    assert.equal(JSON.parse(pushed[0]!.body as string).to.startsWith("ExponentPushToken["), true);
    const nobody = await as("admin").post("/v1/staff/notifications/test");
    assert.deepEqual([nobody.json().sent, nobody.json().deliveries[0].status], [0, "skipped"]);
    assert.match(nobody.json().deliveries[0].reason, /No browser or phone/);
  });
});

describe("a mention in a channel", () => {
  let general: string;
  let chrome: Browser;
  const phone = `ExponentPushToken[${unique()}${unique()}wxyz]`;

  before(async () => {
    general = await channelNamed("tunde", `general-${unique()}`);
    assert.equal((await as("kemi").post(`/v1/agent/channels/${general}/join`)).statusCode, 204);
    chrome = browser();
    await add("kemi", { kind: "web", subscription: chrome.subscription, label: "Chrome" });
    await add("kemi", { kind: "expo", token: phone, label: "Phone" });
  });

  test("is one line in Activity, one notification, and reaches the browser, the phone and email without the words", async () => {
    await fresh("kemi", "tunde");
    const secret = `invoice-${unique()}`;
    const post = await say("tunde", general, `${at("kemi")} the customer says ${secret} was charged twice`);
    const item = await newest("kemi");
    assert.equal(item.kind, "mention");

    assert.equal(await tell(item.id), "sent");
    assert.equal(pushed.length, 2);
    const toBrowser = pushed.find((sent) => sent.url === chrome.subscription.endpoint)!;
    const message = read(toBrowser, chrome);
    assert.match(message.title, /^tunde mentioned you in #general-/);
    assert.equal(message.url, `${config.webOrigin}/?channel=${general}&thread=${post}`);
    assert.match(toBrowser.headers.authorization!, /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=/);
    assert.equal(toBrowser.headers["content-encoding"], "aes128gcm");
    const toPhone = JSON.parse(pushed.find((sent) => sent.url.includes("exp.host"))!.body as string);
    assert.deepEqual([toPhone.to, toPhone.data.url, toPhone.title], [phone, message.url, message.title]);
    // It can be answered from the notification, and the app's badge is set from it.
    assert.deepEqual([toPhone.categoryId, toPhone.data.activity_id, (message as { replyTo?: string }).replyTo, typeof toPhone.badge], ["reply", item.id, item.id, "number"]);
    assert.equal(emails.length, 1);
    // What was written stays in the desk, the laid-out email included.
    for (const text of [JSON.stringify(message), JSON.stringify(toPhone), JSON.stringify(emails[0])]) assert.ok(!text.includes(secret), "no content leaves");

    // The job runs again: nothing is sent twice.
    assert.equal(await tell(item.id), "nothing");
    assert.equal(pushed.length, 2);
    assert.equal(emails.length, 1);

    const mine = await record("kemi");
    assert.deepEqual([mine[0]!.kind, mine[0]!.title, mine[0]!.url, mine[0]!.opened_at], ["mention", message.title, message.url, null]);
    assert.deepEqual(mine[0]!.deliveries.map((d) => [d.route, d.status, d.device]), [["push_web", "sent", "Chrome"], ["push_mobile", "sent", "Phone"], ["email", "sent", null]]);
    // A record is its owner's alone.
    assert.ok((await record("tunde")).every((sent) => sent.id !== mine[0]!.id));
    assert.deepEqual(await record("admin", b), []);
  });

  test("opening it on any device marks it read everywhere, and only its owner can", async () => {
    const item = await newest("kemi");
    assert.equal((await as("tunde").post("/v1/staff/notifications/opened", { activity_id: item.id })).statusCode, 204);
    assert.equal((await as("kemi").get("/v1/agent/activity/unread")).json().unread, 1, "someone else opening changes nothing");
    assert.equal((await as("kemi").post("/v1/staff/notifications/opened", { activity_id: item.id })).statusCode, 204);
    assert.equal((await as("kemi").get("/v1/agent/activity/unread")).json().unread, 0);
    assert.ok((await record("kemi"))[0]!.opened_at);
    // Read already: there is nothing left to tell.
    assert.equal(await tell(item.id), "nothing");
  });

  test("a muted channel is not pushed or emailed, and the record says why", async () => {
    await fresh("kemi");
    assert.equal((await as("eng").put(`/v1/agent/channels/${general}/notify`, { notify: "none" })).statusCode, 404, "set for each member, and eng is not one");
    assert.equal((await as("kemi").put(`/v1/agent/channels/${general}/notify`, { notify: "none" })).statusCode, 204);
    const listed = (await as("kemi").get("/v1/agent/channels")).json().channels.find((channel: { id: string }) => channel.id === general);
    assert.equal(listed.my_notify, "none");
    await say("tunde", general, `${at("kemi")} are you there?`);
    assert.equal(await tell((await newest("kemi")).id), "skipped");
    assert.equal(pushed.length + emails.length, 0);
    const sent = (await record("kemi"))[0]!;
    assert.deepEqual(sent.deliveries.map((d) => [d.route, d.status]), [["push_web", "skipped"], ["email", "skipped"]]);
    assert.match(sent.deliveries[0]!.reason!, /You have muted #general-/);
    // It is still waiting in Activity: muting is about being interrupted, not about being told.
    assert.equal((await as("kemi").get("/v1/agent/activity/unread")).json().unread, 1);
  });

  test("mentions only: a reply is kept back and a mention gets through", async () => {
    await fresh("kemi");
    assert.equal((await as("kemi").put(`/v1/agent/channels/${general}/notify`, { notify: "mentions" })).statusCode, 204);
    const root = await say("kemi", general, "Who is covering the phones on Friday?");
    await say("tunde", general, "I can take the morning.", { parent_id: root });
    const reply = await newest("kemi");
    assert.equal(reply.kind, "reply");
    assert.equal(await tell(reply.id), "skipped");
    assert.match((await record("kemi"))[0]!.deliveries[0]!.reason!, /mentions only/);
    await say("tunde", general, `${at("kemi")} and the afternoon too.`);
    assert.equal(await tell((await newest("kemi")).id), "sent");
    assert.equal((await as("kemi").put(`/v1/agent/channels/${general}/notify`, { notify: "all" })).statusCode, 204);
  });

  test("do not disturb holds it, and an escalation still gets through", async () => {
    await fresh("kemi");
    const quiet = await as("kemi").put("/v1/staff/notifications/settings", { dnd_minutes: 60 });
    assert.deepEqual([quiet.statusCode, quiet.json().dnd_now], [200, true]);
    await say("tunde", general, `${at("kemi")} no rush on this one.`);
    assert.equal(await tell((await newest("kemi")).id), "held");
    assert.equal(pushed.length, 0);
    assert.deepEqual((await record("kemi"))[0]!.deliveries.filter((d) => d.route === "push_web").map((d) => [d.status, d.reason]), [["held", "Do not disturb is on."]]);

    // Something that must reach them.
    const created = await app.inject({
      method: "POST",
      url: "/v1/tickets",
      headers: { authorization: `Bearer ${a.apiKey}`, "idempotency-key": unique() },
      payload: { customer: { external_user_id: `user-${unique()}`, email: `${unique()}@example.com`, name: "Ada" }, subject: "Cannot sign in", body: "Since this morning." },
    });
    assert.equal(created.statusCode, 201, created.body);
    const urgent = await ownerPool.query<{ id: string }>(
      "INSERT INTO activity_items (workspace_id, membership_id, kind, ticket_id, group_key) VALUES ($1, $2, 'escalation', $3, $4) RETURNING id::text AS id",
      [a.workspaceId, a.id.kemi, created.json().id, `escalation:${unique()}`],
    );
    assert.equal(await tell(urgent.rows[0]!.id), "sent");
    assert.equal(pushed.length, 2);
    assert.equal(pushed.find((sent) => sent.url === chrome.subscription.endpoint)!.headers.urgency, "high");
    assert.equal((await record("kemi"))[0]!.urgent, true);

    // Unless they have said that even that should wait.
    await fresh("kemi");
    assert.equal((await as("kemi").put("/v1/staff/notifications/settings", { urgent_breaks_quiet: false })).statusCode, 200);
    const again = await ownerPool.query<{ id: string }>(
      "INSERT INTO activity_items (workspace_id, membership_id, kind, ticket_id, group_key) VALUES ($1, $2, 'escalation', $3, $4) RETURNING id::text AS id",
      [a.workspaceId, a.id.kemi, created.json().id, `escalation:${unique()}`],
    );
    assert.equal(await tell(again.rows[0]!.id), "held");
    const off = await as("kemi").put("/v1/staff/notifications/settings", { dnd_minutes: 0, urgent_breaks_quiet: true });
    assert.equal(off.json().dnd_now, false);
  });

  test("quiet hours run by the workspace's clock, past midnight too, and need both ends", async () => {
    await fresh("kemi");
    assert.equal((await as("kemi").put("/v1/staff/notifications/settings", { quiet_from: "22:00" })).statusCode, 422);
    assert.equal((await as("kemi").put("/v1/staff/notifications/settings", { quiet_from: "22:00", quiet_to: "22:00" })).statusCode, 422);
    assert.equal((await as("kemi").put("/v1/staff/notifications/settings", { quiet_from: "25:00", quiet_to: "07:00" })).statusCode, 400);
    // Whatever the time is now, an hour either side of it is "quiet"; set so that it wraps midnight when it must.
    const now = (await ownerPool.query<{ from: string; to: string }>(
      "SELECT to_char((now() AT TIME ZONE w.timezone) - interval '1 hour', 'HH24:MI') AS from, to_char((now() AT TIME ZONE w.timezone) + interval '1 hour', 'HH24:MI') AS to FROM workspaces w WHERE w.id = $1",
      [a.workspaceId],
    )).rows[0]!;
    const set = await as("kemi").put("/v1/staff/notifications/settings", { quiet_from: now.from, quiet_to: now.to });
    assert.deepEqual([set.json().quiet_from, set.json().quiet_to, set.json().quiet_now], [now.from, now.to, true]);
    await say("tunde", general, `${at("kemi")} when you are back.`);
    assert.equal(await tell((await newest("kemi")).id), "held");
    assert.match((await record("kemi"))[0]!.deliveries[0]!.reason!, /quiet hours/);
    const cleared = await as("kemi").put("/v1/staff/notifications/settings", { quiet_from: null, quiet_to: null });
    assert.deepEqual([cleared.json().quiet_from, cleared.json().quiet_now], [null, false]);
  });

  test("someone on another continent keeps their own clock: quiet hours follow it, not the workspace's", async () => {
    await fresh("kemi");
    assert.equal((await as("kemi").put("/v1/staff/notifications/settings", { my_timezone: "Mars/Olympus" })).statusCode, 400);
    // Pick a zone eight hours from the workspace's, so the workspace's "now" is nowhere near hers.
    const desk = (await ownerPool.query<{ timezone: string }>("SELECT timezone FROM workspaces WHERE id = $1", [a.workspaceId])).rows[0]!.timezone;
    const far = desk === "Asia/Tokyo" ? "America/Chicago" : "Asia/Tokyo";
    const chose = await as("kemi").put("/v1/staff/notifications/settings", { my_timezone: far });
    assert.deepEqual([chose.statusCode, chose.json().my_timezone, chose.json().clock, chose.json().timezone], [200, far, far, desk]);
    // Quiet for an hour either side of now on HER clock.
    const mine = (await ownerPool.query<{ from: string; to: string }>(
      "SELECT to_char((now() AT TIME ZONE $1) - interval '1 hour', 'HH24:MI') AS from, to_char((now() AT TIME ZONE $1) + interval '1 hour', 'HH24:MI') AS to",
      [far],
    )).rows[0]!;
    assert.equal((await as("kemi").put("/v1/staff/notifications/settings", { quiet_from: mine.from, quiet_to: mine.to })).json().quiet_now, true);
    await say("tunde", general, `${at("kemi")} it is the middle of your night.`);
    assert.equal(await tell((await newest("kemi")).id), "held");
    // The calendar is shown on her clock too.
    const from = new Date().toISOString();
    const to = new Date(Date.now() + 86_400_000).toISOString();
    assert.equal((await as("kemi").get(`/v1/agent/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`)).json().me.timezone, far);
    // Back to the workspace's clock.
    const back = await as("kemi").put("/v1/staff/notifications/settings", { my_timezone: null, quiet_from: null, quiet_to: null });
    assert.deepEqual([back.json().my_timezone, back.json().clock], [null, desk]);
  });

  test("a kind that is turned off is not pushed", async () => {
    await fresh("kemi");
    assert.deepEqual((await as("kemi").put("/v1/staff/notifications/settings", { push_kinds: ["assigned", "escalation"] })).json().push_kinds, ["assigned", "escalation"]);
    await say("tunde", general, `${at("kemi")} one more thing.`);
    assert.equal(await tell((await newest("kemi")).id), "skipped");
    assert.equal(pushed.length, 0);
    assert.equal(emails.length, 1, "email for mentions is its own choice");
    await as("kemi").put("/v1/staff/notifications/settings", { push_kinds: ["mention", "reply", "assigned", "escalation", "reminder"] });
  });

  test("a browser that has unsubscribed is forgotten, and the phone still gets it", async () => {
    await fresh("kemi");
    pushStatus = 410;
    await say("tunde", general, `${at("kemi")} last one.`);
    assert.equal(await tell((await newest("kemi")).id), "sent");
    const sent = (await record("kemi"))[0]!;
    assert.deepEqual(sent.deliveries.filter((d) => d.route !== "email").map((d) => [d.route, d.status]), [["push_web", "failed"], ["push_mobile", "sent"]]);
    assert.match(sent.deliveries[0]!.reason!, /no longer subscribed/);
    assert.deepEqual((await settings("kemi")).devices.map((device: { kind: string }) => device.kind), ["expo"]);
  });

  test("someone removed from a private channel is not told about what they can no longer read", async () => {
    await fresh("kemi");
    const closed = await channelNamed("tunde", `closed-${unique()}`, { visibility: "private", member_ids: [a.id.kemi] });
    await say("tunde", closed, `${at("kemi")} about the review.`);
    const item = await newest("kemi");
    await ownerPool.query("DELETE FROM channel_members WHERE channel_id = $1 AND membership_id = $2", [closed, a.id.kemi]);
    assert.equal(await tell(item.id), "nothing");
    assert.equal(pushed.length + emails.length, 0);
  });
});

describe("the digest", () => {
  test("is counts and a link, once a day, to people who asked and have something unread", async () => {
    await fresh("kemi", "tunde", "eng", "admin");
    // Make it the middle of the day in this workspace, whatever the time is here.
    const offset = 12 - new Date().getUTCHours();
    await ownerPool.query("UPDATE workspaces SET timezone = $2 WHERE id = $1", [a.workspaceId, `Etc/GMT${offset > 0 ? "-" : "+"}${Math.abs(offset)}`]);
    const general = await channelNamed("tunde", `digest-${unique()}`);
    const secret = `ledger-${unique()}`;
    await say("tunde", general, `${at("kemi")} ${at("eng")} see ${secret}`);
    assert.equal((await as("kemi").put("/v1/staff/notifications/settings", { digest: "daily" })).json().digest, "daily");
    // Tunde asked too, and has nothing unread. Eng has something unread, and did not ask.
    assert.equal((await as("tunde").put("/v1/staff/notifications/settings", { digest: "daily" })).statusCode, 200);

    await sendDigests(appPool, options);
    const mine = emails.filter((email) => email.to.startsWith("kemi-"));
    assert.equal(mine.length, 1);
    assert.match(mine[0]!.subject, /^1 thing is waiting for you in Ntf a$/);
    assert.match(mine[0]!.text, /1 mention/);
    assert.ok(!mine[0]!.text.includes(secret));
    assert.ok(emails.every((email) => !email.to.startsWith("tunde-") && !email.to.startsWith("eng-")));
    assert.deepEqual([(await record("kemi"))[0]!.kind, (await record("kemi"))[0]!.deliveries.map((d) => [d.route, d.status])], ["digest", [["email", "sent"]]]);

    // An hour later the job runs again.
    await sendDigests(appPool, options);
    assert.equal(emails.filter((email) => email.to.startsWith("kemi-")).length, 1);
    await as("kemi").put("/v1/staff/notifications/settings", { digest: "off" });
    await as("tunde").put("/v1/staff/notifications/settings", { digest: "off" });
  });
});

describe("the open desk is told at once", () => {
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  test("a new line in Activity goes to its owner alone; channels and alerts go to the workspace and nobody else's", async () => {
    await fresh("kemi", "tunde");
    const heard: Record<string, StreamEvent["type"][]> = { kemi: [], tunde: [], other: [] };
    const stop = [
      hub.subscribe(a.workspaceId, (event) => heard.kemi!.push(event.type), { desk: "customer", membershipId: a.id.kemi }),
      hub.subscribe(a.workspaceId, (event) => heard.tunde!.push(event.type), { desk: "customer", membershipId: a.id.tunde }),
      hub.subscribe(b.workspaceId, (event) => heard.other!.push(event.type), { desk: "customer", membershipId: b.id.kemi }),
    ];
    try {
      const general = await channelNamed("tunde", `live-${unique()}`);
      await say("tunde", general, `${at("kemi")} live?`);
      for (let tries = 0; tries < 40 && !heard.kemi!.includes("activity"); tries++) await wait(50);
      assert.ok(heard.kemi!.includes("activity"), "the person mentioned hears of it");
      assert.ok(heard.kemi!.includes("channels") && heard.tunde!.includes("channels"), "everyone in the workspace hears that a channel moved");
      assert.ok(!heard.tunde!.includes("activity"), "nobody hears of someone else's Activity");
      assert.deepEqual(heard.other, [], "another workspace hears nothing");
    } finally {
      for (const off of stop) off();
    }
  });
});
