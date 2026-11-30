import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { createPool, deliverSlackMessage, loadRootEnv, requireEnv, signSlackRequest, tendAlerts, type Pool } from "@logaxp/db";
import { loadConfig, type Config } from "../src/config.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// Connected apps, alerts, incidents worked together, and Slack.
// What matters most here: an event acts once however often it is sent, an
// older event never undoes a newer one, and nobody sees an alert through a
// door that is not theirs. Needs a migrated database: pnpm db:up && pnpm db:migrate.

loadRootEnv();

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(4).toString("hex");
const SIGNING_SECRET = randomBytes(16).toString("hex");
const BOT_TOKEN = `xoxb-${randomBytes(12).toString("hex")}`;

type Who = "admin" | "tunde" | "eng" | "kemi";
interface Fixture extends Provisioned {
  slug: string;
  apiKey: string;
  cookie: Record<Who, string>;
  id: Record<Who, string>;
  email: Record<Who, string>;
}
let config: Config;
let ownerPool: Pool;
let appPool: Pool;
let app: FastifyInstance;
let a: Fixture;
let b: Fixture;

// ---- A stand-in for Slack ----
interface SlackCall {
  method: string;
  body: Record<string, unknown>;
}
const slackCalls: SlackCall[] = [];
/** What Slack answers next time, for one method, once. */
const slackNext = new Map<string, object>();
/** Slack user id -> email address. */
const slackUsers = new Map<string, string>();
let slackTs = 1_700_000_000;
const slackFetch = (async (url: string | URL | Request, init?: RequestInit) => {
  const address = String(url);
  const method = address.slice(address.lastIndexOf("/") + 1);
  const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
  slackCalls.push({ method, body });
  const forced = slackNext.get(method);
  if (forced) {
    slackNext.delete(method);
    return Response.json(forced);
  }
  if (method === "auth.test") return Response.json({ ok: true, team_id: "T0TEST", team: "Test Co", user_id: "UBOT" });
  if (method === "chat.postMessage") return Response.json({ ok: true, ts: `${(slackTs += 1)}.000100` });
  if (method === "users.info") {
    const email = slackUsers.get(String(body.user));
    return Response.json(email ? { ok: true, user: { profile: { email } } } : { ok: false, error: "user_not_found" });
  }
  return Response.json({ ok: true });
}) as typeof fetch;
const posted = () => slackCalls.filter((entry) => entry.method === "chat.postMessage");

type Method = "GET" | "POST" | "PATCH" | "DELETE" | "PUT";
const call = (method: Method, cookie: string, url: string, payload?: object) => app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
const as = (who: Who, fixture = a) => ({
  get: (url: string) => call("GET", fixture.cookie[who], url),
  post: (url: string, payload?: object) => call("POST", fixture.cookie[who], url, payload ?? {}),
  put: (url: string, payload: object) => call("PUT", fixture.cookie[who], url, payload),
  patch: (url: string, payload: object) => call("PATCH", fixture.cookie[who], url, payload),
  delete: (url: string) => call("DELETE", fixture.cookie[who], url),
});

const send = (secret: string, payload: object) => app.inject({ method: "POST", url: "/v1/app-events", headers: { authorization: `Bearer ${secret}` }, payload });
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

/** One alert as Grafana sends it. */
function grafana(status: "firing" | "resolved", options: { fingerprint?: string; startsAt?: string; endsAt?: string; title?: string; severity?: string; service?: string } = {}) {
  return {
    receiver: "logasupport",
    status,
    externalURL: "https://grafana.example.com",
    alerts: [
      {
        status,
        labels: { alertname: "HoistOverload", severity: options.severity ?? "critical", service: options.service ?? "hoist-7", env: "production", site: "Quarry North" },
        annotations: { summary: options.title ?? "Hoist 7 load above safe limit", description: "Load cell reads 112% for 5 minutes." },
        startsAt: options.startsAt ?? minutesAgo(20),
        endsAt: options.endsAt ?? "0001-01-01T00:00:00Z",
        generatorURL: "https://grafana.example.com/alerting/grafana/abc/view",
        fingerprint: options.fingerprint ?? "hoist7overload",
      },
    ],
  };
}

async function channelNamed(who: Who, name: string, extra: object = {}): Promise<string> {
  const made = await as(who).post("/v1/agent/channels", { name, ...extra });
  assert.equal(made.statusCode, 201, made.body);
  return made.json().id;
}
async function connect(input: object, fixture = a): Promise<{ id: string; secret: string }> {
  const made = await as("admin", fixture).post("/v1/admin/integrations", input);
  assert.equal(made.statusCode, 201, made.body);
  return made.json();
}
interface Post {
  id: string;
  body: string | null;
  author_name: string | null;
  app: { name: string; icon: string } | null;
  app_event: string | null;
  via_slack: boolean;
  reply_count: number;
  record: { type: string; visible: boolean } | null;
  alert: { id: string; status: string; title: string; severity: string; service: string | null; environment: string | null; labels: Record<string, string>; source_url: string | null; acknowledged_by: string | null; owner_name: string | null } | null;
}
const postsIn = async (who: Who, channelId: string): Promise<Post[]> => (await as(who).get(`/v1/agent/channels/${channelId}/posts`)).json().posts;
const thread = async (who: Who, postId: string): Promise<{ post: Post; replies: Post[] }> => (await as(who).get(`/v1/agent/posts/${postId}`)).json();
const alertsFor = async (who: Who, state = "all"): Promise<{ id: string; title: string; status: string }[]> => (await as(who).get(`/v1/agent/alerts?state=${state}`)).json().alerts;
const deliveries = async (integrationId: string): Promise<{ id: string; outcome: string; detail: string | null; can_replay: boolean }[]> =>
  (await as("admin").get(`/v1/admin/integrations/${integrationId}/deliveries`)).json().deliveries;
const history = async (who: Who, alertId: string): Promise<string[]> => ((await as(who).get(`/v1/agent/alerts/${alertId}`)).json().history as { kind: string }[]).map((entry) => entry.kind).reverse();
const count = async (sql: string, values: unknown[]) => Number((await ownerPool.query<{ n: string }>(sql, values)).rows[0]!.n);

