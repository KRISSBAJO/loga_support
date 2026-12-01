import { ArrowLeft, CalendarDays, CalendarRange as CalendarRangeIcon, Check, ChevronLeft, ChevronRight, ListOrdered, PanelRightOpen, RefreshCw, Rss, Sun, UserRound } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import { MonthGrid, Agenda } from "../components/calendar/MonthAgenda.tsx";
import { CoverDialog, DetailSheet, MyDay, PeopleStrip, SubscribeDialog, type SheetTarget } from "../components/calendar/Sheets.tsx";
import { TimeGrid } from "../components/calendar/TimeGrid.tsx";
import { isPoint, isRequest, KINDS, KindDot, placeOf, titleOf, type DragPayload, type RequestItem, type ShowKey } from "../components/calendar/kinds.tsx";
import { addDays, addMonths, atMinute, browserZone, dayOf, dayStart, daysBetween, firstOfMonth, mondayOf, sayDay, sayMoment, sayRange } from "../components/calendar/zone.tsx";
import { DeskHeader, FilterChips } from "../components/DeskKit.tsx";
import { Loading } from "../components/Loading.tsx";
import { NavHeading, NavItem, PANEL, RAIL, RailBrand } from "../components/Rail.tsx";
import { EmptyState, Segmented, StatusPill } from "../components/SettingsKit.tsx";
import { api, ApiError, can, type CalendarHistoryDay, type CalendarItem, type CalendarOnCall, type CalendarRange, type Me } from "../lib/api.ts";
import { useLive } from "../lib/live.ts";
import { toast } from "../lib/toast.tsx";
import { IconButton, pillButton, QueueDot } from "../lib/ui.tsx";
import { PhoneBar, usePhoneNav } from "../components/PhoneNav.tsx";

// Calendar: the desk's own time. Replies and resolutions coming due,
// reminders, who is on call and who is away, closed days, planned work,
// incidents and alerts, on the workspace's clock. Things can be acted on from
// here too: a request handed to someone, a reminder moved, cover added for a
// day, by dragging or from the sheet each thing opens.

type View = "day" | "week" | "month" | "agenda";
const VIEWS: { id: View; label: string; icon: typeof Sun }[] = [
  { id: "day", label: "Day", icon: Sun },
  { id: "week", label: "Week", icon: CalendarRangeIcon },
  { id: "month", label: "Month", icon: CalendarDays },
  { id: "agenda", label: "Agenda", icon: ListOrdered },
];

const HIDDEN_KEY = "calendar-hidden-kinds";
function readHidden(): Set<ShowKey> {
  try {
    const saved = JSON.parse(window.localStorage.getItem(HIDDEN_KEY) ?? "[]") as unknown;
    return new Set(Array.isArray(saved) ? (saved.filter((key) => KINDS.some((kind) => kind.key === key)) as ShowKey[]) : []);
  } catch {
    return new Set();
  }
}

/** The time, again every minute, so the red line and "late" keep up. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const list = window.matchMedia(query);
    const change = () => setMatches(list.matches);
    list.addEventListener("change", change);
    return () => list.removeEventListener("change", change);
  }, [query]);
  return matches;
}

/** A switch in the rail: a dot for what it is, the name, and a tick when it is on. */
function RailToggle(props: { on: boolean; label: string; lead: ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={props.on}
      onClick={props.onClick}
      className={`flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-sm font-medium transition-colors hover:bg-ink/[0.05] ${props.on ? "text-ink" : "text-muted"}`}
    >
      <span className={`grid w-4 shrink-0 place-items-center transition-opacity ${props.on ? "" : "opacity-35"}`}>{props.lead}</span>
      <span className="truncate">{props.label}</span>
      <span className={`ml-auto grid size-4 shrink-0 place-items-center rounded-[5px] transition-colors ${props.on ? "bg-ink text-white" : "ring-1 ring-inset ring-line-strong"}`} aria-hidden="true">
        {props.on && <Check size={11} strokeWidth={3} />}
      </span>
    </button>
  );
}

interface Props {
  me: Me;
  onBack: () => void;
  onOpenTicket: (ticketId: string, desk: string, messageId?: string | null) => void;
  onOpenThread: (channelId: string, threadId: string | null) => void;
  onOpenAlert: (alertId: string) => void;
  onOpenIncident: (incidentId: string) => void;
  onSessionExpired: () => void;
}

