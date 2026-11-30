import { ArrowUpRight, CircleAlert, CircleCheck, CreditCard, Globe, Hourglass, Lock, Mail, Receipt, type LucideIcon } from "lucide-react";
import { Loading } from "../../components/Loading.tsx";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PageHeading } from "../../components/Rail.tsx";
import { CardHeader, CardSection, Field, SectionHeading, SETTINGS_CARD, Stat, StatusPill, type Tone } from "../../components/SettingsKit.tsx";
import { api, ApiError, type BillingOverview, type BillingReturn, type Me } from "../../lib/api.ts";
import { toast } from "../../lib/toast.tsx";
import { fieldClass, pillButton, primaryPill } from "../../lib/ui.tsx";
import { ConfirmButton } from "../Settings.tsx";

// ISO 3166-1 alpha-2. Names come from the browser, in the reader's own language.
const COUNTRY_CODES =
  "AD AE AF AG AI AL AM AO AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GT GU GW GY HK HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW".split(
    " ",
  );

/** A first guess at where the company is, for the administrator to confirm. Never used without their say. */
function guessCountry(): string {
  try {
    if (Intl.DateTimeFormat().resolvedOptions().timeZone === "Africa/Lagos") return "NG";
    const region = new Intl.Locale(navigator.language).region;
    if (region && COUNTRY_CODES.includes(region)) return region;
  } catch {
    // An old browser: fall through to no guess.
  }
  return "";
}

const money = (amount: number, currency: string) =>
  new Intl.NumberFormat(undefined, {
    style: "currency",
    currency,
    // The currency's own sign (₦, $) wherever the reader is, not its three-letter code.
    currencyDisplay: "narrowSymbol",
    minimumFractionDigits: amount % 100 === 0 ? 0 : 2,
  }).format(amount / 100);
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });

