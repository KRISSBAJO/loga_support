import "./env.ts";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { createPool, loadRootEnv, requireEnv, type BillingConfig, type Pool } from "@logaxp/db";
import type { OutboundEmail } from "../../worker/src/email.ts";
import { MAX_FAILED_CHARGES, renewPaystackAccounts } from "../../worker/src/renewPaystack.ts";
import { sendStaffInvitation } from "../../worker/src/sendStaffInvitation.ts";
import { loadConfig, type Config } from "../src/config.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// Billing: the trial, which provider a country pays through, what a payment
// activates, seats following the team, renewals and the providers' webhooks.
// Stripe and Paystack are stand-ins here: no request leaves this machine.
// Needs a migrated database: pnpm db:up && pnpm db:migrate.

loadRootEnv();

interface Fixture extends Provisioned {
  slug: string;
  apiKey: string;
  admin: string;
  agent: string;
}

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(6).toString("hex");
// The stand-ins' own IDs are new on every run, so nothing left in the database by an earlier run can be mistaken for them.
const RUN = unique();
const SESSION = `cs_test_${RUN}`;
const SUB = `sub_${RUN}`;
const ITEM = `si_${RUN}`;
const CUSTOMER = `cus_${RUN}`;
const REF = `ref_${RUN}`;
const PAYSTACK_EVENT = Number.parseInt(RUN.slice(0, 10), 16);
const BILLING: BillingConfig = {
  trialDays: 14,
  prices: { USD: 1900, NGN: 1_500_000 },
  stripeSecretKey: "sk_test_standin",
  stripeWebhookSecret: "whsec_standin",
  paystackSecretKey: "sk_test_paystack_standin",
};
let config: Config;
let ownerPool: Pool;
let appPool: Pool;
let app: FastifyInstance;
let a: Fixture; // pays through Stripe
let b: Fixture; // another workspace, for isolation
let c: Fixture; // pays through Paystack

// --- Stand-ins for the two providers ------------------------------------------------

interface Call {
  method: string;
  url: string;
  form: URLSearchParams;
  json: Record<string, unknown> | null;
}
const calls: Call[] = [];
const provider = {
  stripePaid: false,
  stripeSession: null as { workspace: string; country: string; seats: string } | null,
  stripeQuantity: 0,
  paystackPaid: false,
  paystackMetadata: null as Record<string, unknown> | null,
  chargeAccepted: true,
};
const inAMonth = () => Math.floor(Date.now() / 1000) + 30 * 86_400;

const standIn: typeof fetch = async (input, init) => {
  const url = String(input);
  const method = init?.method ?? "GET";
  const body = typeof init?.body === "string" ? init.body : "";
  const form = new URLSearchParams(body);
  let json: Record<string, unknown> | null = null;
  try {
    json = body.startsWith("{") ? JSON.parse(body) : null;
  } catch {
    json = null;
  }
  calls.push({ method, url, form, json });
  const answer = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

  if (url === "https://api.stripe.com/v1/checkout/sessions" && method === "POST") {
    provider.stripeSession = { workspace: form.get("client_reference_id")!, country: form.get("metadata[country]")!, seats: form.get("metadata[seats]")! };
    provider.stripeQuantity = Number(form.get("line_items[0][quantity]"));
    return answer({ id: SESSION, url: `https://checkout.stripe.test/pay/${SESSION}` });
  }
  if (url.startsWith(`https://api.stripe.com/v1/checkout/sessions/${SESSION}`)) {
    const session = provider.stripeSession!;
    return answer({
      status: provider.stripePaid ? "complete" : "open",
      payment_status: provider.stripePaid ? "paid" : "unpaid",
      client_reference_id: session.workspace,
      customer: CUSTOMER,
      customer_details: { email: "billing@example.com" },
      metadata: { workspace_id: session.workspace, country: session.country, seats: session.seats },
      subscription: provider.stripePaid
        ? { id: SUB, status: "active", current_period_end: inAMonth(), items: { data: [{ id: ITEM, quantity: provider.stripeQuantity }] } }
        : null,
    });
  }
  if (url === `https://api.stripe.com/v1/subscriptions/${SUB}` && method === "GET") {
    return answer({ id: SUB, status: "active", items: { data: [{ id: ITEM, quantity: provider.stripeQuantity }] } });
  }
  if (url === `https://api.stripe.com/v1/subscription_items/${ITEM}` && method === "POST") {
    provider.stripeQuantity = Number(form.get("quantity"));
    return answer({ id: ITEM });
  }
  if (url === `https://api.stripe.com/v1/subscriptions/${SUB}` && method === "POST") return answer({ id: SUB });
  if (url === "https://api.stripe.com/v1/billing_portal/sessions") return answer({ url: `https://billing.stripe.test/portal/${CUSTOMER}` });

  if (url === "https://api.paystack.co/transaction/initialize") {
    provider.paystackMetadata = json!.metadata as Record<string, unknown>;
    return answer({ status: true, message: "Authorization URL created", data: { authorization_url: "https://checkout.paystack.test/abc", reference: REF } });
  }
  if (url === `https://api.paystack.co/transaction/verify/${REF}`) {
    return answer({
      status: true,
      message: "Verification successful",
      data: {
        status: provider.paystackPaid ? "success" : "abandoned",
        metadata: provider.paystackMetadata,
        authorization: { authorization_code: "AUTH_standin", reusable: true },
        customer: { customer_code: "CUS_standin", email: "billing@example.ng" },
      },
    });
  }
  if (url === "https://api.paystack.co/transaction/charge_authorization") {
    return answer({ status: true, message: "Charge attempted", data: provider.chargeAccepted ? { status: "success" } : { status: "failed", gateway_response: "Insufficient Funds" } });
  }
  return answer({ error: { message: `Unexpected call to ${url}` }, status: false, message: "Unexpected call" }, 404);
};
const lastCall = (fragment: string) => calls.filter((call) => call.url.includes(fragment)).at(-1)!;

