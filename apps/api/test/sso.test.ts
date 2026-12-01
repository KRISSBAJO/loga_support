import "./env.ts";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import { createPool, loadRootEnv, requireEnv, type Pool } from "@logaxp/db";
import { loadConfig, type Config } from "../src/config.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// Single sign-on, against a stand-in identity provider that this test controls:
// a real sign-in end to end, each way a forged or stale answer is refused,
// adding people as they arrive, requiring it, and the walls between workspaces.
// Needs a migrated database: pnpm db:up && pnpm db:migrate.

loadRootEnv();

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const ISSUER = "https://idp.acme.test";
const CLIENT_ID = "logasupport-client";
const CLIENT_SECRET = `secret-${randomBytes(12).toString("hex")}`;

// ---- The stand-in provider ---------------------------------------------------

type PrivateKey = Awaited<ReturnType<typeof generateKeyPair>>["privateKey"];
let signingKey: PrivateKey;
let otherKey: PrivateKey;
let publicJwk: JWK;
/** What the next sign-in will be told about the person. Tests change it to forge things. */
let person: { email?: string; name?: string; email_verified?: boolean | string };
let forge: { issuer?: string; audience?: string; nonce?: string; key?: "other"; expired?: boolean } = {};
/** Codes the provider has handed out: what was asked for, to check when the code is redeemed. */
const issued = new Map<string, { nonce: string; challenge: string; redirect: string }>();
const calls: string[] = [];