/** The workspace's plan, what it costs, and how it is paid for. */
export function BillingSettings(props: { me: Me; back: BillingReturn | null; onChanged: () => void; onError: (caught: unknown) => void }) {
  const { me, onError } = props;
  const [billing, setBilling] = useState<BillingOverview | null>(null);
  const [country, setCountry] = useState(guessCountry);
  const [busy, setBusy] = useState(false);

  const countries = useMemo(() => {
    const names = new Intl.DisplayNames(undefined, { type: "region" });
    return COUNTRY_CODES.map((code) => ({ code, name: names.of(code) ?? code })).sort((x, y) => x.name.localeCompare(y.name));
  }, []);

  const load = useCallback(() => api.adminBilling().then(setBilling, onError), [onError]);
  useEffect(() => {
    void load();
  }, [load]);

  // Back from the provider's page: ask the server what really happened. Once only.
  const handled = useRef(false);
  const { back, onChanged } = props;
  useEffect(() => {
    if (!back || handled.current) return;
    handled.current = true;
    if (back.kind === "cancelled") {
      toast.info("No payment was made", { detail: "You can choose a plan whenever you are ready" });
      return;
    }
    if (back.kind === "portal" || !back.reference) return;
    void toast
      .promise(api.confirmBilling(back.kind, back.reference), {
        loading: "Confirming your payment…",
        success: (result) => (result.paid ? "Payment confirmed. Your plan is active." : "The payment was not completed"),
        error: (caught) => (caught instanceof ApiError && caught.message ? caught.message : "The payment could not be confirmed."),
      })
      .then(
        () => {
          onChanged();
          return load();
        },
        () => undefined,
      );
  }, [back, load, onChanged]);

  async function pay() {
    setBusy(true);
    try {
      const { url } = await api.startCheckout(country);
      // The card is typed on the provider's own page, never here.
      window.location.assign(url);
    } catch (caught) {
      setBusy(false);
      onError(caught);
    }
  }

  const leave = (action: () => Promise<{ url: string }>) => {
    setBusy(true);
    action().then(
      ({ url }) => window.location.assign(url),
      (caught: unknown) => {
        setBusy(false);
        onError(caught);
      },
    );
  };

  if (!billing) {
    return (
      <>
        <PageHeading trail={`${me.workspace.name} / Settings`} title="Billing" />
        <Loading />
      </>
    );
  }

  const { plan, state } = billing;
  const paying = state === "active" || state === "cancelling";
  const naira = country === "NG";
  const currency = naira ? "NGN" : "USD";
  const provider = naira ? "paystack" : "stripe";
  const total = billing.seats_in_use * billing.prices[currency];
  const ready = billing.providers_ready[provider];

  return (
    <>
      <PageHeading trail={`${me.workspace.name} / Settings`} title="Billing">
        Your plan, what it costs and how you pay. You pay for each person on your team; your customers are always included.
      </PageHeading>

      <div className="space-y-6">
        <StatusCard billing={billing} />

        {paying && plan ? (
          <section className={SETTINGS_CARD}>
            <CardHeader
              icon={CreditCard}
              tone="ink"
              title="Team plan"
              description="Everything in the product, for every person on your team."
              meta={
                state === "cancelling" ? (
                  <StatusPill tone="warn" dot>
                    Not renewing
                  </StatusPill>
                ) : (
                  <StatusPill tone="good" dot>
                    Active
                  </StatusPill>
                )
              }
            />
            <CardSection>
              <div className="grid gap-4 sm:grid-cols-3">
                <Stat label="Seats" value={plan.seats ?? "—"} />
                <Stat label="Per seat, each month" value={money(plan.unit_amount ?? 0, plan.currency ?? "USD")} />
                <Stat
                  label={state === "cancelling" ? "Ends on" : "Next payment"}
                  value={
                    state === "active"
                      ? money((plan.seats ?? 0) * (plan.unit_amount ?? 0), plan.currency ?? "USD")
                      : plan.current_period_end
                        ? day(plan.current_period_end)
                        : "—"
                  }
                />
              </div>
              <p className="mt-3 px-1 text-[13px] leading-relaxed text-muted">
                Seats follow the size of your team.
                {state === "active" && plan.current_period_end && ` The next payment is taken on ${day(plan.current_period_end)}.`}
              </p>
            </CardSection>
            <CardSection>
              <SectionHeading icon={Receipt} title="Billing details" />
              <dl className="mt-3">
                <Line icon={Globe} label="Based in">
                  {countries.find((entry) => entry.code === plan.country)?.name ?? plan.country}
                </Line>
                {plan.billing_email && (
                  <Line icon={Mail} label="Receipts go to">
                    {plan.billing_email}
                  </Line>
                )}
              </dl>
            </CardSection>
            <div className="flex flex-wrap items-center gap-3 border-t border-line bg-stage/40 px-6 py-4 sm:px-7">
              {plan.provider === "stripe" && (
                <button className={pillButton} disabled={busy} onClick={() => leave(api.billingPortal)}>
                  <CreditCard size={15} aria-hidden="true" />
                  Card and invoices
                  <ArrowUpRight size={13} aria-hidden="true" />
                </button>
              )}
              <span className="ml-auto">
                {state === "cancelling" ? (
                  <button
                    className={primaryPill}
                    onClick={() =>
                      void api.setBillingCancel(false).then(() => {
                        toast.success("Your plan will renew", { detail: "Nothing else has changed" });
                        return load();
                      }, onError)
                    }
                  >
                    Keep my plan
                  </button>
                ) : (
                  <ConfirmButton
                    label="Cancel plan"
                    question={`Stop renewing? You keep your plan until ${plan.current_period_end ? day(plan.current_period_end) : "the end of the month"}.`}
                    onConfirm={() =>
                      api.setBillingCancel(true).then(() => {
                        toast.success("Your plan will not renew", { detail: "You can change your mind until it ends" });
                        return load();
                      }, onError)
                    }
                  />
                )}
              </span>
            </div>
          </section>
        ) : (
          <section className={SETTINGS_CARD}>
            <CardHeader
              icon={CreditCard}
              tone="ink"
              title="Team plan"
              description="Everything in the product, for every person on your team."
              meta={<StatusPill tone="muted">Not subscribed</StatusPill>}
              aside={
                <p className="text-right">
                  <span className="text-[2rem] font-semibold leading-none tabular-nums tracking-[-0.035em]">{money(billing.prices[currency], currency)}</span>
                  <span className="mt-1 block text-[13px] text-muted">per seat, each month</span>
                </p>
              }
            />

            <CardSection>
              <div className="grid gap-4 sm:grid-cols-3">
                <Stat label="Seats in use" value={billing.seats_in_use} />
                <Stat label="Per seat" value={money(billing.prices[currency], currency)} />
                <Stat label="Each month, today" value={country ? money(total, currency) : "—"} />
              </div>
              <p className="mt-3 px-1 text-[13px] leading-relaxed text-muted">
                {billing.seats_in_use} {billing.seats_in_use === 1 ? "seat" : "seats"} × {money(billing.prices[currency], currency)}. It goes up or down
                as people join or leave.
              </p>
            </CardSection>

            <CardSection>
              <div className="max-w-md">
                <Field
                  label="Where is your company based?"
                  hint={
                    plan?.country
                      ? "Fixed since your first payment. Contact support to change it."
                      : "It decides the currency and appears on your receipts. It cannot be changed here later."
                  }
                >
                  <select
                    value={country}
                    onChange={(event) => setCountry(event.target.value)}
                    disabled={plan?.country != null}
                    className={`${fieldClass} h-12 text-[15px] font-medium text-ink`}
                  >
                    <option value="">Choose a country</option>
                    {countries.map((entry) => (
                      <option key={entry.code} value={entry.code}>
                        {entry.name}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
            </CardSection>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-3 border-t border-line bg-stage/40 px-6 py-4 sm:px-7">
              <p className="flex min-w-0 flex-1 basis-64 items-start gap-2 text-[13px] leading-relaxed text-muted">
                <Lock size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
                {country
                  ? ready
                    ? `You will pay on ${naira ? "Paystack" : "Stripe"}'s own secure page, in ${naira ? "naira" : "US dollars"}. Your card details never reach us.`
                    : `Payments ${naira ? "in naira " : ""}are not set up on this server yet.`
                  : "Choose where your company is based to see the price."}
              </p>
              <button className={`${primaryPill} h-11 px-6`} disabled={busy || !country || !ready} onClick={() => void pay()}>
                {busy ? "Opening…" : "Continue to payment"}
                <ArrowUpRight size={15} aria-hidden="true" />
              </button>
            </div>
          </section>
        )}
      </div>
    </>
  );
}

/** One plain sentence about where the workspace stands, and what happens next. */
function StatusCard({ billing }: { billing: BillingOverview }) {
  const { state, plan } = billing;
  const days = billing.trial_days_left;
  const ends = plan?.current_period_end ? day(plan.current_period_end) : null;
  const view: { icon: LucideIcon; tone: Tone; pill: string; title: string; detail: string } = {
    trialing: {
      icon: Hourglass,
      tone: "primary" as const,
      pill: "Free trial",
      title: `Free trial: ${days} ${days === 1 ? "day" : "days"} left`,
      detail: `Everything is included until ${day(billing.trial_ends_at)}. No card is needed until then.`,
    },
    trial_ended: {
      icon: CircleAlert,
      tone: "warn" as const,
      pill: "Trial ended",
      title: "Your free trial has ended",
      detail: "Choose a plan below to keep working without interruption.",
    },
    active: {
      icon: CircleCheck,
      tone: "good" as const,
      pill: "Active",
      title: "Your plan is active",
      detail: ends ? `It renews on ${ends}.` : "It renews each month.",
    },
    cancelling: {
      icon: Hourglass,
      tone: "warn" as const,
      pill: "Not renewing",
      title: ends ? `Your plan ends on ${ends}` : "Your plan will not renew",
      detail: "You asked for it not to renew. Everything keeps working until then.",
    },
    past_due: {
      icon: CircleAlert,
      tone: "danger" as const,
      pill: "Payment failed",
      title: "Your last payment did not go through",
      detail: plan?.provider === "stripe" ? "Update your card under Card and invoices and it will be tried again." : "It will be tried again tomorrow. To use another card, pay again below.",
    },
    cancelled: {
      icon: CircleAlert,
      tone: "warn" as const,
      pill: "No plan",
      title: "You have no plan",
      detail: "Choose a plan below to carry on.",
    },
  }[state];

  return (
    <section className={SETTINGS_CARD}>
      <CardHeader
        icon={view.icon}
        tone={view.tone}
        title={view.title}
        description={view.detail}
        aside={
          <StatusPill tone={view.tone} dot>
            {view.pill}
          </StatusPill>
        }
      />
      {state === "trialing" && (
        <CardSection>
          <div className="grid gap-4 sm:grid-cols-2">
            <Stat label="Days left" value={days} />
            <Stat label="Trial ends" value={day(billing.trial_ends_at)} />
          </div>
        </CardSection>
      )}
    </section>
  );
}

/** A detail of the plan: a small icon, what it is, and its value on the right. */
function Line({ icon: Icon, label, children }: { icon: LucideIcon; label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-line py-3 last:border-0 last:pb-0">
      <dt className="flex shrink-0 items-center gap-3 text-[14px] text-muted">
        <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-stage" aria-hidden="true">
          <Icon size={15} />
        </span>
        {label}
      </dt>
      <dd className="min-w-0 break-words text-right text-[15px] font-semibold">{children}</dd>
    </div>
  );
}