// --- Fixtures ---------------------------------------------------------------------------

async function provision(label: string): Promise<Fixture> {
  const suffix = randomBytes(4).toString("hex");
  const slug = `bill-${label}-${suffix}`;
  const emails = { admin: `admin-${suffix}@${label}.test`, agent: `agent-${suffix}@${label}.test` };
  const apiKey = `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`;
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Bill ${label.toUpperCase()}`,
    ticketPrefix: `BL${label.toUpperCase()}`,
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
  return { ...provisioned, slug, apiKey, admin: await cookie(emails.admin), agent: await cookie(emails.agent) };
}

const call = (method: "GET" | "POST" | "PATCH", cookie: string | null, url: string, payload?: object, on = app) =>
  on.inject({ method, url, headers: cookie ? { cookie } : {}, ...(payload ? { payload } : {}) });
const overview = async (fixture: Fixture) => (await call("GET", fixture.admin, "/v1/admin/billing")).json();
const account = async (fixture: Fixture) =>
  (await ownerPool.query("SELECT * FROM billing_accounts WHERE workspace_id = $1", [fixture.workspaceId])).rows[0] as Record<string, unknown>;

const stripeWebhook = (event: object, secret = BILLING.stripeWebhookSecret!) => {
  const body = JSON.stringify(event);
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  return app.inject({
    method: "POST",
    url: "/v1/billing/webhooks/stripe",
    headers: { "content-type": "application/json", "stripe-signature": `t=${timestamp},v1=${signature}` },
    payload: body,
  });
};
const paystackWebhook = (event: object, secret = BILLING.paystackSecretKey!) => {
  const body = JSON.stringify(event);
  return app.inject({
    method: "POST",
    url: "/v1/billing/webhooks/paystack",
    headers: { "content-type": "application/json", "x-paystack-signature": createHmac("sha512", secret).update(body).digest("hex") },
    payload: body,
  });
};

before(async () => {
  config = {
    ...loadConfig(),
    billing: BILLING,
    rateLimits: { global: 100_000, signIn: 100_000, createTicket: 100_000, portalSignIn: 100_000, upload: 100_000, signup: 100_000, ai: 100_000 },
  };
  ownerPool = createPool(requireEnv("DATABASE_OWNER_URL"));
  appPool = createPool(requireEnv("DATABASE_APP_URL"));
  app = await buildApp(appPool, config, { billingFetch: standIn });
  a = await provision("a");
  b = await provision("b");
  c = await provision("c");
});

after(async () => {
  await app.close();
  await appPool.end();
  await ownerPool.end();
});

describe("the trial", () => {
  test("a new workspace is on a free trial, and only its administrator sees billing", async () => {
    assert.equal((await call("GET", a.agent, "/v1/admin/billing")).statusCode, 403);
    assert.equal((await call("POST", a.agent, "/v1/admin/billing/checkout", { country: "GB" })).statusCode, 403);
    const start = await overview(a);
    assert.deepEqual([start.state, start.trial_days_left, start.seats_in_use, start.plan], ["trialing", 14, 2, null]);
    assert.deepEqual(start.prices, { USD: 1900, NGN: 1_500_000 });

    // The desk is told enough for a banner, whoever is signed in.
    const me = (await call("GET", a.agent, "/v1/staff/me")).json();
    assert.deepEqual(me.billing, { state: "trialing", trial_days_left: 14, paused: false });
  });

  test("a trial that has run out says so", async () => {
    await overview(b);
    await ownerPool.query("UPDATE billing_accounts SET trial_ends_at = now() - interval '1 day' WHERE workspace_id = $1", [b.workspaceId]);
    assert.equal((await overview(b)).state, "trial_ended");
    assert.equal((await overview(a)).state, "trialing", "another workspace's trial is its own");
    await ownerPool.query("UPDATE billing_accounts SET trial_ends_at = now() + interval '14 days' WHERE workspace_id = $1", [b.workspaceId]);
  });
});

describe("a workspace with no plan", () => {
  const createTicket = (fixture: Fixture) =>
    app.inject({
      method: "POST",
      url: "/v1/tickets",
      headers: { authorization: `Bearer ${fixture.apiKey}`, "idempotency-key": unique() },
      payload: { customer: { external_user_id: `user-${unique()}`, email: `c-${unique()}@example.com` }, subject: "A question", body: "Hello." },
    });
  const reply = (fixture: Fixture, ticketId: string) =>
    call("POST", fixture.agent, `/v1/agent/tickets/${ticketId}/messages`, { body: "We are on it.", visibility: "public" });
  const set = (fixture: Fixture, sql: string) => ownerPool.query(`UPDATE billing_accounts SET ${sql} WHERE workspace_id = $1`, [fixture.workspaceId]);

  test("is paused: the team can read but not work, customers are still heard, and the way out stays open", async () => {
    const ticketId: string = (await createTicket(b)).json().id;
    assert.equal((await reply(b, ticketId)).statusCode, 201, "on trial, everything works");

    await overview(b);
    await set(b, "trial_ends_at = now() - interval '1 day'");
    assert.deepEqual((await call("GET", b.agent, "/v1/staff/me")).json().billing, { state: "trial_ended", trial_days_left: 0, paused: true });

    // The team's own work stops, with a reason they can act on.
    const refused = await reply(b, ticketId);
    assert.equal(refused.statusCode, 402);
    assert.equal(refused.json().error.code, "plan_required");
    assert.match(refused.json().error.message, /Ask an administrator/);
    for (const attempt of [
      () => call("POST", b.agent, `/v1/agent/tickets/${ticketId}/claim`, {}),
      () => call("POST", b.agent, `/v1/agent/tickets/${ticketId}/resolve`, { reason: "Done" }),
      () => call("POST", b.admin, "/v1/admin/queues", { name: "New queue" }),
      () => call("POST", b.admin, "/v1/admin/invitations", { email: `more-${unique()}@example.com`, role: "agent" }),
    ]) {
      assert.equal((await attempt()).statusCode, 402);
    }

    // Reading still works, and so does everything on the way back to a plan or out with the data.
    assert.equal((await call("GET", b.agent, `/v1/agent/tickets/${ticketId}`)).statusCode, 200);
    assert.equal((await call("GET", b.agent, "/v1/agent/tickets")).statusCode, 200);
    assert.equal((await call("GET", b.admin, "/v1/admin/billing")).json().paused, true);
    assert.equal((await call("POST", b.admin, "/v1/admin/billing/checkout", { country: "DE" })).statusCode, 200);
    assert.equal((await call("POST", b.admin, "/v1/admin/exports")).statusCode, 202);
    const agent = (await call("GET", b.admin, "/v1/admin/people")).json().members.find((member: { is_you: boolean }) => !member.is_you);
    assert.equal((await call("PATCH", b.admin, `/v1/admin/members/${agent.id}`, { role: "admin" })).statusCode, 204, "the team can still be changed");

    // Customers are not punished for it: their requests are still accepted and kept.
    assert.equal((await createTicket(b)).statusCode, 201);
    assert.equal((await reply(a, ticketId)).statusCode, 404, "and none of this touches another workspace");
  });

  test("a payment that is only late does not pause anything, and paying un-pauses at once", async () => {
    const ticketId: string = (await createTicket(b)).json().id;
    await set(b, "status = 'past_due'");
    assert.equal((await call("GET", b.agent, "/v1/staff/me")).json().billing.paused, false);
    assert.equal((await reply(b, ticketId)).statusCode, 201, "a declined card is being retried: the team keeps working");

    await set(b, "status = 'cancelled'");
    assert.equal((await reply(b, ticketId)).statusCode, 402, "a plan that has ended pauses it");

    await set(b, "status = 'active', cancel_at_period_end = true, current_period_end = now() + interval '10 days'");
    assert.equal((await reply(b, ticketId)).statusCode, 201, "paid up, even if it will not renew");

    await set(b, "status = 'trialing', cancel_at_period_end = false, current_period_end = NULL, trial_ends_at = now() + interval '14 days'");
  });
});

describe("where a company pays", () => {
  test("Nigeria pays through Paystack in naira; everywhere else through Stripe in dollars", async () => {
    const abroad = await call("POST", a.admin, "/v1/admin/billing/checkout", { country: "gb" });
    assert.equal(abroad.statusCode, 200, abroad.body);
    assert.deepEqual(abroad.json(), { url: `https://checkout.stripe.test/pay/${SESSION}`, provider: "stripe" });
    const stripeCall = lastCall("/v1/checkout/sessions");
    assert.equal(stripeCall.form.get("line_items[0][price_data][currency]"), "usd");
    assert.equal(stripeCall.form.get("line_items[0][price_data][unit_amount]"), "1900");
    assert.equal(stripeCall.form.get("line_items[0][quantity]"), "2", "one seat for each person on the team");
    assert.equal(stripeCall.form.get("client_reference_id"), a.workspaceId);
    assert.equal(stripeCall.form.get("metadata[country]"), "GB");

    const nigeria = await call("POST", c.admin, "/v1/admin/billing/checkout", { country: "NG" });
    assert.deepEqual(nigeria.json(), { url: "https://checkout.paystack.test/abc", provider: "paystack" });
    const paystackCall = lastCall("/transaction/initialize");
    assert.deepEqual([paystackCall.json!.currency, paystackCall.json!.amount], ["NGN", 3_000_000]);

    assert.equal((await call("POST", a.admin, "/v1/admin/billing/checkout", { country: "Nigeria" })).statusCode, 400);
    assert.equal((await overview(a)).state, "trialing", "starting a payment changes nothing by itself");
  });

  test("a provider that is not set up is said plainly, not attempted", async () => {
    const noPaystack = await buildApp(appPool, { ...config, billing: { ...BILLING, paystackSecretKey: null } }, { billingFetch: standIn });
    const before = calls.length;
    const response = await call("POST", b.admin, "/v1/admin/billing/checkout", { country: "NG" }, noPaystack);
    assert.equal(response.statusCode, 503);
    assert.equal(response.json().error.code, "billing_not_configured");
    assert.equal(calls.length, before, "no request was made");
    assert.equal((await call("GET", b.admin, "/v1/admin/billing", undefined, noPaystack)).json().providers_ready.paystack, false);
    await noPaystack.close();
  });
});

