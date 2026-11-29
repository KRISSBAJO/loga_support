import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { SignJWT } from "jose";
import {
  createPool,
  loadRootEnv,
  mintPortalLoginToken,
  requireEnv,
  withWorkspace,
  type Pool,
} from "@logaxp/db";
import { loadConfig, type Config } from "../src/config.ts";
import { generateApiKey } from "../src/lib/secrets.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// The customer portal: sign-in with a token signed by the company's backend,
// sign-in by email link, and what a customer can and cannot reach.
// Needs a migrated database: pnpm db:up && pnpm db:migrate.

loadRootEnv();

interface Fixture extends Provisioned {
  slug: string;
  host: string;
  staffCookie: string;
}

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(6).toString("hex");
let config: Config;
let ownerPool: Pool;
let appPool: Pool;
let app: FastifyInstance;
let a: Fixture;
let b: Fixture;

async function provision(label: string): Promise<Fixture> {
  const suffix = randomBytes(4).toString("hex");
  const slug = `portal-${label}-${suffix}`;
  const email = `agent-${suffix}@${label}.test`;
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Portal ${label.toUpperCase()}`,
    ticketPrefix: label === "a" ? "PTA" : "PTB",
    staff: [{ email, displayName: `Agent ${label.toUpperCase()}`, role: "agent", password: PASSWORD }],
    application: {
      name: `App ${label}`,
      slug: `app-${label}`,
      contextFields: [
        { key: "booking_reference", label: "Booking reference", valueType: "string" },
        { key: "payment_status", label: "Payment status", valueType: "string" },
      ],
    },
    sandboxApiKey: generateApiKey("sandbox").key,
    secretsKey: requireEnv("SECRETS_KEY"),
  });
  const signIn = await app.inject({
    method: "POST",
    url: "/v1/staff/sessions",
    payload: { workspace: slug, email, password: PASSWORD },
  });
  assert.equal(signIn.statusCode, 204, signIn.body);
  const session = signIn.cookies.find((cookie) => cookie.name === "lxp_staff")!;
  return {
    ...provisioned,
    slug,
    host: `${slug}.${config.portalBaseDomain}`,
    staffCookie: `lxp_staff=${session.value}`,
  };
}

interface TokenOptions {
  sub?: string;
  email?: string;
  context?: Record<string, unknown>;
  expiresIn?: string;
  secret?: string;
  keyId?: string;
  jti?: string | null;
}

/** What a connected app's backend does: sign a short-lived token for its user. */
function identityToken(fixture: Fixture, options: TokenOptions = {}): Promise<string> {
  const builder = new SignJWT({
    email: options.email ?? "ada@example.com",
    name: "Ada Obi",
    ...(options.context ? { context: options.context } : {}),
  })
    .setProtectedHeader({ alg: "HS256", kid: options.keyId ?? fixture.sandboxSigning.keyId })
    .setSubject(options.sub ?? "user-ada")
    .setIssuedAt()
    .setExpirationTime(options.expiresIn ?? "5m");
  if (options.jti !== null) builder.setJti(options.jti ?? unique() + unique());
  return builder.sign(new TextEncoder().encode(options.secret ?? fixture.sandboxSigning.secret));
}

function exchange(host: string, body: Record<string, string>) {
  return app.inject({ method: "POST", url: "/v1/portal/session", headers: { host }, payload: body });
}

/** Signs a customer in with a fresh identity token and returns their portal cookie. */
async function signInCustomer(fixture: Fixture, options: TokenOptions = {}): Promise<string> {
  const response = await exchange(fixture.host, { identity_token: await identityToken(fixture, options) });
  assert.equal(response.statusCode, 204, response.body);
  return `lxp_portal=${response.cookies.find((cookie) => cookie.name === "lxp_portal")!.value}`;
}

const portalGet = (host: string, cookie: string, url: string) => app.inject({ url, headers: { host, cookie } });
const portalPost = (host: string, cookie: string, url: string, payload: object) =>
  app.inject({ method: "POST", url, headers: { host, cookie }, payload });
const agentGet = (fixture: Fixture, url: string) => app.inject({ url, headers: { cookie: fixture.staffCookie } });
const agentPost = (fixture: Fixture, url: string, payload: object) =>
  app.inject({ method: "POST", url, headers: { cookie: fixture.staffCookie }, payload });

/** Files a request as a customer and returns its reference and the agent-side ticket ID. */
async function fileRequest(fixture: Fixture, cookie: string, subject = "Where is my ticket?") {
  const created = await portalPost(fixture.host, cookie, "/v1/portal/requests", { subject, body: "Please help." });
  assert.equal(created.statusCode, 201, created.body);
  const reference: string = created.json().reference;
  const found = (await agentGet(fixture, `/v1/agent/search?q=${reference}`)).json().tickets;
  return { reference, ticketId: found[0].id as string };
}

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

describe("signing in with an identity token", () => {
  test("a valid token starts a session that carries its verified context", async () => {
    const cookie = await signInCustomer(a, {
      context: { payment_status: "captured", booking_reference: "BK-1001" },
    });
    const me = (await portalGet(a.host, cookie, "/v1/portal/me")).json();
    assert.equal(me.name, "Ada Obi");
    assert.equal(me.workspace.name, "Portal A");
    // Declared order, with the application's labels.
    assert.deepEqual(
      me.pending_context.fields.map((field: { label: string; value: string }) => [field.label, field.value]),
      [
        ["Booking reference", "BK-1001"],
        ["Payment status", "captured"],
      ],
    );
  });

  test("the request the customer files gets that context, marked as from a signed token, once", async () => {
    const cookie = await signInCustomer(a, { sub: `user-${unique()}`, context: { booking_reference: "BK-2002" } });
    const { ticketId } = await fileRequest(a, cookie);

    const ticket = (await agentGet(a, `/v1/agent/tickets/${ticketId}`)).json();
    assert.equal(ticket.verified_context.source, "identity_token");
    assert.equal(ticket.verified_context.fields[0].value, "BK-2002");
    assert.equal(ticket.messages[0].channel, "portal");

    assert.equal((await portalGet(a.host, cookie, "/v1/portal/me")).json().pending_context, null);
    const second = await fileRequest(a, cookie, "Another question");
    assert.equal((await agentGet(a, `/v1/agent/tickets/${second.ticketId}`)).json().verified_context, null);
  });

  test("a token is accepted once", async () => {
    const token = await identityToken(a);
    assert.equal((await exchange(a.host, { identity_token: token })).statusCode, 204);
    const replay = await exchange(a.host, { identity_token: token });
    assert.equal(replay.statusCode, 401);
    assert.equal(replay.json().error.code, "invalid_identity_token");
  });

  test("forged, expired, long-lived, unsigned and incomplete tokens are rejected", async () => {
    const unsigned =
      Buffer.from(JSON.stringify({ alg: "none", kid: a.sandboxSigning.keyId })).toString("base64url") +
      "." +
      Buffer.from(JSON.stringify({ sub: "user-ada", jti: unique() + unique(), exp: Math.floor(Date.now() / 1000) + 60 })).toString("base64url") +
      ".";
    const bad: Record<string, string> = {
      "wrong secret": await identityToken(a, { secret: "not-the-signing-secret-not-the-signing-secret" }),
      "unknown key": await identityToken(a, { keyId: "sig_sandbox_unknown" }),
      expired: await identityToken(a, { expiresIn: "-2m" }),
      "one hour lifetime": await identityToken(a, { expiresIn: "1h" }),
      "no jti": await identityToken(a, { jti: null }),
      "alg none": unsigned,
      garbage: "this-is-not-a-token-at-all",
    };
    for (const [label, token] of Object.entries(bad)) {
      const response = await exchange(a.host, { identity_token: token });
      assert.equal(response.statusCode, 401, `${label}: ${response.body}`);
      assert.equal(response.cookies.length, 0, `${label} must not set a cookie`);
    }
  });

  test("context the application has not declared is rejected, naming the field", async () => {
    const response = await exchange(a.host, {
      identity_token: await identityToken(a, { context: { card_number: "4242" } }),
    });
    assert.equal(response.statusCode, 422);
    assert.deepEqual(response.json().error.details.fields, ["card_number"]);
  });

  test("a token signed for workspace A does nothing on workspace B's portal", async () => {
    const response = await exchange(b.host, { identity_token: await identityToken(a) });
    assert.equal(response.statusCode, 401);
  });

  test("a hostname that is not a portal is refused", async () => {
    for (const host of ["no-such-workspace.help.localhost:4301", "localhost:4301", `${a.slug}.evil.example`]) {
      const response = await exchange(host, { identity_token: await identityToken(a) });
      assert.equal(response.statusCode, 404, host);
    }
  });

  test("a write from another origin is refused", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/v1/portal/session",
      headers: { host: a.host, origin: "http://evil.example" },
      payload: { identity_token: await identityToken(a) },
    });
    assert.equal(response.statusCode, 403);
  });
});

describe("what a customer can reach", () => {
  test("a session from workspace A is not a session on workspace B", async () => {
    const cookie = await signInCustomer(a);
    assert.equal((await portalGet(a.host, cookie, "/v1/portal/requests")).statusCode, 200);
    assert.equal((await portalGet(b.host, cookie, "/v1/portal/requests")).statusCode, 401);
    assert.equal((await portalGet(a.host, "", "/v1/portal/requests")).statusCode, 401);
  });

  test("one customer cannot see or reply to another customer's request in the same workspace", async () => {
    const ada = await signInCustomer(a, { sub: `ada-${unique()}`, email: `ada-${unique()}@example.com` });
    const ben = await signInCustomer(a, { sub: `ben-${unique()}`, email: `ben-${unique()}@example.com` });
    const { reference } = await fileRequest(a, ada, "Ada's private problem");

    assert.equal((await portalGet(a.host, ada, `/v1/portal/requests/${reference}`)).statusCode, 200);
    assert.equal((await portalGet(a.host, ben, `/v1/portal/requests/${reference}`)).statusCode, 404);
    assert.deepEqual((await portalGet(a.host, ben, "/v1/portal/requests")).json().requests, []);
    const intrusion = await portalPost(a.host, ben, `/v1/portal/requests/${reference}/messages`, { body: "hello" });
    assert.equal(intrusion.statusCode, 404);
  });

  test("team-only notes, owners and queues never reach the customer", async () => {
    const cookie = await signInCustomer(a, { sub: `user-${unique()}` });
    const { reference, ticketId } = await fileRequest(a, cookie);
    const note = `SECRET-NOTE-${unique()}`;
    await agentPost(a, `/v1/agent/tickets/${ticketId}/messages`, { body: note, visibility: "internal" });
    await agentPost(a, `/v1/agent/tickets/${ticketId}/claim`, {});
    await agentPost(a, `/v1/agent/tickets/${ticketId}/messages`, { body: "Could you send the date?", visibility: "public" });

    const detail = await portalGet(a.host, cookie, `/v1/portal/requests/${reference}`);
    const request = detail.json();
    assert.ok(!detail.body.includes(note));
    assert.equal(request.messages.length, 2);
    assert.deepEqual(request.messages.map((message: { from: string }) => message.from), ["you", "team"]);
    assert.equal(request.messages[1].author_name, "Agent A");
    assert.equal(request.customer_status, "needs_your_reply");
    for (const internal of ["assignee", "team_id", "waiting_on", "next_response_due_at", "version"]) {
      assert.ok(!(internal in request), `${internal} must not be exposed`);
    }

    const list = await portalGet(a.host, cookie, "/v1/portal/requests");
    assert.ok(!list.body.includes(note));
    assert.equal(list.json().requests[0].latest_message, "Could you send the date?");
  });

  test("a reply puts the request back with the team", async () => {
    const cookie = await signInCustomer(a, { sub: `user-${unique()}` });
    const { reference, ticketId } = await fileRequest(a, cookie);
    await agentPost(a, `/v1/agent/tickets/${ticketId}/messages`, { body: "Which date?", visibility: "public" });
    assert.equal((await agentGet(a, `/v1/agent/tickets/${ticketId}`)).json().waiting_on, "customer");

    const reply = await portalPost(a.host, cookie, `/v1/portal/requests/${reference}/messages`, { body: "The 5th." });
    assert.equal(reply.statusCode, 201, reply.body);

    const ticket = (await agentGet(a, `/v1/agent/tickets/${ticketId}`)).json();
    assert.equal(ticket.waiting_on, "team");
    assert.ok(ticket.next_response_due_at, "the team's response clock restarts");
    assert.equal(ticket.messages.at(-1).body, "The 5th.");
    const request = (await portalGet(a.host, cookie, `/v1/portal/requests/${reference}`)).json();
    assert.equal(request.customer_status, "team_working");
  });

  test("replying to a resolved request reopens it inside the window and is refused after it", async () => {
    const cookie = await signInCustomer(a, { sub: `user-${unique()}` });
    const { reference, ticketId } = await fileRequest(a, cookie);
    await agentPost(a, `/v1/agent/tickets/${ticketId}/resolve`, { resolution_reason: "Answered" });

    let request = (await portalGet(a.host, cookie, `/v1/portal/requests/${reference}`)).json();
    assert.equal(request.customer_status, "resolved");
    assert.equal(request.reply_reopens, true);

    const reopen = await portalPost(a.host, cookie, `/v1/portal/requests/${reference}/messages`, { body: "Still broken." });
    assert.equal(reopen.statusCode, 201);
    assert.equal(reopen.json().reopened, true);
    assert.equal((await agentGet(a, `/v1/agent/tickets/${ticketId}`)).json().status, "open");

    await agentPost(a, `/v1/agent/tickets/${ticketId}/resolve`, { resolution_reason: "Answered again" });
    await withWorkspace(appPool, a.workspaceId, (tx) =>
      tx.query("UPDATE tickets SET reopen_until = now() - interval '1 minute' WHERE id = $1", [ticketId]),
    );
    request = (await portalGet(a.host, cookie, `/v1/portal/requests/${reference}`)).json();
    assert.equal(request.can_reply, false);
    const tooLate = await portalPost(a.host, cookie, `/v1/portal/requests/${reference}/messages`, { body: "Hello?" });
    assert.equal(tooLate.statusCode, 409);
    assert.equal(tooLate.json().error.code, "request_closed");
  });
});

describe("signing in by email link", () => {
  async function contactId(fixture: Fixture, email: string): Promise<string> {
    const found = await withWorkspace(appPool, fixture.workspaceId, (tx) =>
      tx.query<{ id: string }>("SELECT id FROM contacts WHERE email = $1", [email]),
    );
    return found.rows[0]!.id;
  }
  const queuedFor = async (id: string) =>
    (await ownerPool.query("SELECT 1 FROM graphile_worker._private_jobs WHERE payload->>'contactId' = $1", [id])).rowCount;

  test("asking for a link answers the same for known and unknown addresses, and only queues an email for a customer", async () => {
    const email = `known-${unique()}@example.com`;
    await signInCustomer(a, { sub: `user-${unique()}`, email });
    const id = await contactId(a, email);

    const known = await app.inject({ method: "POST", url: "/v1/portal/sign-in-link", headers: { host: a.host }, payload: { email } });
    const unknown = await app.inject({
      method: "POST",
      url: "/v1/portal/sign-in-link",
      headers: { host: a.host },
      payload: { email: `nobody-${unique()}@example.com` },
    });
    // The same address on another workspace's portal is not a customer there.
    const elsewhere = await app.inject({ method: "POST", url: "/v1/portal/sign-in-link", headers: { host: b.host }, payload: { email } });
    assert.deepEqual([known.statusCode, unknown.statusCode, elsewhere.statusCode], [204, 204, 204]);
    assert.equal(known.body, unknown.body);
    assert.equal(await queuedFor(id), 1);
  });

  test("a link signs in once, on its own workspace only, and shows requests filed under that address", async () => {
    const email = `linked-${unique()}@example.com`;
    const original = await signInCustomer(a, { sub: `user-${unique()}`, email });
    const { reference } = await fileRequest(a, original, "Filed before the email link");
    const id = await contactId(a, email);
    const mint = () => withWorkspace(appPool, a.workspaceId, (tx) => mintPortalLoginToken(tx, a.workspaceId, id, 15));

    const wrongPortal = await exchange(b.host, { login_token: await mint() });
    assert.equal(wrongPortal.statusCode, 401);

    const token = await mint();
    const first = await exchange(a.host, { login_token: token });
    assert.equal(first.statusCode, 204, first.body);
    const cookie = `lxp_portal=${first.cookies.find((entry) => entry.name === "lxp_portal")!.value}`;
    const requests = (await portalGet(a.host, cookie, "/v1/portal/requests")).json().requests;
    assert.deepEqual(requests.map((request: { reference: string }) => request.reference), [reference]);

    const again = await exchange(a.host, { login_token: token });
    assert.equal(again.statusCode, 401);
    assert.equal(again.json().error.code, "sign_in_link_expired");
  });

  test("signing out ends the session", async () => {
    const cookie = await signInCustomer(a);
    const out = await app.inject({ method: "DELETE", url: "/v1/portal/session", headers: { host: a.host, cookie } });
    assert.equal(out.statusCode, 204);
    assert.equal((await portalGet(a.host, cookie, "/v1/portal/me")).statusCode, 401);
  });
});
