import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { createPool, loadRootEnv, requireEnv, signTwilioRequest, type Pool } from "@logaxp/db";
import { loadConfig, type Config } from "../src/config.ts";
import { generateApiKey } from "../src/lib/secrets.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// Phone calls with customers: incoming calls ring whoever is on call, then
// voicemail; every call is written on the request; the team calls customers
// back. Twilio is a stand-in.

loadRootEnv();

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(6).toString("hex");
const TWILIO = "https://twilio.test";
const SID = `AC${"0123456789abcdef".repeat(2)}`;
const AUTH = "f".repeat(32);
const NUMBER = "2349012345678";

interface Fixture extends Provisioned {
  slug: string;
  cookie: { admin: string; agent: string };
  agentId: string;
  rotaId: string;
}

let config: Config;
let ownerPool: Pool;
let appPool: Pool;
let app: FastifyInstance;
let a: Fixture;
let b: Fixture;

const AGENT_PHONE = "+2348011111111";
const sidOf = (prefix: string) => `${prefix}${randomBytes(16).toString("hex")}`;
const calls: { url: string; method: string; form: Record<string, string> }[] = [];
const AUDIO = Buffer.from("ID3-fake-voicemail");
const standIn: typeof fetch = async (input, init) => {
  const url = String(input);
  const form = init?.body ? Object.fromEntries(new URLSearchParams(String(init.body))) : {};
  calls.push({ url, method: init?.method ?? "GET", form });
  const json = (status: number, value: object) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
  if (new Headers(init?.headers).get("authorization") !== `Basic ${Buffer.from(`${SID}:${AUTH}`).toString("base64")}`) return json(401, { code: 20003, message: "Authenticate" });
  if (url.includes("/IncomingPhoneNumbers.json?PhoneNumber=")) return json(200, { incoming_phone_numbers: [{ sid: "PN0001", capabilities: { sms: true, voice: true } }] });
  if (url.endsWith("/IncomingPhoneNumbers/PN0001.json")) return json(200, { sid: "PN0001" });
  if (url.endsWith("/Calls.json")) return json(201, { sid: sidOf("CA"), status: "queued" });
  if (/\/Recordings\/RE[0-9a-f]{32}\.mp3$/.test(url)) return new Response(AUDIO, { status: 200, headers: { "content-type": "audio/mpeg" } });
  return json(404, { code: 20404, message: "Not found" });
};

