import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { SignJWT } from "jose";
import { createPool, loadRootEnv, requireEnv, type Pool } from "@logaxp/db";
import { loadConfig, type Config } from "../src/config.ts";
import { EMBEDDED_SESSION_HOURS } from "../src/lib/portalAuth.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// The help center embedded in another site's page (the widget). A cookie does
// not work there, so the session is a token the page sends in a header.
// Needs a migrated database: pnpm db:up && pnpm db:migrate.

loadRootEnv();

interface Fixture extends Provisioned {
  host: string;
}

const unique = () => randomBytes(6).toString("hex");
let config: Config;
let ownerPool: Pool;
let appPool: Pool;
let app: FastifyInstance;
let a: Fixture;
let b: Fixture;

async function provision(label: string): Promise<Fixture> {
  const suffix = randomBytes(4).toString("hex");
  const slug = `widget-${label}-${suffix}`;
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Widget ${label.toUpperCase()}`,
    ticketPrefix: label === "a" ? "WGA" : "WGB",
    staff: [{ email: `admin-${suffix}@${label}.test`, displayName: "Admin", role: "admin", password: `pw-${randomBytes(12).toString("hex")}` }],
    application: { name: `App ${label}`, slug: `app-${label}`, contextFields: [] },
    sandboxApiKey: `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`,
    secretsKey: requireEnv("SECRETS_KEY"),
  });
  return { ...provisioned, host: `${slug}.${config.portalBaseDomain}` };
}

const identityToken = (fixture: Fixture) =>
  new SignJWT({ email: `shopper-${unique()}@example.com`, name: "Shopper" })
    .setProtectedHeader({ alg: "HS256", kid: fixture.sandboxSigning.keyId })
    .setSubject(`user-${unique()}`)
    .setJti(unique() + unique())
    .setExpirationTime("5m")
    .sign(new TextEncoder().encode(fixture.sandboxSigning.secret));

const signIn = async (fixture: Fixture, embedded: boolean) =>
  app.inject({
    method: "POST",
    url: "/v1/portal/session",
    headers: { host: fixture.host },
    payload: { identity_token: await identityToken(fixture), ...(embedded ? { embedded: true } : {}) },
  });

const withToken = (host: string, token: string, method: "GET" | "POST" | "DELETE", url: string, payload?: object) =>
  app.inject({ method, url, headers: { host, authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });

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

describe("the embedded help center", () => {
  test("signs in without a cookie and carries its session in a header", async () => {
    const response = await signIn(a, true);
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.cookies.length, 0, "no cookie is set: it would be a third-party cookie");
    const { session_token: token, expires_at: expiresAt } = response.json();
    assert.ok(token.length > 20);
    const hours = (Date.parse(expiresAt) - Date.now()) / 3_600_000;
    assert.ok(hours > EMBEDDED_SESSION_HOURS - 1 && hours <= EMBEDDED_SESSION_HOURS, `ends within ${EMBEDDED_SESSION_HOURS} hours, got ${hours}`);

    const me = await withToken(a.host, token, "GET", "/v1/portal/me");
    assert.equal(me.statusCode, 200, me.body);
    assert.equal(me.json().name, "Shopper");
    assert.equal((await app.inject({ url: "/v1/portal/me", headers: { host: a.host } })).statusCode, 401, "nothing without the header");
  });

  test("what the customer writes there is recorded as coming through the widget", async () => {
    const { session_token: token } = (await signIn(a, true)).json();
    const created = await withToken(a.host, token, "POST", "/v1/portal/requests", { subject: "From the widget", body: "Hello from your site." });
    assert.equal(created.statusCode, 201, created.body);
    const reference: string = created.json().reference;
    const reply = await withToken(a.host, token, "POST", `/v1/portal/requests/${reference}/messages`, { body: "One more thing." });
    assert.equal(reply.statusCode, 201, reply.body);

    const { rows } = await ownerPool.query<{ channel: string }>(
      "SELECT m.channel FROM messages m JOIN tickets t ON t.id = m.ticket_id WHERE t.reference = $1 ORDER BY m.seq",
      [reference],
    );
    assert.deepEqual(rows.map((row) => row.channel), ["widget", "widget"]);
  });

  test("the full help center is unchanged: a cookie, and the portal channel", async () => {
    const response = await signIn(a, false);
    assert.equal(response.statusCode, 204);
    const cookie = response.cookies.find((entry) => entry.name === "lxp_portal")!;
    assert.equal(cookie.httpOnly, true);
    const created = await app.inject({
      method: "POST",
      url: "/v1/portal/requests",
      headers: { host: a.host, cookie: `lxp_portal=${cookie.value}` },
      payload: { subject: "From the help center", body: "Hello." },
    });
    assert.equal(created.statusCode, 201, created.body);
    const { rows } = await ownerPool.query<{ channel: string }>(
      "SELECT m.channel FROM messages m JOIN tickets t ON t.id = m.ticket_id WHERE t.reference = $1",
      [created.json().reference],
    );
    assert.deepEqual(rows.map((row) => row.channel), ["portal"]);
  });

  test("a session token works only on its own workspace's help center, and stops when signed out", async () => {
    const { session_token: token } = (await signIn(a, true)).json();
    assert.equal((await withToken(b.host, token, "GET", "/v1/portal/me")).statusCode, 401);
    assert.equal((await withToken(b.host, token, "GET", "/v1/portal/requests")).statusCode, 401);

    assert.equal((await withToken(a.host, token, "DELETE", "/v1/portal/session")).statusCode, 204);
    assert.equal((await withToken(a.host, token, "GET", "/v1/portal/me")).statusCode, 401);
  });

  test("a request from another site's own script is still refused", async () => {
    const { session_token: token } = (await signIn(a, true)).json();
    const forged = await app.inject({
      method: "POST",
      url: "/v1/portal/requests",
      headers: { host: a.host, origin: "https://shop.example", authorization: `Bearer ${token}` },
      payload: { subject: "Forged", body: "Not from the help center's own page." },
    });
    assert.equal(forged.statusCode, 403);
  });
});
