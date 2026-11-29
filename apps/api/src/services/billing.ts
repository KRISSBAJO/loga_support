import {
  BillingProviderError,
  isUuid,
  paystackInitialize,
  paystackVerify,
  providerForCountry,
  providerReady,
  stripeCreateCheckout,
  stripeGetCheckout,
  stripePeriodEnd,
  stripePortal,
  stripeSetCancel,
  stripeSetSeats,
  withWorkspace,
  type BillingConfig,
  type BillingProvider,
  type Fetch,
  type PaidCheckout,
  type Pool,
  type Tx,
} from "@logaxp/db";
import { DomainError } from "../lib/errors.ts";
import { isPaused, stateOf, type BillingState } from "../lib/plan.ts";

export { stateOf, type BillingState };

// Billing: a free trial, then a per-seat monthly plan paid through Stripe or,
// for companies in Nigeria, Paystack. What a workspace is entitled to lives
// here, in our own records; the providers only take the money and tell us.

interface Actor {
  workspaceId: string;
  membershipId: string;
}

interface Account {
  trial_ends_at: Date;
  status: "trialing" | "active" | "past_due" | "cancelled";
  country: string | null;
  provider: BillingProvider | null;
  currency: "USD" | "NGN" | null;
  seats: number | null;
  unit_amount: number | null;
  billing_email: string | null;
  provider_customer_id: string | null;
  provider_subscription_id: string | null;
  current_period_end: Date | null;
  cancel_at_period_end: boolean;
}

/** A provider's own words reach the administrator; anything else is a plain failure. */
function providerFailure(error: unknown): never {
  if (error instanceof BillingProviderError) throw new DomainError(502, "payment_provider_error", error.message);
  throw error;
}

/** The workspace's billing record, created with its trial the first time it is asked for. */
async function account(tx: Tx, config: BillingConfig): Promise<Account> {
  await tx.query(
    `INSERT INTO billing_accounts (workspace_id, trial_ends_at)
     SELECT id, created_at + make_interval(days => $1) FROM workspaces
     ON CONFLICT DO NOTHING`,
    [config.trialDays],
  );
  return (await tx.query<Account>("SELECT * FROM billing_accounts")).rows[0]!;
}

const daysLeft = (until: Date, now = new Date()) => Math.max(0, Math.ceil((until.getTime() - now.getTime()) / 86_400_000));
const seatsInUse = async (tx: Tx) =>
  (await tx.query<{ count: number }>("SELECT count(*)::int AS count FROM staff_memberships WHERE deactivated_at IS NULL")).rows[0]!.count;

/** The little the desk needs to decide whether to show a banner. */
export async function billingSummary(tx: Tx, config: BillingConfig) {
  const row = await account(tx, config);
  const state = stateOf(row);
  // `paused` is the one thing the desk acts on: see lib/plan.ts for the rule.
  return { state, trial_days_left: daysLeft(row.trial_ends_at), paused: isPaused(state) };
}

export async function billingOverview(tx: Tx, config: BillingConfig) {
  const row = await account(tx, config);
  return {
    state: stateOf(row),
    paused: isPaused(stateOf(row)),
    trial_ends_at: row.trial_ends_at,
    trial_days_left: daysLeft(row.trial_ends_at),
    seats_in_use: await seatsInUse(tx),
    // What one seat costs for a month, in each currency's smallest unit.
    prices: config.prices,
    providers_ready: { stripe: providerReady(config, "stripe"), paystack: providerReady(config, "paystack") },
    plan: row.provider
      ? {
          country: row.country,
          provider: row.provider,
          currency: row.currency,
          seats: row.seats,
          unit_amount: row.unit_amount,
          billing_email: row.billing_email,
          current_period_end: row.current_period_end,
          cancel_at_period_end: row.cancel_at_period_end,
        }
      : null,
  };
}

/**
 * Starts a payment. The country the administrator states decides the provider
 * and the currency. Returns the provider's own page to send them to: card
 * details are typed there, never here.
 */