describe("paying through Stripe", () => {
  test("coming back from the payment page activates the plan only if the provider says it was paid, for this workspace", async () => {
    provider.stripePaid = false;
    const early = await call("POST", a.admin, "/v1/admin/billing/confirm", { provider: "stripe", reference: SESSION });
    assert.deepEqual([early.statusCode, early.json().paid, early.json().state], [200, false, "trialing"]);

    provider.stripePaid = true;
    const stolen = await call("POST", b.admin, "/v1/admin/billing/confirm", { provider: "stripe", reference: SESSION });
    assert.equal(stolen.statusCode, 404, "another workspace cannot claim the payment");
    assert.equal((await overview(b)).state, "trialing");

    const confirmed = await call("POST", a.admin, "/v1/admin/billing/confirm", { provider: "stripe", reference: SESSION });
    assert.deepEqual([confirmed.json().paid, confirmed.json().state], [true, "active"]);
    const { plan } = await overview(a);
    assert.deepEqual([plan.provider, plan.currency, plan.country, plan.seats, plan.unit_amount], ["stripe", "USD", "GB", 2, 1900]);
    assert.ok(Date.parse(plan.current_period_end) > Date.now() + 25 * 86_400_000);

    assert.equal((await call("POST", a.admin, "/v1/admin/billing/confirm", { provider: "stripe", reference: SESSION })).json().state, "active", "confirming twice is harmless");
    assert.equal((await call("POST", a.admin, "/v1/admin/billing/checkout", { country: "GB" })).statusCode, 409, "a workspace with a plan cannot buy another");
    assert.equal((await call("GET", a.agent, "/v1/staff/me")).json().billing.state, "active");
  });

  test("the seats paid for follow the team", async () => {
    const email = `joiner-${unique()}@example.com`;
    const invited = await call("POST", a.admin, "/v1/admin/invitations", { email, role: "agent" });
    const sent: OutboundEmail[] = [];
    await sendStaffInvitation(appPool, { send: async (message) => void sent.push(message) }, config.webOrigin, {
      workspaceId: a.workspaceId,
      invitationId: invited.json().id,
    });
    const token = /\/invite#token=(\S+)/.exec(sent[0]!.text)![1]!;
    const joined = await call("POST", null, "/v1/staff/invitations/accept", { token, display_name: "Joiner", password: `joiner-${unique()}-pw` });
    assert.equal(joined.statusCode, 204, joined.body);
    assert.equal(provider.stripeQuantity, 3, "Stripe was told there are three seats");
    assert.equal((await overview(a)).plan.seats, 3);

    const people = (await call("GET", a.admin, "/v1/admin/people")).json().members;
    const joiner = people.find((member: { email: string }) => member.email === email);
    assert.equal((await call("PATCH", a.admin, `/v1/admin/members/${joiner.id}`, { active: false })).statusCode, 204);
    assert.equal(provider.stripeQuantity, 2);
    assert.equal((await overview(a)).plan.seats, 2);
  });

  test("a plan can be set not to renew, and to renew again; the card is managed on Stripe's own page", async () => {
    assert.equal((await call("POST", a.admin, "/v1/admin/billing/cancel", { cancel: true })).statusCode, 204);
    assert.equal(lastCall(`/v1/subscriptions/${SUB}`).form.get("cancel_at_period_end"), "true");
    assert.equal((await overview(a)).state, "cancelling");
    assert.equal((await call("POST", a.admin, "/v1/admin/billing/cancel", { cancel: false })).statusCode, 204);
    assert.equal((await overview(a)).state, "active");

    const portal = await call("POST", a.admin, "/v1/admin/billing/portal");
    assert.deepEqual(portal.json(), { url: `https://billing.stripe.test/portal/${CUSTOMER}` });
    assert.equal((await call("POST", b.admin, "/v1/admin/billing/portal")).statusCode, 422, "a workspace that has never paid has nothing to manage");
    assert.equal((await call("POST", b.admin, "/v1/admin/billing/cancel", { cancel: true })).statusCode, 422);
  });

  test("Stripe's webhook is believed only when signed, and each event is applied once", async () => {
    const pastDue = { id: `evt_${unique()}`, type: "customer.subscription.updated", data: { object: { id: SUB, status: "past_due", customer: CUSTOMER, items: { data: [{ id: ITEM, quantity: 2 }] } } } };
    assert.equal((await stripeWebhook(pastDue, "whsec_someone_else")).statusCode, 400);
    assert.equal((await overview(a)).state, "active", "an unsigned event changes nothing");
    const unsigned = await app.inject({ method: "POST", url: "/v1/billing/webhooks/stripe", headers: { "content-type": "application/json" }, payload: JSON.stringify(pastDue) });
    assert.equal(unsigned.statusCode, 400);

    const applied = await stripeWebhook(pastDue);
    assert.deepEqual([applied.statusCode, applied.json().outcome], [200, "applied"]);
    assert.equal((await overview(a)).state, "past_due");
    assert.equal((await overview(b)).state, "trialing", "found by its subscription, and no other workspace is touched");

    await ownerPool.query("UPDATE billing_accounts SET status = 'active' WHERE workspace_id = $1", [a.workspaceId]);
    assert.equal((await stripeWebhook(pastDue)).json().outcome, "ignored", "the same event again does nothing");
    assert.equal((await overview(a)).state, "active");

    const ended = { id: `evt_${unique()}`, type: "customer.subscription.deleted", data: { object: { id: SUB, status: "canceled", customer: CUSTOMER } } };
    assert.equal((await stripeWebhook(ended)).json().outcome, "applied");
    assert.equal((await overview(a)).state, "cancelled");
  });

  test("a workspace that has paid from one country cannot quietly switch provider", async () => {
    const switched = await call("POST", a.admin, "/v1/admin/billing/checkout", { country: "NG" });
    assert.equal(switched.statusCode, 422);
    assert.equal(switched.json().error.code, "country_fixed");
    assert.equal((await call("POST", a.admin, "/v1/admin/billing/checkout", { country: "US" })).statusCode, 200, "the same provider is fine");
  });
});

