import { createHmac, timingSafeEqual } from "node:crypto";

// What the API and the worker share for billing: which provider a country
// uses, what a seat costs, and the few calls made to Stripe and Paystack.
// Every call takes the fetch to use, so tests run against stand-ins.

export type BillingProvider = "stripe" | "paystack";
export type BillingCurrency = "USD" | "NGN";
export type Fetch = typeof fetch;

export interface BillingConfig {
  trialDays: number;
  /** One seat for one month, in the currency's smallest unit (cents, kobo). */
  prices: Record<BillingCurrency, number>;
  stripeSecretKey: string | null;
  stripeWebhookSecret: string | null;
  paystackSecretKey: string | null;
}

const positive = (value: string | undefined, fallback: number) => {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : fallback;
};

/** Prices are placeholders until set in the environment. */
export function loadBillingConfig(env: NodeJS.ProcessEnv): BillingConfig {
  return {
    trialDays: positive(env.BILLING_TRIAL_DAYS, 14),
    prices: {
      USD: positive(env.BILLING_SEAT_PRICE_USD_CENTS, 1900),
      NGN: positive(env.BILLING_SEAT_PRICE_NGN_KOBO, 1_500_000),
    },
    stripeSecretKey: env.STRIPE_SECRET_KEY || null,
    stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET || null,
    paystackSecretKey: env.PAYSTACK_SECRET_KEY || null,
  };
}

/** Nigeria pays through Paystack in naira. Everywhere else pays through Stripe in dollars. */
export function providerForCountry(country: string): { provider: BillingProvider; currency: BillingCurrency } {
  return country.toUpperCase() === "NG" ? { provider: "paystack", currency: "NGN" } : { provider: "stripe", currency: "USD" };
}

export const providerReady = (config: BillingConfig, provider: BillingProvider) =>
  provider === "stripe" ? config.stripeSecretKey !== null : config.paystackSecretKey !== null;

/** A provider refused, or could not be reached. The message is safe to show an administrator. */
export class BillingProviderError extends Error {}

/** What a paid checkout gives us, whichever provider took the payment. */
export interface PaidCheckout {
  paid: boolean;
  workspaceId: string | null;
  country: string | null;
  seats: number | null;
  customerId: string | null;
  subscriptionId: string | null;
  authorization: string | null;
  email: string | null;
  periodEnd: Date | null;
}

// --- Stripe --------------------------------------------------------------------------

/** Stripe takes form fields, with nesting written as a[b][c]. */
function form(value: Record<string, unknown>, prefix = ""): string[] {
  return Object.entries(value).flatMap(([key, entry]) => {
    const name = prefix ? `${prefix}[${key}]` : key;
    if (entry === undefined || entry === null) return [];
    if (typeof entry === "object") return form(entry as Record<string, unknown>, name);
    return [`${encodeURIComponent(name)}=${encodeURIComponent(String(entry))}`];
  });
}

async function stripe<T>(config: BillingConfig, fetchImpl: Fetch, method: "GET" | "POST", path: string, body?: Record<string, unknown>): Promise<T> {
  if (!config.stripeSecretKey) throw new BillingProviderError("Card payments are not set up on this server yet.");
  let response: Response;
  try {
    response = await fetchImpl(`https://api.stripe.com/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${config.stripeSecretKey}`, ...(body ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
      ...(body ? { body: form(body).join("&") } : {}),
    });
  } catch {
    throw new BillingProviderError("The payment provider could not be reached. Please try again.");
  }
  const payload = (await response.json().catch(() => null)) as (T & { error?: { message?: string } }) | null;
  if (!response.ok || !payload) {
    throw new BillingProviderError(payload?.error?.message ?? "The payment provider refused the request.");
  }
  return payload;
}

interface StripeSubscription {
  id: string;
  status: string;
  cancel_at_period_end?: boolean;
  current_period_end?: number;
  metadata?: Record<string, string>;
  customer?: string;
  items?: { data: { id: string; quantity?: number; current_period_end?: number }[] };
}