export async function startCheckout(
  tx: Tx,
  config: BillingConfig,
  fetchImpl: Fetch,
  actor: Actor,
  input: { country: string; webOrigin: string },
): Promise<{ url: string; provider: BillingProvider }> {
  const row = await account(tx, config);
  if (row.status === "active") {
    throw new DomainError(409, "already_subscribed", "This workspace already has a plan.");
  }
  const country = input.country.toUpperCase();
  // Moving between providers means moving a subscription, which is not a dropdown.
  if (row.country && row.country !== country && providerForCountry(row.country).provider !== providerForCountry(country).provider) {
    throw new DomainError(422, "country_fixed", "This workspace has paid from a different country before. Contact support to change it.");
  }
  const { provider } = providerForCountry(country);
  if (!providerReady(config, provider)) {
    throw new DomainError(503, "billing_not_configured", "Payments are not set up on this server yet.");
  }

  const seats = await seatsInUse(tx);
  const who = await tx.query<{ email: string | null; name: string }>(
    "SELECT staff_email_for_membership($1) AS email, (SELECT name FROM workspaces) AS name",
    [actor.membershipId],
  );
  const { email, name } = who.rows[0]!;
  if (!email) throw new DomainError(422, "no_billing_email", "Your account has no email address to send receipts to.");

  try {
    const { url } =
      provider === "stripe"
        ? await stripeCreateCheckout(config, fetchImpl, {
            workspaceId: actor.workspaceId,
            workspaceName: name,
            email,
            country,
            seats,
            // Stripe fills in the session's ID, which is how the return is confirmed.
            successUrl: `${input.webOrigin}/?billing=stripe&reference={CHECKOUT_SESSION_ID}`,
            cancelUrl: `${input.webOrigin}/?billing=cancelled`,
          })
        : await paystackInitialize(config, fetchImpl, {
            workspaceId: actor.workspaceId,
            email,
            country,
            seats,
            // Paystack adds its own reference to this address.
            callbackUrl: `${input.webOrigin}/?billing=paystack`,
          });
    await tx.query(
      `INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data)
       VALUES ($1, 'staff', $2, 'billing.checkout_started', 'workspace', $1, $3)`,
      [actor.workspaceId, actor.membershipId, JSON.stringify({ provider, country, seats })],
    );
    return { url, provider };
  } catch (error) {
    return providerFailure(error);
  }
}

/** Records a payment the provider has confirmed. Safe to call twice for the same payment. */
async function activate(tx: Tx, config: BillingConfig, provider: BillingProvider, checkout: PaidCheckout): Promise<void> {
  const country = (checkout.country ?? (provider === "paystack" ? "NG" : "US")).toUpperCase();
  const { currency } = providerForCountry(country);
  await account(tx, config);
  await tx.query(
    `UPDATE billing_accounts
        SET status = 'active', country = $1, provider = $2, currency = $3,
            seats = $4, unit_amount = $5, billing_email = COALESCE($6, billing_email),
            provider_customer_id = $7, provider_subscription_id = $8,
            paystack_authorization = COALESCE($9, paystack_authorization),
            -- Paystack has no subscription of its own: the month starts now and the worker renews it.
            current_period_end = COALESCE($10, CASE WHEN status = 'active' THEN current_period_end END, now() + interval '1 month'),
            cancel_at_period_end = false, failed_charges = 0, updated_at = now()`,
    [
      country,
      provider,
      currency,
      checkout.seats ?? (await seatsInUse(tx)),
      config.prices[currency],
      checkout.email,
      checkout.customerId,
      checkout.subscriptionId,
      checkout.authorization,
      checkout.periodEnd,
    ],
  );
}

/**
 * Called when the administrator comes back from the provider's page. The
 * provider is asked whether the payment really went through, and whether it
 * was for this workspace: nothing in the browser's address is believed.
 */
