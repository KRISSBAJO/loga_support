import {
  AppWindow,
  ChartColumn,
  Gauge,
  HardDrive,
  Inbox,
  LifeBuoy,
  Mail,
  MessageCircle,
  MessagesSquare,
  Paperclip,
  Reply,
  Sparkles,
  StickyNote,
  UserRound,
  Webhook,
  type LucideIcon,
} from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Loading } from "../../components/Loading.tsx";
import { PageHeading } from "../../components/Rail.tsx";
import { CardHeader, CardSection, SectionHeading, SETTINGS_CARD, Stat, StatusPill } from "../../components/SettingsKit.tsx";
import { api, type Me, type Usage } from "../../lib/api.ts";

const CHANNEL_LABEL: Record<string, string> = {
  api: "Your application",
  portal: "Help center",
  widget: "Widget",
  email: "Email",
};
const CHANNEL_ICON: Record<string, LucideIcon> = {
  api: AppWindow,
  portal: LifeBuoy,
  widget: MessageCircle,
  email: Mail,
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
        <section className={SETTINGS_CARD}>
          <CardHeader
            icon={Gauge}
            tone="ink"
            title={`${monthName(thisMonth, "long")} at a glance`}
            description="The numbers that matter most, counted so far this month."
            meta={<StatusPill tone="primary" dot>Month in progress</StatusPill>}
          />
          <CardSection>
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <Figure label="Seats in use" value={compact(usage.seats.active)}>
                {people(usage.seats.admins, "administrator", "administrators")} · {people(usage.seats.agents, "agent", "agents")}
                {usage.seats.invited > 0 && ` · ${usage.seats.invited} invited`}
              </Figure>
              <Figure label="Requests this month" value={compact(usage.requests.this_month)}>
                {change === 0 ? "The same as" : `${change > 0 ? "+" : "−"}${compact(Math.abs(change))} vs`} {monthName(lastMonth, "long")}
              </Figure>
              <Figure label="Open right now" value={compact(usage.requests.open_now)}>
                Waiting on your team or a customer
              </Figure>
              <Figure label="Customers" value={compact(usage.customers.total)}>
                {usage.customers.new_this_month} new this month
              </Figure>
            </div>
          </CardSection>
        </section>

        <section className={SETTINGS_CARD}>
          <CardHeader icon={ChartColumn} title="Requests created each month" description="The last six months. This month is still filling up." />
          <CardSection>
            <RequestsChart history={usage.requests.history} />
          </CardSection>
        </section>

        <div className="grid gap-6 lg:grid-cols-2">
          <section className={SETTINGS_CARD}>
            <CardHeader icon={MessagesSquare} title="Messages" description="Everything written on requests this month." />
            <CardSection>
              <SectionHeading icon={MessagesSquare} title="This month, by who wrote" />
              <dl className="mt-3">
                <Row icon={UserRound} label="From customers" value={usage.messages.from_customers} />
                <Row icon={Reply} label="Replies from your team" value={usage.messages.replies} />
                <Row icon={StickyNote} label="Internal notes" value={usage.messages.notes} />
              </dl>
            </CardSection>
            {usage.messages.by_channel.length > 0 && (
              <CardSection>
                <SectionHeading icon={Inbox} title="Where customers wrote from" />
                <dl className="mt-3">
                  {usage.messages.by_channel.map((entry) => (
                    <Row key={entry.channel} icon={CHANNEL_ICON[entry.channel] ?? Inbox} label={CHANNEL_LABEL[entry.channel] ?? entry.channel} value={entry.messages} />
                  ))}
                </dl>
              </CardSection>
            )}
          </section>

          <section className={SETTINGS_CARD}>
            <CardHeader icon={Sparkles} title="Allowances and storage" description="What the workspace sent and kept on your behalf." />
            <CardSection>
              <SectionHeading icon={Sparkles} title="Allowances this month" />
              <dl className="mt-3">
                <Row
                  icon={Mail}
                  label="Notification emails sent"
                  value={usage.emails.sent}
                  note={usage.emails.failed > 0 ? `${usage.emails.failed} failed` : undefined}
                  noteTone={usage.emails.failed > 0 ? "danger" : undefined}
                />
                <Row icon={Sparkles} label="AI summaries and drafts" value={usage.ai.calls} note={usage.ai.calls > 0 ? `${compact(usage.ai.input_tokens + usage.ai.output_tokens)} tokens` : undefined} />
                <Row
                  icon={Webhook}
                  label="Webhook deliveries"
                  value={usage.webhooks.delivered}
                  note={usage.webhooks.failed > 0 ? `${usage.webhooks.failed} failed` : undefined}
                  noteTone={usage.webhooks.failed > 0 ? "danger" : undefined}
                />
              </dl>
            </CardSection>
            <CardSection>
              <SectionHeading icon={HardDrive} title="Storage, all time" />
              <dl className="mt-3">
                <Row icon={Paperclip} label="Files attached to requests" value={usage.storage.files} note={usage.storage.files > 0 ? bytes(usage.storage.bytes) : undefined} />
              </dl>
            </CardSection>
          </section>
        </div>
      </div>
    </>
  );
}

/** A Stat tile with one quiet line of context under the number. The kit's Stat has no such line, so it is wrapped here. */
function Figure({ label, value, children }: { label: string; value: string; children: ReactNode }) {
  return (
    <div className="flex flex-col">
      <Stat label={label} value={value} />
      <p className="mt-2 px-1 text-[13px] leading-snug text-muted">{children}</p>
    </div>
  );
}

function Row({ icon: Icon, label, value, note, noteTone }: { icon: LucideIcon; label: string; value: number; note?: string | undefined; noteTone?: "danger" | undefined }) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-line py-3 last:border-0 last:pb-0">
      <dt className="flex min-w-0 items-center gap-3 text-[14px]">
        <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-stage text-muted" aria-hidden="true">
          <Icon size={15} />
        </span>
        {label}
      </dt>
      <dd className="flex items-center gap-2.5 tabular-nums">
        {note && (noteTone ? <StatusPill tone={noteTone}>{note}</StatusPill> : <span className="text-[13px] text-muted">{note}</span>)}
        <span className="text-[15px] font-semibold">{value.toLocaleString()}</span>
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
    <figure>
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