export function Calendar({ me, onBack, onOpenTicket, onOpenThread, onOpenAlert, onOpenIncident, onSessionExpired }: Props) {
  const [zone, setZone] = useState(browserZone);
  // Whose clock the calendar is shown on: the person's own (when they have one) or the desk's.
  const [clock, setClock] = useState<"mine" | "desk">(() => (window.localStorage.getItem(CLOCK_KEY) === "desk" ? "desk" : "mine"));
  const [clocks, setClocks] = useState<{ desk: string; mine: string | null } | null>(null);
  const [savingZone, setSavingZone] = useState(false);
  const now = useNow();
  const today = dayOf(now, zone);
  const [anchor, setAnchor] = useState(() => dayOf(Date.now(), browserZone()));
  const [view, setView] = useState<View>(() => (window.matchMedia("(max-width: 767px)").matches ? "agenda" : "week"));
  const [hidden, setHidden] = useState<Set<ShowKey>>(readHidden);
  const [hiddenQueues, setHiddenQueues] = useState<Set<string>>(() => new Set());
  const [onlyMine, setOnlyMine] = useState(false);

  const [data, setData] = useState<CalendarRange | null>(null);
  const [todayData, setTodayData] = useState<CalendarRange | null>(null);
  const [history, setHistory] = useState<Map<string, CalendarHistoryDay>>(() => new Map());
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  const [sheet, setSheet] = useState<SheetTarget | null>(null);
  const [dragging, setDragging] = useState<DragPayload | null>(null);
  const [stripOpen, setStripOpen] = useState(false);
  const [cover, setCover] = useState<{ day: string; person: { id: string; name: string } | null } | null>(null);
  const [subscribing, setSubscribing] = useState(false);
  const wide = useMedia("(min-width: 1024px)");
  const [myDayOpen, setMyDayOpen] = useState(() => window.matchMedia("(min-width: 1024px)").matches);
  const [schedules, setSchedules] = useState<{ id: string; name: string }[]>([]);
  const canCover = can(me, "developer.manage");

  useEffect(() => {
    try {
      window.localStorage.setItem(HIDDEN_KEY, JSON.stringify([...hidden]));
    } catch {
      // Remembering the choice is a convenience; the page works without it.
    }
  }, [hidden]);

  const days = useMemo(() => {
    if (view === "day") return [anchor];
    if (view === "week") return daysBetween(mondayOf(anchor), 7);
    if (view === "month") return daysBetween(mondayOf(firstOfMonth(anchor)), 42);
    return daysBetween(anchor, 14);
  }, [view, anchor]);
  const first = days[0]!;
  const last = days[days.length - 1]!;

  const fail = useCallback(
    (error: unknown) => {
      if (error instanceof ApiError && error.status === 401) onSessionExpired();
      else toast.error(error instanceof Error && error.message ? error.message : "Something went wrong.");
    },
    [onSessionExpired],
  );

  // Each load is numbered, so an answer that arrives after a newer question is ignored.
  const sequence = useRef(0);
  const shownOnce = useRef(false);
  const load = useCallback(() => {
    const id = ++sequence.current;
    setLoading(true);
    const iso = (ms: number) => new Date(ms).toISOString();
    // The visible days and a day either side, so nothing at an edge is missed.
    const from = dayStart(addDays(first, -1), zone);
    const to = dayStart(addDays(last, 2), zone);
    const todayFrom = dayStart(today, zone);
    const historyTo = Math.min(dayStart(addDays(last, 1), zone), todayFrom);
    const historyFrom = dayStart(first, zone);
    const wantHistory = view === "month" && historyFrom < historyTo;
    Promise.all([
      api.calendar(iso(from), iso(to)),
      api.calendar(iso(todayFrom), iso(dayStart(addDays(today, 8), zone))),
      wantHistory ? api.calendarHistory(iso(historyFrom), iso(historyTo)) : Promise.resolve(null),
    ])
      .then(([range, mine, past]) => {
        if (id !== sequence.current) return;
        setData(range);
        setTodayData(mine);
        if (past) setHistory(new Map(past.days.map((day) => [day.day, day])));
        setFailed(null);
        shownOnce.current = true;
        // The answer says which clock the desk keeps and which the person keeps; everything is shown on the one chosen.
        const own = range.me.timezone ?? null;
        setClocks((current) => (current && current.desk === range.timezone && current.mine === own ? current : { desk: range.timezone, mine: own }));
        const wanted = clock === "mine" && own ? own : range.timezone;
        if (wanted && wanted !== zone) {
          const before = dayOf(Date.now(), zone);
          setAnchor((current) => (current === before ? dayOf(Date.now(), wanted) : current));
          setZone(wanted);
        }
      })
      .catch((error: unknown) => {
        if (id !== sequence.current) return;
        if (error instanceof ApiError && error.status === 401) return onSessionExpired();
        const message = error instanceof Error && error.message ? error.message : "The calendar could not be loaded.";
        setFailed(message);
        // A background refresh that fails keeps what is on screen and says nothing; the first one says why.
        if (!shownOnce.current) toast.error(message);
      })
      .finally(() => {
        if (id === sequence.current) setLoading(false);
      });
  }, [first, last, zone, today, view, clock, onSessionExpired]);

  useEffect(() => {
    load();
    const timer = window.setInterval(() => !document.hidden && load(), 60_000);
    return () => window.clearInterval(timer);
  }, [load]);
  useLive(["changed", "activity", "alerts"], () => !document.hidden && load());

  useEffect(() => {
    if (!canCover) return;
    void api.oncall().then((result) => setSchedules(result.schedules.map((schedule) => ({ id: schedule.id, name: schedule.name }))), () => undefined);
  }, [canCover]);

  // ---- What is shown ----
  const meId = data?.me.id ?? todayData?.me.id ?? me.membership_id;
  const passes = useCallback(
    (item: CalendarItem) => {
      if (hidden.has(item.kind)) return false;
      if (isRequest(item)) {
        if (onlyMine && !item.ticket.mine) return false;
        if (hiddenQueues.has(item.ticket.queue?.id ?? "none")) return false;
      }
      return true;
    },
    [hidden, onlyMine, hiddenQueues],
  );
  const items = useMemo(() => (data?.items ?? []).filter(passes), [data, passes]);
  const turns: CalendarOnCall[] | null = useMemo(() => (hidden.has("on_call") ? null : (data?.on_call ?? []).filter((turn) => !onlyMine || turn.membership_id === meId)), [data, hidden, onlyMine, meId]);
  const people = data?.people ?? todayData?.people ?? [];
  const away = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of [...(todayData?.items ?? []), ...(data?.items ?? [])]) if (item.kind === "away") map.set(item.person.id, item.until);
    return map;
  }, [data, todayData]);
  const queues = data?.queues ?? todayData?.queues ?? [];
  const hasUnqueued = (data?.items ?? []).some((item) => isRequest(item) && !item.ticket.queue);

  const toggle = <T,>(set: Set<T>, key: T) => {
    const next = new Set(set);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  };

  // ---- Acting ----
  const openItem = (item: CalendarItem) => {
    if (isRequest(item)) return onOpenTicket(item.ticket.id, item.ticket.desk);
    if (item.kind === "alert") return onOpenAlert(item.alert_id);
    if (item.kind === "incident") return onOpenIncident(item.incident_id);
    if (item.kind === "reminder" && item.accessible) {
      const target = item.target;
      if (target.type === "ticket") return onOpenTicket(target.id, target.desk);
      if (target.type === "alert") return onOpenAlert(target.id);
      if (target.type === "incident") return onOpenIncident(target.id);
      return onOpenThread(target.channel_id, target.thread_id);
    }
  };

  const assign = async (item: RequestItem, person: { id: string; name: string }): Promise<boolean> => {
    if (item.ticket.assignee?.id === person.id) {
      toast.info(`${item.ticket.reference} is already with ${person.id === meId ? "you" : person.name}`);
      return true;
    }
    try {
      await api.assign(item.ticket.id, { assignee_id: person.id });
      toast.success(`${item.ticket.reference} handed to ${person.id === meId ? "you" : person.name}`, away.has(person.id) ? { detail: `${person.name} is away until ${away.get(person.id)}.` } : undefined);
      load();
      return true;
    } catch (error) {
      fail(error);
      return false;
    }
  };

  const move = async (item: CalendarItem, at: number): Promise<boolean> => {
    if (item.kind !== "reminder") return false;
    try {
      await api.moveReminder(String(item.reminder_id), new Date(at).toISOString());
      toast.success(`Reminder moved to ${sayMoment(at, zone)}`, { detail: titleOf(item) });
      load();
      return true;
    } catch (error) {
      fail(error);
      return false;
    }
  };

  const dropReminder = (item: CalendarItem, day: string, minute: number) => {
    if (item.kind !== "reminder" || !isPoint(item)) return;
    const at = atMinute(day, minute, zone);
    if (Math.abs(at - Date.parse(item.at)) < 60_000) return;
    void move(item, at);
  };

  const dropPerson = (person: { id: string; name: string }, day: string) => {
    if (day < today) return toast.error("Cover can only be added from today on");
    setCover({ day, person });
  };

  const startDrag = (payload: DragPayload, event: DragEvent) => {
    event.dataTransfer.effectAllowed = payload.type === "person" ? "copy" : "move";
    event.dataTransfer.setData("text/plain", payload.person ? payload.person.name : payload.item ? titleOf(payload.item) : "");
    // Changing the page in the same moment the drag starts can cancel it in some browsers.
    window.setTimeout(() => setDragging(payload), 0);
  };
  const endDrag = () => setDragging(null);

  // ---- Moving through time ----
  const step = (direction: 1 | -1) =>
    setAnchor((current) => (view === "day" ? addDays(current, direction) : view === "week" ? addDays(current, 7 * direction) : view === "month" ? addMonths(current, direction) : addDays(current, 14 * direction)));
  const openDay = (day: string) => {
    setAnchor(day);
    setView("day");
  };
  const title = view === "month" ? sayDay(firstOfMonth(anchor), { month: "long", year: "numeric" }) : view === "day" ? sayDay(anchor, { weekday: "long", day: "numeric", month: "long" }) : sayRange(first, last);
  const showsToday = view === "month" ? anchor.slice(0, 7) === today.slice(0, 7) : days.includes(today);
  const unit = view === "day" ? "day" : view === "week" ? "week" : view === "month" ? "month" : "two weeks";

  // A summary of what is shown, for the line above the calendar.
  const summary = useMemo(() => {
    const inView = (item: CalendarItem) => isPoint(item) && days.includes(placeOf(item, zone).day);
    const replies = items.filter((item) => item.kind === "reply_due" && inView(item));
    return {
      replies: replies.length,
      late: items.filter((item) => isRequest(item) && item.late && inView(item)).length,
      resolutions: items.filter((item) => item.kind === "resolution_due" && inView(item)).length,
      reminders: items.filter((item) => item.kind === "reminder" && inView(item)).length,
    };
  }, [items, days, zone]);

  const timed = view === "day" || view === "week";
  const handing = dragging?.type === "request";
  const myDay = timed && myDayOpen && <MyDay data={todayData} timeZone={zone} today={today} now={now} onOpen={(item) => setSheet({ type: "item", item })} onClose={() => setMyDayOpen(false)} overlay={!wide} />;

  const phone = usePhoneNav();
  return (
    <div className={`flex h-full gap-3 overflow-hidden bg-surface p-3 text-sm ${phone.page}`}>
      <PhoneBar nav={phone} title="Calendar" subtitle={me.workspace.name} />
      <nav onClick={phone.onRailClick} aria-label="Calendar" className={`${RAIL} ${phone.rail} quiet-scroll w-60 overflow-y-auto p-4`}>
        <RailBrand title={me.workspace.name} subtitle="Calendar" />
        <NavHeading>View</NavHeading>
        <div className="space-y-0.5">
          {VIEWS.map((entry) => (
            <NavItem key={entry.id} icon={entry.icon} label={entry.label} count={null} active={view === entry.id} onClick={() => setView(entry.id)} />
          ))}
        </div>
        <NavHeading action={hidden.size > 0 ? { label: "All", onClick: () => setHidden(new Set()) } : undefined}>Show</NavHeading>
        <div className="space-y-0.5">
          {KINDS.map((kind) => (
            <RailToggle key={kind.key} on={!hidden.has(kind.key)} label={kind.label} lead={<KindDot kind={kind.key} />} onClick={() => setHidden((current) => toggle(current, kind.key))} />
          ))}
        </div>
        {(queues.length > 0 || hasUnqueued) && (
          <>
            <NavHeading action={hiddenQueues.size > 0 ? { label: "All", onClick: () => setHiddenQueues(new Set()) } : undefined}>Queues</NavHeading>
            <div className="space-y-0.5">
              {queues.map((queue) => (
                <RailToggle key={queue.id} on={!hiddenQueues.has(queue.id)} label={queue.name} lead={<QueueDot color={queue.color} />} onClick={() => setHiddenQueues((current) => toggle(current, queue.id))} />
              ))}
              {hasUnqueued && <RailToggle on={!hiddenQueues.has("none")} label="No queue" lead={<QueueDot color="slate" className="opacity-50" />} onClick={() => setHiddenQueues((current) => toggle(current, "none"))} />}
            </div>
          </>
        )}
        <NavHeading>Whose</NavHeading>
        <RailToggle on={onlyMine} label="Only mine" lead={<UserRound size={14} aria-hidden="true" />} onClick={() => setOnlyMine((current) => !current)} />
        <p className="px-2.5 pt-1 text-[11px] leading-relaxed text-muted">Requests assigned to you and your own on-call turns.</p>
        <div className="mt-auto border-t border-line-strong/60 pt-3">
          <NavItem icon={ArrowLeft} label="Back to inbox" count={null} active={false} onClick={onBack} />
        </div>
      </nav>

      <div className={`${PANEL} quiet-scroll relative min-w-0 flex-1 overflow-y-auto`}>
        {loading && data && (
          <div className="sticky top-0 z-30 h-0.5 w-full overflow-hidden" role="status" aria-label="Refreshing">
            <div className="h-full w-full animate-pulse bg-primary-ink/60" />
          </div>
        )}
        <div className="mx-auto max-w-[100rem] px-5 py-8 sm:px-8 sm:py-9">
          <button onClick={onBack} className={`${pillButton} mb-6 md:hidden`}>
            <ArrowLeft size={15} aria-hidden="true" />
            Inbox
          </button>
          <DeskHeader
            icon={CalendarDays}
            eyebrow={
              <>
                Calendar
                {showsToday ? "" : " · "}
                {!showsToday && <span className="normal-case tracking-normal">Today is {sayDay(today, { weekday: "long", day: "numeric", month: "long" })}</span>}
              </>
            }
            title={<span aria-live="polite">{title}</span>}
            description={
              <ClockLine
                zone={zone}
                clocks={clocks}
                clock={clock}
                saving={savingZone}
                onChoose={(next) => {
                  setClock(next);
                  try {
                    window.localStorage.setItem(CLOCK_KEY, next);
                  } catch {
                    // Remembering is a convenience.
                  }
                }}
                onUseDevice={() => {
                  setSavingZone(true);
                  void api.saveNotificationSettings({ my_timezone: browserZone() }).then(
                    () => {
                      toast.success(`Your clock is now ${browserZone().replace(/_/g, " ")}`, { detail: "Your quiet hours and morning summary follow it too." });
                      setClock("mine");
                      setSavingZone(false);
                      load();
                    },
                    (error: unknown) => {
                      setSavingZone(false);
                      fail(error);
                    },
                  );
                }}
              />
            }
            actions={
              <>
                <div className="flex items-center gap-1">
                  <button type="button" className={pillButton} onClick={() => setAnchor(today)} disabled={view === "day" || view === "agenda" ? anchor === today : showsToday}>
                    Today
                  </button>
                  <IconButton label={`Previous ${unit}`} onClick={() => step(-1)}>
                    <ChevronLeft size={18} aria-hidden="true" />
                  </IconButton>
                  <IconButton label={`Next ${unit}`} onClick={() => step(1)}>
                    <ChevronRight size={18} aria-hidden="true" />
                  </IconButton>
                </div>
                <Segmented label="View" options={VIEWS.map((entry) => [entry.id, entry.label] as const)} value={view} onChange={setView} />
                <button type="button" className={pillButton} onClick={() => setSubscribing(true)}>
                  <Rss size={14} aria-hidden="true" />
                  Subscribe
                </button>
                {timed && !myDayOpen && (
                  <button type="button" className={pillButton} onClick={() => setMyDayOpen(true)}>
                    <PanelRightOpen size={14} aria-hidden="true" />
                    My day
                  </button>
                )}
              </>
            }
          />

          {/* On a small screen the rail is not there: the one filter that matters most is here. */}
          <FilterChips
            label="Whose"
            className="mb-5 md:hidden"
            items={[
              { id: "all", label: "Everyone's" },
              { id: "mine", label: "Only mine" },
            ]}
            value={onlyMine ? "mine" : "all"}
            onChange={(next) => setOnlyMine(next === "mine")}
          />

          {data && view !== "agenda" && (
            <div className="mb-4 flex min-h-9 flex-wrap items-center gap-2 text-[13px] text-muted">
              <span className="font-semibold text-ink">
                {summary.replies} {summary.replies === 1 ? "reply" : "replies"} due
              </span>
              {summary.late > 0 && <StatusPill tone="danger">{summary.late} late</StatusPill>}
              {summary.resolutions > 0 && <span>· {summary.resolutions} to resolve</span>}
              {summary.reminders > 0 && <span>· {summary.reminders} {summary.reminders === 1 ? "reminder" : "reminders"}</span>}
              {failed && (
                <button type="button" onClick={load} className="ml-auto inline-flex items-center gap-1.5 text-xs font-medium text-danger hover:underline">
                  <RefreshCw size={12} aria-hidden="true" />
                  Could not refresh. Try again
                </button>
              )}
            </div>
          )}

          <div className="flex items-start gap-6">
            <div className="min-w-0 flex-1">
              {!data ? (
                failed ? (
                  <EmptyState
                    icon={CalendarDays}
                    tone="danger"
                    title="The calendar could not be loaded"
                    action={
                      <button type="button" className={pillButton} onClick={load}>
                        <RefreshCw size={14} aria-hidden="true" />
                        Try again
                      </button>
                    }
                  >
                    {failed}
                  </EmptyState>
                ) : (
                  <Loading label="Loading the calendar" />
                )
              ) : timed ? (
                <>
                  {items.length === 0 && (turns?.length ?? 0) === 0 && (
                    <div className="mb-4">
                      <EmptyState icon={CalendarDays} tone="good" title={view === "day" ? "A clear day" : "A clear week"}>
                        Nothing comes due here for what is shown, and nobody is on call. Turn more kinds on in Show, or look further ahead.
                      </EmptyState>
                    </div>
                  )}
                  <TimeGrid
                    key={view}
                    days={days}
                    timeZone={zone}
                    range={data}
                    items={items}
                    turns={turns}
                    now={now}
                    today={today}
                    meId={meId}
                    detail={view === "day"}
                    canCover={canCover}
                    dragging={dragging}
                    stripOpen={stripOpen}
                    onToggleStrip={() => setStripOpen((current) => !current)}
                    onOpen={(item) => setSheet({ type: "item", item })}
                    onOpenTurn={(turn, day) => setSheet({ type: "turn", turn, day })}
                    onOpenList={(listTitle, list) => setSheet({ type: "list", title: listTitle, items: list })}
                    onOpenDay={openDay}
                    onDragStart={startDrag}
                    onDragEnd={endDrag}
                    onDropReminder={dropReminder}
                    onDropPerson={dropPerson}
                    onAddCover={(day) => setCover({ day, person: null })}
                  />
                  <p className="mt-3 px-1 text-xs leading-relaxed text-muted">
                    Drag a reminder to another time to move it. Drag a request onto someone in the strip that appears to hand it over.
                    {canCover && " To add cover, open the people with the button beside On call and drag someone onto a day."} Or open anything to do the same from its sheet.
                  </p>
                </>
              ) : view === "month" ? (
                <MonthGrid
                  month={firstOfMonth(anchor)}
                  days={days}
                  timeZone={zone}
                  range={data}
                  items={items}
                  turns={turns}
                  history={history}
                  today={today}
                  now={now}
                  dragging={dragging}
                  onOpen={(item) => setSheet({ type: "item", item })}
                  onOpenDay={openDay}
                  onDropReminder={dropReminder}
                  onDropPerson={dropPerson}
                />
              ) : (
                <Agenda days={days} timeZone={zone} items={items} turns={turns} today={today} now={now} meId={meId} onOpen={(item) => setSheet({ type: "item", item })} onOpenTurn={(turn, day) => setSheet({ type: "turn", turn, day })} />
              )}
            </div>
            {wide && myDay}
          </div>
        </div>
      </div>

      {!wide && myDay && (
        <>
          <div className="fixed inset-0 z-30 bg-ink/20" aria-hidden="true" onClick={() => setMyDayOpen(false)} />
          {myDay}
        </>
      )}

      {(handing || (stripOpen && canCover && timed) || (stripOpen && canCover && view === "month")) && (
        <PeopleStrip
          mode={handing ? "handover" : "cover"}
          people={people}
          meId={meId}
          away={away}
          dragging={dragging}
          onHand={(person) => {
            if (dragging?.item && isRequest(dragging.item)) void assign(dragging.item, person);
            setDragging(null);
          }}
          onDragStart={startDrag}
          onDragEnd={endDrag}
          onClose={() => setStripOpen(false)}
        />
      )}

      {sheet && (
        <DetailSheet
          key={sheet.type === "item" ? sheet.item.id : sheet.type === "turn" ? `${sheet.turn.schedule_id}-${sheet.turn.from}-${sheet.turn.membership_id}` : sheet.title}
          target={sheet}
          timeZone={zone}
          now={now}
          today={today}
          people={people}
          away={away}
          meId={meId}
          canCover={canCover}
          onClose={() => setSheet(null)}
          onSelect={(item) => setSheet({ type: "item", item })}
          onOpenItem={openItem}
          onAssign={assign}
          onMove={move}
          onAddCover={(day, person) => {
            setSheet(null);
            setCover({ day, person: person ?? null });
          }}
          onChanged={() => void load()}
          deskZone={clocks?.desk}
        />
      )}

      {cover && (
        <CoverDialog
          key={`${cover.day}-${cover.person?.id ?? ""}`}
          day={cover.day}
          person={cover.person}
          people={people}
          schedules={schedules.length > 0 ? schedules : [...new Map((data?.on_call ?? []).map((turn) => [turn.schedule_id, { id: turn.schedule_id, name: turn.schedule_name }])).values()]}
          timeZone={zone}
          onClose={() => setCover(null)}
          onDone={load}
          onError={fail}
        />
      )}

      {subscribing && <SubscribeDialog onClose={() => setSubscribing(false)} onError={fail} />}
    </div>
  );
}