describe("paying through Paystack", () => {
  test("a first payment starts the month and saves the card; its webhook must be signed", async () => {
    provider.paystackPaid = true;
    const event = { event: "charge.success", data: { id: PAYSTACK_EVENT, reference: REF, metadata: { workspace_id: c.workspaceId, kind: "checkout" } } };
    assert.equal((await paystackWebhook(event, "sk_test_someone_else")).statusCode, 400);
    assert.equal((await overview(c)).state, "trialing");

    const confirmed = await call("POST", c.admin, "/v1/admin/billing/confirm", { provider: "paystack", reference: REF });
    assert.deepEqual([confirmed.json().paid, confirmed.json().state], [true, "active"]);
    const { plan } = await overview(c);
    assert.deepEqual([plan.provider, plan.currency, plan.country, plan.seats, plan.unit_amount], ["paystack", "NGN", "NG", 2, 1_500_000]);
    const days = (Date.parse(plan.current_period_end) - Date.now()) / 86_400_000;
    assert.ok(days > 27 && days < 32, `the month starts now, got ${days} days`);
    assert.equal((await account(c)).paystack_authorization, "AUTH_standin");
    assert.ok(!(await call("GET", c.admin, "/v1/admin/billing")).body.includes("AUTH_standin"), "the card token is never sent to the browser");

    assert.equal((await paystackWebhook(event)).json().outcome, "applied");
    assert.equal((await paystackWebhook(event)).json().outcome, "ignored");
    assert.equal((await call("POST", c.admin, "/v1/admin/billing/portal")).statusCode, 422, "there is no Stripe page for a Paystack plan");
  });

  test("the worker renews each month for the seats the team has then", async () => {
    const due = () => ownerPool.query("UPDATE billing_accounts SET current_period_end = now() - interval '1 hour', last_charge_attempt_at = NULL WHERE workspace_id = $1", [c.workspaceId]);

    assert.deepEqual(await renewPaystackAccounts(appPool, BILLING, standIn), { renewed: 0, declined: 0, ended: 0 }, "nothing is charged before the month is up");

    await due();
    provider.chargeAccepted = true;
    const renewed = await renewPaystackAccounts(appPool, BILLING, standIn);
    assert.equal(renewed.renewed, 1);
    const charge = lastCall("/transaction/charge_authorization").json!;
    assert.deepEqual([charge.amount, charge.authorization_code, charge.currency], [3_000_000, "AUTH_standin", "NGN"]);
    assert.ok(Date.parse((await overview(c)).plan.current_period_end) > Date.now() + 25 * 86_400_000);

    // A declined card: tried once a day, and the plan ends after three declines.
    provider.chargeAccepted = false;
    await due();
    assert.equal((await renewPaystackAccounts(appPool, BILLING, standIn)).declined, 1);
    assert.equal((await overview(c)).state, "past_due");
    const attempts = calls.length;
    await renewPaystackAccounts(appPool, BILLING, standIn);
    assert.equal(calls.length, attempts, "not tried again the same day");

    for (let attempt = 2; attempt <= MAX_FAILED_CHARGES; attempt++) {
      await ownerPool.query("UPDATE billing_accounts SET last_charge_attempt_at = NULL WHERE workspace_id = $1", [c.workspaceId]);
      await renewPaystackAccounts(appPool, BILLING, standIn);
    }
    assert.equal((await overview(c)).state, "cancelled");
    assert.equal((await overview(a)).state, "cancelled", "and nothing of another workspace's was charged or changed");
    assert.ok(!calls.some((entry) => entry.url.includes("charge_authorization") && entry.json?.email !== "billing@example.ng"));
  });

  test("a plan set not to renew ends at the end of its month, without a charge", async () => {
    await ownerPool.query(
      "UPDATE billing_accounts SET status = 'active', failed_charges = 0, cancel_at_period_end = true, current_period_end = now() - interval '1 hour', last_charge_attempt_at = NULL WHERE workspace_id = $1",
      [c.workspaceId],
    );
    const before = calls.length;
    assert.equal((await renewPaystackAccounts(appPool, BILLING, standIn)).ended, 1);
    assert.equal(calls.length, before);
    assert.equal((await overview(c)).state, "cancelled");
  });
});
