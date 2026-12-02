import "./env.ts";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import {
  createPool,
  isPrivateAddress,
  loadRootEnv,
  requireEnv,
  signWebhook,
  verifyWebhookSignature,
  WEBHOOK_SIGNATURE_HEADER,
  type Pool,
} from "@logaxp/db";
import { deliverWebhook, WEBHOOK_MAX_ATTEMPTS } from "../../worker/src/deliverWebhook.ts";
import { loadConfig, type Config } from "../src/config.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// Outbound webhooks: who may register one, where it may point, what is sent,
// how it is signed, and what happens when the receiver fails.
// Needs a migrated database: pnpm db:up && pnpm db:migrate.

loadRootEnv();

interface Fixture extends Provisioned {
  apiKey: string;
  admin: string;
  agent: string;
}

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(6).toString("hex");
let config: Config;
let ownerPool: Pool;
let appPool: Pool;
/** Development settings: http and private addresses allowed, so a local receiver can be used. */
let app: FastifyInstance;
/** Production settings. */
let strictApp: FastifyInstance;
let a: Fixture;
let b: Fixture;

// A local receiver standing in for a company's own server.
interface Received {
  headers: http.IncomingHttpHeaders;
  body: string;
}
let receiver: http.Server;
let receiverUrl: string;
let received: Received[] = [];
let answer = 200;

async function provision(label: string): Promise<Fixture> {
  const suffix = randomBytes(4).toString("hex");
  const slug = `hooks-${label}-${suffix}`;
  const apiKey = `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`;
  const emails = { admin: `admin-${suffix}@${label}.test`, agent: `agent-${suffix}@${label}.test` };
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Hooks ${label.toUpperCase()}`,
    ticketPrefix: label === "a" ? "HKA" : "HKB",
    staff: [
      { email: emails.admin, displayName: "Admin", role: "admin", password: PASSWORD },
      { email: emails.agent, displayName: "Agent", role: "agent", password: PASSWORD },
    ],
    application: { name: `App ${label}`, slug: `app-${label}`, contextFields: [] },
    sandboxApiKey: apiKey,
    secretsKey: requireEnv("SECRETS_KEY"),
  });
  const cookie = async (email: string) => {
    const signIn = await app.inject({ method: "POST", url: "/v1/staff/sessions", payload: { workspace: slug, email, password: PASSWORD } });
    assert.equal(signIn.statusCode, 204, signIn.body);
    return `lxp_staff=${signIn.cookies.find((entry) => entry.name === "lxp_staff")!.value}`;
  };
  return { ...provisioned, apiKey, admin: await cookie(emails.admin), agent: await cookie(emails.agent) };
}

const call = (method: "GET" | "POST" | "PATCH" | "DELETE", cookie: string | null, url: string, payload?: object, on = app) =>
  on.inject({ method, url, headers: cookie ? { cookie } : {}, ...(payload ? { payload } : {}) });

interface Delivery {
  id: string;
  event_type: string;
  status: string;
  attempts: number;
  last_status_code: number | null;
  last_error: string | null;
}
interface Endpoint {
  id: string;
  url: string;
  events: string[];
  enabled: boolean;
  deliveries: Delivery[];
}
const endpoints = async (fixture: Fixture): Promise<Endpoint[]> => (await call("GET", fixture.admin, "/v1/admin/webhooks")).json().endpoints;
const endpoint = async (fixture: Fixture, id: string) => (await endpoints(fixture)).find((entry) => entry.id === id)!;

async function register(fixture: Fixture, events: string[], url = receiverUrl) {
  const created = await call("POST", fixture.admin, "/v1/admin/webhooks", { url, events });
  assert.equal(created.statusCode, 201, created.body);
  return created.json() as { id: string; secret: string };
}

async function createTicket(fixture: Fixture): Promise<string> {
  const created = await app.inject({
    method: "POST",
    url: "/v1/tickets",
    headers: { authorization: `Bearer ${fixture.apiKey}`, "idempotency-key": unique() },
    payload: {
      customer: { external_user_id: "user-77", email: `c-${unique()}@example.com`, name: "Ada Customer" },
      subject: "Where is my order?",
      body: "It has not arrived.",
    },
  });
  assert.equal(created.statusCode, 201, created.body);
  return created.json().id;
}

const say = (fixture: Fixture, ticketId: string, body: string, visibility: "public" | "internal") =>
  call("POST", fixture.agent, `/v1/agent/tickets/${ticketId}/messages`, { body, visibility });

/** Plays the worker for every delivery still waiting on this endpoint. */
async function deliverPending(fixture: Fixture, endpointId: string, options: { allowPrivate?: boolean; attempt?: number } = {}) {
  const waiting = (await endpoint(fixture, endpointId)).deliveries.filter((delivery) => delivery.status === "pending").reverse();
  const outcomes: string[] = [];
  for (const delivery of waiting) {
    outcomes.push(
      await deliverWebhook(
        appPool,
        { secretsKey: requireEnv("SECRETS_KEY"), policy: { allowPrivate: options.allowPrivate ?? true } },
        { workspaceId: fixture.workspaceId, deliveryId: delivery.id },
        options.attempt ?? 1,
      ),
    );
  }
  return outcomes;
}

before(async () => {
  config = {
    ...loadConfig(),
    webhooksAllowPrivateTargets: true,
    rateLimits: { global: 100_000, signIn: 100_000, createTicket: 100_000, portalSignIn: 100_000, upload: 100_000, signup: 100_000, ai: 100_000 },
  };
  ownerPool = createPool(requireEnv("DATABASE_OWNER_URL"));
  appPool = createPool(requireEnv("DATABASE_APP_URL"));
  app = await buildApp(appPool, config);
  strictApp = await buildApp(appPool, { ...config, webhooksAllowPrivateTargets: false });

  receiver = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      received.push({ headers: request.headers, body });
      response.writeHead(answer).end("ok");
    });
  });
  await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
  receiverUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hooks`;

  a = await provision("a");
  b = await provision("b");
});