async function ticket(fixture: Fixture, subject: string): Promise<{ id: string; reference: string }> {
  const created = await app.inject({
    method: "POST",
    url: "/v1/tickets",
    headers: { authorization: `Bearer ${fixture.apiKey}`, "idempotency-key": unique() },
    payload: { customer: { external_user_id: `user-${unique()}`, email: `${unique()}@example.com`, name: "Ada Customer" }, subject, body: "My order has not moved since Monday." },
  });
  assert.equal(created.statusCode, 201, created.body);
  return created.json();
}

async function provision(label: string): Promise<Fixture> {
  const suffix = unique();
  const slug = `alerts-${label}-${suffix}`;
  const people: Who[] = ["admin", "tunde", "eng", "kemi"];
  const email = {} as Record<Who, string>;
  for (const who of people) email[who] = `${who}-${suffix}@alerts.test`;
  const apiKey = `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`;
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Alerts ${label}`,
    ticketPrefix: label === "a" ? "ALA" : "ALB",
    staff: people.map((who) => ({ email: email[who], displayName: who, role: who === "admin" ? ("admin" as const) : ("agent" as const), password: PASSWORD })),
    teams: [
      { name: "Fulfilment", members: [email.eng] },
      { name: "General", isFallback: true, members: [email.tunde, email.kemi] },
    ],
    application: { name: "App", slug: "app", contextFields: [] },
    sandboxApiKey: apiKey,
    secretsKey: requireEnv("SECRETS_KEY"),
  });
  const cookie = {} as Record<Who, string>;
  const id = {} as Record<Who, string>;
  for (const who of people) {
    const entered = await app.inject({ method: "POST", url: "/v1/staff/sessions", payload: { workspace: slug, email: email[who], password: PASSWORD } });
    assert.equal(entered.statusCode, 204, entered.body);
    cookie[who] = `lxp_staff=${entered.cookies.find((entry) => entry.name === "lxp_staff")!.value}`;
    id[who] = provisioned.memberships[email[who]]!;
  }
  return { ...provisioned, slug, apiKey, cookie, id, email };
}

before(async () => {
  config = {
    ...loadConfig(),
    rateLimits: { global: 100_000, signIn: 100_000, createTicket: 100_000, portalSignIn: 100_000, upload: 100_000, signup: 100_000, ai: 100_000, appEvents: 100_000 },
  };
  ownerPool = createPool(requireEnv("DATABASE_OWNER_URL"));
  appPool = createPool(requireEnv("DATABASE_APP_URL"));
  app = await buildApp(appPool, config, { slackFetch });
  a = await provision("a");
  b = await provision("b");
});

after(async () => {
  await app?.close();
  await appPool?.end();
  await ownerPool?.end();
});

describe("Hoist Operator Alerts, with Slack disconnected", () => {
  let channel: string;
  let hoist: { id: string; secret: string };
  let alertId: string;
  const fired = minutesAgo(20);
  const recovered = minutesAgo(5);

  before(async () => {
    channel = await channelNamed("admin", "hoist-operators");
    hoist = await connect({ kind: "monitoring", name: "Hoist Operator Alerts", icon: "grafana", channel_ids: [channel] });
  });

  test("the secret is shown once, and never again", async () => {
    assert.match(hoist.secret, /^lxp_in_/);
    const seen = await as("admin").get(`/v1/admin/integrations/${hoist.id}`);
    assert.equal(seen.statusCode, 200);
    assert.ok(!seen.body.includes(hoist.secret));
    assert.equal(seen.json().health, "quiet");
    assert.equal(seen.json().default_channel_id, channel);
  });

  test("a firing event opens one alert conversation, sent by the app and marked as one", async () => {
    const sent = await send(hoist.secret, grafana("firing", { startsAt: fired }));
    assert.equal(sent.statusCode, 202, sent.body);
    assert.equal(sent.json().outcome, "accepted");
    alertId = sent.json().results[0].alert_id;

    const posts = await postsIn("tunde", channel);
    assert.equal(posts.length, 1);
    const card = posts[0]!;
    assert.deepEqual(card.app, { id: hoist.id, name: "Hoist Operator Alerts", icon: "grafana" });
    assert.equal(card.author_name, null, "no person wrote it");
    assert.equal(card.alert!.status, "firing");
    assert.equal(card.alert!.title, "Hoist 7 load above safe limit");
    assert.deepEqual([card.alert!.severity, card.alert!.service, card.alert!.environment], ["critical", "hoist-7", "production"]);
    // The technical labels, for "Show details", and the way back to the source.
    assert.equal(card.alert!.labels.site, "Quarry North");
    assert.equal(card.alert!.labels.description, "Load cell reads 112% for 5 minutes.");
    assert.equal(card.alert!.source_url, "https://grafana.example.com/alerting/grafana/abc/view");
  });

  test("the same event sent again changes nothing", async () => {
    const again = await send(hoist.secret, grafana("firing", { startsAt: fired }));
    assert.equal(again.statusCode, 202, "the sender did nothing wrong, and is not asked to try again");
    assert.equal(again.json().outcome, "duplicate");
    assert.equal((await postsIn("tunde", channel)).length, 1);
    assert.equal((await alertsFor("tunde")).length, 1);
    assert.deepEqual(await history("tunde", alertId), ["fired"]);
  });

  test("its recovery is a visible update in the same conversation", async () => {
    const sent = await send(hoist.secret, grafana("resolved", { startsAt: fired, endsAt: recovered }));
    assert.equal(sent.json().outcome, "accepted");
    assert.equal(sent.json().results[0].alert_id, alertId);

    const posts = await postsIn("tunde", channel);
    assert.equal(posts.length, 1, "still one conversation");
    assert.equal(posts[0]!.alert!.status, "resolved");
    assert.equal(posts[0]!.reply_count, 1);
    const { replies } = await thread("tunde", posts[0]!.id);
    assert.deepEqual(replies.map((reply) => [reply.app_event, reply.body, reply.app?.name]), [["resolved", "Resolved.", "Hoist Operator Alerts"]]);
  });

  test("an older event that arrives late cannot undo the recovery, and the history keeps all of it", async () => {
    // A second firing that Grafana sent before the recovery, held up on the way.
    const late = await send(hoist.secret, grafana("firing", { startsAt: minutesAgo(12) }));
    assert.equal(late.statusCode, 202);
    assert.equal(late.json().outcome, "late");
    const posts = await postsIn("tunde", channel);
    assert.equal(posts[0]!.alert!.status, "resolved");
    assert.equal(posts[0]!.reply_count, 1, "nothing new was said in the channel");
    assert.deepEqual(await history("tunde", alertId), ["fired", "resolved", "late"]);
    // And the recovery sent again is, like the firing, known.
    assert.equal((await send(hoist.secret, grafana("resolved", { startsAt: fired, endsAt: recovered }))).json().outcome, "duplicate");

    assert.deepEqual((await deliveries(hoist.id)).map((entry) => entry.outcome).reverse(), ["accepted", "duplicate", "accepted", "late", "duplicate"]);
    assert.equal((await as("admin").get(`/v1/admin/integrations/${hoist.id}`)).json().health, "healthy");
  });

  test("none of it needed Slack", async () => {
    assert.equal(await count("SELECT count(*) AS n FROM slack_messages WHERE workspace_id = $1", [a.workspaceId]), 0);
    assert.equal(posted().length, 0);
  });

  test("when it fires again later, the same conversation is reopened and must be acknowledged afresh", async () => {
    const back = await send(hoist.secret, grafana("firing", { startsAt: minutesAgo(1) }));
    assert.equal(back.json().outcome, "accepted");
    assert.equal(back.json().results[0].alert_id, alertId);
    const posts = await postsIn("tunde", channel);
    assert.equal(posts.length, 1);
    assert.equal(posts[0]!.alert!.status, "firing");
    assert.deepEqual((await thread("tunde", posts[0]!.id)).replies.map((reply) => reply.app_event), ["resolved", "reopened"]);
    assert.deepEqual(await history("tunde", alertId), ["fired", "resolved", "late", "reopened"]);
  });

  test("a teammate acknowledges it, discusses it in the thread, and it is handed to someone", async () => {
    const acknowledged = await as("tunde").post(`/v1/agent/alerts/${alertId}/acknowledge`);
    assert.equal(acknowledged.statusCode, 200, acknowledged.body);
    assert.equal(acknowledged.json().acknowledged_by, "tunde");
    // Twice is once.
    await as("tunde").post(`/v1/agent/alerts/${alertId}/acknowledge`);
    assert.equal((await history("tunde", alertId)).filter((kind) => kind === "acknowledged").length, 1);

    const card = (await postsIn("tunde", channel))[0]!;
    const said = await as("kemi").post(`/v1/agent/channels/${channel}/posts`, { body: "Operator confirms the load cell was recalibrated.", parent_id: card.id });
    assert.equal(said.statusCode, 201, said.body);

    assert.equal((await as("tunde").put(`/v1/agent/alerts/${alertId}/owner`, { membership_id: a.id.eng })).statusCode, 200);
    // The owner is told in their own Activity, by a line that leads to this alert. The alert is not copied.
    const items = (await as("eng").get("/v1/agent/activity?filter=assigned")).json().items as { kind: string; where: { type: string; alert_id: string; title: string } | null }[];
    assert.deepEqual(items.map((item) => [item.kind, item.where?.type, item.where?.alert_id]), [["assigned", "alert", alertId]]);
    assert.equal((await alertsFor("eng", "mine")).length, 1);

    const { replies } = await thread("tunde", card.id);
    assert.deepEqual(replies.map((reply) => [reply.app_event, reply.author_name]).slice(2), [["acknowledged", "tunde"], [null, "kemi"], ["assigned", "tunde"]]);
  });

  test("someone who may only read cannot act on an alert", async () => {
    const role = await as("admin").post("/v1/admin/roles", { name: `Reader ${unique()}`, permissions: ["requests.work"] });
    assert.equal(role.statusCode, 201, role.body);
    assert.equal((await as("admin").patch(`/v1/admin/members/${a.id.kemi}`, { custom_role_id: role.json().id })).statusCode, 204);
    assert.equal((await as("kemi").post(`/v1/agent/alerts/${alertId}/close`)).statusCode, 403);
    assert.equal((await as("kemi").get(`/v1/agent/alerts/${alertId}`)).statusCode, 200);
    assert.equal((await as("admin").patch(`/v1/admin/members/${a.id.kemi}`, { custom_role_id: null })).statusCode, 204);
  });

  test("it can be closed by hand, and the source saying it is over afterwards changes nothing", async () => {
    assert.equal((await as("eng").post(`/v1/agent/alerts/${alertId}/close`)).json().status, "resolved");
    assert.equal((await send(hoist.secret, grafana("resolved", { startsAt: minutesAgo(1), endsAt: new Date().toISOString() }))).json().outcome, "duplicate");
    assert.equal((await alertsFor("tunde", "open")).length, 0);
  });
});

describe("who an app is, and where it may post", () => {
  test("a wrong secret is refused, and another workspace's secret reaches only its own workspace", async () => {
    assert.equal((await send("lxp_in_wrong", grafana("firing"))).statusCode, 401);
    assert.equal((await app.inject({ method: "POST", url: "/v1/app-events", payload: grafana("firing") })).statusCode, 401);

    const theirs = await connect({ kind: "monitoring", name: "Grafana" }, b);
    const sent = await send(theirs.secret, grafana("firing", { fingerprint: `b-${unique()}` }));
    assert.equal(sent.statusCode, 202);
    assert.equal((await alertsFor("admin")).some((alert) => alert.id === sent.json().results[0].alert_id), false);
    assert.equal((await as("admin").get(`/v1/admin/integrations/${theirs.id}`)).statusCode, 404);
    assert.equal((await as("admin").get(`/v1/agent/alerts/${sent.json().results[0].alert_id}`)).statusCode, 404);
    // No channel was chosen: the alert exists, and is posted nowhere.
    assert.equal((await as("admin", b).get(`/v1/agent/alerts/${sent.json().results[0].alert_id}`)).json().channel_id, null);
  });

  test("only someone who manages integrations connects an app, and Basic authentication carries the secret too", async () => {
    assert.equal((await as("tunde").post("/v1/admin/integrations", { kind: "monitoring", name: "Sneaky" })).statusCode, 403);
    assert.equal((await as("tunde").get("/v1/admin/integrations")).statusCode, 403);
    const made = await connect({ kind: "monitoring", name: `Basic ${unique()}` });
    const sent = await app.inject({
      method: "POST",
      url: "/v1/app-events",
      headers: { authorization: `Basic ${Buffer.from(`grafana:${made.secret}`).toString("base64")}` },
      payload: grafana("firing", { fingerprint: unique() }),
    });
    assert.equal(sent.statusCode, 202, sent.body);
    assert.equal((await as("admin").post("/v1/admin/integrations", { kind: "monitoring", name: made.id })).statusCode, 201);
  });

  test("a new secret works at once; the old one keeps working for a day unless it is ended", async () => {
    const made = await connect({ kind: "monitoring", name: `Rotating ${unique()}` });
    const rotated = await as("admin").post(`/v1/admin/integrations/${made.id}/rotate`);
    assert.equal(rotated.statusCode, 200, rotated.body);
    const fresh = rotated.json().secret as string;
    assert.notEqual(fresh, made.secret);
    assert.equal(rotated.json().old_secret_still_works, true);
    assert.equal((await send(fresh, grafana("firing", { fingerprint: unique() }))).statusCode, 202);
    assert.equal((await send(made.secret, grafana("firing", { fingerprint: unique() }))).statusCode, 202);
    const ended = await as("admin").post(`/v1/admin/integrations/${made.id}/rotate`, { end_old_now: true });
    assert.equal((await send(fresh, grafana("firing"))).statusCode, 401);
    assert.equal((await send(made.secret, grafana("firing"))).statusCode, 401);
    assert.equal((await send(ended.json().secret, grafana("firing", { fingerprint: unique() }))).statusCode, 202);
  });

  test("what cannot be read, and what a turned-off app sends, is refused and kept for the administrator to see", async () => {
    const made = await connect({ kind: "monitoring", name: `Careless ${unique()}` });
    const empty = await send(made.secret, { alerts: [] });
    assert.equal(empty.statusCode, 422, empty.body);
    assert.equal(empty.json().error.code, "not_understood");
    let seen = await as("admin").get(`/v1/admin/integrations/${made.id}`);
    assert.deepEqual([seen.json().health, seen.json().last_failure], ["failing", "The request held no alerts."]);

    assert.equal((await as("admin").patch(`/v1/admin/integrations/${made.id}`, { enabled: false })).json().enabled, false);
    const off = await send(made.secret, grafana("firing", { fingerprint: unique() }));
    assert.equal(off.statusCode, 422);
    assert.equal((await deliveries(made.id))[0]!.detail, "This app is turned off.");
    seen = await as("admin").get(`/v1/admin/integrations/${made.id}`);
    assert.equal(seen.json().health, "off");
  });

  test("an app posts only to the channels it was given, and a plain message carries its name", async () => {
    const allowed = await channelNamed("admin", `deploys-${unique()}`);
    const other = await channelNamed("admin", `other-${unique()}`);
    const otherName = (await as("admin").get(`/v1/agent/channels/${other}`)).json().name as string;
    const made = await connect({ kind: "events", name: `Deploy bot ${unique()}`, icon: "code", channel_ids: [allowed] });

    assert.equal((await send(made.secret, { text: "Release 4.2.1 is live." })).json().outcome, "accepted");
    const there = await postsIn("tunde", allowed);
    assert.deepEqual([there[0]!.body, there[0]!.app?.icon, there[0]!.app_event, there[0]!.alert], ["Release 4.2.1 is live.", "code", "message", null]);

    const elsewhere = await send(made.secret, { text: "Trying the wrong door.", channel: otherName });
    assert.equal(elsewhere.json().outcome, "ignored");
    assert.equal((await postsIn("tunde", other)).length, 0);
    // The usual channel cannot be set to one it may not post to.
    assert.equal((await as("admin").patch(`/v1/admin/integrations/${made.id}`, { default_channel_id: other })).json().default_channel_id, null);

    const tested = await as("admin").post(`/v1/admin/integrations/${made.id}/test`);
    assert.deepEqual([tested.json().posted, (await deliveries(made.id))[0]!.outcome], [false, "test"]);
  });

  test("an alert posted to a private channel is seen by its members only, everywhere", async () => {
    const closed = await channelNamed("admin", `security-${unique()}`, { visibility: "private", member_ids: [a.id.eng] });
    const made = await connect({ kind: "monitoring", name: `Vault ${unique()}`, channel_ids: [closed] });
    const sent = await send(made.secret, grafana("firing", { fingerprint: unique(), title: "Vault seal broken" }));
    const id = sent.json().results[0].alert_id as string;

    assert.equal((await as("eng").get(`/v1/agent/alerts/${id}`)).statusCode, 200);
    assert.equal((await as("tunde").get(`/v1/agent/alerts/${id}`)).statusCode, 404);
    assert.ok(!(await as("tunde").get("/v1/agent/alerts?state=all")).body.includes("Vault seal broken"));
    assert.equal((await as("tunde").post(`/v1/agent/alerts/${id}/acknowledge`)).statusCode, 404);
    // Owning it is not a way into the channel.
    const handed = await as("eng").put(`/v1/agent/alerts/${id}/owner`, { membership_id: a.id.tunde });
    assert.equal(handed.statusCode, 422);
    assert.equal(handed.json().error.code, "cannot_see_alert");
    // The count beside "Alerts" does not give it away either.
    const before = (await as("tunde").get("/v1/agent/alerts/unacknowledged")).json().unacknowledged as number;
    const beforeEng = (await as("eng").get("/v1/agent/alerts/unacknowledged")).json().unacknowledged as number;
    assert.equal(beforeEng, before + 1);
  });
});

describe("a retail incident, from an application's own events", () => {
  let channel: string;
  let warehouse: { id: string; secret: string };
  let ruleId: string;
  let alertId: string;
  let incidentId: string;
  const failed = (order: string, site = "Lagos", id = unique(), at = new Date().toISOString()) => ({ event: "shipment.sync_failed", id, occurred_at: at, fields: { warehouse: site, order_id: order, carrier_password: "never-kept" } });

  before(async () => {
    channel = await channelNamed("admin", `fulfilment-${unique()}`, { team_id: a.teams.Fulfilment });
    warehouse = await connect({ kind: "events", name: "Warehouse", icon: "truck", channel_ids: [channel], allowed_events: ["shipment.sync_failed", "shipment.sync_recovered"], allowed_fields: ["warehouse", "order_id"] });
    const rule = await as("admin").post(`/v1/admin/integrations/${warehouse.id}/rules`, {
      name: "Shipments failing to synchronise",
      event: "shipment.sync_failed",
      group_by: ["warehouse"],
      threshold: 3,
      window_minutes: 10,
      severity: "high",
      title: "{count} shipments failed to synchronise at {warehouse}",
      resolve_event: "shipment.sync_recovered",
    });
    assert.equal(rule.statusCode, 201, rule.body);
    ruleId = rule.json().rules[0].id;
  });

  test("repeated failures become one grouped alert, once there are enough of them", async () => {
    assert.equal((await send(warehouse.secret, failed("ORD-1"))).json().outcome, "accepted");
    assert.equal((await send(warehouse.secret, failed("ORD-2"))).json().outcome, "accepted");
    assert.equal((await postsIn("eng", channel)).length, 0, "two is not yet three");
    // An event this app was not said to send is not counted, or kept.
    assert.equal((await send(warehouse.secret, { event: "inventory.low", fields: { warehouse: "Lagos" } })).json().outcome, "ignored");
    // Another warehouse is another matter.
    await send(warehouse.secret, failed("ORD-9", "Abuja"));

    const third = await send(warehouse.secret, failed("ORD-3"));
    alertId = third.json().results[0].alert_id;
    assert.ok(alertId);
    const posts = await postsIn("eng", channel);
    assert.equal(posts.length, 1);
    assert.deepEqual([posts[0]!.alert!.title, posts[0]!.alert!.severity, posts[0]!.app?.name], ["3 shipments failed to synchronise at Lagos", "high", "Warehouse"]);

    // More of the same join it; they do not open another.
    const fourth = await send(warehouse.secret, failed("ORD-4"));
    assert.equal(fourth.json().results[0].alert_id, alertId);
    assert.equal((await postsIn("eng", channel)).length, 1);
    assert.equal((await alertsFor("eng", "open")).filter((alert) => alert.title.includes("Lagos")).length, 1);
  });

  test("the alert shows the events that triggered it, holding only the fields the workspace asked to keep", async () => {
    const seen = (await as("eng").get(`/v1/agent/alerts/${alertId}`)).json();
    assert.equal(seen.rule_name, "Shipments failing to synchronise");
    assert.deepEqual((seen.triggers as { fields: { order_id: string } }[]).map((trigger) => trigger.fields.order_id).sort(), ["ORD-1", "ORD-2", "ORD-3", "ORD-4"]);
    assert.ok(!JSON.stringify(seen).includes("never-kept"));
    assert.equal(await count("SELECT count(*) AS n FROM app_events WHERE integration_id = $1 AND fields ? 'carrier_password'", [warehouse.id]), 0);
  });

  test("replaying a delivery, or a batch sent twice, produces one logical action", async () => {
    const batch = { events: [failed("ORD-5", "Lagos", "evt-5"), failed("ORD-6", "Lagos", "evt-6")] };
    assert.equal((await send(warehouse.secret, batch)).json().outcome, "accepted");
    assert.equal((await send(warehouse.secret, batch)).json().outcome, "duplicate");

    const list = await deliveries(warehouse.id);
    const first = list.filter((entry) => entry.outcome === "accepted" && entry.can_replay).at(-1)!;
    const replayed = await as("admin").post(`/v1/admin/integrations/${warehouse.id}/deliveries/${first.id}/replay`);
    assert.equal(replayed.statusCode, 200, replayed.body);
    assert.equal(replayed.json().outcome, "duplicate");
    assert.equal((await as("tunde").post(`/v1/admin/integrations/${warehouse.id}/deliveries/${first.id}/replay`)).statusCode, 403);

    assert.equal((await postsIn("eng", channel)).length, 1);
    assert.equal(await count("SELECT count(*) AS n FROM alerts WHERE integration_id = $1 AND fingerprint LIKE '%Lagos'", [warehouse.id]), 1);
    assert.equal(await count("SELECT count(*) AS n FROM app_events WHERE alert_id = $1", [alertId]), 6);
    // What was sent can be looked at.
    assert.equal((await as("admin").get(`/v1/admin/integrations/${warehouse.id}/deliveries/${first.id}`)).json().payload.event, "shipment.sync_failed");
  });

  test("Fulfilment acknowledges it and makes an incident of it: a lead, a channel, and the alert tied to both", async () => {
    assert.equal((await as("eng").post(`/v1/agent/alerts/${alertId}/acknowledge`)).statusCode, 200);
    const made = await as("eng").post(`/v1/agent/alerts/${alertId}/incident`, { title: "Lagos shipments not synchronising" });
    assert.equal(made.statusCode, 201, made.body);
    const incident = made.json();
    incidentId = incident.id;
    assert.deepEqual([incident.lead_name, incident.alerts, incident.linked_alerts[0].id], ["eng", 1, alertId]);
    assert.match(incident.channel.name, /^inc-lagos-shipments-not-synchron/);
    assert.deepEqual((incident.updates as { kind: string; body: string }[]).map((update) => update.kind), ["system", "system"]);

    // Asked again, it is not made twice.
    assert.equal((await as("eng").post(`/v1/agent/alerts/${alertId}/incident`)).statusCode, 409);
    assert.equal((await as("eng").post(`/v1/agent/incidents/${incidentId}/channel`)).json().id, incident.channel.id);

    // The alert's conversation points at the incident, and the incident's channel does too.
    const { replies } = await thread("eng", (await postsIn("eng", channel))[0]!.id);
    assert.deepEqual(replies.at(-1)!.record, { type: "incident", id: incidentId, visible: true, title: "Lagos shipments not synchronising", status: "investigating", desk: "customer" });
    assert.equal((await as("eng").get(`/v1/agent/alerts/${alertId}`)).json().incident.id, incidentId);
    assert.equal((await postsIn("eng", incident.channel.id))[0]!.record!.type, "incident");
  });

  test("affected orders are linked, the team records a decision, and only the lead publishes to customers", async () => {
    const one = await ticket(a, "Where is my order ORD-1?");
    const two = await ticket(a, "Order ORD-3 stuck");
    for (const request of [one, two]) assert.equal((await as("eng").put(`/v1/agent/incidents/${incidentId}/tickets/${request.id}`, {})).statusCode, 204);

    const decided = await as("tunde").post(`/v1/agent/incidents/${incidentId}/updates`, { body: "Re-run the sync from the carrier's side at 14:00.", audience: "team", kind: "decision" });
    assert.equal(decided.statusCode, 201, decided.body);
    assert.equal(await count("SELECT count(*) AS n FROM messages WHERE ticket_id = ANY ($1::uuid[]) AND body LIKE 'Re-run the sync%'", [[one.id, two.id]]), 0, "a decision stays with the team");

    const notLead = await as("tunde").post(`/v1/agent/incidents/${incidentId}/updates`, { body: "We are on it.", audience: "customers" });
    assert.equal(notLead.statusCode, 403);
    assert.equal(notLead.json().error.code, "lead_only");

    const published = await as("eng").post(`/v1/agent/incidents/${incidentId}/updates`, { body: "Your order is delayed by a fault on our side. It will ship tomorrow.", audience: "customers", status: "identified" });
    assert.equal(published.statusCode, 201, published.body);
    assert.equal(published.json().updates[0].sent_to, 2);
    assert.equal(await count("SELECT count(*) AS n FROM messages WHERE ticket_id = ANY ($1::uuid[]) AND visibility = 'public' AND body LIKE 'Your order is delayed%'", [[one.id, two.id]]), 2);
    // From a linked request, the incident is in view.
    assert.equal((await as("tunde").get(`/v1/agent/tickets/${one.id}`)).json().incident.id, incidentId);
    // The lead can be changed, and the new lead is told.
    assert.equal((await as("eng").put(`/v1/agent/incidents/${incidentId}/lead`, { membership_id: a.id.tunde })).json().lead_name, "tunde");
    const told = (await as("tunde").get("/v1/agent/activity?filter=assigned")).json().items as { where: { type: string; incident_id: string } | null }[];
    assert.ok(told.some((item) => item.where?.type === "incident" && item.where.incident_id === incidentId));
  });

  test("the event that says it is over resolves the alert, and a rule can be changed without code", async () => {
    const over = await send(warehouse.secret, { event: "shipment.sync_recovered", fields: { warehouse: "Lagos" } });
    assert.equal(over.json().results[0].alert_id, alertId);
    assert.equal((await as("eng").get(`/v1/agent/alerts/${alertId}`)).json().status, "resolved");
    // The same recovery again finds nothing firing.
    await send(warehouse.secret, { event: "shipment.sync_recovered", fields: { warehouse: "Lagos" }, id: unique() });
    assert.equal((await history("eng", alertId)).filter((kind) => kind === "resolved").length, 1);

    const changed = await as("admin").put(`/v1/admin/integrations/${warehouse.id}/rules/${ruleId}`, {
      name: "Shipments failing to synchronise", event: "shipment.sync_failed", group_by: ["warehouse"], threshold: 50, window_minutes: 5, severity: "critical", title: "{count} failed at {warehouse}", quiet_minutes: 15,
    });
    assert.deepEqual([changed.json().rules[0].threshold, changed.json().rules[0].severity], [50, "critical"]);
    assert.equal((await as("admin").post(`/v1/admin/integrations/${warehouse.id}/rules`, { name: "Elsewhere", event: "x", title: "x", channel_id: await channelNamed("admin", `nope-${unique()}`) })).statusCode, 422);
  });

  test("an alert whose events stop coming resolves by itself after the quiet time", async () => {
    const made = await connect({ kind: "events", name: `Quiet ${unique()}`, channel_ids: [channel] });
    await as("admin").post(`/v1/admin/integrations/${made.id}/rules`, { name: "Any failure", event: "job.failed", threshold: 1, window_minutes: 5, title: "A job failed", quiet_minutes: 10 });
    const sent = await send(made.secret, { event: "job.failed", fields: {} });
    const id = sent.json().results[0].alert_id as string;
    await tendAlerts(appPool);
    assert.equal((await as("eng").get(`/v1/agent/alerts/${id}`)).json().status, "firing");
    await ownerPool.query("UPDATE alerts SET last_event_at = now() - interval '11 minutes', fired_at = now() - interval '11 minutes' WHERE id = $1", [id]);
    await tendAlerts(appPool);
    assert.equal((await as("eng").get(`/v1/agent/alerts/${id}`)).json().status, "resolved");
    await tendAlerts(appPool);
    assert.equal((await history("eng", id)).filter((kind) => kind === "resolved").length, 1);
  });
});

describe("planned work and escalation", () => {
  test("an alert during planned work is kept and nobody is told, until the work ends with it still firing", async () => {
    const channel = await channelNamed("admin", `infra-${unique()}`);
    const made = await connect({ kind: "monitoring", name: `Infra ${unique()}`, channel_ids: [channel] });
    const planned = await as("admin").post(`/v1/admin/integrations/${made.id}/maintenance`, { starts_at: minutesAgo(5), ends_at: new Date(Date.now() + 3_600_000).toISOString(), reason: "Database upgrade" });
    assert.equal(planned.statusCode, 201, planned.body);
    assert.equal(planned.json().maintenance[0].active, true);

    const sent = await send(made.secret, grafana("firing", { fingerprint: unique(), title: "Database unreachable" }));
    assert.equal(sent.json().outcome, "suppressed");
    const id = sent.json().results[0].alert_id as string;
    assert.equal((await postsIn("tunde", channel)).length, 0);
    assert.equal((await alertsFor("tunde", "open")).some((alert) => alert.id === id), false);
    assert.equal((await alertsFor("tunde", "suppressed")).some((alert) => alert.id === id), true);

    await tendAlerts(appPool);
    assert.equal((await postsIn("tunde", channel)).length, 0, "the work is still going on");
    assert.equal((await as("admin").delete(`/v1/admin/integrations/${made.id}/maintenance/${planned.json().maintenance[0].id}`)).statusCode, 200);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await tendAlerts(appPool);
    const posts = await postsIn("tunde", channel);
    assert.equal(posts.length, 1);
    assert.equal(posts[0]!.alert!.title, "Database unreachable");
    assert.deepEqual(await history("tunde", id), ["fired", "announced"]);
  });

  test("an alert nobody acknowledges is escalated, once, to the person named or the queue's escalation contact", async () => {
    const channel = await channelNamed("admin", `ops-${unique()}`, { team_id: a.teams.Fulfilment });
    assert.equal((await as("admin").put(`/v1/admin/queues/${a.teams.Fulfilment}/lead`, { membership_id: a.id.kemi })).statusCode, 204);
    const made = await connect({ kind: "monitoring", name: `Ops ${unique()}`, channel_ids: [channel], escalate_after_minutes: 15 });
    const id = (await send(made.secret, grafana("firing", { fingerprint: unique(), startsAt: minutesAgo(2) }))).json().results[0].alert_id as string;
    const acked = (await send(made.secret, grafana("firing", { fingerprint: unique(), startsAt: minutesAgo(2) }))).json().results[0].alert_id as string;
    await as("tunde").post(`/v1/agent/alerts/${acked}/acknowledge`);

    await tendAlerts(appPool);
    assert.deepEqual(await history("tunde", id), ["fired"], "not yet");
    await ownerPool.query("UPDATE alerts SET fired_at = now() - interval '16 minutes' WHERE id = ANY ($1::uuid[])", [[id, acked]]);
    await tendAlerts(appPool);
    await tendAlerts(appPool);
    assert.deepEqual(await history("tunde", id), ["fired", "escalated"]);
    assert.deepEqual(await history("tunde", acked), ["fired", "acknowledged"], "someone is already on it");

    const told = (await as("kemi").get("/v1/agent/activity?filter=unread")).json().items as { kind: string; where: { type: string; alert_id: string } | null }[];
    assert.deepEqual(told.filter((item) => item.where?.type === "alert").map((item) => [item.kind, item.where!.alert_id]), [["escalation", id]]);
    const card = (await postsIn("tunde", channel)).find((post) => post.alert!.id === id)!;
    assert.match((await thread("tunde", card.id)).replies[0]!.body!, /^Nobody has acknowledged this in 15 minutes\. Escalated to kemi\.$/);
  });
});

describe("Slack", () => {
  let channel: string;
  let made: { id: string; secret: string };
  let alertId: string;
  const fingerprint = `slack-${unique()}`;
  const fired = minutesAgo(10);
  const deliver = (messageId: string, options: { maxAttempts?: number } = {}) =>
    deliverSlackMessage(appPool, { secretsKey: config.secretsKey, webOrigin: "https://desk.example.com", fetch: slackFetch, apiBase: "https://slack.test/api", ...options }, { workspaceId: a.workspaceId, messageId });
  const queued = async () =>
    (await ownerPool.query<{ id: string; status: string; kind: string; slack_ts: string | null; root_id: string | null; last_error: string | null }>(
      "SELECT id::text AS id, status, kind, slack_ts, root_id::text AS root_id, last_error FROM slack_messages WHERE workspace_id = $1 ORDER BY id", [a.workspaceId])).rows;
  const fromSlack = (path: "events" | "interactions", body: string, type: string, secret = SIGNING_SECRET, workspace = a.workspaceId) => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    return app.inject({ method: "POST", url: `/v1/slack/${workspace}/${path}`, headers: { "content-type": type, "x-slack-request-timestamp": timestamp, "x-slack-signature": signSlackRequest(secret, timestamp, body) }, payload: body });
  };

  before(async () => {
    channel = await channelNamed("admin", `slack-alerts-${unique()}`);
    made = await connect({ kind: "monitoring", name: `Slack source ${unique()}`, channel_ids: [channel] });
    slackUsers.set("UTUNDE", a.email.tunde);
    slackUsers.set("USTRANGER", "nobody@elsewhere.test");
  });

  test("an administrator connects Slack; a token Slack refuses is not kept, and neither secret is ever shown", async () => {
    slackNext.set("auth.test", { ok: false, error: "invalid_auth" });
    const refused = await as("admin").put("/v1/admin/slack", { bot_token: BOT_TOKEN, signing_secret: SIGNING_SECRET });
    assert.equal(refused.statusCode, 422, refused.body);
    assert.equal((await as("admin").get("/v1/admin/slack")).json().connection, null);

    assert.equal((await as("tunde").put("/v1/admin/slack", { bot_token: BOT_TOKEN, signing_secret: SIGNING_SECRET })).statusCode, 403);
    assert.equal((await as("admin").put("/v1/admin/slack", { bot_token: BOT_TOKEN, signing_secret: SIGNING_SECRET })).statusCode, 204);
    const seen = await as("admin").get("/v1/admin/slack");
    assert.equal(seen.json().connection.team_name, "Test Co");
    assert.ok(!seen.body.includes(BOT_TOKEN) && !seen.body.includes(SIGNING_SECRET));
    assert.match(seen.json().events_url, new RegExp(`/v1/slack/${a.workspaceId}/events$`));
    const stored = await ownerPool.query<{ bot_token_ciphertext: string }>("SELECT bot_token_ciphertext FROM slack_connections WHERE workspace_id = $1", [a.workspaceId]);
    assert.ok(!stored.rows[0]!.bot_token_ciphertext.includes(BOT_TOKEN));

    assert.equal((await as("admin").post("/v1/admin/slack/routes", { event: "alert", slack_channel_id: "not a channel" })).statusCode, 400);
    assert.equal((await as("admin").post("/v1/admin/slack/routes", { event: "alert", min_severity: "high", slack_channel_id: "C0ALERTS", slack_channel_name: "#ops-alerts" })).statusCode, 201);
  });

  test("an alert is sent once, however often the event or the job is repeated, and its recovery is a reply under it", async () => {
    // Below the route's floor: not sent.
    await send(made.secret, grafana("firing", { fingerprint: unique(), severity: "info", startsAt: fired }));
    assert.equal((await queued()).length, 0);

    alertId = (await send(made.secret, grafana("firing", { fingerprint, startsAt: fired }))).json().results[0].alert_id;
    await send(made.secret, grafana("firing", { fingerprint, startsAt: fired }));
    let messages = await queued();
    assert.equal(messages.length, 1, "the retried event queued nothing more");

    assert.equal(await deliver(messages[0]!.id), "sent");
    assert.equal(await deliver(messages[0]!.id), "skipped", "the job running twice posts once");
    assert.equal(posted().length, 1);
    const first = posted()[0]!.body;
    assert.equal(first.channel, "C0ALERTS");
    assert.match(String(first.text), /^\*CRITICAL\* Hoist 7 load above safe limit/);
    assert.ok(JSON.stringify(first.blocks).includes(`https://desk.example.com/?alert=${alertId}`), "a link back");
    assert.ok(!("thread_ts" in first));

    await send(made.secret, grafana("resolved", { fingerprint, startsAt: fired, endsAt: minutesAgo(4) }));
    await send(made.secret, grafana("resolved", { fingerprint, startsAt: fired, endsAt: minutesAgo(4) }));
    messages = await queued();
    assert.deepEqual(messages.map((message) => message.kind), ["alert", "alert.resolved"]);
    assert.equal(await deliver(messages[1]!.id), "sent");
    assert.equal(posted()[1]!.body.thread_ts, messages[0]!.slack_ts);
  });

  test("a delivery Slack refuses is shown with the reason, and sending it again sends it once", async () => {
    const id = (await send(made.secret, grafana("firing", { fingerprint: unique(), title: "Second trouble", startsAt: fired }))).json().results[0].alert_id as string;
    const message = (await queued()).at(-1)!;
    slackNext.set("chat.postMessage", { ok: false, error: "not_in_channel" });
    assert.equal(await deliver(message.id), "failed");
    const seen = (await as("admin").get("/v1/admin/slack")).json();
    assert.deepEqual([seen.messages[0].status, seen.messages[0].last_error], ["failed", "The Slack app has not been added to that channel. Invite it there, then send this again."]);
    assert.equal(seen.connection.last_error, seen.messages[0].last_error);

    const before = posted().length;
    assert.equal((await as("admin").post(`/v1/admin/slack/messages/${message.id}/retry`)).statusCode, 202);
    assert.equal(await deliver(message.id), "sent");
    assert.equal((await as("admin").post(`/v1/admin/slack/messages/${message.id}/retry`)).statusCode, 409, "a sent message is not sent again");
    assert.equal(posted().length, before + 1);
    // Something that might mend itself is tried again by the queue, and given up on after enough tries.
    await send(made.secret, grafana("resolved", { fingerprint: unique(), startsAt: fired, endsAt: minutesAgo(1) }));
    const next = (await queued()).at(-1)!;
    slackNext.set("chat.postMessage", { ok: false, error: "ratelimited" });
    await assert.rejects(deliver(next.id, { maxAttempts: 2 }));
    slackNext.set("chat.postMessage", { ok: false, error: "ratelimited" });
    assert.equal(await deliver(next.id, { maxAttempts: 2 }), "failed");
    assert.ok(id);
  });

  test("a reply in the Slack thread comes in as an internal reply, once, from the person it is", async () => {
    await send(made.secret, grafana("firing", { fingerprint, startsAt: minutesAgo(2) }));
    const root = (await queued())[0]!;
    const event = (overrides: object, eventId = `Ev${unique()}`) =>
      JSON.stringify({ type: "event_callback", event_id: eventId, event: { type: "message", channel: "C0ALERTS", user: "UTUNDE", text: "Restarted the hoist controller.", ts: "1700000999.000200", thread_ts: root.slack_ts, ...overrides } });

    const said = event({}, "EvSAME");
    assert.equal((await fromSlack("events", said, "application/json")).statusCode, 200);
    assert.equal((await fromSlack("events", said, "application/json")).statusCode, 200, "Slack sends again what it thinks was missed");
    const card = (await postsIn("kemi", channel)).find((post) => post.alert?.id === alertId)!;
    const fromThread = (await thread("kemi", card.id)).replies.filter((reply) => reply.via_slack);
    assert.deepEqual(fromThread.map((reply) => [reply.body, reply.author_name]), [["Restarted the hoist controller.", "tunde"]]);
    // It stays inside: nothing was sent to any customer, and nothing was sent back to Slack.
    const sentBefore = (await queued()).length;

    // Our own bot's message, a stranger's, a message outside any thread of ours, a wrong signature: none comes in.
    await fromSlack("events", event({ bot_id: "B01", text: "I am a bot" }), "application/json");
    await fromSlack("events", event({ user: "USTRANGER", text: "I do not work here" }), "application/json");
    await fromSlack("events", event({ thread_ts: "1.1", text: "Some other thread" }), "application/json");
    assert.equal((await fromSlack("events", event({ text: "Forged" }), "application/json", "0".repeat(32))).statusCode, 401);
    assert.equal((await fromSlack("events", event({ text: "Wrong workspace" }), "application/json", SIGNING_SECRET, b.workspaceId)).statusCode, 401);
    assert.equal((await thread("kemi", card.id)).replies.filter((reply) => reply.via_slack).length, 1);
    assert.equal((await queued()).length, sentBefore);

    const challenge = await fromSlack("events", JSON.stringify({ type: "url_verification", challenge: "abc123" }), "application/json");
    assert.deepEqual(challenge.json(), { challenge: "abc123" });
  });

  test("the Acknowledge button acknowledges as the person who pressed it, and as nobody else", async () => {
    const press = (user: string) => `payload=${encodeURIComponent(JSON.stringify({ type: "block_actions", user: { id: user }, response_url: "https://hooks.slack.com/actions/T0/1/x", actions: [{ action_id: "acknowledge_alert", value: alertId }] }))}`;
    assert.equal((await fromSlack("interactions", press("USTRANGER"), "application/x-www-form-urlencoded")).statusCode, 200);
    assert.equal((await as("kemi").get(`/v1/agent/alerts/${alertId}`)).json().acknowledged_by, null);
    assert.match(String(slackCalls.at(-1)!.body.text), /does not match anyone/);

    assert.equal((await fromSlack("interactions", press("UTUNDE"), "application/x-www-form-urlencoded")).statusCode, 200);
    assert.equal((await as("kemi").get(`/v1/agent/alerts/${alertId}`)).json().acknowledged_by, "tunde");
    assert.equal((await fromSlack("interactions", press("UTUNDE"), "application/x-www-form-urlencoded")).statusCode, 200);
    assert.equal((await history("kemi", alertId)).filter((kind) => kind === "acknowledged").length, 1);
    assert.equal((await queued()).filter((message) => message.kind === "alert.acknowledged").length, 1, "Slack is told once");
  });

  test("disconnected, alerts go on working and nothing is queued for Slack", async () => {
    assert.equal((await as("admin").delete("/v1/admin/slack")).statusCode, 204);
    const before = (await queued()).length;
    const sent = await send(made.secret, grafana("firing", { fingerprint: unique(), title: "After Slack", startsAt: fired }));
    assert.equal(sent.json().outcome, "accepted");
    assert.equal((await queued()).length, before);
    assert.equal((await fromSlack("events", JSON.stringify({ type: "url_verification", challenge: "x" }), "application/json")).statusCode, 401);
  });
});