const CLOCK_KEY = "relay.calendar.clock";
const place = (zone: string) => zone.replace(/_/g, " ");

/**
 * Which clock the times are on, and a way to change it. The desk keeps its working hours on its own
 * clock; each person may keep their own. When the two differ, both are named and either can be chosen.
 */
function ClockLine(props: {
  zone: string;
  clocks: { desk: string; mine: string | null } | null;
  clock: "mine" | "desk";
  saving: boolean;
  onChoose: (next: "mine" | "desk") => void;
  onUseDevice: () => void;
}) {
  const { clocks } = props;
  const device = browserZone();
  if (!clocks) return <>On {place(props.zone)} time.</>;
  if (clocks.mine && clocks.mine !== clocks.desk) {
    return (
      <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <span>
          {props.zone === clocks.mine ? <>On your clock, {place(clocks.mine)}. The desk keeps {place(clocks.desk)}.</> : <>On the desk's clock, {place(clocks.desk)}. Yours is {place(clocks.mine)}.</>}
        </span>
        <span role="radiogroup" aria-label="Show times on" className="inline-flex rounded-full bg-stage p-0.5">
          {(["mine", "desk"] as const).map((choice) => (
            <button
              key={choice}
              type="button"
              role="radio"
              aria-checked={props.clock === choice}
              onClick={() => props.onChoose(choice)}
              className={`h-6 rounded-full px-2.5 text-[11px] font-semibold transition-colors ${props.clock === choice ? "bg-ink text-white" : "text-muted hover:text-ink"}`}
            >
              {choice === "mine" ? "Your time" : "Desk time"}
            </button>
          ))}
        </span>
      </span>
    );
  }
  if (!clocks.mine && device !== clocks.desk) {
    // Someone working from another zone than the desk's, who has not said so yet.
    return (
      <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
        <span>On the desk's clock, {place(clocks.desk)}. This device is on {place(device)}.</span>
        <button type="button" disabled={props.saving} onClick={props.onUseDevice} className="font-semibold text-ink underline underline-offset-2 disabled:opacity-60">
          Show my time instead
        </button>
      </span>
    );
  }
  return <>On the desk's clock, {place(clocks.desk)}.</>;
}