const idp = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
  const url = new URL(String(input));
  calls.push(`${init?.method ?? "GET"} ${url.origin}${url.pathname}`);
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  if (url.origin !== ISSUER) return json({ error: "no such provider" }, 404);
  if (url.pathname === "/.well-known/openid-configuration") {
    return json({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/authorize`, token_endpoint: `${ISSUER}/token`, jwks_uri: `${ISSUER}/keys` });
  }
  if (url.pathname === "/keys") return json({ keys: [{ ...publicJwk, kid: "k1", use: "sig", alg: "RS256" }] });
  if (url.pathname === "/token" && init?.method === "POST") {
    const form = new URLSearchParams(String(init.body));
    const grant = issued.get(form.get("code") ?? "");
    // A real provider checks all of these; so does this one.
    const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
    if (!grant || form.get("client_id") !== CLIENT_ID || form.get("client_secret") !== CLIENT_SECRET || challenge !== grant.challenge || form.get("redirect_uri") !== grant.redirect) {
      return json({ error: "invalid_grant" }, 400);
    }
    issued.delete(form.get("code")!);
    const token = await new SignJWT({ nonce: forge.nonce ?? grant.nonce, ...person })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(forge.issuer ?? ISSUER)
      .setAudience(forge.audience ?? CLIENT_ID)
      .setSubject("subject-1")
      .setIssuedAt()
      .setExpirationTime(forge.expired ? "-1h" : "5m")
      .sign(forge.key === "other" ? otherKey : signingKey);
    return json({ access_token: "unused", token_type: "Bearer", id_token: token });
  }
  return json({ error: "not found" }, 404);
}) as typeof fetch;

// ---- The workspaces ------------------------------------------------------------

interface Fixture extends Provisioned {
  slug: string;
  admin: string;
  emails: { admin: string; agent: string };
}
let config: Config;
let ownerPool: Pool;
let appPool: Pool;
let app: FastifyInstance;
let a: Fixture;
let b: Fixture;

type Method = "GET" | "PUT" | "DELETE" | "PATCH" | "POST";
const call = (method: Method, cookie: string, url: string, payload?: object) => app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });

async function provision(label: string, domain: string): Promise<Fixture> {
  const suffix = randomBytes(4).toString("hex");
  const slug = `sso-${label}-${suffix}`;
  const emails = { admin: `admin-${suffix}@${domain}`, agent: `agent-${suffix}@${domain}` };
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `SSO ${label}`,
    ticketPrefix: label === "a" ? "SSA" : "SSB",
    staff: [
      { email: emails.admin, displayName: "Admin", role: "admin", password: PASSWORD },
      { email: emails.agent, displayName: "Agent", role: "agent", password: PASSWORD },
    ],
    application: { name: "Shop", slug: "shop", contextFields: [] },
    sandboxApiKey: `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`,
    secretsKey: requireEnv("SECRETS_KEY"),
  });
  const signIn = await app.inject({ method: "POST", url: "/v1/staff/sessions", payload: { workspace: slug, email: emails.admin, password: PASSWORD } });
  assert.equal(signIn.statusCode, 204, signIn.body);
  return { ...provisioned, slug, emails, admin: `lxp_staff=${signIn.cookies.find((entry) => entry.name === "lxp_staff")!.value}` };
}

let domain: string;
const connection = (extra: object = {}) => ({
  issuer: ISSUER,
  client_id: CLIENT_ID,
  client_secret: CLIENT_SECRET,
  email_domains: [domain],
  enabled: true,
  auto_provision: true,
  default_desks: ["customer"],
  enforced: false,
  ...extra,
});

/** Starts a sign-in and plays the provider's part: the person signs in there and is sent back with a code. */
async function begin(query: string) {
  const started = await app.inject({ method: "GET", url: `/v1/staff/sso/start?${query}` });
  assert.equal(started.statusCode, 302, started.body);
  const location = new URL(started.headers.location as string);
  if (location.origin !== ISSUER) return { location, callback: null };
  const code = randomBytes(12).toString("hex");
  issued.set(code, { nonce: location.searchParams.get("nonce")!, challenge: location.searchParams.get("code_challenge")!, redirect: location.searchParams.get("redirect_uri")! });
  return { location, callback: `/v1/staff/sso/callback?code=${code}&state=${location.searchParams.get("state")}` };
}

/** A whole sign-in. Returns the session cookie, or the reason the sign-in page is given. */
async function signIn(query: string): Promise<{ cookie: string | null; error: string | null }> {
  const { location, callback } = await begin(query);
  if (!callback) return { cookie: null, error: location.searchParams.get("sso_error") };
  const back = await app.inject({ method: "GET", url: callback });
  assert.equal(back.statusCode, 302, back.body);
  const session = back.cookies.find((entry) => entry.name === "lxp_staff");
  return { cookie: session ? `lxp_staff=${session.value}` : null, error: new URL(back.headers.location as string).searchParams.get("sso_error") };
}
const me = async (cookie: string) => (await call("GET", cookie, "/v1/staff/me")).json() as { display_name: string; role: string; role_name: string; workspace: { slug: string } };

before(async () => {
  config = {
    ...loadConfig(),
    rateLimits: { global: 100_000, signIn: 100_000, createTicket: 100_000, portalSignIn: 100_000, upload: 100_000, signup: 100_000, ai: 100_000 },
  };
  ownerPool = createPool(requireEnv("DATABASE_OWNER_URL"));
  appPool = createPool(requireEnv("DATABASE_APP_URL"));
  app = await buildApp(appPool, config, { ssoFetch: idp });
  const keys = await generateKeyPair("RS256");
  signingKey = keys.privateKey;
  publicJwk = await exportJWK(keys.publicKey);
  otherKey = (await generateKeyPair("RS256")).privateKey;
  domain = `acme-${randomBytes(4).toString("hex")}.test`;
  a = await provision("a", domain);
  b = await provision("b", `other-${randomBytes(4).toString("hex")}.test`);
  person = { email: a.emails.agent, name: "Agent From Provider", email_verified: true };
});

after(async () => {
  await app.close();
  await appPool.end();
  await ownerPool.end();
});

describe("setting it up", () => {
  test("administrators only; the provider must answer, and the secret is never given back", async () => {
    const agent = await app.inject({ method: "POST", url: "/v1/staff/sessions", payload: { workspace: a.slug, email: a.emails.agent, password: PASSWORD } });
    const agentCookie = `lxp_staff=${agent.cookies.find((entry) => entry.name === "lxp_staff")!.value}`;
    assert.equal((await call("GET", agentCookie, "/v1/admin/sso")).statusCode, 403);
    assert.equal((await call("PUT", agentCookie, "/v1/admin/sso", connection())).statusCode, 403);

    const empty = (await call("GET", a.admin, "/v1/admin/sso")).json();
    assert.equal(empty.connection, null);
    assert.equal(empty.callback_url, `${config.webOrigin}/v1/staff/sso/callback`);

    const refuse = async (body: object, code: string) => assert.equal((await call("PUT", a.admin, "/v1/admin/sso", body)).json().error.code, code, JSON.stringify(body));
    await refuse(connection({ issuer: "http://idp.acme.test" }), "invalid_issuer");
    await refuse(connection({ issuer: "https://nobody.test" }), "provider_unreachable");
    await refuse(connection({ issuer: `${ISSUER}/tenant-b` }), "provider_unreachable");
    await refuse(connection({ email_domains: ["gmail.com"] }), "public_domain");
    await refuse(connection({ client_secret: undefined }), "secret_required");
    await refuse(connection({ default_desks: ["employee"] }), "desk_not_enabled");

    const saved = await call("PUT", a.admin, "/v1/admin/sso", connection());
    assert.equal(saved.statusCode, 200, saved.body);
    assert.equal(saved.json().connection.issuer, ISSUER);
    assert.ok(!saved.body.includes(CLIENT_SECRET) && !("client_secret" in saved.json().connection));
    assert.match(saved.json().sign_in_url, new RegExp(`/v1/staff/sso/start\\?workspace=${a.slug}$`));
    const stored = await ownerPool.query<{ client_secret: string }>("SELECT client_secret FROM sso_connections WHERE workspace_id = $1", [a.workspaceId]);
    assert.ok(stored.rows[0]!.client_secret.startsWith("v1:") && !stored.rows[0]!.client_secret.includes(CLIENT_SECRET), "the secret is stored encrypted");

    // A later save without the secret keeps it.
    assert.equal((await call("PUT", a.admin, "/v1/admin/sso", connection({ client_secret: undefined }))).statusCode, 200);
  });
});

describe("signing in", () => {
  test("someone on the team goes to the provider and comes back signed in to their own workspace", async () => {
    const { location } = await begin(`workspace=${a.slug}`);
    assert.equal(`${location.origin}${location.pathname}`, `${ISSUER}/authorize`);
    assert.equal(location.searchParams.get("client_id"), CLIENT_ID);
    assert.equal(location.searchParams.get("redirect_uri"), `${config.webOrigin}/v1/staff/sso/callback`);
    assert.equal(location.searchParams.get("code_challenge_method"), "S256");
    assert.ok(!location.toString().includes(CLIENT_SECRET), "the secret never goes through the browser");

    const signed = await signIn(`workspace=${a.slug}`);
    assert.equal(signed.error, null);
    const who = await me(signed.cookie!);
    assert.deepEqual([who.display_name, who.role, who.workspace.slug], ["Agent", "agent", a.slug], "an existing person keeps their own name and role");

    // By email address: the domain says which workspace.
    assert.equal((await signIn(`email=${encodeURIComponent(a.emails.agent)}`)).error, null);
    const audit = await ownerPool.query("SELECT 1 FROM audit_log WHERE workspace_id = $1 AND action = 'staff.signed_in' AND data ->> 'method' = 'single sign-on'", [a.workspaceId]);
    assert.equal(audit.rowCount, 2);
  });

  test("the native app: signs in through the phone's browser, gets a code back, and trades it with its secret for a token", async () => {
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const start = (query: string) => app.inject({ method: "GET", url: `/v1/staff/sso/start?workspace=${a.slug}&${query}` });
    assert.equal((await start(`app_return=${encodeURIComponent("https://evil.test/steal")}&app_challenge=${challenge}`)).statusCode, 400, "only the app's own address");
    assert.equal((await start("app_return=logarelay%3A%2F%2Fsso")).statusCode, 400, "the challenge is required");

    const begun = await start(`app_return=${encodeURIComponent("logarelay://sso")}&app_challenge=${challenge}`);
    assert.equal(begun.statusCode, 302, begun.body);
    const handoff = begun.cookies.find((entry) => entry.name === "lxp_app_sso")!;
    const location = new URL(begun.headers.location as string);
    const providerCode = randomBytes(12).toString("hex");
    issued.set(providerCode, { nonce: location.searchParams.get("nonce")!, challenge: location.searchParams.get("code_challenge")!, redirect: location.searchParams.get("redirect_uri")! });
    const back = await app.inject({ method: "GET", url: `/v1/staff/sso/callback?code=${providerCode}&state=${location.searchParams.get("state")}`, headers: { cookie: `lxp_app_sso=${handoff.value}` } });
    assert.equal(back.statusCode, 302, back.body);
    assert.ok(!back.cookies.some((entry) => entry.name === "lxp_staff" && entry.value), "no browser session for an app's sign-in");
    const toApp = new URL(back.headers.location as string);
    assert.equal(`${toApp.protocol}//${toApp.host}`, "logarelay://sso");
    const code = toApp.searchParams.get("code")!;
    assert.ok(code && !back.headers.location!.includes("lxp_st_"), "a code, never a token, in the address");

    const trade = (body: object) => app.inject({ method: "POST", url: "/v1/staff/app-sessions/sso", payload: body });
    assert.equal((await trade({ code, verifier: randomBytes(32).toString("base64url") })).statusCode, 401, "the wrong secret");
    assert.equal((await trade({ code, verifier })).statusCode, 401, "and the code is spent by a wrong try");

    // Again, properly this time.
    const again = await start(`app_return=${encodeURIComponent("logarelay://sso")}&app_challenge=${challenge}`);
    const where = new URL(again.headers.location as string);
    const second = randomBytes(12).toString("hex");
    issued.set(second, { nonce: where.searchParams.get("nonce")!, challenge: where.searchParams.get("code_challenge")!, redirect: where.searchParams.get("redirect_uri")! });
    const returned = await app.inject({ method: "GET", url: `/v1/staff/sso/callback?code=${second}&state=${where.searchParams.get("state")}`, headers: { cookie: `lxp_app_sso=${again.cookies.find((entry) => entry.name === "lxp_app_sso")!.value}` } });
    const good = new URL(returned.headers.location as string).searchParams.get("code")!;
    const traded = await trade({ code: good, verifier });
    assert.equal(traded.statusCode, 200, traded.body);
    assert.match(traded.json().token, /^lxp_st_/);
    const bearer = { authorization: `Bearer ${traded.json().token}` };
    assert.equal((await app.inject({ method: "GET", url: "/v1/staff/me", headers: bearer })).json().display_name, "Agent");
    assert.equal((await trade({ code: good, verifier })).statusCode, 401, "once");
  });

  test("the native app with a password: a bearer token that works everywhere, until the app signs out", async () => {
    const signed = await app.inject({ method: "POST", url: "/v1/staff/app-sessions", payload: { workspace: a.slug, email: a.emails.agent, password: PASSWORD } });
    assert.equal(signed.statusCode, 200, signed.body);
    assert.ok(!signed.cookies.some((entry) => entry.name === "lxp_staff"), "no cookie");
    const { token, expires_at: expires } = signed.json();
    assert.ok(new Date(expires).getTime() - Date.now() > 25 * 86_400_000, "a month");
    const bearer = { authorization: `Bearer ${token}` };
    assert.equal((await app.inject({ method: "GET", url: "/v1/agent/inbox-counts", headers: bearer })).statusCode, 200);
    assert.equal((await app.inject({ method: "GET", url: "/v1/agent/inbox-counts", headers: { authorization: "Bearer lxp_st_not-a-real-token-at-all" } })).statusCode, 401);
    assert.equal((await app.inject({ method: "POST", url: "/v1/staff/app-sessions", payload: { workspace: a.slug, email: a.emails.agent, password: "wrong" } })).statusCode, 401);
    assert.equal((await app.inject({ method: "DELETE", url: "/v1/staff/app-sessions", headers: bearer })).statusCode, 204);
    assert.equal((await app.inject({ method: "GET", url: "/v1/agent/inbox-counts", headers: bearer })).statusCode, 401, "signed out");
  });

  test("a new person at the right domain is added as an agent as they arrive", async () => {
    const email = `newcomer-${randomBytes(3).toString("hex")}@${domain}`;
    person = { email, name: "Nia Newcomer", email_verified: true };
    const signed = await signIn(`workspace=${a.slug}`);
    assert.equal(signed.error, null);
    const who = await me(signed.cookie!);
    assert.deepEqual([who.display_name, who.role, who.role_name], ["Nia Newcomer", "agent", "Agent"]);
    assert.equal((await ownerPool.query("SELECT 1 FROM audit_log WHERE workspace_id = $1 AND action = 'staff.provisioned'", [a.workspaceId])).rowCount, 1);

    // They have no password that anyone knows.
    const guess = await app.inject({ method: "POST", url: "/v1/staff/sessions", payload: { email, password: "password123" } });
    assert.equal(guess.statusCode, 401);

    // With adding switched off, a stranger at the right domain is turned away.
    assert.equal((await call("PUT", a.admin, "/v1/admin/sso", connection({ auto_provision: false }))).statusCode, 200);
    person = { email: `stranger@${domain}`, email_verified: true };
    assert.deepEqual(await signIn(`workspace=${a.slug}`), { cookie: null, error: "not_a_member" });
    assert.equal((await call("PUT", a.admin, "/v1/admin/sso", connection())).statusCode, 200);
  });
});

