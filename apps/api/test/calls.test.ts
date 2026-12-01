import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { createPool, loadRootEnv, requireEnv, type Pool } from "@logaxp/db";
import { loadConfig, type Config } from "../src/config.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// Calls through Patvero: connecting it, and starting a call from a channel, a
// direct message or a request. Patvero is played by a stand-in that records
// what it is sent.

loadRootEnv();

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(4).toString("hex");
const GOOD_KEY = `pv_${randomBytes(16).toString("hex")}`;

type Who = "admin" | "tunde" | "kemi" | "eng";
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

/** What the stand-in Patvero was sent. */
const sent: { url: string; method: string; headers: Record<string, string>; body: Record<string, unknown> | null }[] = [];
let refuseMeetings = false;
const patvero = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
  const url = String(input);
  const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([key, value]) => [key.toLowerCase(), value]));
  sent.push({ url, method: init?.method ?? "GET", headers, body: init?.body ? JSON.parse(String(init.body)) : null });
  const json = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  if (headers.authorization !== `Bearer ${GOOD_KEY}`) return json(401, { success: false, error: { message: "Invalid API key" } });
  if (url.endsWith("/integrations/workspace")) return json(200, { success: true, data: { workspace: { id: "w1", name: "Loga" } }, meta: {} });
  if (url.endsWith("/integrations/workspace/meetings")) {
    if (refuseMeetings) return json(403, { success: false, error: { message: "Missing scope meetings.write" } });
    return json(201, { success: true, data: { id: `m-${unique()}`, title: "x", joinUrl: `https://www.patvero.com/j/${unique()}`, joinCode: "ABC-123" }, meta: {} });
  }
  return json(404, {});
}) as typeof fetch;

const call = (method: "GET" | "POST" | "PUT" | "DELETE", cookie: string, url: string, payload?: object) => app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
const as = (who: Who, fixture = a) => ({
  get: (url: string) => call("GET", fixture.cookie[who], url),
  post: (url: string, payload: object = {}) => call("POST", fixture.cookie[who], url, payload),
  put: (url: string, payload: object) => call("PUT", fixture.cookie[who], url, payload),
  delete: (url: string) => call("DELETE", fixture.cookie[who], url),
});

