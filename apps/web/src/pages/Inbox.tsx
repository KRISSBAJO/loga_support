import { chooseDesk, DESK_LABEL, type Desk } from "../lib/desk.ts";
import { Loading } from "../components/Loading.tsx";
import { plainMentions } from "../lib/mentions.tsx";
import {
  AtSign,
  BellRing,
  Bookmark,
  ScanSearch,
  Contact,
  Hash,
  ChartColumn,
  BookOpen,
  CircleCheck,
  Building2,
  Siren,
  Bell,
  BriefcaseBusiness,
  CalendarDays,
  CircleDashed,
  Headset,
  Hourglass,
  Inbox as InboxIcon,
  LifeBuoy,
  LogOut,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Plug,
  Search,
  Send,
  Settings as SettingsIcon,
  UserRound,
  UsersRound,
  type LucideIcon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Conversation, WAITING_ON_LABEL } from "../components/Conversation.tsx";
import { NavHeading, NavItem, PANEL, RAIL, railIcon } from "../components/Rail.tsx";
import { EmptyState, IconTile } from "../components/SettingsKit.tsx";
import { LIST_CARD } from "../components/DeskKit.tsx";
import {
  api,
  can,
  canOpenSettings,
  ApiError,
  type ArticleSummary,
  type Counts,
  type InboxTicket,
  type Me,
  type Member,
  type SavedReply,
  type TicketDetail,
  type TicketFilter,
  type Viewer,
} from "../lib/api.ts";
import { BRAND_NAME, BrandMark, siteUrl } from "../lib/brand.tsx";
import { dueLabel, timeAgo } from "../lib/time.ts";
import { toast } from "../lib/toast.tsx";
import { Avatar, IconButton, initialsOf, pillButton, primaryPill, QueueTag } from "../lib/ui.tsx";
import { onLive } from "../lib/live.ts";
import { Preferences } from "./Preferences.tsx";
import type { SettingsSection } from "./Settings.tsx";
import { DESK_HOME } from "../lib/deskHome.ts";
import { PhoneBar, usePhoneNav } from "../components/PhoneNav.tsx";
import { SearchButton } from "../components/Rail.tsx";

const VIEWS: {
  view: "all" | "mine" | "unassigned" | "waiting_on_customer";
  label: string;
  count: keyof Counts;
  icon: LucideIcon;
}[] = [
  { view: "all", label: "All open", count: "all_open", icon: InboxIcon },
  { view: "mine", label: "Mine", count: "mine", icon: UserRound },
  { view: "unassigned", label: "Unassigned", count: "unassigned", icon: CircleDashed },
  { view: "waiting_on_customer", label: "Waiting on customer", count: "waiting_on_customer", icon: Hourglass },
];

const RAIL_KEY = "desk-sidebar-collapsed";

/** Live push does the real work; this only covers a dropped stream. */
const FALLBACK_REFRESH_MS = 30_000;

interface Props {
  me: Me;
  onSignOut: () => Promise<void>;
  onSessionExpired: () => void;
  onOpenSettings: (section?: SettingsSection) => void;
  /** How many things are waiting in this person's Activity inbox. */
  activityWaiting: number;
  /** Alerts firing with nobody on them. */
  alertsWaiting: number;
  onOpenAlerts: () => void;
  onOpenSearch: () => void;
  onOpenViews: () => void;
  onOpenActivity: () => void;
  /** The desk's calendar: what comes due, who is on call, reminders. */
  onOpenCalendar: () => void;
  onOpenChannels: (channelId?: string, threadId?: string) => void;
  onOpenDirectory: () => void;
  onOpenReports: () => void;
  onOpenKnowledge: () => void;
  onOpenIncidents: () => void;
  onOpenCustomers: () => void;
}

