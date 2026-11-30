import { ArrowLeft, ChartColumn, ListChecks } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Dialog } from "../components/Dialog.tsx";
import { Eyebrow, NavItem, PageHeading, PANEL, RAIL, RailBrand } from "../components/Rail.tsx";
import { api, ApiError, type Me, type Report, type ReportMetric, type ReportRequests, type ReportSlice } from "../lib/api.ts";
import { pillButton } from "../lib/ui.tsx";

// How support is going, for the desk the person is working in. Every count is
// taken from the request history, and the ones drawn as buttons open to the
// requests behind them.

const CARD = "rounded-3xl border border-line bg-surface shadow-card";
const PERIODS = [7, 30, 90] as const;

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

  return (
    <div className="flex h-full gap-3 overflow-hidden bg-surface p-3 text-sm">
      <nav aria-label="Reports" className={`${RAIL} hidden w-60 p-4 md:flex`}>
        <RailBrand title={me.workspace.name} subtitle={me.desk === "employee" ? "Employee support" : "Reports"} />
        <div className="mt-6 space-y-1">
          <NavItem icon={ChartColumn} label="Overview" count={null} active onClick={() => undefined} />
        </div>
        <div className="mt-auto">
          <NavItem icon={ArrowLeft} label="Back to inbox" count={null} active={false} onClick={onBack} />
        </div>
      </nav>

      <div className={`${PANEL} quiet-scroll min-w-0 flex-1 overflow-y-auto`}>
        <div className="mx-auto max-w-5xl px-6 py-8 sm:px-10 sm:py-12">
          <button onClick={onBack} className={`${pillButton} mb-8 md:hidden`}>
            <ArrowLeft size={15} aria-hidden="true" />
            Inbox
          </button>

          <PageHeading trail="Reports" title={me.desk === "employee" ? "Employee support" : me.desks.length > 1 ? "Customer support" : "How support is going"}>
            Counted from each request's history
            {report ? `, in whole days in ${report.range.timezone.replace(/_/g, " ")} time` : ""}. Open a number to see the requests behind it.
          </PageHeading>

          <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
            <div role="radiogroup" aria-label="Period" className="inline-flex rounded-xl bg-sunken p-1">
              {PERIODS.map((period) => (
                <button
                  key={period}
                  role="radio"
                  aria-checked={days === period}
                  onClick={() => setDays(period)}
                  className={`rounded-lg px-3.5 py-1.5 font-medium transition-colors ${days === period ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink"}`}
                >
                  Last {period} days
                </button>
              ))}
            </div>
            {report && (
              <p className="text-xs text-muted">
                {dayLabel(report.range.from)} to {dayLabel(report.range.to)}
              </p>
            )}
          </div>

          {failed && (
            <p role="alert" className="rounded-2xl bg-danger-soft px-4 py-3 text-danger">
              {failed}
            </p>
          )}
          {!report && !failed && <p className="text-muted">Loading…</p>}

          {report && totals && (
            <div className="space-y-6">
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
              <p className="-mt-2 text-xs text-muted">
                {report.working_hours ? "Times count working hours only." : "Times count every hour, because no working hours are set."}
                {report.has_resolution_target &&
                  ` Open now: ${report.open_now.open}, of which ${report.open_now.unassigned} unassigned and ${report.open_now.overdue} overdue.`}
              </p>

              <DailyChart days={report.days} />

              <div className="grid gap-6 lg:grid-cols-2">
                <Breakdown title={me.desk === "employee" ? "By service" : "By application"} unnamed="Problem report" slices={report.by_source} total={totals.received} />
                <Breakdown title="By topic" unnamed="No topic" slices={report.by_topic} total={totals.received} />
                {report.by_organization.length > 0 && (
                  <Breakdown title="By organization" unnamed="No organization" slices={report.by_organization} total={totals.received} />
                )}
                <Breakdown title="By queue" unnamed="No queue" slices={report.by_queue} total={totals.received} />
                <Breakdown
                  title="How requests were resolved"
                  unnamed="No reason given"
                  slices={report.resolution_reasons}
                  total={report.resolution_reasons.reduce((sum, slice) => sum + slice.requests, 0)}
                  empty="Nothing was resolved in this period."
                />
              </div>

              <section className={`${CARD} px-6 py-6 sm:px-7`}>
                <Eyebrow>By person</Eyebrow>
                {report.people.length === 0 ? (
                  <p className="mt-3 text-muted">Nobody replied or resolved a request in this period.</p>
                ) : (
                  <table className="mt-3 w-full">
                    <thead>
                      <tr className="text-left text-xs text-muted">
                        <th className="py-2 font-medium">Name</th>
                        <th className="py-2 text-right font-medium">Replies to {people}</th>
                        <th className="py-2 text-right font-medium">Resolved</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.people.map((person) => (
                        <tr key={person.id} className="border-t border-line">
                          <td className="py-2.5 font-medium">{person.name}</td>
                          <td className="py-2.5 text-right tabular-nums">{person.replies}</td>
                          <td className="py-2.5 text-right tabular-nums">{person.resolved}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>

              {me.desk !== "employee" && (
                <section className={`${CARD} px-6 py-6 sm:px-7`}>
                  <Eyebrow>Requests per 1,000 transactions</Eyebrow>
                  {report.per_thousand.length === 0 ? (
                    <p className="mt-3 max-w-2xl leading-relaxed text-muted">
                      This shows support volume against how busy your product was. Your application has not said how many transactions it
                      handled in this period. It can send a daily count from its backend; see{" "}
                      <a href="/docs#transaction-counts" className="font-medium text-primary-ink underline underline-offset-2">
                        Transaction counts
                      </a>{" "}
                      in the integration guide.
                    </p>
                  ) : (
                    <table className="mt-3 w-full">
                      <thead>
                        <tr className="text-left text-xs text-muted">
                          <th className="py-2 font-medium">Application</th>
                          <th className="py-2 text-right font-medium">Transactions</th>
                          <th className="py-2 text-right font-medium">Requests</th>
                          <th className="py-2 text-right font-medium">Per 1,000</th>
                        </tr>
                      </thead>
                      <tbody>
                        {report.per_thousand.map((row) => (
                          <tr key={`${row.application}/${row.environment}`} className="border-t border-line">
                            <td className="py-2.5">
                              <span className="font-medium">{row.application}</span>
                              {row.environment !== "production" && <span className="text-muted"> ({row.environment})</span>}
                              <span className="block text-xs text-muted">
                                {row.days_reported} {row.days_reported === 1 ? "day" : "days"} reported
                              </span>
                            </td>
                            <td className="py-2.5 text-right tabular-nums">{row.transactions.toLocaleString()}</td>
                            <td className="py-2.5 text-right tabular-nums">{row.requests}</td>
                            <td className="py-2.5 text-right text-base font-medium tabular-nums">{row.per_thousand}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                  {report.per_thousand.length > 0 && (
                    <p className="mt-3 text-xs text-muted">Only days the application reported are counted, on both sides.</p>
                  )}
                </section>
              )}
            </div>
          )}
        </div>
      </div>

      {opened && <Behind key={opened + days} metric={opened} days={days} onClose={() => setOpened(null)} />}
    </div>
  );
}

/** One headline number. With `onOpen` it is a button that lists the requests behind it. */
function Tile(props: { label: string; value: ReactNode; hint: string; onOpen?: () => void; alert?: boolean }) {
  const body = (
    <>
      <span className="block text-xs font-medium text-muted">{props.label}</span>
      <span className={`mt-2 block text-[1.75rem] font-medium leading-none tracking-tight tabular-nums ${props.alert ? "text-danger" : ""}`}>{props.value}</span>
      <span className="mt-2 block text-xs leading-snug text-muted">{props.hint}</span>
    </>
  );
  const frame = "rounded-2xl border border-line bg-surface p-4 text-left";
  if (!props.onOpen) return <div className={frame}>{body}</div>;
  return (
    <button onClick={props.onOpen} className={`${frame} transition-colors hover:border-line-strong hover:bg-canvas`} title="See the requests behind this number">
      {body}
    </button>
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
    <section className={`${CARD} px-6 py-6 sm:px-7`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Eyebrow>Each day</Eyebrow>
        <div className="flex items-center gap-4 text-xs text-muted">
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm" style={{ background: RECEIVED }} aria-hidden="true" />
            Received
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm" style={{ background: RESOLVED }} aria-hidden="true" />
            Resolved
          </span>
        </div>
      </div>

      <div className="mt-5 flex gap-3">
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

      <details className="mt-4 text-xs">
        <summary className="cursor-pointer font-medium text-muted hover:text-ink">Show as a table</summary>
        <div className="quiet-scroll mt-3 max-h-64 overflow-y-auto">
          <table className="w-full">
            <thead>
              <tr className="text-left text-muted">
                <th className="py-1.5 font-medium">Day</th>
                <th className="py-1.5 text-right font-medium">Received</th>
                <th className="py-1.5 text-right font-medium">Resolved</th>
              </tr>
            </thead>
            <tbody>
              {[...days].reverse().map((day) => (
                <tr key={day.day} className="border-t border-line">
                  <td className="py-1.5">{dayLabel(day.day, true)}</td>
                  <td className="py-1.5 text-right tabular-nums">{day.received}</td>
                  <td className="py-1.5 text-right tabular-nums">{day.resolved}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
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

/** Requests split one way, as a ranked list with a bar for each share. */
function Breakdown(props: { title: string; unnamed: string; slices: ReportSlice[]; total: number; empty?: string }) {
  const most = Math.max(1, ...props.slices.map((slice) => slice.requests));
  return (
    <section className={`${CARD} px-6 py-6 sm:px-7`}>
      <Eyebrow>{props.title}</Eyebrow>
      {props.slices.length === 0 ? (
        <p className="mt-3 text-muted">{props.empty ?? "No requests arrived in this period."}</p>
      ) : (
        <ul className="mt-4 space-y-3">
          {props.slices.map((slice) => (
            <li key={slice.id ?? slice.name ?? "none"}>
              <div className="flex items-baseline justify-between gap-3">
                <span className={`truncate ${slice.name === null ? "text-muted" : "font-medium"}`}>{slice.name === null ? props.unnamed : slice.name.replace(/_/g, " ")}</span>
                <span className="shrink-0 tabular-nums">
                  {slice.requests}
                  <span className="ml-2 inline-block w-9 text-right text-xs text-muted">{props.total > 0 ? `${Math.round((slice.requests / props.total) * 100)}%` : ""}</span>
                </span>
              </div>
              <div className="mt-1.5 h-1.5 rounded-full bg-sunken">
                <div className="h-full rounded-full" style={{ width: `${(slice.requests / most) * 100}%`, background: RECEIVED }} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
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
        {failed && <p className="text-danger">The list could not be loaded.</p>}
        {!result && !failed && <p className="text-muted">Loading…</p>}
        {result && result.requests.length === 0 && <p className="text-muted">None in this period.</p>}
        {result && result.requests.length > 0 && (
          <ul>
            {result.requests.map((request) => (
              <li key={request.event_id} className="border-t border-line first:border-t-0">
                <a href={`/?ticket=${request.id}`} className="flex items-baseline gap-3 rounded-lg px-1 py-2.5 hover:bg-canvas">
                  <span className="shrink-0 font-mono text-xs text-muted">{request.reference}</span>
                  <span className="min-w-0 flex-1 truncate font-medium">{request.subject}</span>
                  <span className="shrink-0 text-xs tabular-nums text-muted">
                    {new Date(request.at).toLocaleString(undefined, { timeZone: result.range.timezone, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="mt-6 flex justify-end">
        {result?.next_cursor && <button disabled={loadingMore} onClick={loadMore} className={pillButton}>{loadingMore ? "Loading…" : "Load older events"}</button>}
        <button onClick={onClose} className={pillButton}>
          Close
        </button>
      </div>
    </Dialog>
  );
}