export async function confirmCheckout(
  pool: Pool,
  config: BillingConfig,
  fetchImpl: Fetch,
  actor: Actor,
  input: { provider: BillingProvider; reference: string },
) {
  let checkout: PaidCheckout;
  try {
    checkout = input.provider === "stripe" ? await stripeGetCheckout(config, fetchImpl, input.reference) : await paystackVerify(config, fetchImpl, input.reference);
  } catch (error) {
    return providerFailure(error);
  }
  if (checkout.workspaceId !== actor.workspaceId) {
    throw new DomainError(404, "payment_not_found", "That payment could not be found.");
  }
  return withWorkspace(pool, actor.workspaceId, async (tx) => {
    if (checkout.paid) {
      await activate(tx, config, input.provider, checkout);
      await tx.query(
        `INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data)
         VALUES ($1, 'staff', $2, 'billing.subscribed', 'workspace', $1, $3)`,
        [actor.workspaceId, actor.membershipId, JSON.stringify({ provider: input.provider })],
      );
    }
    return { paid: checkout.paid, ...(await billingSummary(tx, config)) };
  });
}

/** Stripe's own page for changing the card and seeing invoices. */
export async function openPortal(tx: Tx, config: BillingConfig, fetchImpl: Fetch, returnUrl: string): Promise<{ url: string }> {
  const row = await account(tx, config);
  if (row.provider !== "stripe" || !row.provider_customer_id) {
    throw new DomainError(422, "no_portal", "There are no payment details to manage yet.");
  }
  try {
    return await stripePortal(config, fetchImpl, row.provider_customer_id, returnUrl);
  } catch (error) {
    return providerFailure(error);
  }
}

/** Stops the plan renewing at the end of the paid month, or lets it renew again. */
export async function setCancel(tx: Tx, config: BillingConfig, fetchImpl: Fetch, actor: Actor, cancel: boolean): Promise<void> {
  const row = await account(tx, config);
  if (row.status !== "active") throw new DomainError(422, "no_plan", "There is no active plan to change.");
  if (row.provider === "stripe" && row.provider_subscription_id) {
    try {
      await stripeSetCancel(config, fetchImpl, row.provider_subscription_id, cancel);
    } catch (error) {
      providerFailure(error);
    }
  }
  await tx.query("UPDATE billing_accounts SET cancel_at_period_end = $1, updated_at = now()", [cancel]);
  await tx.query(
    `INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id)
     VALUES ($1, 'staff', $2, $3, 'workspace', $1)`,
    [actor.workspaceId, actor.membershipId, cancel ? "billing.cancel_requested" : "billing.cancel_withdrawn"],
  );
}

/**
 * Brings the number of seats paid for into line with the number of people on
 * the team. Called after someone joins, is removed or is restored. Stripe is
 * told at once; a Paystack workspace is simply charged for its seats at the
 * next renewal.
 */
export async function syncSeats(pool: Pool, config: BillingConfig, fetchImpl: Fetch, workspaceId: string): Promise<void> {
  const found = await withWorkspace(pool, workspaceId, async (tx) => ({ row: await account(tx, config), seats: await seatsInUse(tx) }));
  const { row, seats } = found;
  if (row.status !== "active" || row.seats === seats || seats === 0) return;
  if (row.provider === "stripe" && row.provider_subscription_id) {
    await stripeSetSeats(config, fetchImpl, row.provider_subscription_id, seats);
  }
  await withWorkspace(pool, workspaceId, (tx) => tx.query("UPDATE billing_accounts SET seats = $1, updated_at = now()", [seats]));
}

// --- What the providers tell us -----------------------------------------------------

