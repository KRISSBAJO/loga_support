import { AlarmClock, ArrowRightLeft, CalendarClock, Check, Copy, ExternalLink, Lock, PhoneCall, Power, RefreshCw, Rss, Search, TriangleAlert, UserRoundPlus, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent, type ReactNode } from "react";
import { Dialog } from "../Dialog.tsx";
import { EmptyState, Field, FIELD_LABEL, SectionHeading, StatusPill } from "../SettingsKit.tsx";
import { api, type CalendarItem, type CalendarOnCall, type CalendarRange } from "../../lib/api.ts";
import { toast } from "../../lib/toast.tsx";
import { Avatar, darkPill, fieldClass, pillButton, primaryPill, QueueTag, quietButton } from "../../lib/ui.tsx";
import { isPoint, isRequest, KIND, KindDot, placeOf, SEVERITY, spokenLabel, titleOf, type DragPayload, type RequestItem } from "./kinds.tsx";
import { addDays, atMinute, dayOf, mondayOf, parseClock, sayDay, sayMoment, sayTime } from "./zone.tsx";

// What opens from the calendar: the sheet with one thing's facts and what can
// be done to it, the list behind a "+3", My day, the feed address, cover for
// a day, and the strip of people to drop a request on.

export type SheetTarget =
  | { type: "item"; item: CalendarItem }
  | { type: "turn"; turn: CalendarOnCall; day: string }
  | { type: "list"; title: string; items: CalendarItem[] };

type Person = { id: string; name: string };

/** A panel from the right over the page. Escape or a click outside closes it; focus goes in, and back where it was after. */
function SideSheet(props: { title: ReactNode; eyebrow?: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  const close = useRef<HTMLButtonElement>(null);
  // Held in a ref so a parent that re-renders does not move focus back to the top of the sheet.
  const onCloseRef = useRef(props.onClose);
  onCloseRef.current = props.onClose;
  const onClose = () => onCloseRef.current();
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    close.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCloseRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (before && document.contains(before)) before.focus();
    };
  }, []);
  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-ink/20 backdrop-blur-[1px]" onClick={onClose}>
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="sheet-title"
        onClick={(event) => event.stopPropagation()}
        className="flex h-full w-full max-w-[26rem] flex-col border-l border-line bg-surface text-sm shadow-lift sm:m-3 sm:h-[calc(100%-1.5rem)] sm:rounded-[1.75rem] sm:border"
      >
        <header className="flex items-start justify-between gap-3 border-b border-line px-6 py-5">
          <div className="min-w-0">
            {props.eyebrow && <p className={FIELD_LABEL}>{props.eyebrow}</p>}
            <h2 id="sheet-title" className="mt-1 text-lg font-semibold leading-snug tracking-tight">
              {props.title}
            </h2>
          </div>
          <button ref={close} type="button" onClick={onClose} aria-label="Close" className="grid size-9 shrink-0 place-items-center rounded-full text-muted transition-colors hover:bg-ink/5 hover:text-ink">
            <X size={17} aria-hidden="true" />
          </button>
        </header>
        <div className="quiet-scroll min-h-0 flex-1 overflow-y-auto px-6 py-5">{props.children}</div>
        {props.footer && <footer className="flex flex-wrap gap-2 border-t border-line px-6 py-4">{props.footer}</footer>}
      </section>
    </div>
  );
}

