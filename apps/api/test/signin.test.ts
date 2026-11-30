import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { createPool, requireEnv, type Pool } from "@logaxp/db";
import type { OutboundEmail } from "../../worker/src/email.ts";
import { sendStaffSignInLink } from "../../worker/src/sendStaffSignInLink.ts";
import { loadConfig, type Config } from "../src/config.ts";
import { provisionWorkspace } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// Staff sign-in without typing a workspace: by password, or by an emailed link.

const unique = () => randomBytes(5).toString("hex");
const PASSWORD = `a-long-password-${unique()}`;
let config: Config;
let ownerPool: Pool;
let appPool: Pool;
let app: FastifyInstance;

// One person in two workspaces, and one person in a single workspace.
const shared = `shared-${unique()}@example.com`;
const solo = `solo-${unique()}@example.com`;
const first = `signin-one-${unique()}`;
const second = `signin-two-${unique()}`;

const post = (url: string, payload: object) => app.inject({ method: "POST", url, payload });
const sessionCookie = (response: Awaited<ReturnType<typeof post>>) => response.cookies.find((cookie) => cookie.name === "lxp_staff");
const workspaceOf = async (response: Awaited<ReturnType<typeof post>>) =>
  (await app.inject({ url: "/v1/staff/me", headers: { cookie: `lxp_staff=${sessionCookie(response)!.value}` } })).json().workspace.slug;

async function workspace(slug: string, name: string, staff: { email: string; displayName: string }[]) {
  await provisionWorkspace(ownerPool, {
    slug,
    name,
    ticketPrefix: "SGN",
    staff: staff.map((person) => ({ ...person, role: "agent" as const, password: PASSWORD })),
    application: { name: "App", slug: "app", contextFields: [] },
    sandboxApiKey: `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`,
    secretsKey: requireEnv("SECRETS_KEY"),
  });
}

/** Does what the worker does, and returns the token from the emailed link (or null if no email went out). */
async function emailedToken(email: string): Promise<string | null> {
  const sent: OutboundEmail[] = [];
  await sendStaffSignInLink(appPool, { send: async (message) => void sent.push(message) }, config.webOrigin, { email });
  if (sent.length === 0) return null;
  assert.equal(sent[0]!.to, email);
  return /\/sign-in#token=(\S+)/.exec(sent[0]!.text)![1]!;
}

before(async () => {
  config = {
    ...loadConfig(),
    rateLimits: { global: 100_000, signIn: 100_000, createTicket: 100_000, portalSignIn: 100_000, upload: 100_000, signup: 100_000, ai: 100_000 },
  };
  ownerPool = createPool(requireEnv("DATABASE_OWNER_URL"));
  appPool = createPool(requireEnv("DATABASE_APP_URL"));
  app = await buildApp(appPool, config);
  await workspace(first, "Alpha Co", [
    { email: shared, displayName: "Sam" },
    { email: solo, displayName: "Solo" },
  ]);
  await workspace(second, "Beta Co", [{ email: shared, displayName: "Sam" }]);
});

after(async () => {
  await app.close();
  await appPool.end();
  await ownerPool.end();
});

