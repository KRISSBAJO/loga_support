import { ArrowLeft, BookOpen, FileText, Hash, Inbox, MessageSquareText, Paperclip, Search as SearchIcon, Siren, SlidersHorizontal, TriangleAlert, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { DESK_PAGE, DESK_ROW, DeskHeader, FilterChips, LIST_CARD, Meta, RowTile, Toolbar } from "../components/DeskKit.tsx";
import { Loading } from "../components/Loading.tsx";
import { NavHeading, NavItem, PANEL, RAIL, RailBrand } from "../components/Rail.tsx";
import { EmptyState, FIELD_LABEL, SETTINGS_CARD } from "../components/SettingsKit.tsx";
import { api, ApiError, type Integration, type Me } from "../lib/api.ts";
import { discovery, SEARCH_TYPES, type SearchFilters, type SearchHit, type SearchResult, type SearchType } from "../lib/discovery.ts";
import { timeAgo } from "../lib/time.ts";
import { toast } from "../lib/toast.tsx";
import { fieldClass, pillButton, quietButton } from "../lib/ui.tsx";
import { PhoneBar, usePhoneNav } from "../components/PhoneNav.tsx";

// One search over everything a person can open: requests and what was said on
// them, channels, incidents, alerts, articles and files. Each result opens at
// the exact place that matched.

const KIND: Record<SearchType, { label: string; icon: LucideIcon }> = {
  requests: { label: "Requests", icon: Inbox },
  conversations: { label: "Replies and notes", icon: MessageSquareText },
  channels: { label: "Channels", icon: Hash },
  incidents: { label: "Incidents", icon: Siren },
  alerts: { label: "Alerts", icon: TriangleAlert },
  articles: { label: "Articles", icon: BookOpen },
  files: { label: "Files", icon: Paperclip },
};

/** A snippet with the matched words marked. */
function Snippet({ text }: { text: string }) {
  const parts = text.split(/[«»]/);
  return (
    <span className="mt-1 line-clamp-2 block text-[13px] leading-relaxed text-muted">
      {parts.map((part, index) =>
        index % 2 === 1 ? (
          <mark key={index} className="rounded-md bg-primary-soft px-1 py-px font-semibold text-primary-ink">
            {part}
          </mark>
        ) : (
          part
        ),
      )}
    </span>
  );
}

interface Props {
  me: Me;
  onBack: () => void;
  onOpenTicket: (ticketId: string, desk: string, messageId?: string | null) => void;
  onOpenThread: (channelId: string, threadId: string | null) => void;
  onOpenAlert: (alertId: string) => void;
  onOpenIncident: (incidentId: string) => void;
  onOpenKnowledge: () => void;
  onSessionExpired: () => void;
  /** What to search for on arrival, from the global search box. */
  initialQuery?: string;
}

export function Search({ me, onBack, onOpenTicket, onOpenThread, onOpenAlert, onOpenIncident, onOpenKnowledge, onSessionExpired, initialQuery }: Props) {
  const [text, setText] = useState(initialQuery ?? "");
  const [filters, setFilters] = useState<SearchFilters>({});
  const [showFilters, setShowFilters] = useState(false);
  const [found, setFound] = useState<SearchResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [teams, setTeams] = useState<{ id: string; name: string }[]>([]);
  const [people, setPeople] = useState<{ id: string; display_name: string }[]>([]);
  const [apps, setApps] = useState<Integration[]>([]);
  const asked = useRef(0);
  const q = text.trim();

  const fail = useCallback(
    (error: unknown) => {
      if (error instanceof ApiError && error.status === 401) onSessionExpired();
      else toast.error(error instanceof Error && error.message ? error.message : "Something went wrong.");
    },
    [onSessionExpired],
  );
  useEffect(() => {
    void api.counts().then((counts) => setTeams(counts.teams), () => undefined);
    void api.members().then((result) => setPeople(result.members), () => undefined);
    // Only those who manage integrations can list them; for everyone else the filter is simply not offered.
    void api.integrations().then((result) => setApps(result.integrations), () => undefined);
  }, []);

  // Searches as the person types, a moment after they stop. An answer to an earlier question is dropped.
  useEffect(() => {
    if (q.length < 2) {
      setFound(null);
      return;
    }
    const turn = (asked.current += 1);
    setBusy(true);
    const timer = window.setTimeout(() => {
      discovery.search(q, filters).then(
        (result) => {
          if (asked.current !== turn) return;
          setFound(result);
          setBusy(false);
        },
        (error: unknown) => {
          if (asked.current !== turn) return;
          setBusy(false);
          fail(error);
        },
      );
    }, 220);
    return () => window.clearTimeout(timer);
  }, [q, filters, fail]);

  function open(hit: SearchHit) {
    if (hit.open.kind === "request") onOpenTicket(hit.open.ticket_id, hit.open.desk, hit.open.message_id ?? null);
    else if (hit.open.kind === "thread") onOpenThread(hit.open.channel_id, hit.open.thread_id);
    else if (hit.open.kind === "alert") onOpenAlert(hit.open.alert_id);
    else if (hit.open.kind === "incident") onOpenIncident(hit.open.incident_id);
    else onOpenKnowledge();
  }
  const set = (change: Partial<SearchFilters>) => setFilters((current) => ({ ...current, ...change }));
  const narrowed = Object.entries(filters).filter(([name, value]) => name !== "type" && value).length;
  const kinds = filters.type ? [filters.type] : SEARCH_TYPES;
  // The kinds as chips, for a small screen where the side panel is not shown.
  const kindChips: { id: SearchType | "all"; label: string; count: number | null }[] = [
    { id: "all", label: "Everything", count: null },
    ...SEARCH_TYPES.map((type) => ({ id: type, label: KIND[type].label, count: found?.counts[type] || null })),
  ];

  const phone = usePhoneNav();
  return (
    <div className={`flex h-full gap-3 overflow-hidden bg-surface p-3 text-sm ${phone.page}`}>
      <PhoneBar nav={phone} title="Search everything" subtitle={me.workspace.name} />
      <nav onClick={phone.onRailClick} aria-label="Search" className={`${RAIL} ${phone.rail} w-60 p-4`}>
        <RailBrand title={me.workspace.name} subtitle="Search" />
        <NavHeading>Look in</NavHeading>
        <div className="space-y-0.5">
          <NavItem icon={SearchIcon} label="Everything" count={found && !filters.type ? found.total : null} active={!filters.type} onClick={() => set({ type: undefined })} />
          {SEARCH_TYPES.map((type) => (
            <NavItem key={type} icon={KIND[type].icon} label={KIND[type].label} count={found?.counts[type] ?? null} active={filters.type === type} onClick={() => set({ type })} />
          ))}
        </div>
        <div className="mt-auto border-t border-line-strong/60 pt-3">
          <NavItem icon={ArrowLeft} label="Back to inbox" count={null} active={false} onClick={onBack} />
        </div>
      </nav>

      <div className={`${PANEL} quiet-scroll min-w-0 flex-1 overflow-y-auto`}>
        <div className={DESK_PAGE}>
          <button onClick={onBack} className={`${pillButton} mb-5 md:hidden`}>
            <ArrowLeft size={15} aria-hidden="true" />
            Inbox
          </button>

          <DeskHeader
            icon={SearchIcon}
            eyebrow="Search"
            title="Find anything"
            description="Requests and what was said on them, channels, incidents, alerts, articles and files. Each result opens at the place that matched."
          />

          <div className="flex items-center gap-2.5">
            <label className="relative min-w-0 flex-1">
              <span className="sr-only">Search the workspace</span>
              <SearchIcon size={18} className="pointer-events-none absolute left-5 top-1/2 -translate-y-1/2 text-muted" aria-hidden="true" />
              <input
                autoFocus
                className="h-14 w-full rounded-2xl border border-line-strong bg-surface pl-12 pr-4 text-[16px] shadow-card transition-shadow placeholder:text-muted focus:ring-4 focus:ring-primary/20"
                value={text}
                onChange={(event) => setText(event.target.value)}
                placeholder="A reference, a name, an error message, a file…"
              />
            </label>
            <button type="button" className={`${pillButton} h-11 ${showFilters || narrowed > 0 ? "border-ink" : ""}`} aria-expanded={showFilters} onClick={() => setShowFilters(!showFilters)}>
              <SlidersHorizontal size={14} aria-hidden="true" />
              Filters{narrowed > 0 ? ` (${narrowed})` : ""}
            </button>
          </div>

          {/* On a small screen the kinds are here, since the side panel is not. */}
          <FilterChips label="Kind" items={kindChips} value={filters.type ?? "all"} onChange={(id) => set({ type: id === "all" ? undefined : id })} className="mt-4 md:hidden" />

          {showFilters && (
            <div className={`${SETTINGS_CARD} mt-4 px-6 py-5`}>
              <div className="mb-4 flex min-h-8 items-center justify-between gap-3">
                <p className={`${FIELD_LABEL} flex items-center gap-2`}>
                  <SlidersHorizontal size={13} aria-hidden="true" />
                  Narrow the search
                </p>
                {narrowed > 0 && (
                  <button type="button" className={quietButton} onClick={() => setFilters({ type: filters.type })}>
                    Clear filters
                  </button>
                )}
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block">
                  <span className={FIELD_LABEL}>Queue</span>
                  <select className={`${fieldClass} mt-2`} value={filters.team_id ?? ""} onChange={(event) => set({ team_id: event.target.value || undefined })}>
                    <option value="">Any</option>
                    {teams.map((team) => (
                      <option key={team.id} value={team.id}>
                        {team.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block">
                  <span className={FIELD_LABEL}>Written by</span>
                  <select className={`${fieldClass} mt-2`} value={filters.author_id ?? ""} onChange={(event) => set({ author_id: event.target.value || undefined })}>
                    <option value="">Anyone</option>
                    {people.map((person) => (
                      <option key={person.id} value={person.id}>
                        {person.display_name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block">
                  <span className={FIELD_LABEL}>State</span>
                  <select className={`${fieldClass} mt-2`} value={filters.status ?? ""} onChange={(event) => set({ status: (event.target.value || undefined) as SearchFilters["status"] })}>
                    <option value="">Any</option>
                    <option value="open">Open or firing</option>
                    <option value="resolved">Resolved</option>
                  </select>
                </label>
                {apps.length > 0 && (
                  <label className="block">
                    <span className={FIELD_LABEL}>From the app</span>
                    <select className={`${fieldClass} mt-2`} value={filters.app_id ?? ""} onChange={(event) => set({ app_id: event.target.value || undefined })}>
                      <option value="">Any</option>
                      {apps.map((app) => (
                        <option key={app.id} value={app.id}>
                          {app.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label className="block">
                  <span className={FIELD_LABEL}>From</span>
                  <input type="date" className={`${fieldClass} mt-2`} value={filters.from ?? ""} onChange={(event) => set({ from: event.target.value || undefined })} />
                </label>
                <label className="block">
                  <span className={FIELD_LABEL}>Until</span>
                  <input type="date" className={`${fieldClass} mt-2`} value={filters.to ?? ""} onChange={(event) => set({ to: event.target.value || undefined })} />
                </label>
              </div>
            </div>
          )}

          <div className="mt-8">
            {q.length < 2 && (
              <EmptyState icon={SearchIcon} title="Search everything you can open">
                Requests and what was said on them, channels, incidents, alerts, articles and files. Requests, incidents and articles are searched on the desk you are working in.
              </EmptyState>
            )}
            {q.length >= 2 && busy && !found && <Loading label="Searching" />}
            {q.length >= 2 && found && found.total === 0 && (
              <EmptyState icon={SearchIcon} title={`Nothing matches “${q}”${narrowed > 0 ? " with these filters" : ""}`}>
                Only what you are able to open is searched.
              </EmptyState>
            )}
            {q.length >= 2 && found && found.total > 0 && (
              <Toolbar>
                <span className="font-semibold text-ink">
                  {found.total} {found.total === 1 ? "result" : "results"}
                </span>
                <span>for “{q}”</span>
              </Toolbar>
            )}
            {found &&
              kinds.map((type) => {
                const hits = found.results.filter((hit) => hit.type === type);
                if (hits.length === 0) return null;
                const total = found.counts[type] ?? hits.length;
                const Icon = KIND[type].icon;
                return (
                  <section key={type} className={`mb-8 transition-opacity ${busy ? "opacity-60" : ""}`}>
                    <h2 className="mb-2.5 flex items-center gap-2 px-1 text-[11px] font-semibold uppercase tracking-[0.09em] text-muted">
                      <Icon size={13} aria-hidden="true" />
                      {KIND[type].label}
                      <span className="rounded-full bg-stage px-2 py-0.5 font-semibold normal-case tracking-normal tabular-nums">{total}</span>
                    </h2>
                    <ul className={LIST_CARD}>
                      {hits.map((hit) => (
                        <li key={`${hit.type}-${hit.id}`}>
                          <button type="button" onClick={() => open(hit)} className={`${DESK_ROW} w-full text-left`}>
                            <RowTile icon={type === "files" ? FileText : Icon} />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-[15px] font-semibold tracking-tight">{hit.title}</span>
                              {hit.snippet && <Snippet text={hit.snippet} />}
                              <Meta>{[hit.context && <span className="max-w-full truncate">{hit.context}</span>, timeAgo(hit.at)]}</Meta>
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                    {!filters.type && total > hits.length && (
                      <button type="button" className={`${quietButton} mt-2`} onClick={() => set({ type })}>
                        See all {total} in {KIND[type].label.toLowerCase()}
                      </button>
                    )}
                  </section>
                );
              })}
          </div>
        </div>
      </div>
    </div>
  );
}
