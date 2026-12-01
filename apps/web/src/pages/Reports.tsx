import {
  ArrowLeft,
  ArrowUpRight,
  Building2,
  CalendarDays,
  ChartColumn,
  CircleCheck,
  Inbox,
  Layers,
  ListChecks,
  Receipt,
  Smile,
  Sparkles,
  Tags,
  Users,
  type LucideIcon,
} from "lucide-react";
import { Loading } from "../components/Loading.tsx";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { DeskHeader, Toolbar } from "../components/DeskKit.tsx";
import { Dialog } from "../components/Dialog.tsx";
import { NavItem, PANEL, RAIL, RailBrand } from "../components/Rail.tsx";
import { EmptyState, IconTile, Segmented, SETTINGS_CARD } from "../components/SettingsKit.tsx";
import { api, ApiError, type Me, type Report, type ReportMetric, type ReportRequests, type ReportSlice, type SatisfactionReport, type AgentReport } from "../lib/api.ts";
import { pillButton } from "../lib/ui.tsx";
import { deskLink } from "../lib/deskHome.ts";
import { PhoneBar, usePhoneNav } from "../components/PhoneNav.tsx";
import { RATING_FACE } from "../components/TicketRating.tsx";

// How support is going, for the desk the person is working in. Every count is
// taken from the request history, and the ones drawn as buttons open to the
// requests behind them.

const PERIODS = [7, 30, 90] as const;
const PERIOD_OPTIONS = PERIODS.map((period) => [period, `Last ${period} days`] as const);

// Table headings in the quiet capitals the settings pages use.
const TH = "py-2.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted";
const TD = "py-3 text-[14px]";

// The two series of the daily chart. Categorical colours, checked for
// colour-blind separation; text beside them stays in ink.
const RECEIVED = "#2a78d6";
const RESOLVED = "#eb6834";

/** Working time reads in hours and minutes; past two days, in days of 24 hours. */
function duration(minutes: number | null): string {
  if (minutes === null) return "–";
  if (minutes < 1) return "Under 1 min";
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 48 * 60) {
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return rest ? `${hours} h ${rest} min` : `${hours} h`;
  }
  return `${Math.round((minutes / 1440) * 10) / 10} days`;
}

const dayLabel = (day: string, long = false) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { timeZone: "UTC", day: "numeric", month: "short", ...(long ? { weekday: "short" } : {}) });

/** "12 more than the 30 days before". */
function change(now: number, before: number, days: number): string {
  if (now === before) return `Same as the ${days} days before`;
  const by = Math.abs(now - before);
  return `${by} ${now > before ? "more" : "fewer"} than the ${days} days before`;
}

const METRIC_TITLE: Record<ReportMetric, string> = {
  received: "Requests received",
  resolved: "Requests resolved",
  reopened: "Requests reopened",
  response_missed: "Reply targets missed",
  resolution_missed: "Resolution targets missed",
};

interface Props {
  me: Me;
  onBack: () => void;
  onSessionExpired: () => void;
}