describe("signing in with a password", () => {
  test("someone in one workspace goes straight in without naming it", async () => {
    const response = await post("/v1/staff/sessions", { email: solo, password: PASSWORD });
    assert.equal(response.statusCode, 204, response.body);
    assert.equal(await workspaceOf(response), first);
  });

  test("someone in several is shown them only after the password checks out, then picks one", async () => {
    const response = await post("/v1/staff/sessions", { email: shared, password: PASSWORD });
    assert.equal(response.statusCode, 200);
    assert.equal(sessionCookie(response), undefined, "no session until a workspace is chosen");
    assert.deepEqual(response.json(), {
      workspaces: [
        { slug: first, name: "Alpha Co" },
        { slug: second, name: "Beta Co" },
      ],
    });

    const chosen = await post("/v1/staff/sessions", { email: shared, password: PASSWORD, workspace: second });
    assert.equal(chosen.statusCode, 204);
    assert.equal(await workspaceOf(chosen), second);
  });

  test("a wrong password, an unknown email and a workspace that is not theirs all look the same", async () => {
    const attempts = [
      { email: shared, password: "the-wrong-password" },
      { email: `nobody-${unique()}@example.com`, password: PASSWORD },
      { email: solo, password: PASSWORD, workspace: second },
      { email: solo, password: "the-wrong-password", workspace: first },
    ];
    const bodies = new Set<string>();
    for (const attempt of attempts) {
      const response = await post("/v1/staff/sessions", attempt);
      assert.equal(response.statusCode, 401, JSON.stringify(attempt));
      assert.equal(sessionCookie(response), undefined);
      bodies.add(response.body);
    }
    assert.equal(bodies.size, 1, "the response gives nothing away about which part was wrong");
  });

  test("a deactivated membership is no longer a way in", async () => {
    const email = `leaver-${unique()}@example.com`;
    const slug = `signin-left-${unique()}`;
    await workspace(slug, "Gamma Co", [{ email, displayName: "Leaver" }]);
    assert.equal((await post("/v1/staff/sessions", { email, password: PASSWORD })).statusCode, 204);
    await ownerPool.query(
      "UPDATE staff_memberships SET deactivated_at = now() WHERE staff_user_id = (SELECT id FROM staff_users WHERE email = $1)",
      [email],
    );
    assert.equal((await post("/v1/staff/sessions", { email, password: PASSWORD })).statusCode, 401);
  });
});

describe("signing in with an emailed link", () => {
  test("asking for a link answers the same for any address, and only a real account is emailed", async () => {
    const known = await post("/v1/staff/sign-in-link", { email: solo });
    const unknown = await post("/v1/staff/sign-in-link", { email: `nobody-${unique()}@example.com` });
    assert.deepEqual([known.statusCode, unknown.statusCode], [204, 204]);
    assert.equal(known.body, unknown.body);
    assert.equal(await emailedToken(`nobody-${unique()}@example.com`), null);
  });

  test("the link signs in once", async () => {
    const token = (await emailedToken(solo))!;
    const response = await post("/v1/staff/sessions/link", { token });
    assert.equal(response.statusCode, 204, response.body);
    assert.equal(await workspaceOf(response), first);
    assert.equal((await post("/v1/staff/sessions/link", { token })).statusCode, 401);
  });

  test("with several workspaces, choosing does not spend the link but entering does", async () => {
    const token = (await emailedToken(shared))!;
    const choices = await post("/v1/staff/sessions/link", { token });
    assert.equal(choices.statusCode, 200);
    assert.deepEqual(choices.json().workspaces.map((entry: { slug: string }) => entry.slug), [first, second]);
    assert.equal(sessionCookie(choices), undefined);

    // A workspace that is not theirs is refused, and the refusal spends the link.
    const other = (await emailedToken(solo))!;
    assert.equal((await post("/v1/staff/sessions/link", { token: other, workspace: second })).statusCode, 401);
    assert.equal((await post("/v1/staff/sessions/link", { token: other, workspace: first })).statusCode, 401);

    const entered = await post("/v1/staff/sessions/link", { token, workspace: first });
    assert.equal(entered.statusCode, 204);
    assert.equal(await workspaceOf(entered), first);
    assert.equal((await post("/v1/staff/sessions/link", { token, workspace: second })).statusCode, 401);
  });

  test("an expired or invented link is refused", async () => {
    const token = (await emailedToken(solo))!;
    await ownerPool.query("UPDATE staff_login_tokens SET expires_at = now() - interval '1 minute' WHERE used_at IS NULL");
    assert.equal((await post("/v1/staff/sessions/link", { token })).statusCode, 401);
    assert.equal((await post("/v1/staff/sessions/link", { token: "an-invented-token-an-invented-token" })).statusCode, 401);
  });
});