export function Inbox({ me, onSignOut, onSessionExpired, onOpenSettings, activityWaiting, alertsWaiting, onOpenAlerts, onOpenSearch, onOpenViews, onOpenActivity, onOpenCalendar, onOpenChannels, onOpenDirectory, onOpenReports, onOpenKnowledge, onOpenIncidents, onOpenCustomers }: Props) {
  const [filter, setFilter] = useState<TicketFilter>({ kind: "view", view: "all" });
  const [pages, setPages] = useState<string[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const cursor = pages.at(-1);
  const refreshId = useRef(0);
  const [searchText, setSearchText] = useState("");
  const [tickets, setTickets] = useState<InboxTicket[] | null>(null);
  const [counts, setCounts] = useState<Counts | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [savedReplies, setSavedReplies] = useState<SavedReply[]>([]);
  // Published articles, so a reply can point the customer at one.
  const [articles, setArticles] = useState<ArticleSummary[]>([]);
  // A notification email links straight to its ticket with ?ticket=<id>.
  const [selectedId, setSelectedId] = useState<string | null>(() => new URLSearchParams(window.location.search).get("ticket"));
  const [showPreferences, setShowPreferences] = useState(false);
  // The sidebar can shrink to icons; the choice is remembered on this device.
  const [railCollapsed, setCollapsed] = useState(() => {
    try {
      return window.localStorage.getItem(RAIL_KEY) === "1";
    } catch {
      return false;
    }
  });
  function toggleRail() {
    setCollapsed((current) => {
      try {
        window.localStorage.setItem(RAIL_KEY, current ? "0" : "1");
      } catch {
        // Private browsing: the choice just lasts for this visit.
      }
      return !current;
    });
  }
  const [detail, setDetail] = useState<TicketDetail | null>(null);
  const [presence, setPresence] = useState<Record<string, Viewer[]>>({});
  const [error, setError] = useState<string | null>(null);

  const handleError = useCallback(
    (caught: unknown) => {
      if (caught instanceof ApiError && caught.status === 401) onSessionExpired();
      else {
        const message = caught instanceof Error && caught.message ? caught.message : "Something went wrong.";
        setError(message);
        toast.error(message);
      }
    },
    [onSessionExpired],
  );

  const refresh = useCallback(async () => {
    const id = ++refreshId.current;
    try {
      const [list, nextCounts, ticket] = await Promise.all([
        api.tickets(filter, cursor),
        api.counts(),
        selectedId ? api.ticket(selectedId) : null,
      ]);
      if (id !== refreshId.current) return;
      setNextCursor(list.next_cursor ?? null);
      setTickets(list.tickets);
      setCounts(nextCounts);
      setDetail(ticket);
      setError(null);
    } catch (caught) {
      handleError(caught);
    }
  }, [filter, cursor, selectedId, handleError]);

  useEffect(() => {
    void refresh();
    return () => { refreshId.current++; };
  }, [refresh]);

  useEffect(() => {
    api.members().then((result) => setMembers(result.members), handleError);
    api.savedReplies().then((result) => setSavedReplies(result.saved_replies), handleError);
    api.articles().then((result) => setArticles(result.articles.filter((article) => article.status === "published")), handleError);
  }, [handleError]);

  // One stream for the life of the desk, always calling the latest refresh.
  const latestRefresh = useRef(refresh);
  latestRefresh.current = refresh;

  // Live push: "changed" means new ticket events exist for this workspace.
  useEffect(() => {
    const stopChanged = onLive("changed", () => void latestRefresh.current());
    const stopPresence = onLive("presence", (data) => {
      const update = data as { ticket_id: string; viewers: Viewer[] } | null;
      if (update) setPresence((current) => ({ ...current, [update.ticket_id]: update.viewers }));
    });
    const fallback = window.setInterval(() => void latestRefresh.current(), FALLBACK_REFRESH_MS);
    return () => {
      stopChanged();
      stopPresence();
      window.clearInterval(fallback);
    };
  }, []);

  // Search as you type, after a short pause.
  useEffect(() => {
    const query = searchText.trim();
    const timer = window.setTimeout(() => {
      if (query.length >= 2) { setPages([]); setNextCursor(null); setFilter({ kind: "search", query }); }
      else setFilter((current) => (current.kind === "search" ? { kind: "view", view: "all" } : current));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchText]);

  /** Runs a change, refreshes, and confirms it with a toast when given the words. */
  async function act(action: () => Promise<unknown>, done?: { title: string; detail?: string }) {
    try {
      await action();
      await refresh();
      if (done) toast.success(done.title, done.detail ? { detail: done.detail } : {});
    } catch (caught) {
      handleError(caught);
    }
  }

  function choose(next: TicketFilter) {
    setPages([]);
    setNextCursor(null);
    setSearchText("");
    setFilter(next);
  }

  const heading =
    filter.kind === "search"
      ? `Results for “${filter.query}”`
      : filter.kind === "team"
        ? (counts?.teams.find((team) => team.id === filter.teamId)?.name ?? "Team")
        : VIEWS.find((item) => item.view === filter.view)!.label;

  const phone = usePhoneNav("lg");
  // In the drawer on a phone, the rail is always shown in full.
  const collapsed = railCollapsed && !phone.open;
  return (
    <div className="flex h-full flex-col gap-3 overflow-hidden bg-surface p-3 text-sm">
      {showPreferences && <Preferences onClose={() => setShowPreferences(false)} />}
      <BillingNotice me={me} onChoosePlan={() => onOpenSettings("billing")} />
      {!selectedId && <PhoneBar nav={phone} title={heading} subtitle={me.workspace.name} />}
      <div className="flex min-h-0 flex-1 gap-3">

      <nav
        aria-label="Inbox views"
        onClick={phone.onRailClick}
        className={`${RAIL} transition-[width] duration-200 ${phone.rail} ${collapsed ? "w-[4.5rem] items-center p-3" : "w-60 p-4"}`}
      >
        <div className={`flex items-center gap-3 ${collapsed ? "flex-col pt-1" : "px-1 pb-2 pt-1"}`}>
          <a href={siteUrl()} target="_top" aria-label={`${BRAND_NAME} home page`} title={`${BRAND_NAME} home page`} className="grid size-10 shrink-0 place-items-center rounded-xl bg-ink text-white transition-opacity hover:opacity-80">
            <BrandMark className="h-5 w-5" />
          </a>
          {!collapsed && (
            <div className="min-w-0 flex-1">
              <p className="truncate text-[15px] font-semibold leading-tight tracking-tight">{me.workspace.name}</p>
              <p className="mt-0.5 text-xs text-muted">
                {me.desk === "employee" ? "Employee support" : me.desks.length > 1 ? "Customer support" : "Agent desk"}
              </p>
            </div>
          )}
          {/* Shrinking the rail means nothing in the phone's drawer. */}
          <IconButton label={collapsed ? "Expand sidebar" : "Collapse sidebar"} onClick={toggleRail} className={`${railIcon} max-lg:hidden`}>
            {collapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
          </IconButton>
        </div>

        <SearchButton collapsed={collapsed} />
        {me.desks.length > 1 && <DeskSwitch desk={me.desk} collapsed={collapsed} />}

        <div className={`quiet-scroll min-h-0 flex-1 overflow-y-auto ${collapsed ? "w-full" : "-mx-1 px-1"}`}>
          <NavHeading collapsed={collapsed}>Inbox</NavHeading>
          <div className="space-y-0.5">
            {VIEWS.map((item) => (
              <NavItem
                key={item.view}
                collapsed={collapsed}
                icon={item.icon}
                label={me.desk === "employee" ? item.label.replace("customer", "employee") : item.label}
                count={counts ? (counts[item.count] as number) : null}
                active={filter.kind === "view" && filter.view === item.view}
                onClick={() => choose({ kind: "view", view: item.view })}
              />
            ))}
          </div>

          {counts && (counts.teams.length > 0 || can(me, "settings.manage")) && (
            <>
              <NavHeading
                collapsed={collapsed}
                {...(can(me, "settings.manage") ? { action: { label: counts.teams.length > 0 ? "Manage" : "Add", onClick: () => onOpenSettings("queues") } } : {})}
              >
                Team queues
              </NavHeading>
              <div className="space-y-0.5">
                {counts.teams.map((team) => (
                  <NavItem
                    key={team.id}
                    collapsed={collapsed}
                    icon={UsersRound}
                    label={team.name}
                    count={team.open_count}
                    active={filter.kind === "team" && filter.teamId === team.id}
                    onClick={() => choose({ kind: "team", teamId: team.id })}
                  />
                ))}
              </div>
            </>
          )}

          <NavHeading collapsed={collapsed}>Team</NavHeading>
          <div className="space-y-0.5">
            <NavItem collapsed={collapsed} icon={AtSign} label="Activity" count={activityWaiting > 0 ? activityWaiting : null} active={false} onClick={onOpenActivity} />
            <NavItem collapsed={collapsed} icon={CalendarDays} label="Calendar" count={null} active={false} onClick={onOpenCalendar} />
            <NavItem collapsed={collapsed} icon={BellRing} label="Alerts" count={alertsWaiting > 0 ? alertsWaiting : null} active={false} onClick={onOpenAlerts} />
            <NavItem collapsed={collapsed} icon={Bookmark} label="Views" count={null} active={false} onClick={onOpenViews} />
            <NavItem collapsed={collapsed} icon={ScanSearch} label="Search everything" count={null} active={false} onClick={onOpenSearch} />
            <NavItem collapsed={collapsed} icon={Hash} label="Channels" count={null} active={false} onClick={() => onOpenChannels()} />
            <NavItem collapsed={collapsed} icon={Contact} label="Directory" count={null} active={false} onClick={onOpenDirectory} />
          </div>

          <NavHeading collapsed={collapsed}>Workspace</NavHeading>
          <div className="space-y-0.5">
            {me.desk === "customer" && (
              <NavItem collapsed={collapsed} icon={Building2} label="Customers" count={null} active={false} onClick={onOpenCustomers} />
            )}
            <NavItem collapsed={collapsed} icon={Siren} label="Incidents" count={null} active={false} onClick={onOpenIncidents} />
            <NavItem collapsed={collapsed} icon={BookOpen} label="Knowledge" count={null} active={false} onClick={onOpenKnowledge} />
            {can(me, "reports.view") && <NavItem collapsed={collapsed} icon={ChartColumn} label="Reports" count={null} active={false} onClick={onOpenReports} />}
            {canOpenSettings(me) && (
              <NavItem collapsed={collapsed} icon={SettingsIcon} label="Settings" count={null} active={false} onClick={() => onOpenSettings()} />
            )}
          </div>
        </div>

        <div
          className={`mt-4 flex items-center rounded-2xl border border-line bg-surface shadow-card ${
            collapsed ? "flex-col gap-1 p-1.5" : "gap-2.5 p-2.5"
          }`}
        >
          <span title={collapsed ? me.display_name : undefined} className="grid size-9 shrink-0 place-items-center rounded-xl bg-ink text-xs font-semibold tracking-tight text-white">
            <span aria-hidden="true">{initialsOf(me.display_name)}</span>
          </span>
          {!collapsed && (
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold leading-tight">{me.display_name}</p>
              <p className="mt-0.5 truncate text-xs text-muted">{me.role_name}</p>
            </div>
          )}
          <IconButton label="Notification preferences" onClick={() => setShowPreferences(true)} className={railIcon}>
            <Bell size={16} />
          </IconButton>
          <IconButton label="Sign out" onClick={() => void onSignOut()} className={railIcon}>
            <LogOut size={16} />
          </IconButton>
        </div>
      </nav>

      <section
        aria-label="Conversations"
        className={`${PANEL} w-full shrink-0 flex-col md:flex md:w-80 ${selectedId ? "hidden" : "flex"}`}
      >
        <header className="px-5 pb-4 pt-6">
          <p className="text-[11px] font-semibold uppercase tracking-[0.09em] text-muted">
            {filter.kind === "search" ? "Search" : filter.kind === "team" ? "Team queue" : "Inbox"}
          </p>
          <div className="mt-1 flex items-center justify-between gap-3">
            <h1 className="truncate text-[1.5rem] font-semibold leading-tight tracking-[-0.025em]">{heading}</h1>
            {tickets && (
              <span className="inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full bg-stage px-2 text-xs font-semibold tabular-nums text-muted">
                {tickets.length}
              </span>
            )}
          </div>
          <p className="mt-1 text-[13px] text-muted">
            {filter.kind === "search" ? "Includes resolved tickets" : "Sorted by next response due"}
          </p>
          <label className="mt-4 flex h-10 items-center gap-2.5 rounded-full border border-transparent bg-stage px-4 transition-colors focus-within:border-line-strong focus-within:bg-surface">
            <Search size={15} className="shrink-0 text-muted" aria-hidden="true" />
            <input
              type="search"
              value={searchText}
              onChange={(event) => setSearchText(event.target.value)}
              placeholder="Search tickets or references"
              aria-label="Search tickets"
              className="bare w-full min-w-0 bg-transparent text-[14px] outline-none placeholder:text-muted"
            />
          </label>
        </header>
        <ul className="quiet-scroll flex-1 space-y-1 overflow-y-auto border-t border-line px-3 py-3">
          {tickets === null && (
            <li className="py-6">
              <Loading />
            </li>
          )}
          {tickets?.length === 0 && (
            <li className="px-2 py-4">
              <EmptyState
                icon={filter.kind === "search" ? Search : CircleCheck}
                tone={filter.kind === "search" ? "muted" : "good"}
                title={filter.kind === "search" ? "No tickets match." : "Nothing here. This queue is clear."}
              />
            </li>
          )}
          {tickets?.map((ticket) => (
            <TicketRow
              key={ticket.id}
              ticket={ticket}
              selected={ticket.id === selectedId}
              onSelect={() => setSelectedId(ticket.id)}
            />
          ))}
        </ul>
        {(pages.length > 0 || nextCursor) && <nav aria-label="Inbox pages" className="flex justify-between gap-2 border-t border-line px-4 py-3">
          <button className={`${pillButton} h-8 px-3.5 text-[13px] disabled:opacity-40`} disabled={!pages.length} onClick={() => {setNextCursor(null); setTickets(null); setPages(p => p.slice(0,-1));}}>Previous page</button>
          <button className={`${pillButton} h-8 px-3.5 text-[13px] disabled:opacity-40`} disabled={!nextCursor} onClick={() => {if (nextCursor) {setTickets(null); setNextCursor(null); setPages(p => [...p,nextCursor]);}}}>Next page</button>
        </nav>}
      </section>

      <div className={`${PANEL} min-w-0 flex-1 ${selectedId ? "flex" : "hidden md:flex"}`}>
        {selectedId && detail ? (
          <Conversation
            key={detail.id}
            me={me}
            paused={me.billing.paused || !can(me, "requests.work")}
            readOnlyRole={!can(me, "requests.work")}
            ticket={detail}
            members={members}
            teams={counts?.teams ?? []}
            savedReplies={savedReplies}
            articles={articles}
            others={(presence[detail.id] ?? []).filter((viewer) => viewer.membership_id !== me.membership_id)}
            onBack={() => {
              setSelectedId(null);
              setDetail(null);
            }}
            onOpenChannel={(channelId, threadId) => onOpenChannels(channelId, threadId)}
            onSend={(body, visibility, files, replyToId) =>
              act(
                () => api.postMessage(detail.id, body, visibility, files, replyToId),
                visibility === "public"
                  ? { title: "Reply sent", detail: `To ${detail.customer_name ?? detail.customer_email ?? "the customer"}` }
                  : { title: "Note added", detail: "Only your team can see it" },
              )
            }
            onClaim={() => act(() => api.claim(detail.id), { title: "Assigned to you", detail: detail.reference })}
            onAssign={(change) => act(() => api.assign(detail.id, change), { title: "Ownership updated", detail: detail.reference })}
            onResolve={(reason) => act(() => api.resolve(detail.id, reason), { title: "Marked resolved", detail: detail.reference })}
            onRedact={(messageId) => act(() => api.redact(detail.id, messageId), { title: "Message redacted", detail: "Its text has been removed for good" })}
            onErase={() => act(() => api.eraseContact(detail.contact_id), { title: "Customer data erased" })}
            onTask={(work, title) => act(work, { title, detail: detail.reference })}
            onSetField={(field, value) =>
              act(() => api.setTicketFields(detail.id, { [field.key]: value }), {
                title: value === null ? `${field.label} cleared` : `${field.label} updated`,
                detail: detail.reference,
              })
            }
            onSaveReply={async (title, body) => {
              try {
                const created = await api.createSavedReply(title, body);
                setSavedReplies((current) => [...current, created].sort((x, y) => x.title.localeCompare(y.title)));
                setError(null);
                toast.success("Saved reply added", { detail: title });
              } catch (caught) {
                handleError(caught);
              }
            }}
          />
        ) : !selectedId && me.role === "admin" && counts?.all_open === 0 && filter.kind === "view" ? (
          <Welcome me={me} onOpenSettings={() => onOpenSettings("applications")} onSendSample={() => act(() => api.sendTestTicket())} />
        ) : (
          <div className="grid flex-1 place-items-center p-8 text-center">
            {selectedId ? (
              <Loading />
            ) : (
              <div className="flex flex-col items-center">
                <IconTile icon={MessageSquare} tone="plain" size="lg" />
                <p className="mt-5 text-lg font-semibold tracking-tight">Select a conversation</p>
                <p className="mx-auto mt-1.5 max-w-xs text-[14px] leading-relaxed text-muted">
                  Its timeline and the facts your application verified appear here.
                </p>
              </div>
            )}
          </div>
        )}
      </div>
      </div>
    </div>
  );
}

/**
 * A line across the top of the desk when the plan needs someone's attention.
 * Silent for a workspace that is paid up or early in its trial.
 */
function BillingNotice({ me, onChoosePlan }: { me: Me; onChoosePlan: () => void }) {
  const { state, trial_days_left: days } = me.billing;
  const message =
    state === "trialing" && days <= 5
      ? `Your free trial ends ${days <= 1 ? "today" : `in ${days} days`}.`
      : state === "trial_ended"
        ? "Your free trial has ended, so the desk is paused. You can still read everything; replies start again with a plan."
        : state === "past_due"
          ? "Your last payment did not go through. Nothing is paused while it is tried again."
          : state === "cancelled"
            ? "This workspace has no plan, so the desk is paused. You can still read everything; replies start again with a plan."
            : null;
  if (!message) return null;
  const urgent = state !== "trialing";
  return (
    <div
      role="status"
      className={`flex shrink-0 flex-wrap items-center justify-center gap-x-3 gap-y-1.5 rounded-2xl px-5 py-3 text-center text-[13px] ${
        urgent ? "bg-ink text-white" : "bg-primary-soft text-primary-ink"
      }`}
    >
      <span className="font-medium">{message}</span>
      {me.role === "admin" ? (
        <button
          onClick={onChoosePlan}
          className={`rounded-full px-3 py-1 text-xs font-semibold transition-colors ${
            urgent ? "bg-primary text-on-primary hover:bg-primary-hover focus-visible:outline-white" : "bg-ink text-white hover:bg-ink/85"
          }`}
        >
          {state === "past_due" ? "Open billing" : "Choose a plan"}
        </button>
      ) : (
        <span className={urgent ? "text-white/70" : ""}>Ask an administrator to choose a plan.</span>
      )}
    </div>
  );
}

/** What an administrator sees while the workspace has no open requests: the three ways to get one. */
function Welcome(props: { me: Me; onOpenSettings: (section?: SettingsSection) => void; onSendSample: () => Promise<void> }) {
  const employeeSteps: { icon: LucideIcon; title: string; detail: string; action: ReactNode }[] = [
    {
      icon: UsersRound,
      title: "Add your employees",
      detail: "The people who can ask for help, and the manager who approves for each of them.",
      action: (
        <button onClick={() => props.onOpenSettings("employees")} className={primaryPill}>
          Add employees
        </button>
      ),
    },
    {
      icon: Plug,
      title: "Shape your services",
      detail: "What employees can ask for, the questions each one asks, and the staff who handle it.",
      action: (
        <button onClick={() => props.onOpenSettings("services")} className={pillButton}>
          Open services
        </button>
      ),
    },
    {
      icon: LifeBuoy,
      title: "Visit the employee portal",
      detail: "Where your team asks for things and follows them. Managers approve there too.",
      action: (
        <a href={props.me.employee_portal_url ?? "#"} target="_blank" rel="noreferrer" className={pillButton}>
          Open portal
        </a>
      ),
    },
  ];
  const customerSteps: { icon: LucideIcon; title: string; detail: string; action: ReactNode }[] = [
    {
      icon: Send,
      title: "See a request arrive",
      detail: "Create a sample request and try assigning it, adding a note and replying. Nothing is sent to anyone.",
      action: (
        <button onClick={() => void props.onSendSample()} className={primaryPill}>
          Send a sample request
        </button>
      ),
    },
    {
      icon: Plug,
      title: "Connect your application",
      detail: "Create an API key and declare the facts your app will send with each request.",
      action: (
        <button onClick={() => props.onOpenSettings()} className={pillButton}>
          Open settings
        </button>
      ),
    },
    {
      icon: LifeBuoy,
      title: "Visit your help center",
      detail: "This is where your customers follow their requests. It is already live at your address.",
      action: (
        <a href={props.me.help_center_url} target="_blank" rel="noreferrer" className={pillButton}>
          Open help center
        </a>
      ),
    },
  ];
  const employeeDesk = props.me.desk === "employee";
  const steps = employeeDesk ? employeeSteps : customerSteps;
  return (
    <div className="quiet-scroll flex flex-1 items-center justify-center overflow-y-auto p-8">
      <div className="w-full max-w-2xl">
        <p className="text-[11px] font-semibold uppercase tracking-[0.09em] text-muted">Get started</p>
        <h2 className="mt-1 text-[1.75rem] font-semibold leading-tight tracking-[-0.03em]">
          {employeeDesk ? "Employee support is on" : `Welcome to ${props.me.workspace.name}`}
        </h2>
        <p className="mt-2 text-[15px] leading-relaxed text-muted">
          {employeeDesk ? "No employee requests yet. Here is how to get the desk ready." : "Your inbox is empty. Here is how to get your first request into it."}
        </p>
        <ol className={`mt-8 ${LIST_CARD}`}>
          {steps.map((step, index) => (
            <li key={step.title} className="flex flex-wrap items-center gap-4 px-6 py-5">
              <IconTile icon={step.icon} tone={index === 0 ? "primary" : "plain"} />
              <div className="min-w-0 flex-1 basis-56">
                <p className="text-[15px] font-semibold tracking-tight">{step.title}</p>
                <p className="mt-0.5 text-[14px] leading-relaxed text-muted">{step.detail}</p>
              </div>
              <div className="shrink-0">{step.action}</div>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

/** Moves between the workspace's two desks. Each has its own inbox, queues and requests. */
function DeskSwitch({ desk, collapsed }: { desk: Desk; collapsed: boolean }) {
  const go = (next: Desk) => {
    if (next === desk) return;
    chooseDesk(next);
    window.location.assign(DESK_HOME);
  };
  const options = [
    { id: "customer" as const, icon: Headset },
    { id: "employee" as const, icon: BriefcaseBusiness },
  ];
  if (collapsed) {
    const other = options.find((option) => option.id !== desk)!;
    return (
      <button
        onClick={() => go(other.id)}
        aria-label={`Switch to the ${DESK_LABEL[other.id].toLowerCase()} desk`}
        title={`Switch to ${DESK_LABEL[other.id]}`}
        className="mt-3 grid size-10 place-items-center rounded-xl bg-surface text-ink shadow-sm transition-colors hover:bg-canvas"
      >
        <other.icon size={17} aria-hidden="true" />
      </button>
    );
  }
  return (
    <div role="tablist" aria-label="Desk" className="mt-3 grid grid-cols-2 gap-1 rounded-full bg-ink/[0.06] p-1">
      {options.map((option) => (
        <button
          key={option.id}
          role="tab"
          aria-selected={desk === option.id}
          onClick={() => go(option.id)}
          className={`flex h-8 items-center justify-center gap-1.5 rounded-full text-xs font-semibold transition-colors ${
            desk === option.id ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink"
          }`}
        >
          <option.icon size={14} aria-hidden="true" />
          {DESK_LABEL[option.id]}
        </button>
      ))}
    </div>
  );
}

const WAITING_DOT = { team: "bg-primary-ink", customer: "bg-line-strong", third_party: "bg-note-ink" };

function TicketRow({ ticket, selected, onSelect }: { ticket: InboxTicket; selected: boolean; onSelect: () => void }) {
  const open = ticket.status === "open";
  const due = open ? dueLabel(ticket.next_response_due_at) : null;
  // Within the hour: worth a second look before it turns red.
  const soon = due && !due.overdue && ticket.next_response_due_at !== null && Date.parse(ticket.next_response_due_at) - Date.now() < 3_600_000;
  const customer = ticket.customer_name ?? ticket.customer_email ?? "Customer";
  const pressing = open && (ticket.priority === "urgent" || ticket.priority === "high");
  return (
    <li>
      <button
        onClick={onSelect}
        aria-current={selected ? "true" : undefined}
        className={`flex w-full items-center gap-3.5 rounded-2xl border px-3.5 py-3.5 text-left transition-colors ${
          selected ? "border-primary bg-primary-soft" : "border-transparent hover:bg-canvas"
        }`}
      >
        <Avatar name={customer} tone={selected ? "ink" : "plain"} size="lg" />
        <div className="min-w-0 flex-1">
          {/* Who, and how soon. */}
          <div className="flex items-center justify-between gap-3">
            <span className="truncate text-[13px] text-muted">{customer}</span>
            {due ? (
              <span
                className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                  due.overdue ? "bg-danger-soft text-danger" : soon ? "bg-note text-note-ink" : "bg-sunken text-muted"
                }`}
              >
                {due.text}
              </span>
            ) : (
              <span className="shrink-0 text-[11px] text-muted">{timeAgo(ticket.updated_at)}</span>
            )}
          </div>
          {/* What it is about: the one line that matters. */}
          <p className="mt-1 flex items-start gap-2">
            {pressing && <span className={`mt-1.5 size-2 shrink-0 rounded-full ${ticket.priority === "urgent" ? "bg-danger" : "bg-note-ink"}`} title={`${ticket.priority} priority`} aria-label={`${ticket.priority} priority`} />}
            <span className="line-clamp-2 text-[15px] font-semibold leading-snug tracking-tight">{ticket.subject}</span>
          </p>
          {/* Which queue, whose turn when it is not ours, and who has it. */}
          <div className="mt-2 flex items-center gap-2 text-xs text-muted">
            {ticket.team_name && (
              <span className="min-w-0 shrink">
                <QueueTag name={ticket.team_name} color={ticket.team_color} />
              </span>
            )}
            <span className="flex min-w-0 flex-1 items-center gap-1.5">
              {(!open || ticket.waiting_on !== "team") && (
                <>
                  <span className={`size-1.5 shrink-0 rounded-full ${open ? WAITING_DOT[ticket.waiting_on] : "bg-verified"}`} aria-hidden="true" />
                  <span className="truncate">{open ? WAITING_ON_LABEL[ticket.waiting_on] : "Resolved"}</span>
                </>
              )}
            </span>
            {ticket.assignee_name ? (
              <span className="flex shrink-0 items-center" title={`Assigned to ${ticket.assignee_name}`}>
                <span className="sr-only">Assigned to {ticket.assignee_name}</span>
                <Avatar name={ticket.assignee_name} tone="note" size="sm" />
              </span>
            ) : (
              <span className="grid size-7 shrink-0 place-items-center rounded-full border border-dashed border-line-strong text-[10px] text-muted" title="Unassigned">
                <span className="sr-only">Unassigned</span>
                <span aria-hidden="true">–</span>
              </span>
            )}
          </div>
        </div>
      </button>
    </li>
  );
}