/** Newer Stripe versions put the period on the subscription's item; older ones on the subscription. */
export function stripePeriodEnd(subscription: StripeSubscription): Date | null {
  const seconds = subscription.current_period_end ?? subscription.items?.data[0]?.current_period_end;
  return typeof seconds === "number" ? new Date(seconds * 1000) : null;
}

export async function stripeCreateCheckout(
  config: BillingConfig,
  fetchImpl: Fetch,
  input: { workspaceId: string; workspaceName: string; email: string; country: string; seats: number; successUrl: string; cancelUrl: string },
): Promise<{ url: string }> {
  const metadata = { workspace_id: input.workspaceId, country: input.country, seats: input.seats };
  const session = await stripe<{ url: string }>(config, fetchImpl, "POST", "/checkout/sessions", {
    mode: "subscription",
    client_reference_id: input.workspaceId,
    customer_email: input.email,
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
    metadata,
    subscription_data: { metadata },
    line_items: [
      {
        quantity: input.seats,
        price_data: {
          currency: "usd",
          unit_amount: config.prices.USD,
          recurring: { interval: "month" },
          product_data: { name: `${input.workspaceName}: support desk seats` },
        },
      },
    ],
  });
  return { url: session.url };
}

export async function stripeGetCheckout(config: BillingConfig, fetchImpl: Fetch, sessionId: string): Promise<PaidCheckout> {
  const session = await stripe<{
    status: string;
    payment_status: string;
    client_reference_id: string | null;
    customer: string | null;
    customer_details?: { email?: string | null } | null;
    metadata?: Record<string, string>;
    subscription: StripeSubscription | null;
  }>(config, fetchImpl, "GET", `/checkout/sessions/${encodeURIComponent(sessionId)}?expand[]=subscription`);
  return {
    paid: session.status === "complete" && session.payment_status === "paid",
    workspaceId: session.client_reference_id,
    country: session.metadata?.country ?? null,
    seats: Number(session.metadata?.seats) || null,
    customerId: session.customer,
    subscriptionId: session.subscription?.id ?? null,
    authorization: null,
    email: session.customer_details?.email ?? null,
    periodEnd: session.subscription ? stripePeriodEnd(session.subscription) : null,
  };
}

/** Changes how many seats are paid for. Stripe adjusts the next invoice for the part of the month left. */
export async function stripeSetSeats(config: BillingConfig, fetchImpl: Fetch, subscriptionId: string, seats: number): Promise<void> {
  const subscription = await stripe<StripeSubscription>(config, fetchImpl, "GET", `/subscriptions/${encodeURIComponent(subscriptionId)}`);
  const item = subscription.items?.data[0];
  if (!item) throw new BillingProviderError("The subscription has nothing on it to change.");
  if (item.quantity === seats) return;
  await stripe(config, fetchImpl, "POST", `/subscription_items/${encodeURIComponent(item.id)}`, { quantity: seats });
}

export async function stripeSetCancel(config: BillingConfig, fetchImpl: Fetch, subscriptionId: string, cancel: boolean): Promise<void> {
  await stripe(config, fetchImpl, "POST", `/subscriptions/${encodeURIComponent(subscriptionId)}`, { cancel_at_period_end: cancel });
}

/** Stripe's own page for changing the card and seeing invoices. */
export async function stripePortal(config: BillingConfig, fetchImpl: Fetch, customerId: string, returnUrl: string): Promise<{ url: string }> {
  return stripe<{ url: string }>(config, fetchImpl, "POST", "/billing_portal/sessions", { customer: customerId, return_url: returnUrl });
}

