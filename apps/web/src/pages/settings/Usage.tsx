import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Loading } from "../../components/Loading.tsx";
import { Eyebrow, PageHeading } from "../../components/Rail.tsx";
import { api, type Me, type Usage } from "../../lib/api.ts";

const CARD = "rounded-3xl border border-line bg-surface shadow-card";
const CHANNEL_LABEL: Record<string, string> = {
  api: "Your application",
  portal: "Help center",
  widget: "Widget",
  email: "Email",
};

/** 1,284 stays as it is; 12,940 becomes 12.9K. */
function compact(value: number): string {
  return value < 10_000 ? value.toLocaleString() : new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(value);
}

function bytes(value: number): string {
  if (value < 1024) return `${value} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let amount = value / 1024;
  let unit = 0;
  while (amount >= 1024 && unit < units.length - 1) {
    amount /= 1024;
    unit++;
  }
  return `${amount < 10 ? amount.toFixed(1) : Math.round(amount)} ${units[unit]}`;
}

const monthName = (month: string, style: "short" | "long") =>
  new Date(`${month}-01T00:00:00Z`).toLocaleString(undefined, { month: style, timeZone: "UTC" });

/** What the workspace has used this month, counted from its own records. */
export function UsageSettings({ me, onError }: { me: Me; onError: (caught: unknown) => void }) {
  const [usage, setUsage] = useState<Usage | null>(null);
  const load = useCallback(() => api.adminUsage().then(setUsage, onError), [onError]);
  useEffect(() => {
    void load();
  }, [load]);

  if (!usage) {
    return (
      <>
        <PageHeading trail={`${me.workspace.name} / Settings`} title="Usage" />
        <Loading />
      </>
    );
  }

  const thisMonth = usage.requests.history.at(-1)!.month;
  const lastMonth = usage.requests.history.at(-2)!.month;
  const change = usage.requests.this_month - usage.requests.last_month;
  const people = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

  return (
    <>
      <PageHeading trail={`${me.workspace.name} / Settings`} title="Usage">
        What your workspace has used in {monthName(thisMonth, "long")} so far. Every figure is counted from your own records, in
        UTC.
      </PageHeading>

      <div className="space-y-6">
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <Tile label="Seats in use" value={compact(usage.seats.active)}>
            {people(usage.seats.admins, "administrator", "administrators")} · {people(usage.seats.agents, "agent", "agents")}
            {usage.seats.invited > 0 && ` · ${usage.seats.invited} invited`}
          </Tile>
          <Tile label="Requests this month" value={compact(usage.requests.this_month)}>
            {change === 0 ? "The same as" : `${change > 0 ? "+" : "−"}${compact(Math.abs(change))} vs`} {monthName(lastMonth, "long")}
          </Tile>
          <Tile label="Open right now" value={compact(usage.requests.open_now)}>
            Waiting on your team or a customer
          </Tile>
          <Tile label="Customers" value={compact(usage.customers.total)}>
            {usage.customers.new_this_month} new this month
          </Tile>
        </div>

        <section className={`${CARD} p-6 sm:p-7`}>
          <h2 className="text-lg font-medium tracking-tight">Requests created each month</h2>
          <p className="mt-1 text-muted">The last six months. This month is still filling up.</p>
          <RequestsChart history={usage.requests.history} />
        </section>

        <div className="grid gap-4 lg:grid-cols-2">
          <section className={`${CARD} p-6 sm:p-7`}>
            <Eyebrow>Messages this month</Eyebrow>
            <dl className="mt-3">
              <Row label="From customers" value={usage.messages.from_customers} />
              <Row label="Replies from your team" value={usage.messages.replies} />
              <Row label="Internal notes" value={usage.messages.notes} />
            </dl>
            {usage.messages.by_channel.length > 0 && (
              <>
                <div className="mt-6">
                  <Eyebrow>Where customers wrote from</Eyebrow>
                </div>
                <dl className="mt-3">
                  {usage.messages.by_channel.map((entry) => (
                    <Row key={entry.channel} label={CHANNEL_LABEL[entry.channel] ?? entry.channel} value={entry.messages} />
                  ))}
                </dl>
              </>
            )}
          </section>

          <section className={`${CARD} p-6 sm:p-7`}>
            <Eyebrow>Allowances this month</Eyebrow>
            <dl className="mt-3">
              <Row label="Notification emails sent" value={usage.emails.sent} note={usage.emails.failed > 0 ? `${usage.emails.failed} failed` : undefined} />
              <Row label="AI summaries and drafts" value={usage.ai.calls} note={usage.ai.calls > 0 ? `${compact(usage.ai.input_tokens + usage.ai.output_tokens)} tokens` : undefined} />
              <Row label="Webhook deliveries" value={usage.webhooks.delivered} note={usage.webhooks.failed > 0 ? `${usage.webhooks.failed} failed` : undefined} />
            </dl>
            <div className="mt-6">
              <Eyebrow>Storage, all time</Eyebrow>
            </div>
            <dl className="mt-3">
              <Row label="Files attached to requests" value={usage.storage.files} note={usage.storage.files > 0 ? bytes(usage.storage.bytes) : undefined} />
            </dl>
          </section>
        </div>
      </div>
    </>
  );
}

/** A figure: its label, the number, and one quiet line of context. */
function Tile({ label, value, children }: { label: string; value: string; children: ReactNode }) {
  return (
    <div className="flex min-h-36 flex-col rounded-2xl border border-line bg-surface p-5">
      <p className="text-muted">{label}</p>
      <p className="mt-3 text-[2.5rem] font-semibold leading-none tabular-nums tracking-[-0.04em]">{value}</p>
      <p className="mt-auto pt-3 text-xs leading-snug text-muted">{children}</p>
    </div>
  );
}

function Row({ label, value, note }: { label: string; value: number; note?: string | undefined }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-line py-2.5 last:border-0">
      <dt>{label}</dt>
      <dd className="flex items-baseline gap-2 tabular-nums">
        {note && <span className="text-xs text-muted">{note}</span>}
        <span className="font-semibold">{value.toLocaleString()}</span>
      </dd>
    </div>
  );
}

/**
 * One series, so one colour and no legend: past months in a quiet grey, the
 * current month in the accent. Each column answers to hover and to the
 * keyboard, and the same numbers are in the table underneath.
 */
function RequestsChart({ history }: { history: Usage["requests"]["history"] }) {
  const [active, setActive] = useState<number | null>(null);
  const top = Math.max(1, ...history.map((entry) => entry.requests));
  const peak = history.findIndex((entry) => entry.requests === top);
  const last = history.length - 1;
  const HEIGHT = 168;

  return (
    <figure className="mt-6">
      <div className="relative flex items-end gap-2 border-b border-line-strong" style={{ height: HEIGHT + 28 }} onPointerLeave={() => setActive(null)}>
        {history.map((entry, index) => {
          const height = Math.round((entry.requests / top) * HEIGHT);
          const shown = active === index;
          // A number on every column is noise: label this month and the busiest one, and the rest on demand.
          const labelled = shown || index === last || (index === peak && entry.requests > 0);
          return (
            <button
              key={entry.month}
              type="button"
              aria-label={`${monthName(entry.month, "long")}: ${entry.requests.toLocaleString()} ${entry.requests === 1 ? "request" : "requests"}`}
              onPointerEnter={() => setActive(index)}
              onFocus={() => setActive(index)}
              onBlur={() => setActive(null)}
              // The whole band is the target, not just the thin column.
              className="group flex h-full min-w-0 flex-1 cursor-default flex-col items-center justify-end rounded-t-md outline-offset-0 hover:bg-canvas focus-visible:bg-canvas"
            >
              <span className={`mb-1.5 text-xs tabular-nums ${labelled ? (shown ? "font-semibold text-ink" : "text-muted") : "invisible"}`}>
                {entry.requests.toLocaleString()}
              </span>
              <span
                className={`w-full max-w-6 rounded-t-[4px] transition-opacity ${index === last ? "bg-primary-ink" : "bg-[#8b93a1]"} ${
                  active !== null && !shown ? "opacity-45" : ""
                }`}
                style={{ height: Math.max(height, entry.requests > 0 ? 2 : 0) }}
              />
            </button>
          );
        })}
      </div>
      <div className="mt-2 flex gap-2">
        {history.map((entry, index) => (
          <span key={entry.month} className={`min-w-0 flex-1 text-center text-xs ${index === last ? "font-medium text-ink" : "text-muted"}`}>
            {monthName(entry.month, "short")}
          </span>
        ))}
      </div>

      <details className="mt-5">
        <summary className="cursor-pointer text-xs font-medium text-muted underline-offset-2 hover:text-ink hover:underline">Show as a table</summary>
        <table className="mt-3 w-full max-w-xs text-left text-sm">
          <thead className="text-xs text-muted">
            <tr>
              <th className="py-1.5 font-medium">Month</th>
              <th className="py-1.5 text-right font-medium">Requests</th>
            </tr>
          </thead>
          <tbody>
            {history.map((entry) => (
              <tr key={entry.month} className="border-t border-line">
                <td className="py-1.5">
                  {monthName(entry.month, "long")} {entry.month.slice(0, 4)}
                </td>
                <td className="py-1.5 text-right tabular-nums">{entry.requests.toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