export function Reports({ me, onBack, onSessionExpired }: Props) {
  const [days, setDays] = useState<(typeof PERIODS)[number]>(30);
  const [report, setReport] = useState<Report | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [opened, setOpened] = useState<ReportMetric | null>(null);

  const load = useCallback(async () => {
    try {
      setFailed(null);
      setReport(await api.report(days));
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) onSessionExpired();
      else setFailed(error instanceof Error ? error.message : "The report could not be loaded.");
    }
  }, [days, onSessionExpired]);

  useEffect(() => {
    void load();
  }, [load]);

  const people = me.desk === "employee" ? "employees" : "customers";
  const totals = report?.totals;
  const onTime = totals && totals.first_replies > 0 ? Math.round((totals.first_replies_on_time / totals.first_replies) * 100) : null;

  const phone = usePhoneNav();
  return (
    <div className={`flex h-full gap-3 overflow-hidden bg-surface p-3 text-sm ${phone.page}`}>
      <PhoneBar nav={phone} title="Reports" subtitle={me.workspace.name} />
      <nav onClick={phone.onRailClick} aria-label="Reports" className={`${RAIL} ${phone.rail} w-60 p-4`}>
        <RailBrand title={me.workspace.name} subtitle={me.desk === "employee" ? "Employee support" : "Reports"} />
        <div className="mt-6 space-y-1">
          <NavItem icon={ChartColumn} label="Overview" count={null} active onClick={() => undefined} />
        </div>
        <div className="mt-auto">
          <NavItem icon={ArrowLeft} label="Back to inbox" count={null} active={false} onClick={onBack} />
        </div>
      </nav>

      <div className={`${PANEL} quiet-scroll min-w-0 flex-1 overflow-y-auto`}>
        <div className="mx-auto max-w-5xl px-5 py-8 sm:px-10 sm:py-10">
          <button onClick={onBack} className={`${pillButton} mb-6 md:hidden`}>
            <ArrowLeft size={15} aria-hidden="true" />
            Inbox
          </button>

          <DeskHeader
            icon={ChartColumn}
            eyebrow="Reports"
            title={me.desk === "employee" ? "Employee support" : me.desks.length > 1 ? "Customer support" : "How support is going"}
            description={
              <>
                Counted from each request's history
                {report ? `, in whole days in ${report.range.timezone.replace(/_/g, " ")} time` : ""}. Open a number to see the requests behind it.
              </>
            }
          />

          <Toolbar
            actions={
              report && (
                <span className="inline-flex items-center gap-1.5 text-[13px] text-muted">
                  <CalendarDays size={14} aria-hidden="true" />
                  {dayLabel(report.range.from)} to {dayLabel(report.range.to)}
                </span>
              )
            }
          >
            <Segmented label="Period" options={PERIOD_OPTIONS} value={days} onChange={setDays} />
          </Toolbar>

          {failed && (
            <p role="alert" className="mt-3 rounded-2xl bg-danger-soft px-4 py-3 text-[14px] text-danger">
              {failed}
            </p>
          )}
          {!report && !failed && <Loading />}

          {report && totals && (
            <div className="mt-5 space-y-6">
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <Tile label="Received" value={totals.received} hint={change(totals.received, report.previous.received, days)} onOpen={() => setOpened("received")} />
                <Tile label="Resolved" value={totals.resolved} hint={change(totals.resolved, report.previous.resolved, days)} onOpen={() => setOpened("resolved")} />
                <Tile label="Reopened" value={totals.reopened} hint={`Resolved, then the ${people.slice(0, -1)} wrote again`} onOpen={() => setOpened("reopened")} />
                <Tile
                  label="Reply targets missed"
                  value={totals.response_missed}
                  hint={change(totals.response_missed, report.previous.response_missed, days)}
                  onOpen={() => setOpened("response_missed")}
                  alert={totals.response_missed > 0}
                />
                <Tile
                  label="First replies on time"
                  value={onTime === null ? "–" : `${onTime}%`}
                  hint={totals.first_replies > 0 ? `${totals.first_replies_on_time} of ${totals.first_replies} first replies` : "No first replies in this period"}
                />
                <Tile
                  label="Time to first reply"
                  value={duration(totals.first_reply_median_minutes)}
                  hint={totals.first_reply_p90_minutes === null ? "Median" : `Median. 9 in 10 within ${duration(totals.first_reply_p90_minutes).toLowerCase()}`}
                />
                <Tile label="Time to resolve" value={duration(totals.resolution_median_minutes)} hint="Median, from arrival to resolved" />
                {report.has_resolution_target ? (
                  <Tile
                    label="Resolution targets missed"
                    value={totals.resolution_missed}
                    hint={change(totals.resolution_missed, report.previous.resolution_missed, days)}
                    onOpen={() => setOpened("resolution_missed")}
                    alert={totals.resolution_missed > 0}
                  />
                ) : (
                  <Tile label="Open now" value={report.open_now.open} hint={`${report.open_now.unassigned} unassigned, ${report.open_now.overdue} overdue`} />
                )}
              </div>
              <p className="-mt-2 px-1 text-[13px] leading-relaxed text-muted">
                {report.working_hours ? "Times count working hours only." : "Times count every hour, because no working hours are set."}
                {report.has_resolution_target &&
                  ` Open now: ${report.open_now.open}, of which ${report.open_now.unassigned} unassigned and ${report.open_now.overdue} overdue.`}
              </p>

              <DailyChart days={report.days} />

              <div className="grid gap-6 lg:grid-cols-2">
                <Breakdown icon={Inbox} title={me.desk === "employee" ? "By service" : "By application"} unnamed="Problem report" slices={report.by_source} total={totals.received} />
                <Breakdown icon={Tags} title="By topic" unnamed="No topic" slices={report.by_topic} total={totals.received} />
                {report.by_organization.length > 0 && (
                  <Breakdown icon={Building2} title="By organization" unnamed="No organization" slices={report.by_organization} total={totals.received} />
                )}
                <Breakdown icon={Layers} title="By queue" unnamed="No queue" slices={report.by_queue} total={totals.received} />
                <Breakdown
                  icon={CircleCheck}
                  title="How requests were resolved"
                  unnamed="No reason given"
                  slices={report.resolution_reasons}
                  total={report.resolution_reasons.reduce((sum, slice) => sum + slice.requests, 0)}
                  empty="Nothing was resolved in this period."
                />
              </div>

              <ChartCard icon={Users} title="By person" description={`Replies to ${people} and requests resolved, for each teammate.`}>
                {report.people.length === 0 ? (
                  <EmptyState icon={Users} title="Nobody yet">
                    Nobody replied or resolved a request in this period.
                  </EmptyState>
                ) : (
                  <table className="w-full">
                    <thead>
                      <tr className="text-left">
                        <th className={TH}>Name</th>
                        <th className={`${TH} text-right`}>Replies to {people}</th>
                        <th className={`${TH} text-right`}>Resolved</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.people.map((person) => (
                        <tr key={person.id} className="border-t border-line">
                          <td className={`${TD} font-semibold`}>{person.name}</td>
                          <td className={`${TD} text-right tabular-nums`}>{person.replies}</td>
                          <td className={`${TD} text-right tabular-nums`}>{person.resolved}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </ChartCard>

              <Satisfaction report={report.satisfaction} people={people} days={days} />

              {me.desk !== "employee" && <AgentWork report={report.ai_agent} />}

              {me.desk !== "employee" && (
                <ChartCard
                  icon={Receipt}
                  title="Requests per 1,000 transactions"
                  description="Support volume against how busy your product was."
                  note={report.per_thousand.length > 0 ? "Only days the application reported are counted, on both sides." : undefined}
                >
                  {report.per_thousand.length === 0 ? (
                    <EmptyState icon={Receipt} title="No transaction counts yet">
                      Your application has not said how many transactions it handled in this period. It can send a daily count from its
                      backend; see{" "}
                      <a href="/docs#transaction-counts" className="font-medium text-primary-ink underline underline-offset-2">
                        Transaction counts
                      </a>{" "}
                      in the integration guide.
                    </EmptyState>
                  ) : (
                    <table className="w-full">
                      <thead>
                        <tr className="text-left">
                          <th className={TH}>Application</th>
                          <th className={`${TH} text-right`}>Transactions</th>
                          <th className={`${TH} text-right`}>Requests</th>
                          <th className={`${TH} text-right`}>Per 1,000</th>
                        </tr>
                      </thead>
                      <tbody>
                        {report.per_thousand.map((row) => (
                          <tr key={`${row.application}/${row.environment}`} className="border-t border-line">
                            <td className={TD}>
                              <span className="font-semibold">{row.application}</span>
                              {row.environment !== "production" && <span className="text-muted"> ({row.environment})</span>}
                              <span className="mt-0.5 block text-xs text-muted">
                                {row.days_reported} {row.days_reported === 1 ? "day" : "days"} reported
                              </span>
                            </td>
                            <td className={`${TD} text-right tabular-nums`}>{row.transactions.toLocaleString()}</td>
                            <td className={`${TD} text-right tabular-nums`}>{row.requests}</td>
                            <td className={`${TD} text-right text-[15px] font-semibold tabular-nums`}>{row.per_thousand}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </ChartCard>
              )}
            </div>
          )}
        </div>
      </div>

      {opened && <Behind key={opened + days} metric={opened} days={days} onClose={() => setOpened(null)} />}
    </div>
  );
}

/**
 * One headline number, drawn as the kit's Stat tile with a quiet line of
 * context under it. The kit's Stat has no such line and is never a button, so
 * the tile is defined here. With `onOpen` it is a button that lists the
 * requests behind it.
 */
function Tile(props: { label: string; value: ReactNode; hint: string; onOpen?: () => void; alert?: boolean }) {
  const body = (
    <>
      <span className="flex items-start justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">{props.label}</span>
        {props.onOpen && (
          <ArrowUpRight size={14} className="mt-px shrink-0 text-muted opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" aria-hidden="true" />
        )}
      </span>
      <span className={`mt-1.5 block text-2xl font-semibold tabular-nums tracking-tight ${props.alert ? "text-danger" : "text-ink"}`}>{props.value}</span>
      <span className="mt-1.5 block text-[13px] leading-snug text-muted">{props.hint}</span>
    </>
  );
  const frame = "flex flex-col rounded-2xl border border-line bg-surface px-4 py-3.5 text-left";
  if (!props.onOpen) return <div className={frame}>{body}</div>;
  return (
    <button onClick={props.onOpen} className={`group ${frame} transition-colors hover:border-line-strong hover:bg-canvas`} title="See the requests behind this number">
      {body}
    </button>
  );
}

/** A chart or table in its own card: an icon tile, a clear title and a line about it, then the content, ruled off. */
function ChartCard(props: { icon: LucideIcon; title: string; description?: string; aside?: ReactNode; note?: string | undefined; children: ReactNode }) {
  return (
    <section className={SETTINGS_CARD}>
      <header className="flex flex-wrap items-start justify-between gap-3 px-6 pb-4 pt-5 sm:px-7">
        <div className="flex min-w-0 items-start gap-3.5">
          <IconTile icon={props.icon} size="sm" tone="plain" />
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold tracking-tight">{props.title}</h2>
            {props.description && <p className="mt-0.5 text-[13px] leading-relaxed text-muted">{props.description}</p>}
          </div>
        </div>
        {props.aside}
      </header>
      <div className="border-t border-line px-6 py-5 sm:px-7">
        {props.children}
        {props.note && <p className="mt-4 text-[13px] text-muted">{props.note}</p>}
      </div>
    </section>
  );
}

/** Received and resolved for each day, as thin paired bars, with the numbers on hover and as a table. */
function DailyChart({ days }: { days: Report["days"] }) {
  const [hovered, setHovered] = useState<number | null>(null);
  const peak = Math.max(1, ...days.map((day) => Math.max(day.received, day.resolved)));
  // A round top for the scale, so the gridline labels are whole numbers.
  const top = peak <= 4 ? 4 : Math.ceil(peak / 4) * 4;
  const marks = [top, (top * 3) / 4, top / 2, top / 4];
  const shown = hovered === null ? null : days[hovered]!;
  const tick = (index: number) => index === 0 || index === days.length - 1 || index === Math.floor((days.length - 1) / 2);

  return (
    <ChartCard
      icon={ChartColumn}
      title="Each day"
      description="Requests received and resolved, day by day."
      aside={
        <div className="flex items-center gap-4 pt-1 text-[13px] text-muted">
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm" style={{ background: RECEIVED }} aria-hidden="true" />
            Received
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm" style={{ background: RESOLVED }} aria-hidden="true" />
            Resolved
          </span>
        </div>
      }
    >
      <div className="flex gap-3">
        <div className="flex h-44 w-6 shrink-0 flex-col justify-between text-right text-[11px] tabular-nums text-muted" aria-hidden="true">
          {marks.map((mark) => (
            <span key={mark} className="-translate-y-1/2 leading-none">
              {mark}
            </span>
          ))}
          <span className="translate-y-1/2 leading-none">0</span>
        </div>
        <div className="min-w-0 flex-1">
          <div className="relative h-44" onMouseLeave={() => setHovered(null)}>
            {[0, 25, 50, 75].map((offset) => (
              <span key={offset} className="absolute inset-x-0 border-t border-line" style={{ top: `${offset}%` }} aria-hidden="true" />
            ))}
            <span className="absolute inset-x-0 bottom-0 border-t border-line-strong" aria-hidden="true" />
            <div className="absolute inset-0 flex" role="img" aria-label="Requests received and resolved for each day. The same numbers are in the table below.">
              {days.map((day, index) => (
                <div
                  key={day.day}
                  onMouseEnter={() => setHovered(index)}
                  className={`flex h-full min-w-0 flex-1 items-end justify-center gap-[2px] ${hovered === index ? "bg-ink/[0.04]" : ""}`}
                >
                  <Bar value={day.received} top={top} colour={RECEIVED} />
                  <Bar value={day.resolved} top={top} colour={RESOLVED} />
                </div>
              ))}
            </div>
            {shown && hovered !== null && (
              <div
                className="pointer-events-none absolute top-0 z-10 w-36 -translate-x-1/2 rounded-xl border border-line bg-surface px-3 py-2 text-xs shadow-lift"
                style={{ left: `${Math.min(88, Math.max(12, ((hovered + 0.5) / days.length) * 100))}%` }}
              >
                <p className="font-medium">{dayLabel(shown.day, true)}</p>
                <p className="mt-1 flex justify-between gap-3 text-muted">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="size-2 rounded-sm" style={{ background: RECEIVED }} />
                    Received
                  </span>
                  <span className="font-medium tabular-nums text-ink">{shown.received}</span>
                </p>
                <p className="mt-0.5 flex justify-between gap-3 text-muted">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="size-2 rounded-sm" style={{ background: RESOLVED }} />
                    Resolved
                  </span>
                  <span className="font-medium tabular-nums text-ink">{shown.resolved}</span>
                </p>
              </div>
            )}
          </div>
          <div className="mt-2 flex text-[11px] text-muted" aria-hidden="true">
            {days.map((day, index) => (
              <span key={day.day} className="min-w-0 flex-1 text-center">
                {tick(index) && <span className="inline-block whitespace-nowrap">{dayLabel(day.day)}</span>}
              </span>
            ))}
          </div>
        </div>
      </div>

      <details className="mt-5 border-t border-line pt-4">
        <summary className="cursor-pointer text-[13px] font-medium text-muted underline-offset-2 hover:text-ink hover:underline">Show as a table</summary>
        <div className="quiet-scroll mt-3 max-h-64 overflow-y-auto">
          <table className="w-full max-w-md text-[13px]">
            <thead>
              <tr className="text-left">
                <th className={TH}>Day</th>
                <th className={`${TH} text-right`}>Received</th>
                <th className={`${TH} text-right`}>Resolved</th>
              </tr>
            </thead>
            <tbody>
              {[...days].reverse().map((day) => (
                <tr key={day.day} className="border-t border-line">
                  <td className="py-2">{dayLabel(day.day, true)}</td>
                  <td className="py-2 text-right tabular-nums">{day.received}</td>
                  <td className="py-2 text-right tabular-nums">{day.resolved}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </ChartCard>
  );
}

function Bar({ value, top, colour }: { value: number; top: number; colour: string }) {
  return (
    <span
      className="w-full max-w-[10px] rounded-t-[4px]"
      style={{ height: value === 0 ? 0 : `max(3px, ${(value / top) * 100}%)`, background: colour }}
      aria-hidden="true"
    />
  );
}

/** Requests split one way, as a ranked list with a bar for each share. One series, so one colour: the accent. */
function Breakdown(props: { icon: LucideIcon; title: string; unnamed: string; slices: ReportSlice[]; total: number; empty?: string }) {
  const most = Math.max(1, ...props.slices.map((slice) => slice.requests));
  return (
    <ChartCard icon={props.icon} title={props.title}>
      {props.slices.length === 0 ? (
        <EmptyState icon={props.icon} title="Nothing to show">
          {props.empty ?? "No requests arrived in this period."}
        </EmptyState>
      ) : (
        <ul className="space-y-3.5">
          {props.slices.map((slice) => (
            <li key={slice.id ?? slice.name ?? "none"}>
              <div className="flex items-baseline justify-between gap-3 text-[14px]">
                <span className={`truncate ${slice.name === null ? "text-muted" : "font-semibold"}`}>{slice.name === null ? props.unnamed : slice.name.replace(/_/g, " ")}</span>
                <span className="shrink-0 font-semibold tabular-nums">
                  {slice.requests}
                  <span className="ml-2 inline-block w-9 text-right text-xs font-normal text-muted">{props.total > 0 ? `${Math.round((slice.requests / props.total) * 100)}%` : ""}</span>
                </span>
              </div>
              <div className="mt-1.5 h-1.5 rounded-full bg-stage">
                <div className="h-full rounded-full bg-primary-ink" style={{ width: `${(slice.requests / most) * 100}%` }} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </ChartCard>
  );
}

/** The requests behind one count: one line for each entry in the history. */
function Behind({ metric, days, onClose }: { metric: ReportMetric; days: number; onClose: () => void }) {
  const [result, setResult] = useState<ReportRequests | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  async function loadMore() {
    if (!result?.next_cursor || loadingMore) return;
    setLoadingMore(true);
    setFailed(false);
    try {
      const page = await api.reportRequests(metric, days, result);
      setResult({...page, requests: [...result.requests, ...page.requests]});
    } catch { setFailed(true); }
    finally { setLoadingMore(false); }
  }
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let current = true;
    api.reportRequests(metric, days).then(
      (loaded) => current && setResult(loaded),
      () => current && setFailed(true),
    );
    return () => {
      current = false;
    };
  }, [metric, days]);

  return (
    <Dialog
      title={METRIC_TITLE[metric]}
      subtitle={result ? `${result.requests.length} shown for this period, newest first.` : `In the last ${days} days.`}
      icon={<ListChecks size={20} aria-hidden="true" />}
      onClose={onClose}
    >
      <div className="quiet-scroll mt-6 max-h-[55vh] overflow-y-auto">
        {failed && <p className="rounded-2xl bg-danger-soft px-4 py-3 text-[14px] text-danger">The list could not be loaded.</p>}
        {!result && !failed && <Loading />}
        {result && result.requests.length === 0 && (
          <EmptyState icon={ListChecks} title="None in this period." />
        )}
        {result && result.requests.length > 0 && (
          <ul>
            {result.requests.map((request) => (
              <li key={request.event_id} className="border-t border-line first:border-t-0">
                <a href={deskLink(`?ticket=${request.id}`)} className="flex items-baseline gap-3 rounded-xl px-2 py-3 transition-colors hover:bg-canvas">
                  <span className="shrink-0 font-mono text-xs text-muted">{request.reference}</span>
                  <span className="min-w-0 flex-1 truncate text-[14px] font-semibold">{request.subject}</span>
                  <span className="shrink-0 text-xs tabular-nums text-muted">
                    {new Date(request.at).toLocaleString(undefined, { timeZone: result.range.timezone, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="mt-6 flex flex-wrap justify-end gap-2 border-t border-line pt-5">
        {result?.next_cursor && <button disabled={loadingMore} onClick={loadMore} className={pillButton}>{loadingMore ? "Loading…" : "Load older events"}</button>}
        <button onClick={onClose} className={pillButton}>
          Close
        </button>
      </div>
    </Dialog>
  );
}

// Each score's bar: red for the bad end, grey in the middle, green for the good end. Every bar is labelled, so colour is never the only cue.
const SCORE_BAR = { 1: "bg-danger", 2: "bg-danger/55", 3: "bg-line-strong", 4: "bg-verified/60", 5: "bg-verified" } as const;

/** "How did we do?": the share of Good and Great answers, how the answers spread, by person and queue, and what customers wrote. */
function Satisfaction({ report, people, days }: { report: SatisfactionReport; people: string; days: number }) {
  const most = Math.max(1, ...report.by_score.map((row) => row.ratings));
  const trend =
    report.score === null || report.previous_score === null
      ? null
      : report.score === report.previous_score
        ? `Same as the ${days} days before`
        : `${Math.abs(report.score - report.previous_score)} points ${report.score > report.previous_score ? "up" : "down"} on the ${days} days before`;
  return (
    <ChartCard
      icon={Smile}
      title="Customer ratings"
      description={`How ${people} rated the help after their request was resolved. The score is the share who chose Good or Great.`}
    >
      {report.answered === 0 ? (
        <EmptyState icon={Smile} title="No ratings yet">
          {report.asked > 0
            ? `${report.asked} ${report.asked === 1 ? "request was" : "requests were"} sent a rating email in this period, and nobody has answered yet.`
            : `When a request is resolved, its ${people.slice(0, -1)} is emailed half an hour later and asked how we did. Their answers appear here.`}
        </EmptyState>
      ) : (
        <div className="space-y-7">
          <div className="grid gap-3 sm:grid-cols-3">
            <Tile label="Score" value={`${report.score}%`} hint={trend ?? `${report.good} of ${report.answered} answers were Good or Great`} />
            <Tile label="Answers" value={report.answered} hint={report.response_rate === null ? "No rating emails sent in this period" : `${report.response_rate}% of the ${report.asked} asked answered`} />
            <Tile label="Average" value={report.average === null ? "–" : `${report.average.toFixed(1)} of 5`} hint={`${report.bad} rated Bad or Very bad`} alert={report.bad > 0 && report.bad * 4 >= report.answered} />
          </div>

          <ul className="space-y-2.5" aria-label="Answers by score">
            {[...report.by_score].reverse().map((row) => {
              const Face = RATING_FACE[row.score];
              return (
                <li key={row.score} className="grid grid-cols-[7rem_1fr_3rem] items-center gap-3 text-[14px]">
                  <span className="flex items-center gap-2 font-semibold">
                    <Face size={16} className="shrink-0 text-muted" aria-hidden="true" />
                    {row.label}
                  </span>
                  <span className="h-2.5 rounded-full bg-stage" title={`${row.ratings} rated ${row.label}`}>
                    <span className={`block h-full rounded-full ${SCORE_BAR[row.score]}`} style={{ width: row.ratings === 0 ? 0 : `max(6px, ${(row.ratings / most) * 100}%)` }} />
                  </span>
                  <span className="text-right font-semibold tabular-nums">{row.ratings}</span>
                </li>
              );
            })}
          </ul>

          <div className="grid gap-6 lg:grid-cols-2">
            {([["By person", report.by_person, "Whoever had the request when it was resolved."], ["By queue", report.by_queue, "The queue the request was in when it was resolved."]] as const).map(([title, rows, hint]) => (
              <div key={title}>
                <h3 className="text-[13px] font-semibold">{title}</h3>
                <p className="mt-0.5 text-xs text-muted">{hint}</p>
                {rows.length === 0 ? (
                  <p className="mt-3 text-[13px] text-muted">Nothing to show.</p>
                ) : (
                  <table className="mt-2 w-full">
                    <thead>
                      <tr className="text-left">
                        <th className={TH}>Name</th>
                        <th className={`${TH} text-right`}>Ratings</th>
                        <th className={`${TH} text-right`}>Score</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row) => (
                        <tr key={row.id} className="border-t border-line">
                          <td className={`${TD} font-semibold`}>{row.name}</td>
                          <td className={`${TD} text-right tabular-nums`}>{row.ratings}</td>
                          <td className={`${TD} text-right font-semibold tabular-nums`}>{row.score === null ? "–" : `${row.score}%`}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            ))}
          </div>

          {report.recent.length > 0 && (
            <div>
              <h3 className="text-[13px] font-semibold">What {people} said</h3>
              <ul className="mt-2 divide-y divide-line">
                {report.recent.map((row) => {
                  const Face = RATING_FACE[row.score];
                  return (
                    <li key={row.ticket_id}>
                      <a href={deskLink(`?ticket=${row.ticket_id}`)} className="-mx-2 flex items-start gap-3 rounded-xl px-2 py-3 transition-colors hover:bg-canvas">
                        <Face size={18} className={`mt-0.5 shrink-0 ${row.score >= 4 ? "text-verified" : row.score <= 2 ? "text-danger" : "text-muted"}`} aria-label={row.label} />
                        <span className="min-w-0 flex-1">
                          <span className="block text-[14px] leading-relaxed">{row.comment ? `“${row.comment}”` : <span className="text-muted">Rated {row.label}, no comment</span>}</span>
                          <span className="mt-0.5 block truncate text-xs text-muted">
                            {row.reference} · {row.subject}
                            {row.agent ? ` · ${row.agent}` : ""}
                          </span>
                        </span>
                      </a>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
      )}
    </ChartCard>
  );
}

/** The AI agent: requests it took part in, how many it resolved without a person, and how those were rated. */
function AgentWork({ report }: { report: AgentReport }) {
  return (
    <ChartCard icon={Sparkles} title="AI agent" description="Requests the AI agent answered in this period, and how they ended.">
      {report.requests === 0 ? (
        <EmptyState icon={Sparkles} title="Nothing from the AI agent">
          When it is switched on (Settings, AI agent), it answers customers from your published articles and hands the rest to the team. Its work shows here.
        </EmptyState>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Tile label="Resolved on its own" value={report.resolution_rate === null ? "–" : `${report.resolution_rate}%`} hint={`${report.resolved} of ${report.requests} requests, with no person needed`} />
          <Tile label="Handed to the team" value={report.handed_over} hint="With a summary, when a person was needed" />
          <Tile label="Answered, still open" value={report.answered_only} hint={`${report.replies} ${report.replies === 1 ? "reply" : "replies"} sent in all`} />
          <Tile
            label="Rating when it resolved"
            value={report.rating_score === null ? "–" : `${report.rating_score}%`}
            hint={report.rated > 0 ? `${report.good} of ${report.rated} rated Good or Great` : "No ratings yet"}
          />
        </div>
      )}
    </ChartCard>
  );
}
