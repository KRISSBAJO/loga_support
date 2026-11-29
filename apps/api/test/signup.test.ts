import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { createPool, purgeAbandonedSignups, requireEnv, type Pool } from "@logaxp/db";
import type { OutboundEmail } from "../../worker/src/email.ts";
import { sendSignupEmail } from "../../worker/src/sendSignupEmail.ts";
import { loadConfig, type Config } from "../src/config.ts";
import { buildApp } from "../src/server.ts";
import { slugFromName } from "../src/services/signup.ts";

// Self-serve registration: the steps, the emailed link, and the workspace it creates.

const unique = () => randomBytes(5).toString("hex");
const PASSWORD = `a-long-password-${unique()}`;
let config: Config;
let ownerPool: Pool;
let appPool: Pool;
let app: FastifyInstance;

/** As the form does: a registration carries the token the form was handed when it loaded. */
const formToken = async () => (await app.inject({ url: "/v1/signup/options" })).json().form_token as string;
const post = async (url: string, payload: object, headers: Record<string, string> = {}) =>
  app.inject({ method: "POST", url, payload: url === "/v1/signup" && !("form_token" in payload) ? { ...payload, form_token: await formToken() } : payload, headers });

function details(overrides: object = {}) {
  const id = unique();
  return {
    email: `founder-${id}@example.com`,
    first_name: "Christopher",
    last_name: "Adebajo",
    phone: "+1 615 555 0100",
    company_name: `Acme ${id}`,
    company_size: "1-9",
    use_case: "customers",
    ...overrides,
  };
}