describe("what is refused", () => {
  const refused = async (reason: string, expected: string) => {
    const result = await signIn(`workspace=${a.slug}`);
    assert.deepEqual(result, { cookie: null, error: expected }, reason);
  };

  test("an answer that is forged, stale, or for someone else", async () => {
    person = { email: a.emails.agent, email_verified: true };

    forge = { key: "other" };
    await refused("signed by a key the provider does not publish", "provider_refused");
    forge = { issuer: "https://evil.test" };
    await refused("issued by someone else", "provider_refused");
    forge = { audience: "another-application" };
    await refused("meant for another application", "provider_refused");
    forge = { nonce: "not-the-one-this-sign-in-started-with" };
    await refused("replayed from another sign-in", "provider_refused");
    forge = { expired: true };
    await refused("expired", "provider_refused");
    forge = {};

    person = { email: a.emails.agent, email_verified: false };
    await refused("an address the provider has not verified", "email_unverified");
    person = { name: "No Address" };
    await refused("no email address at all", "no_email");
    person = { email: `ceo@somewhere-else.test`, email_verified: true };
    await refused("an address outside the connection's domains", "domain_not_allowed");
    person = { email: a.emails.agent, email_verified: true };
  });

  test("a sign-in can come back once, and only one that was started here", async () => {
    const { callback } = await begin(`workspace=${a.slug}`);
    const first = await app.inject({ method: "GET", url: callback! });
    assert.ok(first.cookies.some((entry) => entry.name === "lxp_staff"));
    const again = await app.inject({ method: "GET", url: callback! });
    assert.equal(new URL(again.headers.location as string).searchParams.get("sso_error"), "expired");
    assert.ok(!again.cookies.some((entry) => entry.name === "lxp_staff"));

    const invented = await app.inject({ method: "GET", url: `/v1/staff/sso/callback?code=anything&state=${randomBytes(20).toString("hex")}` });
    assert.equal(new URL(invented.headers.location as string).searchParams.get("sso_error"), "expired");
    const cancelled = await app.inject({ method: "GET", url: "/v1/staff/sso/callback?error=access_denied&state=whatever-it-was" });
    assert.equal(new URL(cancelled.headers.location as string).searchParams.get("sso_error"), "cancelled");

    // A state that has waited too long is no good either.
    const late = await begin(`workspace=${a.slug}`);
    await ownerPool.query("UPDATE sso_states SET expires_at = now() - interval '1 minute' WHERE workspace_id = $1", [a.workspaceId]);
    const tooLate = await app.inject({ method: "GET", url: late.callback! });
    assert.equal(new URL(tooLate.headers.location as string).searchParams.get("sso_error"), "expired");
  });

  test("someone removed from the team stays removed, whatever the provider says", async () => {
    const member = await ownerPool.query<{ id: string }>(
      "SELECT m.id FROM staff_memberships m JOIN staff_users u ON u.id = m.staff_user_id WHERE m.workspace_id = $1 AND u.email = $2",
      [a.workspaceId, a.emails.agent],
    );
    assert.equal((await call("PATCH", a.admin, `/v1/admin/members/${member.rows[0]!.id}`, { active: false })).statusCode, 204);
    assert.deepEqual(await signIn(`workspace=${a.slug}`), { cookie: null, error: "removed" });
    assert.equal((await call("PATCH", a.admin, `/v1/admin/members/${member.rows[0]!.id}`, { active: true })).statusCode, 204);
    assert.equal((await signIn(`workspace=${a.slug}`)).error, null);
  });
});