/** Label and value, in a quiet two-column list. */
function Facts({ rows }: { rows: [string, ReactNode][] }) {
  const shown = rows.filter(([, value]) => value !== null && value !== undefined && value !== false && value !== "");
  return (
    <dl className="grid grid-cols-[7.5rem_1fr] gap-x-4 gap-y-3 text-[13px]">
      {shown.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted">{label}</dt>
          <dd className="min-w-0 font-medium">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A choice of a person, with a search. Used to hand a request over and to choose who covers. */
function PersonPicker(props: { people: Person[]; meId: string; current?: string | null; away: Map<string, string>; busy: boolean; onPick: (person: Person) => void; onCancel: () => void }) {
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const list = props.people
    .filter((person) => person.name.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => Number(b.id === props.meId) - Number(a.id === props.meId));
  return (
    <div className="mt-4 rounded-2xl border border-line bg-canvas p-3">
      <label className="relative block">
        <span className="sr-only">Find a person</span>
        <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" aria-hidden="true" />
        <input ref={input} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find a person" className={`${fieldClass} pl-9`} onKeyDown={(event) => event.key === "Escape" && (event.stopPropagation(), props.onCancel())} />
      </label>
      <ul className="quiet-scroll mt-2 max-h-64 space-y-0.5 overflow-y-auto">
        {list.map((person) => (
          <li key={person.id}>
            <button
              type="button"
              disabled={props.busy || person.id === props.current}
              onClick={() => props.onPick(person)}
              className="flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left transition-colors hover:bg-surface disabled:opacity-50"
            >
              <Avatar name={person.name} size="sm" tone={person.id === props.meId ? "ink" : "plain"} />
              <span className="min-w-0 flex-1 truncate font-medium">{person.id === props.meId ? `${person.name} (you)` : person.name}</span>
              {person.id === props.current && <span className="text-[11px] text-muted">Has it</span>}
              {props.away.has(person.id) && <StatusPill tone="warn">Away until {sayDay(props.away.get(person.id)!, { day: "numeric", month: "short" })}</StatusPill>}
            </button>
          </li>
        ))}
        {list.length === 0 && <li className="px-2 py-2 text-[13px] text-muted">Nobody by that name.</li>}
      </ul>
      <button type="button" className={`${quietButton} mt-1`} onClick={props.onCancel}>
        Cancel
      </button>
    </div>
  );
}

export function DetailSheet(props: {
  target: SheetTarget;
  timeZone: string;
  now: number;
  today: string;
  people: Person[];
  away: Map<string, string>;
  meId: string;
  canCover: boolean;
  onClose: () => void;
  onSelect: (item: CalendarItem) => void;
  onOpenItem: (item: CalendarItem) => void;
  onAssign: (item: RequestItem, person: Person) => Promise<boolean>;
  onMove: (item: CalendarItem, at: number) => Promise<boolean>;
  onAddCover: (day: string, person?: Person) => void;
  /** After something changed here that the calendar should show. */
  onChanged?: () => void;
  /** The desk's clock, when the times are shown on someone else's: each time then says the desk's too. */
  deskZone?: string;
}) {
  const { target, timeZone } = props;
  const bothClocks = (at: string) =>
    props.deskZone && props.deskZone !== timeZone ? (
      <span className="flex flex-col">
        <span>{sayMoment(at, timeZone)}</span>
        <span className="text-xs font-medium text-muted">{sayMoment(at, props.deskZone)} for the desk</span>
      </span>
    ) : (
      sayMoment(at, timeZone)
    );
  const [mode, setMode] = useState<"idle" | "hand" | "move">("idle");
  const [busy, setBusy] = useState(false);
  const item = target.type === "item" ? target.item : null;
  const [when, setWhen] = useState(() => (item && isPoint(item) ? `${dayOf(Date.parse(item.at), timeZone)}T${sayTime(item.at, timeZone)}` : ""));

  if (target.type === "list") {
    return (
      <SideSheet eyebrow={`${target.items.length} things`} title={target.title} onClose={props.onClose}>
        <ul className="space-y-1">
          {target.items.map((entry) => (
            <li key={entry.id}>
              <button type="button" onClick={() => props.onSelect(entry)} aria-label={spokenLabel(entry, timeZone)} className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-canvas">
                <KindDot kind={entry.kind} />
                {isPoint(entry) && <span className="shrink-0 text-xs tabular-nums text-muted">{sayTime(entry.at, timeZone)}</span>}
                <span className="min-w-0 flex-1 truncate font-medium">{titleOf(entry)}</span>
                {isRequest(entry) && entry.late && <StatusPill tone="danger">Late</StatusPill>}
              </button>
            </li>
          ))}
        </ul>
      </SideSheet>
    );
  }

  if (target.type === "turn") {
    const turn = target.turn;
    return (
      <SideSheet
        eyebrow={turn.cover ? "Cover" : "On call"}
        title={`${turn.membership_id === props.meId ? "You are" : `${turn.name} is`} on call for ${turn.schedule_name}`}
        onClose={props.onClose}
        footer={
          props.canCover && turn.cover && turn.cover_id && Date.parse(turn.to) > props.now ? (
            <button
              type="button"
              className={pillButton}
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void api.removeOncallCover(turn.schedule_id, turn.cover_id!).then(
                  () => {
                    toast.success(`${turn.name} no longer covers ${turn.schedule_name}`, { detail: "The rota carries on as it was." });
                    props.onChanged?.();
                    props.onClose();
                  },
                  (error: unknown) => {
                    setBusy(false);
                    toast.error(error instanceof Error && error.message ? error.message : "That cover could not be removed.");
                  },
                );
              }}
            >
              <X size={14} aria-hidden="true" />
              Remove cover
            </button>
          ) : props.canCover && target.day >= props.today ? (
            <button type="button" className={darkPill} onClick={() => props.onAddCover(target.day)}>
              <UserRoundPlus size={14} aria-hidden="true" />
              Add cover on {sayDay(target.day, { weekday: "short", day: "numeric", month: "short" })}
            </button>
          ) : null
        }
      >
        <div className="mb-5 flex items-center gap-3">
          <Avatar name={turn.name} size="lg" tone={turn.membership_id === props.meId ? "ink" : "plain"} />
          <div>
            <p className="font-semibold">{turn.name}</p>
            {turn.cover ? <StatusPill tone="good">Cover</StatusPill> : <StatusPill tone="plain">Rota turn</StatusPill>}
          </div>
        </div>
        <Facts
          rows={[
            ["Rota", turn.schedule_name],
            ["From", sayMoment(turn.from, timeZone)],
            ["Until", sayMoment(turn.to, timeZone)],
            ["Why", turn.reason ?? null],
          ]}
        />
        {!props.canCover && <p className="mt-6 text-xs leading-relaxed text-muted">Cover is arranged by people who look after the rotas.</p>}
      </SideSheet>
    );
  }

  const shown = target.item;
  const meta = KIND[shown.kind];
  const openable = shown.kind === "reply_due" || shown.kind === "resolution_due" || shown.kind === "alert" || shown.kind === "incident" || (shown.kind === "reminder" && shown.accessible);
  const openLabel = isRequest(shown) || (shown.kind === "reminder" && shown.target.type === "ticket") ? "Open request" : shown.kind === "alert" || (shown.kind === "reminder" && shown.target.type === "alert") ? "Open alert" : shown.kind === "incident" || (shown.kind === "reminder" && shown.target.type === "incident") ? "Open incident" : "Open thread";

  const hand = async (person: Person) => {
    if (!isRequest(shown)) return;
    setBusy(true);
    const done = await props.onAssign(shown, person);
    setBusy(false);
    if (done) props.onClose();
  };
  const move = async (at: number) => {
    setBusy(true);
    const done = await props.onMove(shown, at);
    setBusy(false);
    if (done) props.onClose();
  };
  const submitWhen = (event: FormEvent) => {
    event.preventDefault();
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(when)) return;
    void move(atMinute(when.slice(0, 10), parseClock(when.slice(11, 16)), timeZone));
  };
  const today = props.today;
  const quick: [string, number][] = [
    ["In 1 hour", Math.ceil((props.now + 3_600_000) / 300_000) * 300_000],
    ["Tomorrow 09:00", atMinute(addDays(today, 1), 9 * 60, timeZone)],
    ["Next Monday 09:00", atMinute(addDays(mondayOf(today), 7), 9 * 60, timeZone)],
  ];

  const title = isRequest(shown) ? `${shown.kind === "reply_due" ? "Reply due" : "Resolution due"} on ${shown.ticket.reference}` : shown.kind === "away" ? `${shown.person.name} is away` : titleOf(shown);

  return (
    <SideSheet
      eyebrow={
        <span className="inline-flex items-center gap-1.5">
          <KindDot kind={shown.kind} />
          {meta.one}
        </span>
      }
      title={
        <>
          {shown.kind === "reminder" && !shown.accessible && <Lock size={15} className="mr-1.5 inline" aria-hidden="true" />}
          {title}
        </>
      }
      onClose={props.onClose}
      footer={
        mode === "idle" ? (
          <>
            {openable && (
              <button type="button" className={darkPill} onClick={() => props.onOpenItem(shown)}>
                <ExternalLink size={14} aria-hidden="true" />
                {openLabel}
              </button>
            )}
            {isRequest(shown) && (
              <button type="button" className={pillButton} onClick={() => setMode("hand")}>
                <ArrowRightLeft size={14} aria-hidden="true" />
                Hand to…
              </button>
            )}
            {shown.kind === "reminder" && shown.accessible && (
              <button type="button" className={pillButton} onClick={() => setMode("move")}>
                <CalendarClock size={14} aria-hidden="true" />
                Move to…
              </button>
            )}
          </>
        ) : null
      }
    >
      {isRequest(shown) && (
        <>
          <p className="mb-5 text-[15px] leading-relaxed">{shown.ticket.subject}</p>
          <Facts
            rows={[
              ["Due", <span className="inline-flex flex-wrap items-center gap-2">{bothClocks(shown.at)}{shown.late && <StatusPill tone="danger">Late</StatusPill>}</span>],
              ["Customer", shown.ticket.customer_name],
              ["Queue", shown.ticket.queue ? <QueueTag name={shown.ticket.queue.name} color={shown.ticket.queue.color} /> : "No queue"],
              ["Assigned to", shown.ticket.mine ? "You" : (shown.ticket.assignee?.name ?? "Nobody yet")],
              ["Priority", shown.ticket.priority.charAt(0).toUpperCase() + shown.ticket.priority.slice(1)],
              ["Waiting on", shown.ticket.waiting_on === "team" ? "The team" : "The customer"],
            ]}
          />
        </>
      )}
      {shown.kind === "reminder" && (
        <>
          {shown.note && <p className="mb-5 rounded-xl bg-note px-3.5 py-2.5 text-[13px] leading-relaxed text-note-ink">{shown.note}</p>}
          <Facts rows={[["When", bothClocks(shown.at)], ["About", shown.accessible ? shown.title : "Something you can no longer open"]]} />
        </>
      )}
      {shown.kind === "alert" && (
        <Facts
          rows={[
            ["Fired", sayMoment(shown.at, timeZone)],
            ["Severity", <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full" style={{ backgroundColor: SEVERITY[shown.severity].dot }} aria-hidden="true" />{SEVERITY[shown.severity].label}</span>],
            ["Status", shown.status === "firing" ? "Firing" : shown.status.charAt(0).toUpperCase() + shown.status.slice(1)],
            ["Someone on it", shown.acknowledged ? "Yes, acknowledged" : "Not yet"],
            ["From", shown.app_name],
          ]}
        />
      )}
      {shown.kind === "incident" && (
        <Facts
          rows={[
            ["Opened", sayMoment(shown.from, timeZone)],
            ["Resolved", shown.to ? sayMoment(shown.to, timeZone) : "Still open"],
            ["Status", shown.status.charAt(0).toUpperCase() + shown.status.slice(1)],
            ["Lead", shown.lead_name ?? "Nobody yet"],
          ]}
        />
      )}
      {shown.kind === "planned_work" && (
        <Facts rows={[["From", sayMoment(shown.from, timeZone)], ["Until", sayMoment(shown.to, timeZone)], ["App", shown.app.name], ["Service", shown.service], ["Why", shown.reason]]} />
      )}
      {shown.kind === "away" && <Facts rows={[["Back after", sayDay(shown.until, { weekday: "long", day: "numeric", month: "long" })]]} />}

      {mode === "hand" && <PersonPicker people={props.people} meId={props.meId} current={isRequest(shown) ? shown.ticket.assignee?.id : null} away={props.away} busy={busy} onPick={(person) => void hand(person)} onCancel={() => setMode("idle")} />}

      {mode === "move" && (
        <div className="mt-6 rounded-2xl border border-line bg-canvas p-4">
          <p className={FIELD_LABEL}>Move to</p>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {quick.map(([label, at]) => (
              <button key={label} type="button" disabled={busy} onClick={() => void move(at)} className="inline-flex h-8 items-center rounded-full border border-line-strong bg-surface px-3 text-xs font-medium transition-colors hover:bg-canvas disabled:opacity-60">
                {label}
              </button>
            ))}
          </div>
          <form onSubmit={submitWhen} className="mt-4 flex flex-wrap items-end gap-2">
            <label className="min-w-0 flex-1 basis-48">
              <span className="text-xs text-muted">Or a time, on {timeZone.replace(/_/g, " ")} time</span>
              <input type="datetime-local" value={when} onChange={(event) => setWhen(event.target.value)} className={`${fieldClass} mt-1.5`} required />
            </label>
            <button type="submit" disabled={busy} className={primaryPill}>
              Move
            </button>
          </form>
          <button type="button" className={`${quietButton} mt-2`} onClick={() => setMode("idle")}>
            Cancel
          </button>
        </div>
      )}
    </SideSheet>
  );
}

/** The right-hand panel: today, for me. */
export function MyDay(props: { data: CalendarRange | null; timeZone: string; today: string; now: number; onOpen: (item: CalendarItem) => void; onClose: () => void; overlay: boolean }) {
  const { data, timeZone, today, now } = props;
  const facts = useMemo(() => {
    if (!data) return null;
    const me = data.me.id;
    const mine = data.on_call.filter((turn) => turn.membership_id === me).sort((a, b) => Date.parse(a.from) - Date.parse(b.from));
    const current = mine.filter((turn) => Date.parse(turn.from) <= now && Date.parse(turn.to) > now).sort((a, b) => Number(b.cover) - Number(a.cover))[0] ?? null;
    let handover: string | null = null;
    if (current) {
      const next = data.on_call
        // Only someone who takes over at that moment: a rota with hours may simply go quiet for the night.
        .filter((turn) => turn.schedule_id === current.schedule_id && turn.membership_id !== me && Math.abs(Date.parse(turn.from) - Date.parse(current.to)) < 60_000)
        .sort((a, b) => Date.parse(a.from) - Date.parse(b.from))[0];
      handover = next ? `You hand ${current.schedule_name} to ${next.name} on ${sayMoment(current.to, timeZone)}.` : `You are on call for ${current.schedule_name} until ${sayMoment(current.to, timeZone)}.`;
    } else {
      const upcoming = mine.find((turn) => Date.parse(turn.from) > now);
      if (upcoming) {
        const before = data.on_call.find((turn) => turn.schedule_id === upcoming.schedule_id && turn.membership_id !== me && Math.abs(Date.parse(turn.to) - Date.parse(upcoming.from)) < 60_000);
        handover = `You take ${upcoming.schedule_name}${before ? ` over from ${before.name}` : ""} on ${sayMoment(upcoming.from, timeZone)}.`;
      }
    }
    const todays = data.items.filter((item) => isPoint(item) && placeOf(item, timeZone).day === today);
    const due = todays.filter((item): item is RequestItem => isRequest(item) && item.ticket.mine).sort((a, b) => Number(b.late) - Number(a.late) || Date.parse(a.at) - Date.parse(b.at));
    const reminders = todays.filter((item) => item.kind === "reminder").sort((a, b) => Date.parse((a as { at: string }).at) - Date.parse((b as { at: string }).at));
    return { current, handover, due, reminders, inRota: mine.length > 0 };
  }, [data, timeZone, today, now]);

  const row = (item: CalendarItem) => (
    <li key={item.id}>
      <button type="button" onClick={() => props.onOpen(item)} aria-label={spokenLabel(item, timeZone)} className={`flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-canvas ${isRequest(item) && item.late ? "bg-danger-soft/50" : ""}`}>
        <KindDot kind={item.kind} />
        {isPoint(item) && <span className="shrink-0 text-xs tabular-nums text-muted">{sayTime(item.at, timeZone)}</span>}
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{titleOf(item)}</span>
        {isRequest(item) && item.late && <span className="shrink-0 text-[11px] font-bold text-danger">Late</span>}
      </button>
    </li>
  );

  return (
    <aside
      aria-label="My day"
      className={
        props.overlay
          ? "fixed inset-y-3 right-3 z-40 flex w-[min(20rem,calc(100%-1.5rem))] flex-col overflow-hidden rounded-[1.75rem] border border-line bg-surface shadow-lift"
          : "sticky top-6 flex max-h-[calc(100vh-7rem)] w-[18.75rem] shrink-0 flex-col self-start overflow-hidden rounded-3xl border border-line bg-surface shadow-card"
      }
    >
      <header className="flex items-start justify-between gap-2 border-b border-line bg-stage/60 px-5 py-4">
        <div>
          <p className={FIELD_LABEL}>My day</p>
          <p className="mt-1 text-[22px] font-semibold leading-tight tracking-[-0.02em]">{sayDay(today, { weekday: "long" })}</p>
          <p className="text-[13px] text-muted">{sayDay(today, { day: "numeric", month: "long", year: "numeric" })}</p>
        </div>
        <button type="button" onClick={props.onClose} aria-label="Hide My day" title="Hide My day" className="grid size-8 place-items-center rounded-full text-muted transition-colors hover:bg-ink/5 hover:text-ink">
          <X size={15} aria-hidden="true" />
        </button>
      </header>
      <div className="quiet-scroll min-h-0 flex-1 space-y-6 overflow-y-auto px-4 py-5">
        {!facts ? (
          <p className="px-1 text-[13px] text-muted">Loading…</p>
        ) : (
          <>
            <div className={`rounded-2xl px-4 py-3.5 ${facts.current ? "bg-[#DDF3F1] text-[#0F5E59]" : "bg-stage"}`}>
              <p className="flex items-center gap-2 text-[13px] font-semibold">
                <PhoneCall size={14} aria-hidden="true" />
                {facts.current ? `On call now${facts.current.cover ? " (cover)" : ""}` : "Not on call now"}
              </p>
              {facts.current && <p className="mt-1 text-[13px]">For {facts.current.schedule_name}, until {sayMoment(facts.current.to, timeZone)}.</p>}
              {!facts.current && !facts.inRota && <p className="mt-1 text-[13px] text-muted">You have no turns on a rota in the coming week.</p>}
            </div>

            <section>
              <SectionHeading icon={TriangleAlert} title="Due on me today" aside={facts.due.length > 0 ? <span className="text-xs font-semibold tabular-nums">{facts.due.length}</span> : undefined} />
              {facts.due.length === 0 ? <p className="mt-2 px-1 text-[13px] text-muted">Nothing of yours comes due today.</p> : <ul className="mt-2 space-y-0.5">{facts.due.map(row)}</ul>}
            </section>

            <section>
              <SectionHeading icon={AlarmClock} title="My reminders today" />
              {facts.reminders.length === 0 ? <p className="mt-2 px-1 text-[13px] text-muted">No reminders today.</p> : <ul className="mt-2 space-y-0.5">{facts.reminders.map(row)}</ul>}
            </section>

            <section>
              <SectionHeading icon={RefreshCw} title="Next handover" />
              <p className="mt-2 px-1 text-[13px] leading-relaxed">{facts.handover ?? <span className="text-muted">Nothing in the coming week.</span>}</p>
            </section>
          </>
        )}
      </div>
    </aside>
  );
}

/** The private address for calendar apps: made, replaced or turned off. The address is shown once. */
export function SubscribeDialog({ onClose, onError }: { onClose: () => void; onError: (error: unknown) => void }) {
  const [state, setState] = useState<{ enabled: boolean; created_at: string | null } | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    void api.calendarFeed().then(setState, onError);
  }, [onError]);

  const create = () => {
    setBusy(true);
    api
      .createCalendarFeed()
      .then((made) => {
        setUrl(made.url);
        setCopied(false);
        setState({ enabled: true, created_at: new Date().toISOString() });
        toast.success(state?.enabled ? "New address made. The old one has stopped working." : "Address made");
      }, onError)
      .finally(() => setBusy(false));
  };
  const turnOff = () => {
    setBusy(true);
    api
      .removeCalendarFeed()
      .then(() => {
        setUrl(null);
        setConfirmOff(false);
        setState({ enabled: false, created_at: null });
        toast.success("Calendar address turned off");
      }, onError)
      .finally(() => setBusy(false));
  };
  const copy = () => {
    if (!url) return;
    void navigator.clipboard.writeText(url).then(
      () => {
        setCopied(true);
        toast.success("Address copied");
      },
      () => toast.error("Could not copy. Select the address and copy it yourself."),
    );
  };

  return (
    <Dialog title="Subscribe in your calendar" icon={<Rss size={19} aria-hidden="true" />} onClose={onClose} subtitle="Add your on-call turns and reminders to Google Calendar, Outlook or Apple Calendar. Read-only, updates every few hours, contains references, not what customers wrote.">
      <div className="mt-6 space-y-4">
        {state === null ? (
          <p className="text-muted">Loading…</p>
        ) : url ? (
          <div className="space-y-3">
            <Field label="Your calendar address">
              <span className="flex gap-2">
                <input readOnly value={url} onFocus={(event) => event.currentTarget.select()} className={`${fieldClass} font-mono text-xs`} aria-label="Calendar address" />
                <button type="button" onClick={copy} className={primaryPill}>
                  {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                  {copied ? "Copied" : "Copy"}
                </button>
              </span>
            </Field>
            <p className="flex items-start gap-2 rounded-xl bg-note px-3.5 py-2.5 text-[13px] leading-relaxed text-note-ink">
              <TriangleAlert size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
              Copy it now: it will not be shown again. Anyone with this address can see your turns and reminders, so keep it to yourself.
            </p>
            <p className="text-xs leading-relaxed text-muted">In your calendar app, choose to add a calendar from a URL (Google: Other calendars, From URL; Outlook: Add calendar, Subscribe from web) and paste it.</p>
          </div>
        ) : state.enabled ? (
          <p className="flex items-center gap-2 text-[13px]">
            <StatusPill tone="good" dot>
              On
            </StatusPill>
            <span className="text-muted">Address made {state.created_at ? sayDay(state.created_at.slice(0, 10), { day: "numeric", month: "long", year: "numeric" }) : ""}. It is not shown again; replace it to get a new one.</span>
          </p>
        ) : (
          <EmptyState icon={Rss} title="No address yet">
            Make one, then paste it into your calendar app.
          </EmptyState>
        )}

        {confirmOff ? (
          <div className="rounded-2xl border border-danger/30 bg-danger-soft/50 p-4">
            <p className="text-[13px] font-semibold">Turn the address off?</p>
            <p className="mt-1 text-[13px] text-muted">Calendars using it will stop updating. You can make a new one later.</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" disabled={busy} onClick={turnOff} className="inline-flex h-9 items-center gap-2 rounded-full bg-danger px-4 text-sm font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50">
                <Power size={14} aria-hidden="true" />
                Turn off
              </button>
              <button type="button" className={pillButton} onClick={() => setConfirmOff(false)}>
                Keep it
              </button>
            </div>
          </div>
        ) : (
          state && (
            <div className="flex flex-wrap justify-end gap-2 pt-2">
              {state.enabled && (
                <button type="button" disabled={busy} className={pillButton} onClick={() => setConfirmOff(true)}>
                  <Power size={14} aria-hidden="true" />
                  Turn off
                </button>
              )}
              {state.enabled ? (
                <button type="button" disabled={busy} className={darkPill} onClick={create} title="Makes a new address. The one you have now stops working.">
                  <RefreshCw size={14} aria-hidden="true" />
                  Replace address
                </button>
              ) : (
                <button type="button" disabled={busy} className={darkPill} onClick={create}>
                  <Rss size={14} aria-hidden="true" />
                  Create address
                </button>
              )}
              <button type="button" className={pillButton} onClick={onClose}>
                Done
              </button>
            </div>
          )
        )}
      </div>
    </Dialog>
  );
}

