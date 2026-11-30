import { ArrowLeft, Bookmark, Check, Clock, ListFilter, Lock, Pencil, Plus, Trash2, UsersRound } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { SeverityTag } from "../components/AlertCard.tsx";
import { Loading } from "../components/Loading.tsx";
import { DESK_ROW, DeskHeader, LIST_CARD, Meta, RowTile } from "../components/DeskKit.tsx";
import { NavHeading, NavItem, PANEL, RAIL, RailBrand } from "../components/Rail.tsx";
import { EmptyState, Field, FIELD_LABEL, FormPage, SectionHeading, StatusPill } from "../components/SettingsKit.tsx";
import { api, ApiError, type Integration, type Me, type Severity } from "../lib/api.ts";
import { discovery, laterChoices, type Reminder, type SavedView, type ViewFilters, type ViewInput, type ViewRecord, type ViewRow, type ViewSort } from "../lib/discovery.ts";
import { clockTime, dueLabel, timeAgo } from "../lib/time.ts";
import { toast } from "../lib/toast.tsx";
import { fieldClass, pillButton, primaryPill, quietButton, Switch } from "../lib/ui.tsx";

// Views: filters a person keeps. A view holds no copy of anything; opening it
// asks again, so what it shows is always the request, alert or incident as it
// stands. "Later" is here too: what this person has put aside for themselves.

const RECORD: Record<ViewRecord, string> = { requests: "Requests", alerts: "Alerts", incidents: "Incidents" };
const COLUMNS: Record<ViewRecord, { id: string; label: string }[]> = {
  requests: [
    { id: "reference", label: "Reference" },
    { id: "subject", label: "Subject" },
    { id: "customer", label: "From" },
    { id: "status", label: "Status" },
    { id: "waiting_on", label: "Waiting on" },
    { id: "team", label: "Queue" },
    { id: "assignee", label: "Owner" },
    { id: "priority", label: "Priority" },
    { id: "topic", label: "Topic" },
    { id: "due", label: "Reply due" },
    { id: "updated", label: "Updated" },
    { id: "created", label: "Created" },
  ],
  alerts: [
    { id: "title", label: "Alert" },
    { id: "severity", label: "Severity" },
    { id: "status", label: "Status" },
    { id: "app", label: "App" },
    { id: "service", label: "Service" },
    { id: "environment", label: "Environment" },
    { id: "owner", label: "Owner" },
    { id: "channel", label: "Channel" },
    { id: "fired", label: "Fired" },
  ],
  incidents: [
    { id: "title", label: "Incident" },
    { id: "status", label: "Status" },
    { id: "lead", label: "Lead" },
    { id: "requests", label: "Requests" },
    { id: "updated", label: "Updated" },
    { id: "created", label: "Opened" },
  ],
};
const WAITING: Record<string, string> = { team: "Us", customer: "Them", third_party: "Someone else" };