describe("requiring it", () => {
  test("agents must use the provider; an administrator can still get in with a password", async () => {
    assert.equal((await call("PUT", a.admin, "/v1/admin/sso", connection({ enforced: true }))).statusCode, 200);

    const agent = await app.inject({ method: "POST", url: "/v1/staff/sessions", payload: { workspace: a.slug, email: a.emails.agent, password: PASSWORD } });
    assert.equal(agent.statusCode, 403);
    assert.equal(agent.json().error.code, "sso_required");
    assert.ok(!agent.cookies.some((entry) => entry.name === "lxp_staff"));

    const admin = await app.inject({ method: "POST", url: "/v1/staff/sessions", payload: { workspace: a.slug, email: a.emails.admin, password: PASSWORD } });
    assert.equal(admin.statusCode, 204, "so a broken connection cannot lock the workspace out");
    assert.equal((await signIn(`workspace=${a.slug}`)).error, null, "and the provider still works for the agent");

    assert.equal((await call("PUT", a.admin, "/v1/admin/sso", connection({ enforced: false }))).statusCode, 200);
    const back = await app.inject({ method: "POST", url: "/v1/staff/sessions", payload: { workspace: a.slug, email: a.emails.agent, password: PASSWORD } });
    assert.equal(back.statusCode, 204);
  });
});