async function provision(label: string): Promise<Fixture> {
  const suffix = unique();
  const slug = `calls-${label}-${suffix}`;
  const people: Who[] = ["admin", "tunde", "kemi", "eng"];
  const email = {} as Record<Who, string>;
  for (const who of people) email[who] = `${who}-${suffix}@calls.test`;
  const apiKey = `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`;
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Calls ${label}`,
    ticketPrefix: label === "a" ? "CLA" : "CLB",
    staff: people.map((who) => ({ email: email[who], displayName: who, role: who === "admin" ? ("admin" as const) : ("agent" as const), password: PASSWORD })),
    teams: [{ name: "General", isFallback: true, members: [email.tunde, email.kemi] }],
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
  config = { ...loadConfig(), rateLimits: { global: 100_000, signIn: 100_000, createTicket: 100_000, portalSignIn: 100_000, upload: 100_000, signup: 100_000, ai: 100_000 } };
  ownerPool = createPool(requireEnv("DATABASE_OWNER_URL"));
  appPool = createPool(requireEnv("DATABASE_APP_URL"));
  app = await buildApp(appPool, config, { videoFetch: patvero });
  a = await provision("a");
  b = await provision("b");
});

after(async () => {
  await app?.close();
  await appPool?.end();
  await ownerPool?.end();
});

describe("connecting Patvero", () => {
  test("only someone who manages integrations, only with a key Patvero accepts, and the key is never given back", async () => {
    assert.equal((await as("tunde").put("/v1/admin/video", { api_key: GOOD_KEY })).statusCode, 403);
    assert.deepEqual((await as("tunde").get("/v1/agent/calls/available")).json(), { enabled: false, provider: null });
    assert.equal((await as("tunde").post("/v1/agent/calls", { channel_id: a.id.tunde })).statusCode, 409, "not set up yet");

    const refused = await as("admin").put("/v1/admin/video", { api_key: "pv_not_the_right_key" });
    assert.deepEqual([refused.statusCode, refused.json().error.code], [422, "video_key_refused"]);
    assert.match(refused.json().error.message, /did not accept that API key/);
    assert.equal((await as("admin").put("/v1/admin/video", { api_key: GOOD_KEY, api_url: "http://api.patvero.com/api/v1" })).statusCode, 422, "https only");

    const saved = await as("admin").put("/v1/admin/video", { api_key: GOOD_KEY });
    assert.equal(saved.statusCode, 200, saved.body);
    assert.deepEqual([saved.json().connection.account_name, saved.json().connection.api_url], ["Loga", "https://api.patvero.com/api/v1"]);
    assert.ok(!saved.body.includes(GOOD_KEY) && !(await as("admin").get("/v1/admin/video")).body.includes(GOOD_KEY));
    const stored = await ownerPool.query<{ api_key_ciphertext: string }>("SELECT api_key_ciphertext FROM video_connections WHERE workspace_id = $1", [a.workspaceId]);
    assert.ok(!stored.rows[0]!.api_key_ciphertext.includes(GOOD_KEY), "kept encrypted");
    assert.deepEqual((await as("admin").post("/v1/admin/video/test")).json(), { ok: true, error: null });
    assert.deepEqual((await as("tunde").get("/v1/agent/calls/available")).json(), { enabled: true, provider: "patvero" });
    assert.deepEqual((await as("admin", b).get("/v1/agent/calls/available")).json(), { enabled: false, provider: null }, "another workspace has its own");
  });
});

describe("starting a call", () => {
  test("from a channel: Patvero makes a room for now, everyone in the channel is invited, and the card is posted there", async () => {
    const made = await as("tunde").post("/v1/agent/channels", { name: `ops-${unique()}`, member_ids: [a.id.kemi] });
    const channel = made.json() as { id: string; name: string };
    sent.length = 0;
    const started = await as("tunde").post("/v1/agent/calls", { channel_id: channel.id });
    assert.equal(started.statusCode, 201, started.body);
    assert.match(started.json().join_url, /^https:\/\/www\.patvero\.com\/j\//);

    const request = sent.find((entry) => entry.url.endsWith("/integrations/workspace/meetings"))!;
    assert.equal(request.method, "POST");
    assert.equal(request.headers.authorization, `Bearer ${GOOD_KEY}`);
    assert.match(request.headers["x-idempotency-key"]!, /^logarelay-[0-9a-f-]{36}$/);
    assert.equal(request.body!.title, `#${channel.name}`);
    assert.ok(Math.abs(new Date(request.body!.scheduledStartAt as string).getTime() - Date.now()) < 60_000, "starts now");
    assert.deepEqual((request.body!.invitees as { email: string }[]).map((invitee) => invitee.email).sort(), [a.email.kemi, a.email.tunde].sort());

    const posts = (await as("kemi").get(`/v1/agent/channels/${channel.id}/posts`)).json().posts as { call: { join_url: string; title: string } | null; author_name: string }[];
    assert.deepEqual([posts[0]!.author_name, posts[0]!.call?.join_url, posts[0]!.call?.title], ["tunde", started.json().join_url, `#${channel.name}`]);
    assert.equal((await as("admin", b).post("/v1/agent/calls", { channel_id: channel.id })).statusCode, 409, "another workspace has no Patvero, and no such channel");
  });

  test("from a direct message, named by its people; from a request, named by its reference only, with a team-only note", async () => {
    const dm = (await as("kemi").post("/v1/agent/direct", { member_ids: [a.id.eng] })).json();
    sent.length = 0;
    assert.equal((await as("kemi").post("/v1/agent/calls", { channel_id: dm.id })).statusCode, 201);
    assert.equal(sent.at(-1)!.body!.title, "kemi, eng");

    const ticket = await app.inject({
      method: "POST",
      url: "/v1/tickets",
      headers: { authorization: `Bearer ${a.apiKey}`, "idempotency-key": unique() },
      payload: { customer: { external_user_id: `u-${unique()}`, email: `${unique()}@example.com`, name: "Ada Customer" }, subject: "My card was charged twice", body: "Please help." },
    });
    assert.equal(ticket.statusCode, 201, ticket.body);
    sent.length = 0;
    const started = await as("tunde").post("/v1/agent/calls", { ticket_id: ticket.json().id });
    assert.equal(started.statusCode, 201, started.body);
    const body = JSON.stringify(sent.at(-1)!.body);
    assert.equal(sent.at(-1)!.body!.title, `Request ${ticket.json().reference}`);
    assert.ok(!body.includes("charged twice") && !body.includes("Ada Customer"), "nothing the customer wrote leaves for Patvero");
    const note = await ownerPool.query<{ visibility: string; body: string }>("SELECT visibility, body FROM messages WHERE ticket_id = $1 ORDER BY created_at DESC LIMIT 1", [ticket.json().id]);
    assert.deepEqual([note.rows[0]!.visibility, note.rows[0]!.body], ["internal", `Started a call: ${started.json().join_url}`]);
  });

  test("when Patvero refuses, the desk says why and remembers it", async () => {
    const channel = (await as("tunde").post("/v1/agent/channels", { name: `refused-${unique()}` })).json();
    refuseMeetings = true;
    const refused = await as("tunde").post("/v1/agent/calls", { channel_id: channel.id });
    refuseMeetings = false;
    assert.deepEqual([refused.statusCode, refused.json().error.code], [409, "video_refused"]);
    assert.match(refused.json().error.message, /meetings\.write/);
    assert.match((await as("admin").get("/v1/admin/video")).json().connection.error, /meetings\.write/);
    assert.equal((await as("tunde").get(`/v1/agent/channels/${channel.id}/posts`)).json().posts.length, 0, "no card for a call that never was");
  });
});

