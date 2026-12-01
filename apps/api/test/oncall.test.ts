import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { createPool, generateVapidKeys, isTeamsWebhook, loadRootEnv, normalizePhone, notifyPerson, requireEnv, smsProviderFor, tendAlerts, type NotifyOptions, type Pool, type TextConfig } from "@logaxp/db";
import { loadConfig, type Config } from "../src/config.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// On call, paging, text messages, Teams and what a workspace insists on.
// An alert left unacknowledged works its way down a chain of people, each
// paged once; acknowledging stops it. A text goes only to a number its owner
// has proved is theirs, and only for what they asked to be texted about,
// unless the workspace has said otherwise. An administrator can see what was
// sent to whom and how it went; nobody else can.
// Needs a migrated database: pnpm db:up && pnpm db:migrate.

loadRootEnv();

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(4).toString("hex");

type Who = "admin" | "tunde" | "kemi" | "eng";
interface Fixture extends Provisioned {
  slug: string;
  cookie: Record<Who, string>;
  id: Record<Who, string>;
}
let config: Config;
let ownerPool: Pool;
let appPool: Pool;
let app: FastifyInstance;
let a: Fixture;
let b: Fixture;
let options: NotifyOptions;

// ---- Stand-ins for Twilio, Termii, Meta and Teams ----
interface Call {
  url: string;
  headers: Record<string, string>;
  body: string;
}
const calls: Call[] = [];
let refuse: string | null = null;
const outside = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string>, body: String(init?.body ?? "") });
  const json = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  if (refuse && url.includes(refuse)) return json(400, { message: "The number is not reachable.", code: 21211, error: { message: "Template not approved." } });
  if (url.includes("twilio")) return json(201, { sid: "SM1", status: "queued" });
  if (url.includes("termii")) return json(200, { message_id: "t1", message: "Successfully Sent" });
  if (url.includes("facebook")) return json(200, { messages: [{ id: "wamid.1" }] });
  if (url.includes("webhook.office.com")) return new Response("1", { status: 200 });
  return new Response(null, { status: 201 });
}) as typeof fetch;
const text: TextConfig = {
  twilio: { accountSid: "ACtest", authToken: "twilio-token", from: "+15005550006", messagingServiceSid: null, apiBase: "https://api.twilio.test" },
  termii: { apiKey: "termii-key", senderId: "LogaRelay", baseUrl: "https://v3.api.termii.test", channel: "dnd" },
  whatsapp: { accessToken: "meta-token", phoneNumberId: "1055", template: "relay_alert", language: "en", apiBase: "https://graph.facebook.test/v21.0" },
};

type Method = "GET" | "POST" | "PATCH" | "DELETE" | "PUT";
const call = (method: Method, cookie: string, url: string, payload?: object) => app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
const as = (who: Who, fixture = a) => ({
  get: (url: string) => call("GET", fixture.cookie[who], url),
  post: (url: string, payload?: object) => call("POST", fixture.cookie[who], url, payload ?? {}),
  put: (url: string, payload: object) => call("PUT", fixture.cookie[who], url, payload),
  patch: (url: string, payload: object) => call("PATCH", fixture.cookie[who], url, payload),
  delete: (url: string) => call("DELETE", fixture.cookie[who], url),
});
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const hoursFromNow = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

function grafana(fingerprint: string, title: string) {
  return {
    receiver: "logarelay",
    status: "firing",
    alerts: [{ status: "firing", labels: { alertname: "Down", severity: "critical", service: "api" }, annotations: { summary: title }, startsAt: minutesAgo(1), endsAt: "0001-01-01T00:00:00Z", fingerprint }],
  };
}
async function fire(secret: string, title: string): Promise<string> {
  const sent = await app.inject({ method: "POST", url: "/v1/app-events", headers: { authorization: `Bearer ${secret}` }, payload: grafana(unique(), title) });
  assert.equal(sent.statusCode, 202, sent.body);
  return sent.json().results[0].alert_id;
}
/** Makes it as though the alert fired this long ago, keeping the pages already made with it. */
async function age(alertId: string, minutes: number) {
  await ownerPool.query(
    `WITH old AS (SELECT fired_at FROM alerts WHERE id = $1),
          moved AS (UPDATE alerts SET fired_at = now() - make_interval(mins => $2::int) WHERE id = $1 RETURNING fired_at)
     UPDATE alert_pages p SET fired_at = (SELECT fired_at FROM moved) FROM old WHERE p.alert_id = $1 AND p.fired_at = old.fired_at`,
    [alertId, minutes],
  );
}
const pages = async (alertId: string) =>
  (await ownerPool.query<{ position: number; membership_id: string | null }>("SELECT position, membership_id FROM alert_pages WHERE alert_id = $1 ORDER BY position", [alertId])).rows.map((row) => [row.position, row.membership_id]);
/** What the alert's conversation was told about paging. */
const said = async (alertId: string) =>
  (await ownerPool.query<{ body: string }>("SELECT body FROM channel_posts WHERE alert_id = $1 AND app_event = 'escalated' ORDER BY id", [alertId])).rows.map((row) => row.body);
/**
 * Runs the upkeep job until the alert has been paged this many times. Other
 * test files run the same job at the same moment and may be the one holding
 * this alert, so one run here is not always the run that pages it.
 */