async function seen(pool: Pool, provider: BillingProvider, eventId: string): Promise<boolean> {
  return ((await pool.query("SELECT 1 FROM billing_events WHERE provider = $1 AND event_id = $2", [provider, eventId])).rowCount ?? 0) > 0;
}
const record = (pool: Pool, provider: BillingProvider, eventId: string, type: string) =>
  pool.query("INSERT INTO billing_events (provider, event_id, type) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [provider, eventId, type]);

interface StripeEvent {
  id: string;
  type: string;
  data: { object: Record<string, unknown> };
}

const STRIPE_STATUS: Record<string, Account["status"]> = {
  active: "active",
  trialing: "active",
  past_due: "past_due",
  unpaid: "past_due",
  canceled: "cancelled",
  incomplete_expired: "cancelled",
};

/** Applies one Stripe event. An event already applied is ignored. */
export async function handleStripeEvent(pool: Pool, config: BillingConfig, fetchImpl: Fetch, event: StripeEvent): Promise<"applied" | "ignored"> {
  if (await seen(pool, "stripe", event.id)) return "ignored";
  const object = event.data.object;
  let applied = false;

  if (event.type === "checkout.session.completed" && typeof object.id === "string") {
    // The event is a prompt to look: the payment's details are read back from Stripe itself.
    const checkout = await stripeGetCheckout(config, fetchImpl, object.id);
    if (checkout.paid && checkout.workspaceId && isUuid(checkout.workspaceId)) {
      await withWorkspace(pool, checkout.workspaceId, (tx) => activate(tx, config, "stripe", checkout));
      applied = true;
    }
  } else if (event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") {
    const subscription = object as { id: string; status: string; customer?: string; cancel_at_period_end?: boolean; metadata?: Record<string, string>; items?: { data: { id: string; quantity?: number }[] } };
    const named = subscription.metadata?.workspace_id;
    const workspaceId =
      named && isUuid(named)
        ? named
        : (await pool.query<{ id: string | null }>("SELECT billing_workspace_for('stripe', $1, $2) AS id", [subscription.id, subscription.customer ?? null])).rows[0]?.id;
    const status = event.type === "customer.subscription.deleted" ? "cancelled" : STRIPE_STATUS[subscription.status];
    if (workspaceId && status) {
      await withWorkspace(pool, workspaceId, (tx) =>
        tx.query(
          `UPDATE billing_accounts
              SET status = $2, cancel_at_period_end = $3, current_period_end = COALESCE($4, current_period_end),
                  seats = COALESCE($5, seats), updated_at = now()
            WHERE provider = 'stripe' AND provider_subscription_id = $1`,
          [
            subscription.id,
            status,
            status === "active" && (subscription.cancel_at_period_end ?? false),
            stripePeriodEnd(subscription as never),
            subscription.items?.data[0]?.quantity ?? null,
          ],
        ),
      );
      applied = true;
    }
  }

  await record(pool, "stripe", event.id, event.type);
  return applied ? "applied" : "ignored";
}

interface PaystackEvent {
  event: string;
  data: { id?: number | string; reference?: string; metadata?: { workspace_id?: string; kind?: string } | string | null };
}

/** Applies one Paystack event. Renewals are settled by the worker that makes the charge, so only first payments matter here. */
export async function handlePaystackEvent(pool: Pool, config: BillingConfig, fetchImpl: Fetch, event: PaystackEvent): Promise<"applied" | "ignored"> {
  const eventId = `${event.event}:${event.data.id ?? event.data.reference ?? ""}`;
  if (await seen(pool, "paystack", eventId)) return "ignored";
  const metadata = typeof event.data.metadata === "object" && event.data.metadata ? event.data.metadata : {};
  let applied = false;

  if (event.event === "charge.success" && metadata.kind === "checkout" && event.data.reference) {
    const checkout = await paystackVerify(config, fetchImpl, event.data.reference);
    if (checkout.paid && checkout.workspaceId && isUuid(checkout.workspaceId)) {
      await withWorkspace(pool, checkout.workspaceId, (tx) => activate(tx, config, "paystack", checkout));
      applied = true;
    }
  }

  await record(pool, "paystack", eventId, event.event);
  return applied ? "applied" : "ignored";
}