/** Cover for one day, on a rota: who, when (09:00 to 17:00 unless changed), and why. */
export function CoverDialog(props: {
  day: string;
  person: Person | null;
  people: Person[];
  schedules: { id: string; name: string }[];
  timeZone: string;
  onClose: () => void;
  onDone: () => void;
  onError: (error: unknown) => void;
}) {
  const [personId, setPersonId] = useState(props.person?.id ?? "");
  const [scheduleId, setScheduleId] = useState(props.schedules[0]?.id ?? "");
  const [from, setFrom] = useState("09:00");
  const [to, setTo] = useState("17:00");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const overnight = parseClock(to) <= parseClock(from);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const person = props.people.find((entry) => entry.id === personId);
    const schedule = props.schedules.find((entry) => entry.id === scheduleId);
    if (!person || !schedule) return;
    const starts = atMinute(props.day, parseClock(from), props.timeZone);
    const ends = atMinute(overnight ? addDays(props.day, 1) : props.day, parseClock(to), props.timeZone);
    setBusy(true);
    api
      .addOncallCover(schedule.id, { membership_id: person.id, starts_at: new Date(starts).toISOString(), ends_at: new Date(ends).toISOString(), ...(reason.trim() ? { reason: reason.trim() } : {}) })
      .then(() => {
        toast.success(`${person.name} covers ${schedule.name}`, { detail: `${sayDay(props.day, { weekday: "long", day: "numeric", month: "long" })}, ${from} – ${to}${overnight ? " the next day" : ""}` });
        props.onDone();
        props.onClose();
      }, props.onError)
      .finally(() => setBusy(false));
  };

  return (
    <Dialog title="Add cover" icon={<UserRoundPlus size={19} aria-hidden="true" />} onClose={props.onClose} subtitle={`${sayDay(props.day, { weekday: "long", day: "numeric", month: "long" })}, on ${props.timeZone.replace(/_/g, " ")} time.`}>
      {props.schedules.length === 0 ? (
        <div className="mt-6">
          <EmptyState icon={PhoneCall} title="No rotas yet">
            Set up a rota under Settings, On call, then add cover here.
          </EmptyState>
        </div>
      ) : (
        <form onSubmit={submit} className="mt-6 space-y-5">
          <Field label="Who covers">
            <select value={personId} onChange={(event) => setPersonId(event.target.value)} className={fieldClass} required>
              <option value="" disabled>
                Choose a person
              </option>
              {props.people.map((person) => (
                <option key={person.id} value={person.id}>
                  {person.name}
                </option>
              ))}
            </select>
          </Field>
          {props.schedules.length > 1 ? (
            <Field label="Which rota">
              <select value={scheduleId} onChange={(event) => setScheduleId(event.target.value)} className={fieldClass}>
                {props.schedules.map((schedule) => (
                  <option key={schedule.id} value={schedule.id}>
                    {schedule.name}
                  </option>
                ))}
              </select>
            </Field>
          ) : (
            <p className="text-[13px] text-muted">
              On the <span className="font-semibold text-ink">{props.schedules[0]!.name}</span> rota.
            </p>
          )}
          <div className="grid grid-cols-2 gap-3">
            <Field label="From">
              <input type="time" value={from} onChange={(event) => setFrom(event.target.value)} className={fieldClass} required />
            </Field>
            <Field label="Until" hint={overnight ? "Ends the next day." : undefined}>
              <input type="time" value={to} onChange={(event) => setTo(event.target.value)} className={fieldClass} required />
            </Field>
          </div>
          <Field label="Why" optional>
            <input value={reason} onChange={(event) => setReason(event.target.value)} maxLength={200} placeholder="Swapping with Tunde" className={fieldClass} />
          </Field>
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className={pillButton} onClick={props.onClose}>
              Cancel
            </button>
            <button type="submit" disabled={busy || !personId} className={darkPill}>
              Add cover
            </button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

/**
 * People along the bottom of the page. While a request is being dragged they
 * are where it can be dropped, to hand it over; for someone who arranges
 * cover, they can be dragged onto a day's on-call lane.
 */
export function PeopleStrip(props: {
  mode: "handover" | "cover";
  people: Person[];
  meId: string;
  away: Map<string, string>;
  dragging: DragPayload | null;
  onHand: (person: Person) => void;
  onDragStart: (payload: DragPayload, event: DragEvent) => void;
  onDragEnd: () => void;
  onClose: () => void;
}) {
  const [over, setOver] = useState<string | null>(null);
  const people = [...props.people].sort((a, b) => Number(b.id === props.meId) - Number(a.id === props.meId));
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-5 z-30 flex justify-center px-4">
      <div role="region" aria-label={props.mode === "handover" ? "Hand over to" : "People for cover"} className="pointer-events-auto flex max-w-[min(60rem,100%)] items-center gap-3 rounded-full border border-line bg-surface/95 py-2 pl-5 pr-2 shadow-lift backdrop-blur">
        <p className="shrink-0 text-[11px] font-semibold uppercase tracking-[0.09em] text-muted">{props.mode === "handover" ? "Hand over" : "Drag onto a day"}</p>
        <ul className="quiet-scroll flex min-w-0 items-center gap-1.5 overflow-x-auto py-1">
          {people.map((person) => {
            const away = props.away.get(person.id);
            return (
              <li
                key={person.id}
                draggable={props.mode === "cover"}
                onDragStart={props.mode === "cover" ? (event) => props.onDragStart({ type: "person", person }, event) : undefined}
                onDragEnd={props.mode === "cover" ? props.onDragEnd : undefined}
                onDragOver={(event) => {
                  if (props.mode !== "handover" || props.dragging?.type !== "request") return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                  setOver(person.id);
                }}
                onDragLeave={() => setOver((current) => (current === person.id ? null : current))}
                onDrop={(event) => {
                  event.preventDefault();
                  setOver(null);
                  if (props.mode === "handover") props.onHand(person);
                }}
                title={away ? `${person.name}, away until ${away}` : person.name}
                className={`flex shrink-0 items-center gap-1.5 rounded-full py-1 pl-1 pr-3 text-xs font-semibold ring-1 transition-all ${props.mode === "cover" ? "cursor-grab active:cursor-grabbing" : ""} ${
                  over === person.id ? "scale-105 bg-ink text-white ring-ink" : "bg-surface ring-line hover:ring-line-strong"
                } ${away ? "opacity-60" : ""}`}
              >
                <Avatar name={person.name} size="sm" tone={person.id === props.meId ? "ink" : "plain"} />
                <span className="whitespace-nowrap">{person.id === props.meId ? "Me" : person.name.split(/\s+/)[0]}</span>
                {away && <span className="text-[10px] font-medium text-note-ink">Away</span>}
              </li>
            );
          })}
        </ul>
        {props.mode === "cover" && (
          <button type="button" onClick={props.onClose} aria-label="Close people" className="grid size-8 shrink-0 place-items-center rounded-full text-muted hover:bg-ink/5 hover:text-ink">
            <X size={15} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}