describe("choosing a new password", () => {
  const cookieOf = (response: { cookies: { name: string; value: string }[] }) => `lxp_staff=${response.cookies.find((cookie) => cookie.name === "lxp_staff")!.value}`;
  const password = (method: "GET" | "PUT", cookie: string, payload?: object) => app.inject({ method, url: "/v1/staff/password", headers: { cookie }, ...(payload ? { payload } : {}) });
  const me = (cookie: string) => app.inject({ method: "GET", url: "/v1/staff/me", headers: { cookie } });
  const NEXT = `next-${unique()}-password`;
  const LATER = `later-${unique()}-password`;

  test("needs the current one, and ends every other session of theirs", async () => {
    const here = cookieOf(await post("/v1/staff/sessions", { email: solo, password: PASSWORD }));
    const elsewhere = cookieOf(await post("/v1/staff/sessions", { email: solo, password: PASSWORD }));
    assert.equal((await password("GET", here)).json().needs_current, true);
    assert.equal((await password("PUT", here, { new_password: NEXT })).statusCode, 422, "no proof of who is asking");
    assert.equal((await password("PUT", here, { new_password: NEXT, current_password: "not-the-password" })).statusCode, 422);
    assert.equal((await password("PUT", here, { new_password: "short", current_password: PASSWORD })).statusCode, 400);
    assert.equal((await app.inject({ method: "PUT", url: "/v1/staff/password", payload: { new_password: NEXT } })).statusCode, 401);

    assert.equal((await password("PUT", here, { new_password: NEXT, current_password: PASSWORD })).statusCode, 204);
    assert.equal((await me(here)).statusCode, 200, "this browser stays signed in");
    assert.equal((await me(elsewhere)).statusCode, 401, "the other one is signed out");
    assert.equal((await post("/v1/staff/sessions", { email: solo, password: PASSWORD })).statusCode, 401, "the old password is dead");
    assert.equal((await post("/v1/staff/sessions", { email: solo, password: NEXT })).statusCode, 204);
    const audit = await ownerPool.query("SELECT 1 FROM audit_log WHERE action = 'staff.password_changed' AND actor_id = (SELECT m.id FROM staff_memberships m JOIN staff_users u ON u.id = m.staff_user_id WHERE u.email = $1)", [solo]);
    assert.equal(audit.rowCount, 1);
  });

  test("someone who forgot it comes in by an emailed link and sets a new one, once, within half an hour", async () => {
    const byLink = cookieOf(await post("/v1/staff/sessions/link", { token: (await emailedToken(solo))! }));
    assert.equal((await password("GET", byLink)).json().needs_current, false);
    assert.equal((await password("PUT", byLink, { new_password: LATER })).statusCode, 204);
    assert.equal((await post("/v1/staff/sessions", { email: solo, password: LATER })).statusCode, 204);
    // The link proved who they were once. Changing it again needs the password they just chose.
    assert.equal((await password("PUT", byLink, { new_password: NEXT })).statusCode, 422);

    // A link from an hour ago proves nothing now.
    const stale = cookieOf(await post("/v1/staff/sessions/link", { token: (await emailedToken(solo))! }));
    await ownerPool.query("UPDATE staff_sessions SET created_at = now() - interval '31 minutes' WHERE by_link AND staff_user_id = (SELECT id FROM staff_users WHERE email = $1)", [solo]);
    assert.equal((await password("GET", stale)).json().needs_current, true);
    assert.equal((await password("PUT", stale, { new_password: NEXT })).statusCode, 422);
    // And a password sign-in never counts as a link.
    const plain = cookieOf(await post("/v1/staff/sessions", { email: solo, password: LATER }));
    assert.equal((await password("GET", plain)).json().needs_current, true);
  });
});