function Cell({ column, row }: { column: string; row: ViewRow }) {
  const value = column.startsWith("field:") ? row.fields?.[column.slice(6)] : row[column];
  if (value === null || value === undefined || value === "") return <span className="text-muted">–</span>;
  if (column === "due") {
    const due = dueLabel(String(value));
    return <span className={due?.overdue ? "font-medium text-danger" : ""}>{due?.text}</span>;
  }
  if (column === "updated" || column === "created" || column === "fired") return <span title={clockTime(String(value))}>{timeAgo(String(value))}</span>;
  if (column === "severity") return <SeverityTag severity={value as Severity} />;
  if (column === "waiting_on") return <>{WAITING[String(value)] ?? String(value)}</>;
  if (column === "reference") return <span className="font-mono text-xs">{String(value)}</span>;
  if (column === "subject" || column === "title") return <span className="text-[14px] font-semibold tracking-tight">{String(value)}</span>;
  if (column === "status") {
    const state = String(value);
    return (
      <StatusPill tone={state === "resolved" || state === "closed" ? "good" : state === "open" || state === "firing" ? "primary" : "plain"}>
        <span className="capitalize">{state.replace(/_/g, " ")}</span>
      </StatusPill>
    );
  }
  return <span className="capitalize">{String(value)}</span>;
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

type Page = { kind: "home" } | { kind: "view"; id: string } | { kind: "edit"; view: SavedView | null; from?: ViewInput } | { kind: "later" };

export function Views({ me, onBack, onOpenTicket, onOpenThread, onOpenAlert, onOpenIncident, onSessionExpired }: Props) {
  const [views, setViews] = useState<SavedView[] | null>(null);
  const [suggested, setSuggested] = useState<ViewInput[]>([]);
  const [page, setPage] = useState<Page>({ kind: "home" });
  const [open, setOpen] = useState<{ view: SavedView; rows: ViewRow[]; total: number } | null>(null);
  const [reminders, setReminders] = useState<Reminder[] | null>(null);

  const fail = useCallback(
    (error: unknown) => {
      if (error instanceof ApiError && error.status === 401) onSessionExpired();
      else toast.error(error instanceof Error && error.message ? error.message : "Something went wrong.");
    },
    [onSessionExpired],
  );
  const load = useCallback(
    () =>
      discovery.views().then((result) => {
        setViews(result.views);
        setSuggested(result.suggested);
      }, fail),
    [fail],
  );
  const loadLater = useCallback(() => discovery.reminders().then((result) => setReminders(result.reminders), fail), [fail]);
  useEffect(() => {
    void load();
    void loadLater();
  }, [load, loadLater]);

  const viewId = page.kind === "view" ? page.id : null;
  useEffect(() => {
    setOpen(null);
    if (!viewId) return;
    const read = () => discovery.openView(viewId).then(setOpen, fail);
    void read();
    const timer = window.setInterval(() => !document.hidden && void read(), 20_000);
    return () => window.clearInterval(timer);
  }, [viewId, fail]);

  const openRow = (record: ViewRecord, row: ViewRow) => {
    if (record === "requests") onOpenTicket(row.id, String(row.desk ?? me.desk));
    else if (record === "alerts") onOpenAlert(row.id);
    else onOpenIncident(row.id);
  };
  const mine = views?.filter((view) => view.mine) ?? [];
  const shared = views?.filter((view) => !view.mine) ?? [];
  const missing = suggested.filter((entry) => !views?.some((view) => view.name === entry.name));

  return (
    <div className="flex h-full gap-3 overflow-hidden bg-surface p-3 text-sm">
      <nav aria-label="Views" className={`${RAIL} w-full p-4 md:flex md:w-64 ${page.kind === "home" ? "flex" : "hidden"}`}>
        <RailBrand title={me.workspace.name} subtitle="Views" />
        <div className="quiet-scroll -mx-1 min-h-0 flex-1 overflow-y-auto px-1 pb-2">
          <div className="mt-4 space-y-0.5">
            <NavItem icon={Clock} label="Later" count={reminders && reminders.length > 0 ? reminders.length : null} active={page.kind === "later"} onClick={() => setPage({ kind: "later" })} />
          </div>
          <NavHeading action={{ label: "New", onClick: () => setPage({ kind: "edit", view: null }) }}>My views</NavHeading>
          <div className="space-y-0.5">
            {views === null && <Loading size="inline" />}
            {views !== null && mine.length === 0 && <p className="px-2.5 leading-relaxed text-muted">None yet.</p>}
            {mine.map((view) => (
              <NavItem key={view.id} icon={view.shared ? UsersRound : Bookmark} label={view.name} count={null} active={viewId === view.id} onClick={() => setPage({ kind: "view", id: view.id })} />
            ))}
          </div>
          {shared.length > 0 && (
            <>
              <NavHeading>Shared by the team</NavHeading>
              <div className="space-y-0.5">
                {shared.map((view) => (
                  <NavItem key={view.id} icon={UsersRound} label={view.name} count={null} active={viewId === view.id} onClick={() => setPage({ kind: "view", id: view.id })} />
                ))}
              </div>
            </>
          )}
        </div>
        <div className="shrink-0 border-t border-line-strong/60 pt-3">
          <NavItem icon={ArrowLeft} label="Back to inbox" count={null} active={false} onClick={onBack} />
        </div>
      </nav>

      <div className={`${PANEL} quiet-scroll min-w-0 flex-1 overflow-y-auto ${page.kind === "home" ? "hidden md:block" : ""}`}>
        <div className="mx-auto max-w-5xl px-5 py-8 sm:px-10 sm:py-10">
          {page.kind !== "home" && page.kind !== "edit" && (
            <button onClick={() => setPage({ kind: "home" })} className={`${quietButton} -ml-2 mb-3 md:hidden`}>
              <ArrowLeft size={14} aria-hidden="true" />
              All views
            </button>
          )}

          {page.kind === "home" && (
            <>
              <DeskHeader
                icon={ListFilter}
                eyebrow="Views"
                title="Lists you keep"
                description="A view is a filter you save: your escalations, what is waiting on another team, alerts nobody has picked up. It always shows the records as they are now."
                actions={
                  <button type="button" className={primaryPill} onClick={() => setPage({ kind: "edit", view: null })}>
                    <Plus size={15} aria-hidden="true" />
                    New view
                  </button>
                }
              />
              {views === null && <Loading />}
              {views !== null && views.length === 0 && (
                <EmptyState icon={Bookmark} title="No views yet">
                  Save a filter you come back to, and it lists what matches whenever you open it.
                </EmptyState>
              )}
              {views !== null && views.length > 0 && (
                <div className="space-y-8">
                  {[
                    { title: "My views", list: mine },
                    { title: "Shared by the team", list: shared },
                  ]
                    .filter((group) => group.list.length > 0)
                    .map((group) => (
                      <section key={group.title}>
                        <h2 className={`${FIELD_LABEL} mb-2.5 px-1`}>{group.title}</h2>
                        <ul className={LIST_CARD}>
                          {group.list.map((view) => (
                            <li key={view.id}>
                              <button type="button" onClick={() => setPage({ kind: "view", id: view.id })} className={`${DESK_ROW} w-full items-center text-left`}>
                                <RowTile icon={view.shared ? UsersRound : Bookmark} tone={view.mine ? "primary" : "plain"} />
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate text-[15px] font-semibold tracking-tight">{view.name}</span>
                                  <Meta>{[RECORD[view.record], view.shared ? (view.mine ? "Shared by you" : `Shared by ${view.owner_name}`) : "Only you"]}</Meta>
                                </span>
                                {view.shared && <StatusPill tone="muted">Shared</StatusPill>}
                              </button>
                            </li>
                          ))}
                        </ul>
                      </section>
                    ))}
                </div>
              )}
              {missing.length > 0 && (
                <section className="mt-10">
                  <h2 className={`${FIELD_LABEL} mb-2.5 px-1`}>Worth having</h2>
                  <div className="grid gap-3 sm:grid-cols-3">
                    {missing.map((entry) => (
                      <button
                        key={entry.name}
                        type="button"
                        onClick={() => setPage({ kind: "edit", view: null, from: entry })}
                        className="group flex items-start gap-3 rounded-2xl border border-dashed border-line-strong px-4 py-4 text-left transition-colors hover:border-solid hover:bg-canvas"
                      >
                        <RowTile icon={Plus} />
                        <span className="min-w-0">
                          <span className="block font-semibold leading-snug">{entry.name}</span>
                          <span className="mt-0.5 block text-[13px] text-muted">{RECORD[entry.record]}</span>
                        </span>
                      </button>
                    ))}
                  </div>
                </section>
              )}
            </>
          )}

          {page.kind === "edit" && (
            <ViewForm
              me={me}
              view={page.view}
              from={page.from}
              onBack={() => setPage(page.view ? { kind: "view", id: page.view.id } : { kind: "home" })}
              onFail={fail}
              onSaved={(saved) => {
                void load();
                setPage({ kind: "view", id: saved.id });
                toast.success("View saved");
              }}
            />
          )}

          {page.kind === "view" && !open && <Loading />}
          {page.kind === "view" && open && (
            <>
              <DeskHeader
                icon={open.view.shared ? UsersRound : Bookmark}
                eyebrow={`${RECORD[open.view.record]} · ${open.view.shared ? `shared by ${open.view.mine ? "you" : open.view.owner_name}` : "only you"}`}
                title={open.view.name}
                description={
                  <>
                    <span className="font-semibold text-ink">
                      {open.total} {open.total === 1 ? "match" : "matches"}
                    </span>
                    {open.total > open.rows.length ? `, showing the first ${open.rows.length}` : ""}. Checked again every 20 seconds.
                  </>
                }
                actions={
                  (open.view.mine || me.role === "admin") && (
                  <>
                    <button type="button" className={pillButton} onClick={() => setPage({ kind: "edit", view: open.view })}>
                      <Pencil size={14} aria-hidden="true" />
                      Edit
                    </button>
                    <button
                      type="button"
                      className={quietButton}
                      onClick={() => {
                        if (!window.confirm(`Remove the view "${open.view.name}"? The ${RECORD[open.view.record].toLowerCase()} themselves are not touched.`)) return;
                        void discovery.deleteView(open.view.id).then(() => {
                          void load();
                          setPage({ kind: "home" });
                        }, fail);
                      }}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                      Remove
                    </button>
                  </>
                  )
                }
              />
              {open.rows.length === 0 ? (
                <EmptyState icon={ListFilter} title="Nothing matches this view right now">
                  It is checked again every 20 seconds, so new matches appear here on their own.
                </EmptyState>
              ) : (
                <div className="overflow-x-auto rounded-3xl border border-line bg-surface shadow-card">
                  <table className="w-full text-left text-[13px]">
                    <thead>
                      <tr className="border-b border-line bg-canvas/70 text-[11px] uppercase tracking-[0.09em] text-muted">
                        {open.view.columns.map((column) => (
                          <th key={column} scope="col" className="whitespace-nowrap px-5 py-3 font-semibold">
                            {COLUMNS[open.view.record].find((entry) => entry.id === column)?.label ?? column.replace(/^field:/, "")}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {open.rows.map((row) => (
                        <tr key={row.id} tabIndex={0} role="link" onClick={() => openRow(open.view.record, row)} onKeyDown={(event) => event.key === "Enter" && openRow(open.view.record, row)} className="cursor-pointer border-b border-line transition-colors last:border-0 hover:bg-canvas focus-visible:bg-canvas">
                          {open.view.columns.map((column) => (
                            <td key={column} className={`px-5 py-3.5 align-middle ${column === "subject" || column === "title" ? "min-w-56" : "whitespace-nowrap"}`}>
                              <Cell column={column} row={row} />
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}

          {page.kind === "later" && (
            <Later
              reminders={reminders}
              onChanged={loadLater}
              onFail={fail}
              onOpen={(reminder) => {
                if (reminder.ticket_id) onOpenTicket(reminder.ticket_id, reminder.ticket_desk ?? me.desk);
                else if (reminder.alert_id) onOpenAlert(reminder.alert_id);
                else if (reminder.incident_id) onOpenIncident(reminder.incident_id);
                else if (reminder.channel_id) onOpenThread(reminder.channel_id, reminder.thread_id);
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}

function Later(props: { reminders: Reminder[] | null; onChanged: () => void; onFail: (error: unknown) => void; onOpen: (reminder: Reminder) => void }) {
  const [moving, setMoving] = useState<string | null>(null);
  const act = (work: Promise<unknown>, said: string) =>
    work.then(() => {
      toast.success(said);
      setMoving(null);
      props.onChanged();
    }, props.onFail);
  return (
    <>
      <DeskHeader
        icon={Clock}
        eyebrow="Views"
        title="Later"
        description="What you have put aside for yourself. A reminder is yours alone: it does not move a request, change its owner, or stop the clock on the team's reply."
      />
      {props.reminders === null && <Loading />}
      {props.reminders !== null && props.reminders.length === 0 && (
        <EmptyState icon={Clock} title="Nothing put aside">
          Use “Remind me” on a request, an alert or a line in Activity.
        </EmptyState>
      )}
      {props.reminders !== null && props.reminders.length > 0 && (
        <ul className={LIST_CARD}>
          {props.reminders.map((reminder) => {
            const due = reminder.due_at ? new Date(reminder.due_at) : null;
            const past = due !== null && due.getTime() <= Date.now();
            const title = reminder.reference ? `${reminder.reference} · ${reminder.subject}` : (reminder.alert_title ?? reminder.incident_title ?? (reminder.channel_name ? `#${reminder.channel_name}: ${reminder.post_excerpt ?? ""}` : null));
            return (
              <li key={reminder.id} className={`${DESK_ROW} flex-wrap ${past ? "bg-danger-soft/30" : ""}`}>
                <RowTile icon={Clock} tone={past ? "danger" : "plain"} />
                <div className="min-w-0 flex-1 basis-56">
                  {reminder.accessible && title ? (
                    <button type="button" onClick={() => props.onOpen(reminder)} className="block w-full truncate text-left text-[15px] font-semibold tracking-tight hover:underline">
                      {title}
                    </button>
                  ) : (
                    <p className="flex items-center gap-2 text-[13px] text-muted">
                      <Lock size={14} aria-hidden="true" />
                      You no longer have access to what this was about.
                    </p>
                  )}
                  {reminder.note && <p className="mt-1 text-[13px] leading-relaxed text-ink/80">{reminder.note}</p>}
                  <div className="mt-2">
                    {due ? (
                      <StatusPill tone={past ? "danger" : "muted"} dot={past}>
                        {past ? "Was due" : "Comes back"} {clockTime(reminder.due_at!)}
                      </StatusPill>
                    ) : (
                      <StatusPill tone="muted">No time set</StatusPill>
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button type="button" className={quietButton} onClick={() => setMoving(moving === reminder.id ? null : reminder.id)} aria-expanded={moving === reminder.id}>
                    <Clock size={13} aria-hidden="true" />
                    Move
                  </button>
                  <button type="button" className={quietButton} onClick={() => void act(discovery.changeReminder(reminder.id, { done: true }), "Done")}>
                    <Check size={13} aria-hidden="true" />
                    Done
                  </button>
                </div>
                {moving === reminder.id && (
                  <div className="flex w-full flex-wrap items-center gap-1.5 pl-[3.125rem]">
                    <span className={`${FIELD_LABEL} mr-1`}>Bring it back</span>
                    {laterChoices().map((choice) => (
                      <button
                        key={choice.label}
                        type="button"
                        className="inline-flex h-8 items-center rounded-full border border-line-strong bg-surface px-3 text-xs font-medium transition-colors hover:bg-canvas"
                        onClick={() => void act(discovery.changeReminder(reminder.id, { due_at: choice.at.toISOString() }), `Comes back ${choice.label.toLowerCase()}`)}
                      >
                        {choice.label}
                      </button>
                    ))}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

/** Making or changing a view: a page of its own, with a way back and a count of what it matches as it is built. */
function ViewForm(props: { me: Me; view: SavedView | null; from?: ViewInput | undefined; onBack: () => void; onSaved: (view: SavedView) => void; onFail: (error: unknown) => void }) {
  const start = props.view ?? props.from;
  const [name, setName] = useState(start?.name ?? "");
  const [record, setRecord] = useState<ViewRecord>(start?.record ?? "requests");
  const [filters, setFilters] = useState<ViewFilters>(start?.filters ?? {});
  const [sort, setSort] = useState<ViewSort>(start?.sort ?? "updated");
  const [shared, setShared] = useState(start?.shared ?? false);
  const [columns, setColumns] = useState<string[]>(props.view?.columns ?? []);
  const [teams, setTeams] = useState<{ id: string; name: string }[]>([]);
  const [people, setPeople] = useState<{ id: string; display_name: string }[]>([]);
  const [apps, setApps] = useState<Integration[]>([]);
  const [matches, setMatches] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void api.counts().then((counts) => setTeams(counts.teams), () => undefined);
    void api.members().then((result) => setPeople(result.members), () => undefined);
    void api.integrations().then((result) => setApps(result.integrations), () => undefined);
  }, []);
  // How many it matches now, a moment after the last change.
  useEffect(() => {
    const timer = window.setTimeout(() => void discovery.tryView({ record, filters, sort }).then((result) => setMatches(result.total), () => setMatches(null)), 250);
    return () => window.clearTimeout(timer);
  }, [record, filters, sort]);

  const set = (change: Partial<ViewFilters>) =>
    setFilters((current) => {
      const next = { ...current, ...change } as Record<string, unknown>;
      for (const key of Object.keys(next)) if (next[key] === undefined || next[key] === "") delete next[key];
      return next as ViewFilters;
    });
  const all = COLUMNS[record];
  const chosen = columns.length > 0 ? columns : [];
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      props.onSaved(await discovery.saveView(props.view?.id ?? null, { name: name.trim(), record, filters, sort, shared, ...(chosen.length > 0 ? { columns: chosen } : {}) }));
    } catch (error) {
      props.onFail(error);
      setBusy(false);
    }
  }
  const select = fieldClass;
  return (
    <FormPage
      back={{ label: props.view ? "Back to the view" : "All views", onClick: props.onBack }}
      icon={props.view ? Pencil : ListFilter}
      title={props.view ? "Change a view" : "New view"}
      description="Choose what it lists and how it is narrowed. The count beside Save is what it matches right now, for you."
      onSubmit={save}
      note={
        matches === null ? (
          ""
        ) : (
          <span className="inline-flex items-center gap-2">
            <StatusPill tone="primary" dot>
              Matches {matches} right now
            </StatusPill>
          </span>
        )
      }
      actions={
        <>
          <button type="button" className={pillButton} onClick={props.onBack}>
            Cancel
          </button>
          <button type="submit" disabled={busy || !name.trim()} className={primaryPill}>
            Save view
          </button>
        </>
      }
    >
      <Field label="Name">
        <input className={select} value={name} onChange={(event) => setName(event.target.value)} placeholder="Waiting on Engineering" maxLength={80} required autoFocus />
      </Field>

      <fieldset>
        <legend className={FIELD_LABEL}>Lists</legend>
        <div className="mt-2 inline-grid auto-cols-fr grid-flow-col gap-1 rounded-full bg-stage p-1" role="radiogroup">
          {(Object.keys(RECORD) as ViewRecord[]).map((option) => (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={record === option}
              disabled={props.view !== null && option !== record}
              onClick={() => {
                setRecord(option);
                setFilters({});
                setColumns([]);
                setSort(option === "alerts" ? "severity" : "updated");
              }}
              className={`h-8 whitespace-nowrap rounded-full px-4 text-xs font-semibold transition-colors disabled:opacity-40 ${record === option ? "bg-ink text-white shadow-sm" : "text-muted hover:bg-surface hover:text-ink"}`}
            >
              {RECORD[option]}
            </button>
          ))}
        </div>
      </fieldset>

      <div>
        <SectionHeading icon={ListFilter} title="Narrowed by" />
        <div className="mt-4 grid gap-x-4 gap-y-5 sm:grid-cols-2">
          {record === "requests" && (
            <>
              <Field label="Status">
                <select className={select} value={filters.status ?? "open"} onChange={(event) => set({ status: event.target.value as ViewFilters["status"] })}>
                  <option value="open">Open</option>
                  <option value="resolved">Resolved</option>
                  <option value="closed">Closed</option>
                  <option value="any">Any</option>
                </select>
              </Field>
              <Field label="Owner">
                <select className={select} value={filters.assignee ?? ""} onChange={(event) => set({ assignee: event.target.value || undefined })}>
                  <option value="">Anyone</option>
                  <option value="me">Whoever is looking</option>
                  <option value="unassigned">Nobody</option>
                  {people.map((person) => (
                    <option key={person.id} value={person.id}>
                      {person.display_name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Queue">
                <select className={select} value={filters.team_id ?? ""} onChange={(event) => set({ team_id: event.target.value || undefined })}>
                  <option value="">Any</option>
                  {teams.map((team) => (
                    <option key={team.id} value={team.id}>
                      {team.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Waiting on">
                <select className={select} value={filters.waiting_on ?? ""} onChange={(event) => set({ waiting_on: (event.target.value || undefined) as ViewFilters["waiting_on"] })}>
                  <option value="">Anyone</option>
                  <option value="team">Us</option>
                  <option value="customer">Them</option>
                  <option value="third_party">Someone else</option>
                </select>
              </Field>
              <Field label="Priority">
                <select className={select} value={filters.priority ?? ""} onChange={(event) => set({ priority: (event.target.value || undefined) as ViewFilters["priority"] })}>
                  <option value="">Any</option>
                  <option value="urgent">Urgent</option>
                  <option value="high">High</option>
                  <option value="normal">Normal</option>
                  <option value="low">Low</option>
                </select>
              </Field>
              <Field label="Reply">
                <select className={select} value={filters.due ?? ""} onChange={(event) => set({ due: (event.target.value || undefined) as ViewFilters["due"] })}>
                  <option value="">Whenever it is due</option>
                  <option value="soon">Due within the hour, or late</option>
                  <option value="overdue">Late</option>
                </select>
              </Field>
              <Field label="Incident">
                <select className={select} value={filters.in_incident === undefined ? "" : String(filters.in_incident)} onChange={(event) => set({ in_incident: event.target.value === "" ? undefined : event.target.value === "true" })}>
                  <option value="">Either</option>
                  <option value="true">Part of an incident</option>
                  <option value="false">Not part of one</option>
                </select>
              </Field>
              <Field label="Subject contains">
                <input className={select} value={filters.text ?? ""} onChange={(event) => set({ text: event.target.value || undefined })} maxLength={100} />
              </Field>
            </>
          )}
          {record === "alerts" && (
            <>
              <Field label="State">
                <select className={select} value={filters.state ?? "open"} onChange={(event) => set({ state: event.target.value as ViewFilters["state"] })}>
                  <option value="open">Firing</option>
                  <option value="unacknowledged">Firing, nobody on it</option>
                  <option value="mine">Firing, owned by whoever is looking</option>
                  <option value="resolved">Resolved</option>
                  <option value="suppressed">Silenced</option>
                  <option value="all">All</option>
                </select>
              </Field>
              <Field label="At least">
                <select className={select} value={filters.min_severity ?? ""} onChange={(event) => set({ min_severity: (event.target.value || undefined) as Severity | undefined })}>
                  <option value="">Any severity</option>
                  <option value="warning">Warning</option>
                  <option value="high">High</option>
                  <option value="critical">Critical</option>
                </select>
              </Field>
              {apps.length > 0 && (
                <Field label="From the app">
                  <select className={select} value={filters.integration_id ?? ""} onChange={(event) => set({ integration_id: event.target.value || undefined })}>
                    <option value="">Any</option>
                    {apps.map((app) => (
                      <option key={app.id} value={app.id}>
                        {app.name}
                      </option>
                    ))}
                  </select>
                </Field>
              )}
            </>
          )}
          {record === "incidents" && (
            <>
              <Field label="Status">
                <select className={select} value={filters.status ?? "open"} onChange={(event) => set({ status: event.target.value as ViewFilters["status"] })}>
                  <option value="open">Still going</option>
                  <option value="resolved">Resolved</option>
                  <option value="any">Any</option>
                </select>
              </Field>
              <Field label="Lead">
                <select className={select} value={filters.lead ?? ""} onChange={(event) => set({ lead: event.target.value || undefined })}>
                  <option value="">Anyone</option>
                  <option value="me">Whoever is looking</option>
                  {people.map((person) => (
                    <option key={person.id} value={person.id}>
                      {person.display_name}
                    </option>
                  ))}
                </select>
              </Field>
            </>
          )}
          <Field label="Sorted by">
            <select className={select} value={sort} onChange={(event) => setSort(event.target.value as ViewSort)}>
              <option value="updated">Last changed</option>
              <option value="created">Newest</option>
              {record === "requests" && <option value="due">Reply due soonest</option>}
              {record === "requests" && <option value="priority">Priority</option>}
              {record === "alerts" && <option value="severity">Most serious</option>}
            </select>
          </Field>
        </div>
      </div>

      <fieldset>
        <legend className={FIELD_LABEL}>
          Columns <span className="ml-1 font-medium normal-case tracking-normal">(none chosen: the usual ones)</span>
        </legend>
        <div className="mt-3 flex flex-wrap gap-1.5">
          {all.map((column) => {
            const on = chosen.includes(column.id);
            return (
              <button
                key={column.id}
                type="button"
                role="checkbox"
                aria-checked={on}
                onClick={() => setColumns(on ? chosen.filter((id) => id !== column.id) : [...chosen, column.id])}
                className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-semibold transition-colors ${on ? "bg-ink text-white" : "bg-stage text-muted hover:text-ink"}`}
              >
                {on && <Check size={12} aria-hidden="true" />}
                {column.label}
              </button>
            );
          })}
        </div>
      </fieldset>

      <label className="flex items-start justify-between gap-6 border-t border-line pt-6">
        <span className="min-w-0">
          <span className="block font-semibold">Share with the team</span>
          <span className="mt-0.5 block text-[13px] leading-relaxed text-muted">Each person sees only what they are allowed to open.</span>
        </span>
        <Switch checked={shared} label="Share with the team" onChange={setShared} />
      </label>
    </FormPage>
  );
}
