import { ArrowUpRight, CircleAlert, CircleCheck, CreditCard, Hourglass, Lock } from "lucide-react";
import { Loading } from "../../components/Loading.tsx";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Eyebrow, PageHeading } from "../../components/Rail.tsx";
import { api, ApiError, type BillingOverview, type BillingReturn, type Me } from "../../lib/api.ts";
import { toast } from "../../lib/toast.tsx";
import { fieldClass, pillButton, primaryPill } from "../../lib/ui.tsx";
import { ConfirmButton } from "../Settings.tsx";

const CARD = "rounded-3xl border border-line bg-surface shadow-card";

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
          <section className={CARD}>
            <div className="px-6 pt-6 sm:px-7">
              <Eyebrow>Your plan</Eyebrow>
            </div>
            <dl className="mt-3 px-6 sm:px-7">
              <Line label="Seats">
                {plan.seats} <span className="font-normal text-muted">· follows the size of your team</span>
              </Line>
              <Line label="Price">
                {money(plan.unit_amount ?? 0, plan.currency ?? "USD")} <span className="font-normal text-muted">per seat, each month</span>
              </Line>
              <Line label={state === "cancelling" ? "Ends on" : "Next payment"}>
                {plan.current_period_end ? day(plan.current_period_end) : "—"}
                {state === "active" && (
                  <span className="font-normal text-muted"> · {money((plan.seats ?? 0) * (plan.unit_amount ?? 0), plan.currency ?? "USD")}</span>
                )}
              </Line>
              <Line label="Based in">{countries.find((entry) => entry.code === plan.country)?.name ?? plan.country}</Line>
              {plan.billing_email && <Line label="Receipts go to">{plan.billing_email}</Line>}
            </dl>
            <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-line px-6 py-4 sm:px-7">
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
          <section className={CARD}>
            <div className="flex flex-wrap items-start justify-between gap-4 px-6 pt-6 sm:px-7">
              <div>
                <h2 className="text-xl font-medium tracking-tight">Team plan</h2>
                <p className="mt-1 text-muted">Everything in the product, for every person on your team.</p>
              </div>
              <p className="text-right">
                <span className="text-[2rem] font-semibold leading-none tracking-[-0.035em]">{money(billing.prices[currency], currency)}</span>
                <span className="block text-xs text-muted">per seat, each month</span>
              </p>
            </div>

            <div className="mt-6 grid gap-5 border-t border-line px-6 py-6 sm:grid-cols-2 sm:px-7">
              <label className="block text-xs font-medium text-muted">
                Where is your company based?
                <select
                  value={country}
                  onChange={(event) => setCountry(event.target.value)}
                  disabled={plan?.country != null}
                  className={`${fieldClass} mt-2 h-12 text-[15px] font-medium text-ink`}
                >
                  <option value="">Choose a country</option>
                  {countries.map((entry) => (
                    <option key={entry.code} value={entry.code}>
                      {entry.name}
                    </option>
                  ))}
                </select>
                <span className="mt-2 block font-normal leading-relaxed">
                  {plan?.country
                    ? "Fixed since your first payment. Contact support to change it."
                    : "It decides the currency and appears on your receipts. It cannot be changed here later."}
                </span>
              </label>

              <div className="rounded-2xl bg-canvas p-4">
                <p className="text-xs text-muted">Each month, today</p>
                <p className="mt-1 text-2xl font-semibold tabular-nums tracking-tight">{country ? money(total, currency) : "—"}</p>
                <p className="mt-1 text-xs leading-relaxed text-muted">
                  {billing.seats_in_use} {billing.seats_in_use === 1 ? "seat" : "seats"} × {money(billing.prices[currency], currency)}. It goes up or
                  down as people join or leave.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-3 border-t border-line px-6 py-4 sm:px-7">
              <p className="flex min-w-0 flex-1 basis-64 items-start gap-2 text-xs leading-relaxed text-muted">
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
  const view = {
    trialing: {
      icon: Hourglass,
      tone: "bg-primary-soft text-primary-ink",
      title: `Free trial: ${days} ${days === 1 ? "day" : "days"} left`,
      detail: `Everything is included until ${day(billing.trial_ends_at)}. No card is needed until then.`,
    },
    trial_ended: {
      icon: CircleAlert,
      tone: "bg-note text-note-ink",
      title: "Your free trial has ended",
      detail: "Choose a plan below to keep working without interruption.",
    },
    active: {
      icon: CircleCheck,
      tone: "bg-verified-soft text-verified",
      title: "Your plan is active",
      detail: ends ? `It renews on ${ends}.` : "It renews each month.",
    },
    cancelling: {
      icon: Hourglass,
      tone: "bg-note text-note-ink",
      title: ends ? `Your plan ends on ${ends}` : "Your plan will not renew",
      detail: "You asked for it not to renew. Everything keeps working until then.",
    },
    past_due: {
      icon: CircleAlert,
      tone: "bg-danger-soft text-danger",
      title: "Your last payment did not go through",
      detail: plan?.provider === "stripe" ? "Update your card under Card and invoices and it will be tried again." : "It will be tried again tomorrow. To use another card, pay again below.",
    },
    cancelled: {
      icon: CircleAlert,
      tone: "bg-note text-note-ink",
      title: "You have no plan",
      detail: "Choose a plan below to carry on.",
    },
  }[state];

  return (
    <section className={`${CARD} flex items-start gap-4 px-6 py-5 sm:px-7`}>
      <span className={`grid size-11 shrink-0 place-items-center rounded-2xl ${view.tone}`}>
        <view.icon size={20} aria-hidden="true" />
      </span>
      <div className="min-w-0">
        <h2 className="text-xl font-medium tracking-tight">{view.title}</h2>
        <p className="mt-1 leading-relaxed text-muted">{view.detail}</p>
      </div>
    </section>
  );
}

function Line({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-line py-3 last:border-0">
      <dt className="shrink-0 text-muted">{label}</dt>
      <dd className="min-w-0 text-right font-medium">{children}</dd>
    </div>
  );
}