async function paged(alertId: string, count: number) {
  for (let tries = 0; tries < 60; tries++) {
    await tendAlerts(appPool);
    if ((await pages(alertId)).length >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(`the alert was not paged ${count} time(s)`);
}
const unreadAlert = async (who: Who, alertId: string) =>
  (await ownerPool.query<{ id: string }>("SELECT id::text AS id FROM activity_items WHERE membership_id = $1 AND alert_id = $2 AND read_at IS NULL", [a.id[who], alertId])).rows[0]?.id ?? null;
const tell = (activityId: string) => notifyPerson(appPool, options, { workspaceId: a.workspaceId, activityId });
const mine = async (who: Who) => (await as(who).get("/v1/staff/notifications")).json().notifications as { title: string; urgent: boolean; deliveries: { route: string; status: string; reason: string | null; device: string | null }[] }[];
const settings = async (who: Who) => (await as(who).get("/v1/staff/notifications/settings")).json();

/** Gives someone a number and proves it, reading the code from the text that was "sent". */
async function confirmPhone(who: Who, phone: string) {
  calls.length = 0;
  await ownerPool.query("UPDATE staff_memberships SET phone_code_sent_at = NULL WHERE id = $1", [a.id[who]]);
  const asked = await as(who).post("/v1/staff/notifications/phone", { phone });
  assert.equal(asked.statusCode, 200, asked.body);
  const sent = calls.at(-1)!;
  const code = /code is (\d{6})/.exec(decodeURIComponent(sent.body.replace(/\+/g, " ")))![1]!;
  const done = await as(who).post("/v1/staff/notifications/phone/verify", { code });
  assert.equal(done.statusCode, 200, done.body);
  return { sent, code };
}

async function provision(label: string): Promise<Fixture> {
  const suffix = unique();
  const slug = `onc-${label}-${suffix}`;
  const people: Who[] = ["admin", "tunde", "kemi", "eng"];
  const email = (who: Who) => `${who}-${suffix}@onc.test`;
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Onc ${label}`,
    ticketPrefix: label === "a" ? "ONA" : "ONB",
    staff: people.map((who) => ({ email: email(who), displayName: who, role: who === "admin" ? ("admin" as const) : ("agent" as const), password: PASSWORD })),
    teams: [{ name: "General", isFallback: true, members: [email("tunde"), email("kemi")] }],
    application: { name: "App", slug: "app", contextFields: [] },
    sandboxApiKey: `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`,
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
  return { ...provisioned, slug, cookie, id };
}

before(async () => {
  const vapid = { ...generateVapidKeys(), subject: "mailto:ops@onc.test" };
  config = { ...loadConfig(), push: vapid, text, rateLimits: { global: 100_000, signIn: 100_000, createTicket: 100_000, portalSignIn: 100_000, upload: 100_000, signup: 100_000, ai: 100_000, appEvents: 100_000 } };
  ownerPool = createPool(requireEnv("DATABASE_OWNER_URL"));
  appPool = createPool(requireEnv("DATABASE_APP_URL"));
  app = await buildApp(appPool, config, { pushFetch: outside });
  options = { webOrigin: config.webOrigin, vapid, fetch: outside, text, secretsKey: config.secretsKey };
  a = await provision("a");
  b = await provision("b");
});

after(async () => {
  await app?.close();
  await appPool?.end();
  await ownerPool?.end();
});

describe("numbers and addresses", () => {
  test("a phone number is kept in one form, and Nigerian numbers go by Termii", () => {
    assert.equal(normalizePhone("+234 (801) 234-5678"), "+2348012345678");
    for (const bad of ["08012345678", "+0123456789", "+12", "hello", "+1234567890123456789"]) assert.equal(normalizePhone(bad), null, bad);
    assert.equal(smsProviderFor(text, "+2348012345678"), "termii");
    assert.equal(smsProviderFor(text, "+14155550100"), "twilio");
    assert.equal(smsProviderFor({ ...text, termii: null }, "+2348012345678"), "twilio", "one stands in for the other");
    assert.equal(smsProviderFor({ ...text, twilio: null }, "+14155550100"), "termii");
    assert.equal(smsProviderFor({ twilio: null, termii: null, whatsapp: null }, "+14155550100"), null);
  });

  test("only a Teams address is a Teams address", () => {
    assert.ok(isTeamsWebhook("https://contoso.webhook.office.com/webhookb2/abc"));
    assert.ok(isTeamsWebhook("https://prod-12.westeurope.logic.azure.com:443/workflows/abc/triggers/manual/paths/invoke"));
    for (const bad of ["http://contoso.webhook.office.com/x", "https://webhook.office.com.evil.example/x", "https://169.254.169.254/", "https://localhost/x"]) assert.equal(isTeamsWebhook(bad), false, bad);
  });
});

describe("a rota", () => {
  let rota: string;

  test("people take turns in order, an administrator keeps it, and everyone can see who is on", async () => {
    assert.equal((await as("tunde").post("/v1/admin/oncall/schedules", { name: "Primary", shift_days: 7, member_ids: [a.id.tunde] })).statusCode, 403);
    assert.equal((await as("admin").post("/v1/admin/oncall/schedules", { name: "Primary", shift_days: 7, member_ids: [a.id.tunde, a.id.tunde] })).statusCode, 422);
    assert.equal((await as("admin").post("/v1/admin/oncall/schedules", { name: "Primary", shift_days: 7, member_ids: [b.id.tunde] })).statusCode, 422, "someone from another workspace");
    // It began ten days ago with week-long turns: Tunde had the first week, Kemi has this one, Eng is next.
    const made = await as("admin").post("/v1/admin/oncall/schedules", { name: "Primary", shift_days: 7, starts_at: new Date(Date.now() - 10 * 86_400_000).toISOString(), member_ids: [a.id.tunde, a.id.kemi, a.id.eng] });
    assert.equal(made.statusCode, 201, made.body);
    rota = made.json().id;
    assert.deepEqual([made.json().on_call.name, made.json().next.name, made.json().members.map((m: { name: string }) => m.name)], ["kemi", "eng", ["tunde", "kemi", "eng"]]);
    assert.ok(Math.abs(new Date(made.json().until).getTime() - (Date.now() + 4 * 86_400_000)) < 60_000, "four days of this turn are left");
    assert.equal((await as("admin").post("/v1/admin/oncall/schedules", { name: "primary", shift_days: 1, member_ids: [] })).statusCode, 409);

    const seen = await as("eng").get("/v1/agent/oncall");
    assert.deepEqual(seen.json().schedules.map((s: { name: string; on_call: { name: string } }) => [s.name, s.on_call.name]), [["Primary", "kemi"]]);
    assert.deepEqual((await as("admin", b).get("/v1/agent/oncall")).json().schedules, [], "another workspace has its own");
    assert.equal((await as("admin", b).put(`/v1/admin/oncall/schedules/${rota}`, { name: "Taken", shift_days: 1, member_ids: [] })).statusCode, 404);
  });

  test("someone covers for a while, and it goes back afterwards", async () => {
    assert.equal((await as("admin").post(`/v1/admin/oncall/schedules/${rota}/overrides`, { membership_id: a.id.tunde, starts_at: hoursFromNow(2), ends_at: hoursFromNow(1) })).statusCode, 422);
    assert.equal((await as("admin").post(`/v1/admin/oncall/schedules/${rota}/overrides`, { membership_id: a.id.tunde, starts_at: minutesAgo(120), ends_at: minutesAgo(60) })).statusCode, 422);
    const cover = await as("admin").post(`/v1/admin/oncall/schedules/${rota}/overrides`, { membership_id: a.id.tunde, starts_at: minutesAgo(5), ends_at: hoursFromNow(3), reason: "Kemi is at the dentist" });
    assert.equal(cover.statusCode, 201, cover.body);
    const during = (await as("eng").get("/v1/agent/oncall")).json().schedules[0];
    assert.deepEqual([during.on_call.name, during.overrides.map((o: { name: string; reason: string }) => [o.name, o.reason])], ["tunde", [["tunde", "Kemi is at the dentist"]]]);
    assert.ok(Math.abs(new Date(during.until).getTime() - new Date(hoursFromNow(3)).getTime()) < 60_000, "until the cover ends");
    assert.equal((await as("admin").delete(`/v1/admin/oncall/schedules/${rota}/overrides/${cover.json().id}`)).statusCode, 204);
    assert.equal((await as("eng").get("/v1/agent/oncall")).json().schedules[0].on_call.name, "kemi");
  });

  test("someone who has left is passed over", async () => {
    await ownerPool.query("UPDATE staff_memberships SET deactivated_at = now() WHERE id = $1", [a.id.kemi]);
    const without = (await as("eng").get("/v1/agent/oncall")).json().schedules[0];
    // Two people left, in their second turn of the rota: the second of them.
    assert.equal(without.on_call.name, "eng");
    await ownerPool.query("UPDATE staff_memberships SET deactivated_at = NULL WHERE id = $1", [a.id.kemi]);
  });
});

describe("a chain", () => {
  let rota: string;
  let chain: string;
  let source: { id: string; secret: string };

  before(async () => {
    rota = (await as("admin").get("/v1/agent/oncall")).json().schedules[0].id;
    const channel = await as("admin").post("/v1/agent/channels", { name: `ops-${unique()}` });
    const made = await as("admin").post("/v1/admin/integrations", { kind: "monitoring", name: `Grafana ${unique()}`, channel_ids: [channel.json().id] });
    assert.equal(made.statusCode, 201, made.body);
    source = made.json();
  });

  test("is steps in order, each a rota or a person, and only an administrator's to keep", async () => {
    assert.equal((await as("tunde").get("/v1/admin/escalation-policies")).statusCode, 403);
    const bad = (steps: object[]) => as("admin").post("/v1/admin/escalation-policies", { name: "Bad", steps });
    assert.equal((await bad([{ after_minutes: 0 }])).statusCode, 422);
    assert.equal((await bad([{ after_minutes: 0, schedule_id: rota, membership_id: a.id.eng }])).statusCode, 422);
    assert.equal((await bad([{ after_minutes: 10, schedule_id: rota }, { after_minutes: 10, membership_id: a.id.eng }])).statusCode, 422);
    assert.equal((await bad([{ after_minutes: 0, membership_id: b.id.eng }])).statusCode, 422);
    const made = await as("admin").post("/v1/admin/escalation-policies", { name: "Production", steps: [{ after_minutes: 0, schedule_id: rota }, { after_minutes: 10, membership_id: a.id.eng }, { after_minutes: 30, membership_id: a.id.admin }] });
    assert.equal(made.statusCode, 201, made.body);
    chain = made.json().id;
    assert.deepEqual(made.json().steps.map((s: { position: number; after_minutes: number; schedule_name: string | null; member_name: string | null }) => [s.position, s.after_minutes, s.schedule_name ?? s.member_name]), [[1, 0, "Primary"], [2, 10, "eng"], [3, 30, "admin"]]);

    assert.equal((await as("admin").patch(`/v1/admin/integrations/${source.id}`, { escalation_policy_id: b.id.admin })).statusCode, 422);
    assert.equal((await as("admin").patch(`/v1/admin/integrations/${source.id}`, { escalation_policy_id: chain })).json().escalation_policy_id, chain);
    assert.deepEqual((await as("admin").get("/v1/admin/escalation-policies")).json().policies[0].used_by.map((i: { id: string }) => i.id), [source.id]);
    // What is in use cannot be pulled out from under it.
    assert.equal((await as("admin").delete(`/v1/admin/escalation-policies/${chain}`)).statusCode, 409);
    assert.equal((await as("admin").delete(`/v1/admin/oncall/schedules/${rota}`)).statusCode, 409);
  });

  test("an alert pages whoever is on call, then the next person, each once, until someone acknowledges", async () => {
    const alert = await fire(source.secret, "API is down");
    await paged(alert, 1);
    await tendAlerts(appPool);
    assert.deepEqual(await pages(alert), [[1, a.id.kemi]], "the person on call, at once and only once");
    assert.ok(await unreadAlert("kemi", alert));
    assert.equal(await unreadAlert("eng", alert), null);

    await age(alert, 11);
    await paged(alert, 2);
    await tendAlerts(appPool);
    assert.deepEqual(await pages(alert), [[1, a.id.kemi], [2, a.id.eng]]);
    assert.ok(await unreadAlert("eng", alert));

    // Someone is on it. The third step never happens.
    assert.equal((await as("eng").post(`/v1/agent/alerts/${alert}/acknowledge`)).statusCode, 200);
    await age(alert, 45);
    await tendAlerts(appPool);
    assert.equal((await pages(alert)).length, 2);

    // It is said in the alert's conversation, and kept in its history.
    assert.deepEqual(await said(alert), ["Paged kemi, on call for Primary.", "Nobody has acknowledged this in 10 minutes. Paged eng."]);
    const history = (await as("tunde").get(`/v1/agent/alerts/${alert}`)).json().history as { kind: string; data: { step?: number; to?: string; on_call_for?: string } }[];
    assert.deepEqual(history.filter((event) => event.kind === "escalated").map((event) => [event.data.step, event.data.to, event.data.on_call_for]).reverse(), [[1, "kemi", "Primary"], [2, "eng", null]]);
  });

  test("cover is who gets paged, and an empty rota says so instead of failing quietly", async () => {
    const cover = await as("admin").post(`/v1/admin/oncall/schedules/${rota}/overrides`, { membership_id: a.id.tunde, starts_at: minutesAgo(1), ends_at: hoursFromNow(1) });
    const alert = await fire(source.secret, "Queue is backing up");
    await paged(alert, 1);
    assert.deepEqual(await pages(alert), [[1, a.id.tunde]]);
    await as("admin").delete(`/v1/admin/oncall/schedules/${rota}/overrides/${cover.json().id}`);
    await as("tunde").post(`/v1/agent/alerts/${alert}/acknowledge`);

    const empty = await as("admin").post("/v1/admin/oncall/schedules", { name: "Nobody yet", shift_days: 1, member_ids: [] });
    const lonely = await as("admin").post("/v1/admin/escalation-policies", { name: "Lonely", steps: [{ after_minutes: 0, schedule_id: empty.json().id }] });
    const room = await as("admin").post("/v1/agent/channels", { name: `quiet-${unique()}` });
    const other = await as("admin").post("/v1/admin/integrations", { kind: "monitoring", name: `Other ${unique()}`, channel_ids: [room.json().id] });
    await as("admin").patch(`/v1/admin/integrations/${other.json().id}`, { escalation_policy_id: lonely.json().id });
    const unheard = await fire(other.json().secret, "Disk is full");
    await paged(unheard, 1);
    assert.deepEqual(await pages(unheard), [[1, null]]);
    assert.deepEqual(await said(unheard), ["Nobody is on call for Nobody yet, so nobody was paged."]);
  });
});

describe("follow the sun", () => {
  // Lagos keeps one clock all year, so hours there are simple to place around now. The hour is read when the
  // rotas are made, and the windows leave two hours either side, so a run that crosses the hour still holds.
  let lagosHour = 0;
  const readHour = () => (lagosHour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", hour: "2-digit", hourCycle: "h23" }).format(new Date())));
  const at = (shift: number) => `${String((((lagosHour + shift) % 24) + 24) % 24).padStart(2, "0")}:00`;
  let lagos: string;
  let us: string;

  test("a rota covers only its hours, on its own clock, and cover counts whenever it is", async () => {
    const bad = (hours: object) => as("admin").post("/v1/admin/oncall/schedules", { name: "Bad hours", shift_days: 7, member_ids: [a.id.tunde], hours });
    assert.equal((await bad({ from: "08:00", to: "08:00", timezone: "Africa/Lagos" })).statusCode, 400);
    assert.equal((await bad({ from: "08:00", to: "20:00", timezone: "Mars/Olympus" })).statusCode, 400);
    assert.equal((await bad({ from: "8am", to: "20:00", timezone: "Africa/Lagos" })).statusCode, 400);

    readHour();
    // In its hours now: from two hours ago to two hours from now, Lagos time.
    const day = await as("admin").post("/v1/admin/oncall/schedules", { name: "Lagos days", shift_days: 7, member_ids: [a.id.tunde], hours: { from: at(-2), to: at(2), timezone: "Africa/Lagos" } });
    assert.equal(day.statusCode, 201, day.body);
    lagos = day.json().id;
    assert.deepEqual([day.json().on_call?.name, day.json().in_hours, day.json().hours], ["tunde", true, { from: at(-2), to: at(2), timezone: "Africa/Lagos" }]);
    const hourEnds = new Date(day.json().until).getTime();
    assert.ok(hourEnds > Date.now() + 3_600_000 - 60_000 && hourEnds <= Date.now() + 2 * 3_600_000, "hands over when today's hours end, not at the end of the week");

    // Out of its hours now: they begin in three hours, at the top of the hour.
    const night = await as("admin").post("/v1/admin/oncall/schedules", { name: "US days", shift_days: 7, member_ids: [a.id.eng], hours: { from: at(3), to: at(5), timezone: "Africa/Lagos" } });
    us = night.json().id;
    assert.deepEqual([night.json().on_call, night.json().in_hours, night.json().back_on.name], [null, false, "eng"]);
    const opens = new Date(night.json().opens_at).getTime() - Date.now();
    assert.ok(opens > 2 * 3_600_000 - 60_000 && opens <= 3 * 3_600_000, "opens in a little under three hours");

    const cover = await as("admin").post(`/v1/admin/oncall/schedules/${us}/overrides`, { membership_id: a.id.kemi, starts_at: minutesAgo(1), ends_at: hoursFromNow(1) });
    assert.equal((await as("eng").get("/v1/agent/oncall")).json().schedules.find((s: { id: string }) => s.id === us).on_call.name, "kemi", "cover outside the hours still counts");
    await as("admin").delete(`/v1/admin/oncall/schedules/${us}/overrides/${cover.json().id}`);

    // Left out, the hours stay. null makes it the whole day again.
    const kept = await as("admin").put(`/v1/admin/oncall/schedules/${us}`, { name: "US days", shift_days: 7, member_ids: [a.id.eng] });
    assert.equal(kept.json().hours.from, at(3));
    const whole = await as("admin").put(`/v1/admin/oncall/schedules/${us}`, { name: "US days", shift_days: 7, member_ids: [a.id.eng], hours: null });
    assert.deepEqual([whole.json().hours, whole.json().on_call.name], [null, "eng"]);
    await as("admin").put(`/v1/admin/oncall/schedules/${us}`, { name: "US days", shift_days: 7, member_ids: [a.id.eng], hours: { from: at(3), to: at(5), timezone: "Africa/Lagos" } });
  });

  test("the calendar shows only each day's hours", async () => {
    const from = new Date();
    const to = new Date(from.getTime() + 3 * 86_400_000);
    const seen = await as("eng").get(`/v1/agent/calendar?from=${from.toISOString()}&to=${to.toISOString()}`);
    assert.equal(seen.statusCode, 200, seen.body);
    const turns = (seen.json().on_call as { schedule_id: string; from: string; to: string }[]).filter((turn) => turn.schedule_id === us);
    assert.ok(turns.length >= 3, "one stretch a day");
    for (const turn of turns) assert.ok(new Date(turn.to).getTime() - new Date(turn.from).getTime() <= 2 * 3_600_000, "two hours at most");
  });

  test("a chain step over several rotas pages whoever is on in the first that has someone", async () => {
    const bad = (steps: object[]) => as("admin").post("/v1/admin/escalation-policies", { name: "Bad", steps });
    assert.equal((await bad([{ after_minutes: 0, schedule_ids: [us] }])).statusCode, 400, "at least two");
    assert.equal((await bad([{ after_minutes: 0, schedule_ids: [us, us] }])).statusCode, 422);
    assert.equal((await bad([{ after_minutes: 0, schedule_ids: [us, lagos], schedule_id: us }])).statusCode, 422);
    assert.equal((await bad([{ after_minutes: 0, schedule_ids: [us, b.id.admin] }])).statusCode, 422);

    const made = await as("admin").post("/v1/admin/escalation-policies", { name: "Around the world", steps: [{ after_minutes: 0, schedule_ids: [us, lagos] }] });
    assert.equal(made.statusCode, 201, made.body);
    assert.deepEqual([made.json().steps[0].schedule_ids, made.json().steps[0].schedule_names], [[us, lagos], ["US days", "Lagos days"]]);
    assert.equal((await as("admin").delete(`/v1/admin/oncall/schedules/${lagos}`)).statusCode, 409, "a rota in a step is in use");

    const room = await as("admin").post("/v1/agent/channels", { name: `sun-${unique()}` });
    const source = await as("admin").post("/v1/admin/integrations", { kind: "monitoring", name: `Sun ${unique()}`, channel_ids: [room.json().id] });
    await as("admin").patch(`/v1/admin/integrations/${source.json().id}`, { escalation_policy_id: made.json().id });
    const alert = await fire(source.json().secret, "Payments are slow");
    await paged(alert, 1);
    // The US rota is out of its hours, so Lagos answers.
    assert.deepEqual(await pages(alert), [[1, a.id.tunde]]);
    assert.deepEqual(await said(alert), ["Paged tunde, on call for Lagos days."]);
    await as("tunde").post(`/v1/agent/alerts/${alert}/acknowledge`);
  });
});

describe("a text message", () => {
  test("goes only to a number its owner has proved is theirs", async () => {
    assert.equal((await as("kemi").post("/v1/staff/notifications/phone", { phone: "0801 234 5678" })).statusCode, 422);
    assert.equal((await as("kemi").put("/v1/staff/notifications/settings", { text_route: "sms" })).statusCode, 422, "no number yet");
    calls.length = 0;
    const asked = await as("kemi").post("/v1/staff/notifications/phone", { phone: "+234 801 234 5678" });
    assert.deepEqual([asked.statusCode, asked.json().phone, asked.json().sent_by], [200, "+2348012345678", "sms"]);
    assert.match(calls[0]!.url, /termii\.test\/api\/sms\/send$/, "a Nigerian number, by Termii");
    const sent = JSON.parse(calls[0]!.body);
    assert.deepEqual([sent.to, sent.from, sent.channel], ["2348012345678", "LogaRelay", "dnd"]);
    const code = /(\d{6})/.exec(sent.sms)![1]!;
    assert.equal((await as("kemi").post("/v1/staff/notifications/phone", { phone: "+2348012345678" })).statusCode, 429, "not twice in a minute");
    assert.equal((await as("kemi").put("/v1/staff/notifications/settings", { text_route: "sms" })).statusCode, 422, "not proved yet");

    const wrong = code === "000000" ? "000001" : "000000";
    assert.equal((await as("kemi").post("/v1/staff/notifications/phone/verify", { code: wrong })).statusCode, 422);
    // Someone else typing the right code proves nothing about their own number.
    assert.equal((await as("tunde").post("/v1/staff/notifications/phone/verify", { code })).statusCode, 422);
    const done = await as("kemi").post("/v1/staff/notifications/phone/verify", { code });
    assert.deepEqual([done.statusCode, done.json().phone, done.json().phone_verified], [200, "+2348012345678", true]);
    assert.equal((await as("kemi").post("/v1/staff/notifications/phone/verify", { code })).statusCode, 422, "a code works once");
    assert.deepEqual([(await settings("tunde")).phone, (await settings("tunde")).phone_verified], [null, false]);

    const on = await as("kemi").put("/v1/staff/notifications/settings", { text_route: "sms" });
    assert.deepEqual([on.json().text_route, on.json().text_kinds, on.json().text_available], ["sms", ["escalation"], { sms: true, whatsapp: true }]);
  });

  test("five wrong codes and the code is dead", async () => {
    await ownerPool.query("UPDATE staff_memberships SET phone_code_sent_at = NULL WHERE id = $1", [a.id.eng]);
    calls.length = 0;
    assert.equal((await as("eng").post("/v1/staff/notifications/phone", { phone: "+14155550100" })).statusCode, 200);
    assert.match(calls[0]!.url, /twilio\.test\/2010-04-01\/Accounts\/ACtest\/Messages\.json$/, "an American number, by Twilio");
    assert.match(calls[0]!.headers.authorization!, /^Basic /);
    const form = new URLSearchParams(calls[0]!.body);
    assert.deepEqual([form.get("To"), form.get("From")], ["+14155550100", "+15005550006"]);
    const code = /(\d{6})/.exec(form.get("Body")!)![1]!;
    const wrong = code === "000000" ? "000001" : "000000";
    for (let tries = 0; tries < 5; tries++) assert.equal((await as("eng").post("/v1/staff/notifications/phone/verify", { code: wrong })).statusCode, 422);
    assert.equal((await as("eng").post("/v1/staff/notifications/phone/verify", { code })).statusCode, 429);
    assert.equal((await settings("eng")).phone_verified, false);
  });

  test("a page is texted, an ordinary mention is not, and quiet holds it unless the workspace says otherwise", async () => {
    const channel = await as("admin").post("/v1/agent/channels", { name: `text-${unique()}` });
    const source = (await as("admin").post("/v1/admin/integrations", { kind: "monitoring", name: `Texts ${unique()}`, channel_ids: [channel.json().id] })).json();
    const chain = await as("admin").post("/v1/admin/escalation-policies", { name: `Kemi ${unique()}`, steps: [{ after_minutes: 0, membership_id: a.id.kemi }] });
    await as("admin").patch(`/v1/admin/integrations/${source.id}`, { escalation_policy_id: chain.json().id });

    const alert = await fire(source.secret, "Payments are failing");
    await paged(alert, 1);
    calls.length = 0;
    await tell((await unreadAlert("kemi", alert))!);
    const sms = calls.find((entry) => entry.url.includes("termii"))!;
    const words = JSON.parse(sms.body).sms as string;
    assert.match(words, /^LogaRelay: Nobody has acknowledged: Payments are failing\. http/);
    assert.match(words, new RegExp(`\\?alert=${alert}$`));
    assert.deepEqual((await mine("kemi"))[0]!.deliveries.filter((d) => d.route === "sms").map((d) => [d.status, d.device]), [["sent", "termii"]]);
    assert.equal((await mine("kemi"))[0]!.urgent, true);

    // A mention is not what she asked to be texted about.
    calls.length = 0;
    await as("tunde").post(`/v1/agent/channels/${channel.json().id}/posts`, { body: `@[kemi](member:${a.id.kemi}) lunch?` });
    const mention = (await ownerPool.query<{ id: string }>("SELECT id::text AS id FROM activity_items WHERE membership_id = $1 AND kind = 'mention' AND read_at IS NULL ORDER BY id DESC LIMIT 1", [a.id.kemi])).rows[0]!;
    await tell(mention.id);
    assert.equal(calls.filter((entry) => entry.url.includes("termii")).length, 0);
    assert.ok((await mine("kemi"))[0]!.deliveries.every((d) => d.route !== "sms"), "not even a line about it");

    // She has said even escalations wait while she is paused.
    await as("kemi").put("/v1/staff/notifications/settings", { dnd_minutes: 60, urgent_breaks_quiet: false });
    const second = await fire(source.secret, "Payments are failing again");
    await paged(second, 1);
    calls.length = 0;
    assert.equal(await tell((await unreadAlert("kemi", second))!), "held");
    assert.equal(calls.length, 0);
    assert.deepEqual((await mine("kemi"))[0]!.deliveries.filter((d) => d.route === "sms").map((d) => [d.status, d.reason]), [["held", "Do not disturb is on."]]);

    // The workspace decides that an escalation always gets through.
    assert.equal((await as("tunde").put("/v1/admin/notification-policy", { urgent_always_breaks: true })).statusCode, 403);
    const policy = await as("admin").put("/v1/admin/notification-policy", { urgent_always_breaks: true, mandatory_kinds: ["escalation"] });
    assert.deepEqual([policy.json().urgent_always_breaks, policy.json().mandatory_kinds, policy.json().available.sms_services], [true, ["escalation"], ["Twilio", "Termii"]]);
    assert.deepEqual((await settings("kemi")).workspace, { mandatory_kinds: ["escalation"], urgent_always_breaks: true, text_allowed: true }, "each person is shown what is insisted on");
    await as("kemi").put("/v1/staff/notifications/settings", { push_kinds: ["mention"] });
    const third = await fire(source.secret, "Payments are still failing");
    await paged(third, 1);
    calls.length = 0;
    assert.equal(await tell((await unreadAlert("kemi", third))!), "sent");
    assert.equal(calls.filter((entry) => entry.url.includes("termii")).length, 1);
    const got = (await mine("kemi"))[0]!.deliveries;
    assert.ok(got.some((d) => d.route === "push_web" && d.reason === "No browser or phone has been set up to receive notifications."), "push was tried, although she had turned the kind off");

    // And that texts are not to be sent at all.
    await as("admin").put("/v1/admin/notification-policy", { text_allowed: false });
    const fourth = await fire(source.secret, "Payments, once more");
    await paged(fourth, 1);
    calls.length = 0;
    await tell((await unreadAlert("kemi", fourth))!);
    assert.equal(calls.length, 0);
    assert.deepEqual((await mine("kemi"))[0]!.deliveries.filter((d) => d.route === "sms").map((d) => [d.status, d.reason]), [["skipped", "Your workspace has turned text messages off."]]);
    await as("admin").put("/v1/admin/notification-policy", { text_allowed: true, urgent_always_breaks: false, mandatory_kinds: [] });
    await as("kemi").put("/v1/staff/notifications/settings", { dnd_minutes: 0, urgent_breaks_quiet: true, push_kinds: ["mention", "reply", "assigned", "escalation", "reminder"] });
    for (const id of [alert, second, third, fourth]) await as("kemi").post(`/v1/agent/alerts/${id}/acknowledge`);
  });

  test("WhatsApp sends the approved template, and a refusal is recorded with what the service said", async () => {
    const channel = await as("admin").post("/v1/agent/channels", { name: `wa-${unique()}` });
    const source = (await as("admin").post("/v1/admin/integrations", { kind: "monitoring", name: `WA ${unique()}`, channel_ids: [channel.json().id] })).json();
    const chain = await as("admin").post("/v1/admin/escalation-policies", { name: `Kemi WA ${unique()}`, steps: [{ after_minutes: 0, membership_id: a.id.kemi }] });
    await as("admin").patch(`/v1/admin/integrations/${source.id}`, { escalation_policy_id: chain.json().id });
    assert.equal((await as("kemi").put("/v1/staff/notifications/settings", { text_route: "whatsapp" })).json().text_route, "whatsapp");

    const alert = await fire(source.secret, "Login is failing");
    await paged(alert, 1);
    calls.length = 0;
    await tell((await unreadAlert("kemi", alert))!);
    const sent = calls.find((entry) => entry.url.includes("facebook"))!;
    assert.match(sent.url, /\/v21\.0\/1055\/messages$/);
    assert.equal(sent.headers.authorization, "Bearer meta-token");
    const message = JSON.parse(sent.body);
    assert.deepEqual([message.to, message.type, message.template.name, message.template.components[0].parameters.map((p: { text: string }) => p.text)[0]], ["2348012345678", "template", "relay_alert", "Nobody has acknowledged: Login is failing"]);
    await as("kemi").post(`/v1/agent/alerts/${alert}/acknowledge`);

    refuse = "facebook";
    const again = await fire(source.secret, "Login is failing again");
    await paged(again, 1);
    await tell((await unreadAlert("kemi", again))!);
    refuse = null;
    assert.deepEqual((await mine("kemi"))[0]!.deliveries.filter((d) => d.route === "whatsapp").map((d) => [d.status, d.reason]), [["failed", "WhatsApp refused it: Template not approved."]]);
    await as("kemi").post(`/v1/agent/alerts/${again}/acknowledge`);
    await as("kemi").put("/v1/staff/notifications/settings", { text_route: "sms" });
  });

  test("taking the number away stops the texts", async () => {
    await confirmPhone("tunde", "+447700900123");
    await as("tunde").put("/v1/staff/notifications/settings", { text_route: "sms" });
    const gone = await as("tunde").delete("/v1/staff/notifications/phone");
    assert.deepEqual([gone.json().phone, gone.json().phone_verified, gone.json().text_route], [null, false, "off"]);
  });
});

describe("Microsoft Teams", () => {
  test("hears every page about an alert, at an address kept secret", async () => {
    assert.equal((await as("admin").put("/v1/admin/notification-policy", { teams_webhook_url: "https://hooks.example.com/abc" })).statusCode, 422);
    assert.equal((await as("admin").post("/v1/admin/notification-policy/teams-test")).statusCode, 422, "nothing saved yet");
    const address = `https://contoso.webhook.office.com/webhookb2/${unique()}`;
    const saved = await as("admin").put("/v1/admin/notification-policy", { teams_webhook_url: address });
    assert.deepEqual([saved.statusCode, saved.json().teams_connected], [200, true]);
    assert.ok(!saved.body.includes(address), "never shown again");
    const kept = (await ownerPool.query<{ hook: string }>("SELECT teams_webhook_ciphertext AS hook FROM notification_policies WHERE workspace_id = $1", [a.workspaceId])).rows[0]!.hook;
    assert.ok(!kept.includes("contoso"), "not kept in the clear");
    const audit = await ownerPool.query<{ data: object }>("SELECT data FROM audit_log WHERE workspace_id = $1 AND action = 'notifications.policy_changed' ORDER BY created_at DESC LIMIT 1", [a.workspaceId]);
    assert.ok(!JSON.stringify(audit.rows[0]!.data).includes("contoso"), "nor written to the audit log");

    calls.length = 0;
    const tested = await as("admin").post("/v1/admin/notification-policy/teams-test");
    assert.deepEqual([tested.json().ok, calls[0]!.url], [true, address]);
    assert.ok((await as("admin").get("/v1/admin/notification-policy")).json().teams_ok_at);

    const channel = await as("admin").post("/v1/agent/channels", { name: `teams-${unique()}` });
    const source = (await as("admin").post("/v1/admin/integrations", { kind: "monitoring", name: `Teams ${unique()}`, channel_ids: [channel.json().id] })).json();
    const chain = await as("admin").post("/v1/admin/escalation-policies", { name: `Eng ${unique()}`, steps: [{ after_minutes: 0, membership_id: a.id.eng }] });
    await as("admin").patch(`/v1/admin/integrations/${source.id}`, { escalation_policy_id: chain.json().id });
    const alert = await fire(source.secret, "Search is slow");
    await paged(alert, 1);
    calls.length = 0;
    await tell((await unreadAlert("eng", alert))!);
    const card = JSON.parse(calls.find((entry) => entry.url === address)!.body);
    assert.equal(card.attachments[0].content.body[0].text, "Paging eng: Search is slow");
    assert.match(card.attachments[0].content.actions[0].url, new RegExp(`\\?alert=${alert}$`));
    assert.ok((await mine("eng"))[0]!.deliveries.some((d) => d.route === "teams" && d.status === "sent"));
    await as("eng").post(`/v1/agent/alerts/${alert}/acknowledge`);

    const removed = await as("admin").put("/v1/admin/notification-policy", { teams_webhook_url: null });
    assert.equal(removed.json().teams_connected, false);
  });
});

