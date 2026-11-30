import { ArrowLeft, BookOpen, FileText, Hash, Inbox, MessageSquareText, Paperclip, Search as SearchIcon, Siren, SlidersHorizontal, TriangleAlert, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Loading } from "../components/Loading.tsx";
import { NavItem, PANEL, RAIL, RailBrand } from "../components/Rail.tsx";
import { api, ApiError, type Integration, type Me } from "../lib/api.ts";
import { discovery, SEARCH_TYPES, type SearchFilters, type SearchHit, type SearchResult, type SearchType } from "../lib/discovery.ts";
import { timeAgo } from "../lib/time.ts";
import { toast } from "../lib/toast.tsx";
import { fieldClass, pillButton, quietButton } from "../lib/ui.tsx";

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
    <span className="mt-1 block leading-snug text-muted">
      {parts.map((part, index) =>
        index % 2 === 1 ? (
          <mark key={index} className="rounded bg-primary-soft px-0.5 font-medium text-primary-ink">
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
}

export function Search({ me, onBack, onOpenTicket, onOpenThread, onOpenAlert, onOpenIncident, onOpenKnowledge, onSessionExpired }: Props) {
  const [text, setText] = useState("");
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

  return (
    <div className="flex h-full gap-3 overflow-hidden bg-surface p-3 text-sm">
      <nav aria-label="Search" className={`${RAIL} hidden w-60 p-4 md:flex`}>
        <RailBrand title={me.workspace.name} subtitle="Search" />
        <div className="mt-6 space-y-0.5">
          <NavItem icon={SearchIcon} label="Everything" count={found && !filters.type ? found.total : null} active={!filters.type} onClick={() => set({ type: undefined })} />
          {SEARCH_TYPES.map((type) => (
            <NavItem key={type} icon={KIND[type].icon} label={KIND[type].label} count={found?.counts[type] ?? null} active={filters.type === type} onClick={() => set({ type })} />
          ))}
        </div>
        <div className="mt-auto">
          <NavItem icon={ArrowLeft} label="Back to inbox" count={null} active={false} onClick={onBack} />
        </div>
      </nav>

      <div className={`${PANEL} quiet-scroll min-w-0 flex-1 overflow-y-auto`}>
        <div className="mx-auto max-w-3xl px-5 py-8 sm:px-10 sm:py-10">
          <button onClick={onBack} className={`${pillButton} mb-5 md:hidden`}>
            <ArrowLeft size={15} aria-hidden="true" />
            Inbox
          </button>

          <div className="flex items-center gap-2">
            <label className="relative min-w-0 flex-1">
              <span className="sr-only">Search the workspace</span>
              <SearchIcon size={17} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-muted" aria-hidden="true" />
              <input
                autoFocus
                className="h-12 w-full rounded-2xl border border-line-strong bg-surface pl-11 pr-4 text-[15px] shadow-card transition-shadow placeholder:text-muted focus:ring-4 focus:ring-primary/25"
                value={text}
                onChange={(event) => setText(event.target.value)}
                placeholder="A reference, a name, an error message, a file…"
              />
            </label>
            <button type="button" className={pillButton} aria-expanded={showFilters} onClick={() => setShowFilters(!showFilters)}>
              <SlidersHorizontal size={14} aria-hidden="true" />
              Filters{narrowed > 0 ? ` (${narrowed})` : ""}
            </button>
          </div>

          {/* On a small screen the kinds are here, since the side panel is not. */}
          <div role="tablist" aria-label="Kind" className="mt-3 flex flex-wrap gap-1.5 md:hidden">
            {([undefined, ...SEARCH_TYPES] as (SearchType | undefined)[]).map((type) => (
              <button key={type ?? "all"} role="tab" aria-selected={filters.type === type} onClick={() => set({ type })} className={`h-8 rounded-full border px-3 text-xs font-medium ${filters.type === type ? "border-ink bg-ink text-white" : "border-line-strong"}`}>
                {type ? KIND[type].label : "Everything"}
                {type && found?.counts[type] ? ` ${found.counts[type]}` : ""}
              </button>
            ))}
          </div>

          {showFilters && (
            <div className="mt-3 grid gap-3 rounded-2xl border border-line bg-canvas p-4 sm:grid-cols-2">
              <label className="font-medium">
                Queue
                <select className={`${fieldClass} mt-1.5`} value={filters.team_id ?? ""} onChange={(event) => set({ team_id: event.target.value || undefined })}>
                  <option value="">Any</option>
                  {teams.map((team) => (
                    <option key={team.id} value={team.id}>
                      {team.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="font-medium">
                Written by
                <select className={`${fieldClass} mt-1.5`} value={filters.author_id ?? ""} onChange={(event) => set({ author_id: event.target.value || undefined })}>
                  <option value="">Anyone</option>
                  {people.map((person) => (
                    <option key={person.id} value={person.id}>
                      {person.display_name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="font-medium">
                State
                <select className={`${fieldClass} mt-1.5`} value={filters.status ?? ""} onChange={(event) => set({ status: (event.target.value || undefined) as SearchFilters["status"] })}>
                  <option value="">Any</option>
                  <option value="open">Open or firing</option>
                  <option value="resolved">Resolved</option>
                </select>
              </label>
              {apps.length > 0 && (
                <label className="font-medium">
                  From the app
                  <select className={`${fieldClass} mt-1.5`} value={filters.app_id ?? ""} onChange={(event) => set({ app_id: event.target.value || undefined })}>
                    <option value="">Any</option>
                    {apps.map((app) => (
                      <option key={app.id} value={app.id}>
                        {app.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className="font-medium">
                From
                <input type="date" className={`${fieldClass} mt-1.5`} value={filters.from ?? ""} onChange={(event) => set({ from: event.target.value || undefined })} />
              </label>
              <label className="font-medium">
                Until
                <input type="date" className={`${fieldClass} mt-1.5`} value={filters.to ?? ""} onChange={(event) => set({ to: event.target.value || undefined })} />
              </label>
              {narrowed > 0 && (
                <button type="button" className={`${quietButton} justify-self-start`} onClick={() => setFilters({ type: filters.type })}>
                  Clear filters
                </button>
              )}
            </div>
          )}

          <div className="mt-6">
            {q.length < 2 && (
              <div className="rounded-3xl border border-line px-6 py-14 text-center">
                <span className="mx-auto grid size-12 place-items-center rounded-2xl bg-stage">
                  <SearchIcon size={20} aria-hidden="true" />
                </span>
                <p className="mt-4 text-lg font-medium tracking-tight">Search everything you can open</p>
                <p className="mx-auto mt-1 max-w-md leading-relaxed text-muted">
                  Requests and what was said on them, channels, incidents, alerts, articles and files. Requests, incidents and articles are searched on the desk you are working in.
                </p>
              </div>
            )}
            {q.length >= 2 && busy && !found && <Loading label="Searching" />}
            {q.length >= 2 && found && found.total === 0 && (
              <p className="rounded-2xl border border-dashed border-line-strong px-5 py-10 text-center text-muted">
                Nothing matches “{q}”{narrowed > 0 ? " with these filters" : ""}. Only what you are able to open is searched.
              </p>
            )}
            {found &&
              kinds.map((type) => {
                const hits = found.results.filter((hit) => hit.type === type);
                if (hits.length === 0) return null;
                const total = found.counts[type] ?? hits.length;
                const Icon = KIND[type].icon;
                return (
                  <section key={type} className={`mb-7 ${busy ? "opacity-60" : ""}`}>
                    <h2 className="mb-2 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">
                      <Icon size={13} aria-hidden="true" />
                      {KIND[type].label}
                      <span className="font-normal normal-case tracking-normal">{total}</span>
                    </h2>
                    <ul className="overflow-hidden rounded-2xl border border-line">
                      {hits.map((hit) => (
                        <li key={`${hit.type}-${hit.id}`} className="border-t border-line first:border-t-0">
                          <button type="button" onClick={() => open(hit)} className="flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-canvas">
                            <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg bg-sunken text-muted">{type === "files" ? <FileText size={15} aria-hidden="true" /> : <Icon size={15} aria-hidden="true" />}</span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate font-semibold">{hit.title}</span>
                              {hit.snippet && <Snippet text={hit.snippet} />}
                              <span className="mt-1 block truncate text-xs text-muted">
                                {hit.context}
                                {hit.context ? " · " : ""}
                                {timeAgo(hit.at)}
                              </span>
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                    {!filters.type && total > hits.length && (
                      <button type="button" className={`${quietButton} mt-1.5`} onClick={() => set({ type })}>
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