/** Does what the worker does when the job runs, and returns the token from the emailed link. */
async function emailedToken(email: string): Promise<string> {
  const pending = await ownerPool.query<{ id: string }>(
    "SELECT id FROM signups WHERE email = $1 AND completed_at IS NULL ORDER BY created_at DESC LIMIT 1",
    [email],
  );
  const sent: OutboundEmail[] = [];
  await sendSignupEmail(appPool, { send: async (message) => void sent.push(message) }, config.webOrigin, {
    signupId: pending.rows[0]!.id,
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.to, email);
  const link = /(\S+\/signup\/verify#token=(\S+))/.exec(sent[0]!.text);
  assert.ok(link, "the email contains the verification link");
  assert.ok(link[1]!.startsWith(config.webOrigin));
  return link[2]!;
}

/** Registers and verifies, stopping before the workspace is created. */
async function registered(overrides: object = {}) {
  const input = details(overrides);
  const started = await post("/v1/signup", input);
  assert.equal(started.statusCode, 204, started.body);
  return { input, token: await emailedToken(input.email) };
}

const cookieOf = (response: Awaited<ReturnType<typeof post>>) =>
  `lxp_staff=${response.cookies.find((cookie) => cookie.name === "lxp_staff")!.value}`;

before(async () => {
  config = {
    ...loadConfig(),
    termsUrl: null,
    privacyUrl: null,
    // The tests fill the form in faster than a person could.
    signupMinSeconds: 0,
    rateLimits: { global: 100_000, signIn: 100_000, createTicket: 100_000, portalSignIn: 100_000, upload: 100_000, signup: 100_000, ai: 100_000 },
  };
  ownerPool = createPool(requireEnv("DATABASE_OWNER_URL"));
  appPool = createPool(requireEnv("DATABASE_APP_URL"));
  app = await buildApp(appPool, config);
});

after(async () => {
  await app.close();
  await appPool.end();
  await ownerPool.end();
});

describe("registering", () => {
  test("the full path: details, emailed link, address and password, then a working workspace", async () => {
    const { input, token } = await registered();

    const verified = await post("/v1/signup/verify", { token });
    assert.equal(verified.statusCode, 200, verified.body);
    assert.deepEqual(verified.json(), {
      email: input.email,
      first_name: "Christopher",
      company_name: input.company_name,
      suggested_slug: slugFromName(input.company_name),
      needs_password: true,
    });

    const slug = verified.json().suggested_slug;
    const completed = await post("/v1/signup/complete", { token, slug, password: PASSWORD });
    assert.equal(completed.statusCode, 201, completed.body);
    assert.deepEqual(completed.json(), { workspace: { slug, name: input.company_name } });
    const cookie = cookieOf(completed);

    // Signed in as the administrator of a workspace that is ready to use.
    const me = (await app.inject({ url: "/v1/staff/me", headers: { cookie } })).json();
    assert.equal(me.role, "admin");
    assert.equal(me.display_name, "Christopher Adebajo");
    assert.equal(me.workspace.slug, slug);
    assert.equal(me.help_center_url, `${config.portalScheme}://${slug}.${config.portalBaseDomain}`);

    const application = (await app.inject({ url: "/v1/admin/applications", headers: { cookie } })).json().applications[0];
    assert.equal(application.name, input.company_name);
    assert.deepEqual(application.environments.map((environment: { name: string }) => environment.name), ["production", "sandbox"]);
    for (const environment of application.environments) {
      assert.deepEqual(environment.credentials.map((credential: { kind: string }) => credential.kind), ["signing_secret"]);
    }
    const counts = (await app.inject({ url: "/v1/agent/inbox-counts", headers: { cookie } })).json();
    assert.equal(counts.all_open, 0, "a new workspace starts empty and sees nobody else's tickets");
    assert.deepEqual(counts.teams.map((team: { name: string; is_fallback: boolean }) => [team.name, team.is_fallback]), [["General", true]]);

    const helpCenter = await app.inject({ url: "/v1/portal/info", headers: { host: `${slug}.${config.portalBaseDomain}` } });
    assert.equal(helpCenter.json().workspace.name, input.company_name);

    // The password they chose signs them in afterwards.
    const signIn = await post("/v1/staff/sessions", { workspace: slug, email: input.email, password: PASSWORD });
    assert.equal(signIn.statusCode, 204);

    // A sample ticket gives the empty workspace something to open.
    const sample = await app.inject({ method: "POST", url: "/v1/admin/test-ticket", headers: { cookie }, payload: {} });
    assert.equal(sample.statusCode, 201, sample.body);
    const inbox = (await app.inject({ url: "/v1/agent/tickets", headers: { cookie } })).json().tickets;
    assert.deepEqual(inbox.map((ticket: { reference: string; team_name: string }) => [ticket.reference, ticket.team_name]), [
      [sample.json().reference, "General"],
    ]);
  });

  test("the link works once, and only until it expires", async () => {
    const { token } = await registered();
    const slug = `once-${unique()}`;
    assert.equal((await post("/v1/signup/complete", { token, slug, password: PASSWORD })).statusCode, 201);

    const again = await post("/v1/signup/complete", { token, slug: `twice-${unique()}`, password: PASSWORD });
    assert.equal(again.statusCode, 401);
    assert.equal(again.json().error.code, "signup_link_expired");
    assert.equal((await post("/v1/signup/verify", { token })).statusCode, 401);

    const late = await registered();
    await ownerPool.query("UPDATE signups SET expires_at = now() - interval '1 minute' WHERE email = $1", [late.input.email]);
    assert.equal((await post("/v1/signup/verify", { token: late.token })).statusCode, 401);
    assert.equal((await post("/v1/signup/complete", { token: late.token, slug: `late-${unique()}`, password: PASSWORD })).statusCode, 401);
    assert.equal((await post("/v1/signup/verify", { token: "not-a-real-token-not-a-real-token" })).statusCode, 401);
  });

  test("a new link replaces the old one", async () => {
    const { input, token: first } = await registered();
    assert.equal((await post("/v1/signup/resend", { email: input.email })).statusCode, 204);
    const second = await emailedToken(input.email);
    assert.notEqual(second, first);
    assert.equal((await post("/v1/signup/verify", { token: first })).statusCode, 401);
    assert.equal((await post("/v1/signup/verify", { token: second })).statusCode, 200);
  });

  test("nothing is created before the email is verified", async () => {
    const input = details();
    assert.equal((await post("/v1/signup", input)).statusCode, 204);
    const workspace = await ownerPool.query("SELECT 1 FROM workspaces WHERE name = $1", [input.company_name]);
    assert.equal(workspace.rowCount, 0);
    const user = await ownerPool.query("SELECT 1 FROM staff_users WHERE email = $1", [input.email]);
    assert.equal(user.rowCount, 0);

    // The application role cannot conjure a workspace without a pending registration.
    await assert.rejects(
      appPool.query("SELECT * FROM create_workspace_for_signup(gen_random_uuid(), $1, 'Rogue', 'RG', 'x')", [`rogue-${unique()}`]),
      /signup_not_pending/,
    );
  });
});

describe("what registration refuses", () => {
  test("incomplete or malformed details", async () => {
    const bad: object[] = [
      { email: "not-an-email" },
      { first_name: "" },
      { company_name: " " },
      { company_size: "3" },
      { use_case: "everything" },
      { phone: "call me" },
    ];
    for (const overrides of bad) {
      const response = await post("/v1/signup", details(overrides));
      assert.equal(response.statusCode, 400, JSON.stringify(overrides));
    }
    // The phone number is optional.
    assert.equal((await post("/v1/signup", details({ phone: undefined }))).statusCode, 204);
  });

  test("addresses that are taken, reserved or malformed, and weak passwords", async () => {
    const taken = await registered();
    const slug = `taken-${unique()}`;
    assert.equal((await post("/v1/signup/complete", { token: taken.token, slug, password: PASSWORD })).statusCode, 201);

    const { token } = await registered();
    const clash = await post("/v1/signup/complete", { token, slug, password: PASSWORD });
    assert.equal(clash.statusCode, 409);
    assert.equal(clash.json().error.code, "workspace_address_taken");
    for (const reserved of ["admin", "files", "help"]) {
      assert.equal((await post("/v1/signup/complete", { token, slug: reserved, password: PASSWORD })).statusCode, 422, reserved);
    }
    assert.equal((await post("/v1/signup/complete", { token, slug: "-bad-", password: PASSWORD })).statusCode, 422);
    assert.equal((await post("/v1/signup/complete", { token, slug: `ok-${unique()}`, password: "short" })).statusCode, 400);
    assert.equal((await post("/v1/signup/complete", { token, slug: `ok-${unique()}` })).statusCode, 422);

    // None of those used the link up.
    assert.equal((await post("/v1/signup/complete", { token, slug: `ok-${unique()}`, password: PASSWORD })).statusCode, 201);

    const check = async (candidate: string) => (await app.inject({ url: `/v1/signup/address?slug=${candidate}` })).json();
    assert.equal((await check(slug)).available, false);
    assert.equal((await check("admin")).available, false);
    assert.equal((await check(`free-${unique()}`)).available, true);
  });

  test("requests from another site", async () => {
    const response = await post("/v1/signup", details(), { origin: "http://evil.example" });
    assert.equal(response.statusCode, 403);
  });

  test("a script filling in the form is turned away without being told", async () => {
    const signupOf = async (email: string) => (await ownerPool.query("SELECT 1 FROM signups WHERE email = $1", [email])).rowCount;

    // The form was never fetched from here, or its token was made up or is stale.
    const forged = `${Date.now().toString(36)}.${"A".repeat(43)}`;
    const stale = (await formToken()).replace(/^[^.]+/, (Date.now() - 3 * 3600_000).toString(36));
    for (const form_token of [undefined, "", "nonsense", forged, stale]) {
      const input = details();
      const refused = await app.inject({ method: "POST", url: "/v1/signup", payload: { ...input, form_token } });
      assert.equal(refused.statusCode, 422, `${form_token}: ${refused.body}`);
      assert.equal(refused.json().error.code, "form_expired");
      assert.equal(await signupOf(input.email), 0);
    }

    // The field no person can see was filled in: it looks like success, and nothing happens.
    const trapped = details();
    assert.equal((await post("/v1/signup", { ...trapped, website: "https://spam.example" })).statusCode, 204);
    assert.equal(await signupOf(trapped.email), 0);

    // Sent the instant the form was fetched, where a person takes a while.
    const slow = await buildApp(appPool, { ...config, signupMinSeconds: 30 });
    try {
      const hasty = details();
      const token = (await slow.inject({ url: "/v1/signup/options" })).json().form_token;
      assert.equal((await slow.inject({ method: "POST", url: "/v1/signup", payload: { ...hasty, form_token: token } })).statusCode, 204);
      assert.equal(await signupOf(hasty.email), 0);
    } finally {
      await slow.close();
    }

    // A person's registration still goes through.
    const real = details();
    assert.equal((await post("/v1/signup", real)).statusCode, 204);
    assert.equal(await signupOf(real.email), 1);
  });

  test("agreement is required once terms are published, and recorded", async () => {
    const strict = await buildApp(appPool, { ...config, termsUrl: "https://example.com/terms" });
    try {
      const input = { ...details(), form_token: await formToken() };
      const refused = await strict.inject({ method: "POST", url: "/v1/signup", payload: input });
      assert.equal(refused.statusCode, 422);
      assert.equal(refused.json().error.code, "terms_required");
      const accepted = await strict.inject({ method: "POST", url: "/v1/signup", payload: { ...input, accept_terms: true } });
      assert.equal(accepted.statusCode, 204);
      const row = await ownerPool.query("SELECT terms_url, terms_accepted_at FROM signups WHERE email = $1", [input.email]);
      assert.equal(row.rows[0].terms_url, "https://example.com/terms");
      assert.ok(row.rows[0].terms_accepted_at);
    } finally {
      await strict.close();
    }
  });
});

describe("someone who already has an account", () => {
  test("can register a second workspace without a new password, and keeps the old one", async () => {
    const first = await registered();
    const firstSlug = `first-${unique()}`;
    await post("/v1/signup/complete", { token: first.token, slug: firstSlug, password: PASSWORD });

    const second = await registered({ email: first.input.email });
    assert.equal((await post("/v1/signup/verify", { token: second.token })).json().needs_password, false);
    const secondSlug = `second-${unique()}`;
    // A password sent anyway is ignored: it must not replace the existing one.
    const completed = await post("/v1/signup/complete", { token: second.token, slug: secondSlug, password: "a-different-password-entirely" });
    assert.equal(completed.statusCode, 201, completed.body);

    assert.equal((await post("/v1/staff/sessions", { workspace: secondSlug, email: first.input.email, password: PASSWORD })).statusCode, 204);
    const wrong = await post("/v1/staff/sessions", { workspace: secondSlug, email: first.input.email, password: "a-different-password-entirely" });
    assert.equal(wrong.statusCode, 401);

    // Two workspaces, each seeing only itself.
    const inSecond = (await app.inject({ url: "/v1/staff/me", headers: { cookie: cookieOf(completed) } })).json();
    assert.equal(inSecond.workspace.slug, secondSlug);
  });
});

describe("housekeeping", () => {
  test("asking again for an unknown address does nothing, and abandoned registrations are forgotten", async () => {
    assert.equal((await post("/v1/signup/resend", { email: `nobody-${unique()}@example.com` })).statusCode, 204);

    const abandoned = details();
    const recent = details();
    await post("/v1/signup", abandoned);
    await post("/v1/signup", recent);
    await ownerPool.query("UPDATE signups SET expires_at = now() - interval '8 days' WHERE email = $1", [abandoned.email]);
    assert.ok((await purgeAbandonedSignups(appPool)) >= 1);
    const left = await ownerPool.query("SELECT email FROM signups WHERE email = ANY($1::citext[])", [[abandoned.email, recent.email]]);
    assert.deepEqual(left.rows.map((row) => row.email), [recent.email]);
  });
});