after(async () => {
  await new Promise((resolve) => receiver.close(resolve));
  await app.close();
  await strictApp.close();
  await appPool.end();
  await ownerPool.end();
});

describe("who may set up webhooks, and where they may point", () => {
  test("an agent cannot, and workspace B cannot see or touch workspace A's endpoint", async () => {
    const mine = await register(a, ["ticket.created"]);
    assert.equal((await call("GET", a.agent, "/v1/admin/webhooks")).statusCode, 403);
    assert.equal((await call("POST", a.agent, "/v1/admin/webhooks", { url: receiverUrl, events: ["ticket.created"] })).statusCode, 403);
    assert.equal((await call("GET", null, "/v1/admin/webhooks")).statusCode, 401);

    assert.ok(!(await endpoints(b)).some((entry) => entry.id === mine.id));
    assert.equal((await call("PATCH", b.admin, `/v1/admin/webhooks/${mine.id}`, { enabled: false })).statusCode, 404);
    assert.equal((await call("POST", b.admin, `/v1/admin/webhooks/${mine.id}/test`)).statusCode, 404);
    assert.equal((await call("DELETE", b.admin, `/v1/admin/webhooks/${mine.id}`)).statusCode, 404);

    // Something happening in B is none of A's endpoint's business.
    await createTicket(b);
    assert.equal((await endpoint(a, mine.id)).deliveries.length, 0);
    assert.equal((await call("DELETE", a.admin, `/v1/admin/webhooks/${mine.id}`)).statusCode, 204);
  });

  test("the secret is shown once and never listed", async () => {
    const created = await register(a, ["ticket.created"]);
    assert.match(created.secret, /^whsec_/);
    const listed = await call("GET", a.admin, "/v1/admin/webhooks");
    assert.ok(!listed.body.includes(created.secret) && !listed.body.includes("secret"));
    await call("DELETE", a.admin, `/v1/admin/webhooks/${created.id}`);
  });

  test("an address that is not public https is refused, with the reason", async () => {
    const refused = [
      "http://example.com/hooks", // not https
      "https://10.0.0.5/hooks", // private network
      "https://127.0.0.1/hooks", // this machine
      "https://[::1]/hooks",
      "https://[::ffff:192.168.1.10]/hooks", // a private address in disguise
      "https://169.254.169.254/latest/meta-data", // cloud metadata
      "https://localhost/hooks", // a name that points here
      "https://user:pass@example.com/hooks",
      "ftp://example.com/hooks",
      "not a url",
    ];
    for (const url of refused) {
      const response = await call("POST", a.admin, "/v1/admin/webhooks", { url, events: ["ticket.created"] }, strictApp);
      assert.equal(response.statusCode, 422, `${url}: ${response.body}`);
      assert.equal(response.json().error.code, "invalid_webhook_url");
    }
    assert.equal((await endpoints(a)).length, 0, "nothing was registered");

    assert.equal((await call("POST", a.admin, "/v1/admin/webhooks", { url: receiverUrl, events: ["ticket.exploded"] })).statusCode, 422);
    assert.equal((await call("POST", a.admin, "/v1/admin/webhooks", { url: receiverUrl, events: [] })).statusCode, 422);
  });

  test("private ranges are recognised, written any way", () => {
    for (const address of ["10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.0.1", "127.0.0.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "::", "fd00::1", "fe80::1", "::ffff:10.0.0.1"]) {
      assert.equal(isPrivateAddress(address), true, address);
    }
    for (const address of ["8.8.8.8", "172.32.0.1", "1.1.1.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"]) {
      assert.equal(isPrivateAddress(address), false, address);
    }
  });
});

describe("deliveries", () => {
  test("an app environment can restrict new deliveries and previously queued ones", async () => {
    const other = await call("POST", a.admin, "/v1/admin/applications", { name: "Another app", slug: "another-app" });
    assert.equal(other.statusCode, 201, other.body);
    const overview = await call("GET", a.admin, "/v1/admin/applications");
    const application = overview.json().applications.find((entry: { id: string }) => entry.id === other.json().id);
    const production = application.environments.find((environment: { name: string }) => environment.name === "production");
    const key = await call("POST", a.admin, `/v1/admin/environments/${production.id}/api-keys`, { name: "Another key" });
    assert.equal(key.statusCode, 201);
    const result = await call("POST", a.admin, "/v1/admin/webhooks", {
      url: receiverUrl, events: ["ticket.created"], environment_id: b.sandboxEnvironmentId,
    });
    assert.equal(result.statusCode, 422);
    const hook = await register(a, ["ticket.created"]);
    await createTicket(a);
    assert.equal((await endpoint(a, hook.id)).deliveries.length, 1);
    const scoped = await call("PATCH", a.admin, `/v1/admin/webhooks/${hook.id}`, { environment_id: production.id });
    assert.equal(scoped.statusCode, 204);
    await createTicket(a);
    const otherTicket = await app.inject({
      method: "POST", url: "/v1/tickets",
      headers: { authorization: `Bearer ${key.json().secret}`, "idempotency-key": unique() },
      payload: { customer: { external_user_id: "scoped-customer" }, subject: "A scoped request", body: "This can be sent." },
    });
    assert.equal(otherTicket.statusCode, 201, otherTicket.body);
    received = [];
    const outcomes = await deliverPending(a, hook.id);
    assert.deepEqual(outcomes.sort(), ["delivered", "failed"]);
    assert.equal(received.length, 1);
    assert.equal(JSON.parse(received[0]!.body).data.ticket.id, otherTicket.json().id);
    assert.equal((await call("DELETE", a.admin, `/v1/admin/webhooks/${hook.id}`)).statusCode, 204);
  });
  test("an event is delivered signed, and the receiver can verify it", async () => {
    received = [];
    answer = 200;
    const hook = await register(a, ["ticket.created", "ticket.reply_sent", "ticket.resolved"]);
    const ticketId = await createTicket(a);
    assert.deepEqual(await deliverPending(a, hook.id), ["delivered"]);

    assert.equal(received.length, 1);
    const { headers, body } = received[0]!;
    const event = JSON.parse(body);
    assert.equal(event.type, "ticket.created");
    assert.equal(headers["logasupport-event"], "ticket.created");
    assert.equal(headers["logasupport-delivery"], event.id);
    assert.equal(event.data.ticket.id, ticketId);
    assert.equal(event.data.ticket.subject, "Where is my order?");
    assert.deepEqual(event.data.ticket.customer.external_user_id, "user-77");
    assert.equal(event.data.message, undefined);

    const signature = headers[WEBHOOK_SIGNATURE_HEADER] as string;
    assert.equal(verifyWebhookSignature(hook.secret, body, signature), true);
    assert.equal(verifyWebhookSignature(hook.secret, body.replace("order", "money"), signature), false, "a changed body fails");
    assert.equal(verifyWebhookSignature("whsec_someone_else", body, signature), false, "the wrong secret fails");
    assert.equal(verifyWebhookSignature(hook.secret, body, signature, 300, Date.now() + 3_600_000), false, "an old delivery fails");

    const row = (await endpoint(a, hook.id)).deliveries[0]!;
    assert.deepEqual([row.status, row.attempts, row.last_status_code], ["delivered", 1, 200]);
    assert.deepEqual(await deliverPending(a, hook.id), [], "it is not sent twice");
    await call("DELETE", a.admin, `/v1/admin/webhooks/${hook.id}`);
  });

  test("a reply is an event with its text; an internal note is never an event", async () => {
    received = [];
    answer = 200;
    const hook = await register(a, ["ticket.reply_sent", "ticket.customer_replied"]);
    const ticketId = await createTicket(a);
    assert.equal((await say(a, ticketId, "The warehouse lost it. Do not tell the customer yet.", "internal")).statusCode, 201);
    assert.equal((await endpoint(a, hook.id)).deliveries.length, 0, "a note queues nothing");

    assert.equal((await say(a, ticketId, "We are sending a replacement today.", "public")).statusCode, 201);
    assert.deepEqual(await deliverPending(a, hook.id), ["delivered"]);
    const event = JSON.parse(received[0]!.body);
    assert.equal(event.type, "ticket.reply_sent");
    assert.deepEqual([event.data.message.from, event.data.message.body], ["agent", "We are sending a replacement today."]);
    assert.ok(!received[0]!.body.includes("warehouse"), "the note's text is nowhere in the delivery");
    await call("DELETE", a.admin, `/v1/admin/webhooks/${hook.id}`);
  });

  test("text redacted before a delivery is sent is not sent", async () => {
    received = [];
    answer = 200;
    const hook = await register(a, ["ticket.reply_sent"]);
    const ticketId = await createTicket(a);
    const reply = await say(a, ticketId, "Your card number is 4111 1111 1111 1111.", "public");
    const redact = await call("POST", a.agent, `/v1/agent/tickets/${ticketId}/messages/${reply.json().id}/redact`, {});
    assert.ok(redact.statusCode < 300, redact.body);

    assert.deepEqual(await deliverPending(a, hook.id), ["delivered"]);
    const event = JSON.parse(received[0]!.body);
    assert.deepEqual([event.data.message.body, event.data.message.redacted], [null, true]);
    assert.ok(!received[0]!.body.includes("4111"));
    await call("DELETE", a.admin, `/v1/admin/webhooks/${hook.id}`);
  });

  test("a failing receiver is retried, then given up on, and can be sent again by hand", async () => {
    received = [];
    answer = 500;
    const hook = await register(a, ["ticket.created"]);
    await createTicket(a);

    assert.deepEqual(await deliverPending(a, hook.id), ["retry"]);
    let row = (await endpoint(a, hook.id)).deliveries[0]!;
    assert.deepEqual([row.status, row.attempts, row.last_status_code], ["pending", 1, 500]);
    assert.match(row.last_error!, /answered 500/);

    assert.deepEqual(await deliverPending(a, hook.id, { attempt: WEBHOOK_MAX_ATTEMPTS }), ["failed"]);
    row = (await endpoint(a, hook.id)).deliveries[0]!;
    assert.equal(row.status, "failed");

    answer = 204;
    assert.equal((await call("POST", b.admin, `/v1/admin/webhook-deliveries/${row.id}/retry`)).statusCode, 404, "not by another workspace");
    assert.equal((await call("POST", a.admin, `/v1/admin/webhook-deliveries/${row.id}/retry`)).statusCode, 202);
    assert.deepEqual(await deliverPending(a, hook.id), ["delivered"]);
    assert.equal((await endpoint(a, hook.id)).deliveries[0]!.status, "delivered");
    await call("DELETE", a.admin, `/v1/admin/webhooks/${hook.id}`);
  });

  test("the address is checked again at delivery time, and a private one is never contacted", async () => {
    received = [];
    answer = 200;
    // Registered while private targets were allowed; delivered under production rules.
    const hook = await register(a, ["ticket.created"]);
    await createTicket(a);
    assert.deepEqual(await deliverPending(a, hook.id, { allowPrivate: false }), ["retry"]);
    assert.equal(received.length, 0, "no request reached the private address");
    assert.match((await endpoint(a, hook.id)).deliveries[0]!.last_error!, /https|private/);
    await call("DELETE", a.admin, `/v1/admin/webhooks/${hook.id}`);
  });

  test("a test ping can be sent, and a turned-off endpoint gets nothing new", async () => {
    received = [];
    answer = 200;
    const hook = await register(a, ["ticket.created"]);
    assert.equal((await call("POST", a.admin, `/v1/admin/webhooks/${hook.id}/test`)).statusCode, 202);
    assert.deepEqual(await deliverPending(a, hook.id), ["delivered"]);
    assert.equal(JSON.parse(received[0]!.body).type, "ping");

    assert.equal((await call("PATCH", a.admin, `/v1/admin/webhooks/${hook.id}`, { enabled: false })).statusCode, 204);
    await createTicket(a);
    const off = await endpoint(a, hook.id);
    assert.equal(off.enabled, false);
    assert.equal(off.deliveries.length, 1, "only the ping");
    await call("DELETE", a.admin, `/v1/admin/webhooks/${hook.id}`);
  });

  test("the signature is the documented one", () => {
    // What a receiver computes: HMAC-SHA256 of "<timestamp>.<body>" with the endpoint's secret, hex-encoded.
    const body = '{"hello":"world"}';
    const expected = createHmac("sha256", "whsec_test").update(`1700000000.${body}`).digest("hex");
    assert.equal(signWebhook("whsec_test", body, 1_700_000_000), `t=1700000000,v1=${expected}`);
  });
});