/** `Stripe-Signature: t=<time>,v1=<HMAC-SHA256 of "<time>.<body>">`. Old deliveries are refused. */
export function verifyStripeSignature(secret: string, rawBody: string, header: string | undefined, now = Date.now()): boolean {
  if (!header) return false;
  const timestamp = /(?:^|,)t=(\d+)/.exec(header)?.[1];
  const signatures = [...header.matchAll(/(?:^|,)v1=([0-9a-f]+)/g)].map((match) => match[1]!);
  if (!timestamp || signatures.length === 0 || Math.abs(now / 1000 - Number(timestamp)) > 300) return false;
  const expected = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest();
  return signatures.some((signature) => {
    const given = Buffer.from(signature, "hex");
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

// --- Paystack ------------------------------------------------------------------------

async function paystack<T>(config: BillingConfig, fetchImpl: Fetch, method: "GET" | "POST", path: string, body?: object): Promise<T> {
  if (!config.paystackSecretKey) throw new BillingProviderError("Payments in naira are not set up on this server yet.");
  let response: Response;
  try {
    response = await fetchImpl(`https://api.paystack.co${path}`, {
      method,
      headers: { authorization: `Bearer ${config.paystackSecretKey}`, ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw new BillingProviderError("The payment provider could not be reached. Please try again.");
  }
  const payload = (await response.json().catch(() => null)) as { status?: boolean; message?: string; data?: T } | null;
  if (!response.ok || !payload?.status || payload.data === undefined) {
    throw new BillingProviderError(payload?.message ?? "The payment provider refused the request.");
  }
  return payload.data;
}

/**
 * Paystack has no per-seat subscriptions, so the first month is one payment
 * that also saves the card, and each later month is charged by the worker for
 * however many seats the workspace has then.
 */
export async function paystackInitialize(
  config: BillingConfig,
  fetchImpl: Fetch,
  input: { workspaceId: string; email: string; country: string; seats: number; callbackUrl: string },
): Promise<{ url: string }> {
  const data = await paystack<{ authorization_url: string }>(config, fetchImpl, "POST", "/transaction/initialize", {
    email: input.email,
    amount: input.seats * config.prices.NGN,
    currency: "NGN",
    callback_url: input.callbackUrl,
    channels: ["card"],
    metadata: { workspace_id: input.workspaceId, country: input.country, seats: input.seats, kind: "checkout" },
  });
  return { url: data.authorization_url };
}

export async function paystackVerify(config: BillingConfig, fetchImpl: Fetch, reference: string): Promise<PaidCheckout> {
  const data = await paystack<{
    status: string;
    metadata?: { workspace_id?: string; country?: string; seats?: number | string } | string | null;
    authorization?: { authorization_code?: string; reusable?: boolean } | null;
    customer?: { customer_code?: string; email?: string } | null;
  }>(config, fetchImpl, "GET", `/transaction/verify/${encodeURIComponent(reference)}`);
  const metadata = typeof data.metadata === "object" && data.metadata ? data.metadata : {};
  return {
    paid: data.status === "success",
    workspaceId: metadata.workspace_id ?? null,
    country: metadata.country ?? null,
    seats: Number(metadata.seats) || null,
    customerId: data.customer?.customer_code ?? null,
    subscriptionId: null,
    // A card that cannot be charged again cannot renew, so it is not kept.
    authorization: data.authorization?.reusable ? (data.authorization.authorization_code ?? null) : null,
    email: data.customer?.email ?? null,
    periodEnd: null,
  };
}

/** Charges the saved card for another month. Resolves with whether the bank accepted it. */
export async function paystackCharge(
  config: BillingConfig,
  fetchImpl: Fetch,
  input: { workspaceId: string; email: string; authorization: string; amount: number },
): Promise<{ paid: boolean; reason: string | null }> {
  try {
    const data = await paystack<{ status: string; gateway_response?: string }>(config, fetchImpl, "POST", "/transaction/charge_authorization", {
      email: input.email,
      amount: input.amount,
      currency: "NGN",
      authorization_code: input.authorization,
      metadata: { workspace_id: input.workspaceId, kind: "renewal" },
    });
    return { paid: data.status === "success", reason: data.status === "success" ? null : (data.gateway_response ?? "The card was declined.") };
  } catch (error) {
    return { paid: false, reason: error instanceof Error ? error.message : "The card could not be charged." };
  }
}

/** `x-paystack-signature` is the HMAC-SHA512 of the body, keyed with the secret key, in hex. */
export function verifyPaystackSignature(secretKey: string, rawBody: string, header: string | undefined): boolean {
  if (!header) return false;
  const expected = createHmac("sha512", secretKey).update(rawBody).digest();
  const given = Buffer.from(header, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}