async function provision(label: string): Promise<Fixture> {
  const suffix = unique();
  const slug = `voice-${label}-${suffix}`;
  const email = { admin: `admin-${suffix}@voice.test`, agent: `agent-${suffix}@voice.test` };
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Ferries ${label.toUpperCase()}`,
    ticketPrefix: label === "a" ? "VCA" : "VCB",
    staff: [
      { email: email.admin, displayName: "Ada Admin", role: "admin", password: PASSWORD },
      { email: email.agent, displayName: "Tunde Agent", role: "agent", password: PASSWORD },
    ],
    teams: [{ name: "General", isFallback: true, members: [email.agent] }],
    application: { name: "App", slug: "app", contextFields: [] },
    sandboxApiKey: generateApiKey("sandbox").key,
    secretsKey: requireEnv("SECRETS_KEY"),
  });
  const cookie = {} as Fixture["cookie"];
  for (const who of ["admin", "agent"] as const) {
    const entered = await app.inject({ method: "POST", url: "/v1/staff/sessions", payload: { workspace: slug, email: email[who], password: PASSWORD } });
    assert.equal(entered.statusCode, 204, entered.body);
    cookie[who] = `lxp_staff=${entered.cookies.find((entry) => entry.name === "lxp_staff")!.value}`;
  }
  // Tunde has proved his phone number and is on the rota.
  const agentId = (await ownerPool.query<{ id: string }>(
    "UPDATE staff_memberships SET phone = $2, phone_verified_at = now() WHERE workspace_id = $1 AND display_name = 'Tunde Agent' RETURNING id",
    [provisioned.workspaceId, AGENT_PHONE],
  )).rows[0]!.id;
  const rotaId = (await ownerPool.query<{ id: string }>("INSERT INTO oncall_schedules (workspace_id, name) VALUES ($1, 'Lagos') RETURNING id", [provisioned.workspaceId])).rows[0]!.id;
  await ownerPool.query("INSERT INTO oncall_members (workspace_id, schedule_id, membership_id, position) VALUES ($1, $2, $3, 0)", [provisioned.workspaceId, rotaId, agentId]);
  const connected = await app.inject({ method: "PUT", url: "/v1/admin/social/sms", headers: { cookie: cookie.admin }, payload: { account_sid: SID, auth_token: AUTH, phone_number: `+${NUMBER}` } });
  assert.equal(connected.statusCode, 200, connected.body);
  return { ...provisioned, slug, cookie, agentId, rotaId };
}

const staff = (fixture: Fixture, who: "admin" | "agent" = "agent") => ({
  get: (url: string) => app.inject({ url, headers: { cookie: fixture.cookie[who] } }),
  post: (url: string, payload: object = {}) => app.inject({ method: "POST", url, headers: { cookie: fixture.cookie[who] }, payload }),
  put: (url: string, payload: object) => app.inject({ method: "PUT", url, headers: { cookie: fixture.cookie[who] }, payload }),
});

/** What Twilio posts to one of the voice addresses, signed over the address and the fields. */
function twilio(fixture: Fixture, path: string, params: Record<string, string>, token = AUTH) {
  const url = `${config.publicApiUrl}/v1/voice/${fixture.workspaceId}/${path}`;
  return app.inject({
    method: "POST",
    url: `/v1/voice/${fixture.workspaceId}/${path}`,
    headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": signTwilioRequest(token, url, params) },
    payload: new URLSearchParams(params).toString(),
  });
}
const ring = (fixture: Fixture, from: string, callSid = sidOf("CA")) =>
  twilio(fixture, "incoming", { AccountSid: SID, CallSid: callSid, From: `+${from}`, To: `+${NUMBER}`, CallStatus: "ringing" }).then((answer) => ({ answer, callSid }));
const callRow = async (callSid: string) =>
  (await ownerPool.query<{ id: string; status: string; ticket_id: string | null; membership_id: string | null }>("SELECT id, status, ticket_id, membership_id FROM phone_calls WHERE call_sid = $1", [callSid])).rows[0]!;
const lastMessage = async (ticketId: string) =>
  (await ownerPool.query<{ body: string; channel: string; author_type: string; visibility: string }>("SELECT body, channel, author_type, visibility FROM messages WHERE ticket_id = $1 ORDER BY created_at DESC LIMIT 1", [ticketId])).rows[0]!;
const newNumber = () => `234${Math.floor(7000000000 + Math.random() * 999999999)}`;

before(async () => {
  config = { ...loadConfig(), twilioApiUrl: TWILIO, rateLimits: { global: 100_000, signIn: 100_000, createTicket: 100_000, portalSignIn: 100_000, upload: 100_000, signup: 100_000, ai: 100_000 } };
  ownerPool = createPool(requireEnv("DATABASE_OWNER_URL"));
  appPool = createPool(requireEnv("DATABASE_APP_URL"));
  app = await buildApp(appPool, config, { socialFetch: standIn });
  a = await provision("a");
  b = await provision("b");
});

after(async () => {
  await app?.close();
  await appPool?.end();
  await ownerPool?.end();
});

describe("phone calls", () => {
  test("switching calls on points the number here; there must be somewhere for a call to go", async () => {
    assert.equal((await staff(a, "agent").put("/v1/admin/voice", { enabled: true, schedule_ids: [a.rotaId] })).statusCode, 403);
    assert.equal((await staff(a, "admin").put("/v1/admin/voice", { enabled: true, schedule_ids: [], voicemail: false })).statusCode, 422);
    calls.length = 0;
    const on = await staff(a, "admin").put("/v1/admin/voice", { enabled: true, schedule_ids: [a.rotaId], greeting: "Thank you for calling Ferries.", voicemail: true });
    assert.equal(on.statusCode, 200, on.body);
    assert.equal(on.json().enabled, true);
    const pointed = calls.find((call) => call.url.endsWith("/IncomingPhoneNumbers/PN0001.json"))!;
    assert.equal(pointed.form.VoiceUrl, `${config.publicApiUrl}/v1/voice/${a.workspaceId}/incoming`);
    assert.equal(pointed.form.StatusCallback, `${config.publicApiUrl}/v1/voice/${a.workspaceId}/status`);
    assert.equal((await staff(b, "admin").put("/v1/admin/voice", { enabled: true, schedule_ids: [b.rotaId] })).statusCode, 200);
  });

  test("a call rings whoever is on call, who hears who it is; an answered call is written on a request", async () => {
    const phone = newNumber();
    assert.equal((await twilio(a, "incoming", { AccountSid: SID, CallSid: sidOf("CA"), From: `+${phone}`, To: `+${NUMBER}` }, "0".repeat(32))).statusCode, 401);
    const { answer, callSid } = await ring(a, phone);
    assert.equal(answer.statusCode, 200);
    assert.match(answer.headers["content-type"] as string, /text\/xml/);
    assert.match(answer.body, /<Say>Thank you for calling Ferries\.<\/Say>/);
    const call = await callRow(callSid);
    assert.ok(answer.body.includes(`<Number url="${config.publicApiUrl}/v1/voice/${a.workspaceId}/whisper?call=${call.id}&amp;member=${a.agentId}">${AGENT_PHONE}</Number>`));

    const heard = await twilio(a, `whisper?call=${call.id}&member=${a.agentId}`, { AccountSid: SID, CallSid: sidOf("CA") });
    assert.match(heard.body, /<Say>Customer call from /);
    const done = await twilio(a, `dialed?call=${call.id}`, { AccountSid: SID, CallSid: callSid, DialCallStatus: "completed", DialCallDuration: "125" });
    assert.match(done.body, /<Hangup\/>/);

    const row = await callRow(callSid);
    assert.equal(row.status, "answered");
    assert.equal(row.membership_id, a.agentId);
    const message = await lastMessage(row.ticket_id!);
    assert.deepEqual(message, { body: "Phone call, answered by Tunde Agent (2:05).", channel: "phone", author_type: "contact", visibility: "public" });
    const subject = (await ownerPool.query<{ subject: string }>("SELECT subject FROM tickets WHERE id = $1", [row.ticket_id])).rows[0]!.subject;
    assert.equal(subject, `Phone call from +${phone}`);

    // The request answers by text, and the call is listed on it.
    assert.equal((await staff(a).get(`/v1/agent/tickets/${row.ticket_id}/reply-by`)).json().next, "sms");
    const listed = (await staff(a).get(`/v1/agent/tickets/${row.ticket_id}/calls`)).json();
    assert.equal(listed.calls[0].status, "answered");
    assert.equal(listed.calls[0].who, "Tunde Agent");
  });

  test("nobody answers: a voicemail, which plays from the request; the next call joins the same request", async () => {
    const phone = newNumber();
    const { callSid } = await ring(a, phone);
    const call = await callRow(callSid);
    const missed = await twilio(a, `dialed?call=${call.id}`, { AccountSid: SID, CallSid: callSid, DialCallStatus: "no-answer" });
    assert.match(missed.body, /<Record maxLength="180"/);
    const recordingSid = sidOf("RE");
    await twilio(a, `voicemail?call=${call.id}`, { AccountSid: SID, CallSid: callSid, RecordingSid: recordingSid, RecordingDuration: "42" });
    const row = await callRow(callSid);
    assert.equal(row.status, "voicemail");
    assert.equal((await lastMessage(row.ticket_id!)).body, "Missed call. Left a voicemail (0:42).");

    const audio = await staff(a).get(`/v1/agent/calls/${call.id}/recording`);
    assert.equal(audio.statusCode, 200);
    assert.equal(audio.headers["content-type"], "audio/mpeg");
    assert.equal(audio.rawPayload.toString(), AUDIO.toString());
    assert.equal((await staff(b).get(`/v1/agent/calls/${call.id}/recording`)).statusCode, 404);

    // Calling again, they hang up while it rings: written on the same open request.
    const again = await ring(a, phone);
    await twilio(a, "status", { AccountSid: SID, CallSid: again.callSid, CallStatus: "completed" });
    const second = await callRow(again.callSid);
    assert.equal(second.status, "missed");
    assert.equal(second.ticket_id, row.ticket_id);
    assert.equal((await lastMessage(row.ticket_id!)).body, "Missed call. Nobody answered and no message was left.");

    // A missed call is not something the AI agent answers.
    const turns = await ownerPool.query("SELECT 1 FROM ai_agent_turns WHERE ticket_id = $1", [row.ticket_id]);
    assert.equal(turns.rowCount, 0);
  });

  test("with nobody on call, a call goes straight to voicemail", async () => {
    await ownerPool.query("DELETE FROM oncall_members WHERE schedule_id = $1", [b.rotaId]);
    const { answer } = await ring(b, newNumber());
    assert.doesNotMatch(answer.body, /<Dial/);
    assert.match(answer.body, /<Record /);
  });

  test("calling a customer back rings my phone first, then connects; the call is a note on the request", async () => {
    const phone = newNumber();
    const { callSid } = await ring(a, phone);
    const first = await callRow(callSid);
    await twilio(a, `dialed?call=${first.id}`, { AccountSid: SID, CallSid: callSid, DialCallStatus: "no-answer" });
    await twilio(a, `voicemail?call=${first.id}`, { AccountSid: SID, CallSid: callSid });
    const ticketId = (await callRow(callSid)).ticket_id!;

    const admin = (await staff(a, "admin").get(`/v1/agent/tickets/${ticketId}/calls`)).json();
    assert.equal(admin.can_call, false);
    assert.match(admin.why_not, /your own phone number/);
    assert.equal((await staff(a, "admin").post(`/v1/agent/tickets/${ticketId}/calls`)).statusCode, 422);

    calls.length = 0;
    const started = await staff(a).post(`/v1/agent/tickets/${ticketId}/calls`);
    assert.equal(started.statusCode, 200, started.body);
    const placed = calls.find((call) => call.url.endsWith("/Calls.json"))!;
    assert.equal(placed.form.To, AGENT_PHONE);
    assert.equal(placed.form.From, `+${NUMBER}`);
    assert.equal(placed.form.Url, `${config.publicApiUrl}/v1/voice/${a.workspaceId}/bridge?call=${started.json().call_id}`);

    const bridge = await twilio(a, `bridge?call=${started.json().call_id}`, { AccountSid: SID, CallSid: sidOf("CA") });
    assert.ok(bridge.body.includes(`<Dial callerId="+${NUMBER}"`));
    assert.ok(bridge.body.includes(`<Number>+${phone}</Number>`));
    await twilio(a, `bridged?call=${started.json().call_id}`, { AccountSid: SID, CallSid: sidOf("CA"), DialCallStatus: "completed", DialCallDuration: "60" });
    const note = await lastMessage(ticketId);
    assert.equal(note.visibility, "internal");
    assert.equal(note.author_type, "staff");
    assert.match(note.body, /^Tunde Agent called .+ back and spoke for 1:00\.$/);
  });
});