describe("finding people and customers from the search box", () => {
  test("teammates by name, customers by name or email with their newest request, and nothing from another workspace", async () => {
    const find = async (q: string, who: Who = "tunde", fixture = a) => { const r = await as(who, fixture).get(`/v1/agent/quick-find?q=${encodeURIComponent(q)}`); assert.equal(r.statusCode, 200, r.body); return r.json(); };
    assert.deepEqual((await find("kem")).people.map((p: { name: string }) => p.name), ["kemi"]);
    assert.deepEqual((await find("tun")).people.map((p: { name: string; you: boolean }) => [p.name, p.you]), [["tunde", true]]);
    const email = `zainab-${unique()}@example.com`;
    const ticket = await app.inject({
      method: "POST",
      url: "/v1/tickets",
      headers: { authorization: `Bearer ${a.apiKey}`, "idempotency-key": unique() },
      payload: { customer: { external_user_id: `u-${unique()}`, email, name: "Zainab Okafor" }, subject: "Where is my refund", body: "Hello." },
    });
    const byEmail = (await find(email.slice(0, 12))).customers;
    assert.deepEqual(byEmail.map((c: { name: string; ticket_id: string }) => [c.name, c.ticket_id]), [["Zainab Okafor", ticket.json().id]]);
    assert.equal((await find("Zainab")).customers.length, 1);
    assert.deepEqual((await find("Zainab", "admin", b)).customers, [], "another workspace's customers are not found");
    assert.deepEqual((await find("%")).people, [], "a % is looked for as itself, not as a wildcard");
    assert.equal((await as("tunde").get("/v1/agent/quick-find?q=")).statusCode, 400);
  });
});