describe("between workspaces", () => {
  test("a workspace without a connection has none, and one workspace's provider opens no other", async () => {
    assert.deepEqual(await signIn(`workspace=${b.slug}`), { cookie: null, error: "not_set_up" });
    assert.deepEqual(await signIn("workspace=no-such-workspace"), { cookie: null, error: "not_set_up" });
    assert.deepEqual(await signIn(`email=${encodeURIComponent(b.emails.agent)}`), { cookie: null, error: "not_set_up" });
    assert.equal((await call("GET", b.admin, "/v1/admin/sso")).json().connection, null);

    // Workspace A's provider vouches for an address that belongs to workspace B's agent.
    person = { email: b.emails.agent, email_verified: true };
    assert.deepEqual(await signIn(`workspace=${a.slug}`), { cookie: null, error: "domain_not_allowed" });
    person = { email: a.emails.agent, email_verified: true };

    // Two workspaces taking the same domain: an email address alone no longer says which.
    assert.equal((await call("PUT", b.admin, "/v1/admin/sso", connection())).statusCode, 200);
    assert.deepEqual(await signIn(`email=${encodeURIComponent(a.emails.agent)}`), { cookie: null, error: "ask_for_link" });
    assert.equal((await signIn(`workspace=${a.slug}`)).error, null);
    // And being let in to one is not being let in to the other.
    const inB = await signIn(`workspace=${b.slug}`);
    assert.equal((await me(inB.cookie!)).workspace.slug, b.slug);
    assert.equal((await me(inB.cookie!)).display_name, a.emails.agent.split("@")[0], "added to B as a membership of its own");
    assert.equal((await ownerPool.query("SELECT 1 FROM staff_memberships WHERE workspace_id = $1", [b.workspaceId])).rowCount, 3);
  });

  test("removing the connection ends it, and says so in the audit log without the secret", async () => {
    assert.equal((await call("DELETE", a.admin, "/v1/admin/sso")).statusCode, 204);
    assert.equal((await call("DELETE", a.admin, "/v1/admin/sso")).statusCode, 404);
    assert.deepEqual(await signIn(`workspace=${a.slug}`), { cookie: null, error: "not_set_up" });

    const log = await ownerPool.query<{ action: string; data: object }>("SELECT action, data FROM audit_log WHERE workspace_id = $1 AND action LIKE 'sso.%' ORDER BY id", [a.workspaceId]);
    assert.equal(log.rows.at(-1)!.action, "sso.removed");
    assert.ok(log.rows.length >= 6);
    assert.ok(!JSON.stringify(log.rows).includes(CLIENT_SECRET));
    assert.ok(calls.every((entry) => entry.includes(ISSUER) || entry.includes("nobody.test")), "the server called nothing but the provider it was given");
  });
});