describe("the record, for an administrator", () => {
  test("shows what was sent to whom and how it went, to an administrator of that workspace and nobody else", async () => {
    assert.equal((await as("tunde").get("/v1/admin/notifications/deliveries")).statusCode, 403);
    const all = await as("admin").get("/v1/admin/notifications/deliveries");
    assert.equal(all.statusCode, 200, all.body);
    const rows = all.json().deliveries as { person: string; route: string; status: string; reason: string | null; title: string; via: string | null }[];
    assert.ok(rows.some((row) => row.person === "kemi" && row.route === "sms" && row.status === "sent" && row.via === "termii"));
    assert.ok(rows.some((row) => row.person === "kemi" && row.route === "whatsapp" && row.status === "failed"));
    assert.ok(rows.some((row) => row.person === "eng" && row.route === "teams"));

    const failed = (await as("admin").get("/v1/admin/notifications/deliveries?status=failed")).json().deliveries as { status: string }[];
    assert.ok(failed.length > 0 && failed.every((row) => row.status === "failed"));
    const hers = (await as("admin").get(`/v1/admin/notifications/deliveries?member_id=${a.id.kemi}&route=sms`)).json().deliveries as { person: string; route: string }[];
    assert.ok(hers.length > 0 && hers.every((row) => row.person === "kemi" && row.route === "sms"));
    const summary = all.json().summary as { route: string; status: string; total: number }[];
    assert.ok(summary.find((row) => row.route === "sms" && row.status === "sent")!.total >= 2);

    assert.deepEqual((await as("admin", b).get("/v1/admin/notifications/deliveries")).json(), { deliveries: [], summary: [] }, "another workspace sees none of it");
    // And reading the workspace's record does not open anyone else's own.
    assert.ok((await mine("admin")).every((sent) => !/Payments/.test(sent.title)));
  });
});
