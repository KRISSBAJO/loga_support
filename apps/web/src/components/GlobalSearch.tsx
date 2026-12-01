import {
  AtSign, BellRing, BookOpen, Building2, CalendarDays, ChartColumn, Clock, Contact, CornerDownLeft, FileText, Hash, Inbox, Loader2, MessageSquareText, Paperclip,
  Search, Settings as SettingsIcon, Siren, SlidersHorizontal, TriangleAlert, UserRound, Users, X, type LucideIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { api, type Me } from "../lib/api.ts";
import { discovery, type SearchHit, type SearchType } from "../lib/discovery.ts";

// One search over the whole desk, from anywhere: Ctrl+K (⌘K on a Mac), or any
// search button. As the person types it looks through what they can open
// (requests and what was said on them, channels, incidents, alerts, articles
// and files), their teammates, customers and organizations, and the desk's own
// pages and settings. Before anything is typed it offers what they opened last.

const OPEN_EVENT = "logarelay:open-search";
const RECENT_KEY = "logarelay.search.recent";
const MAX_RECENT = 6;

/** Opens the search box, from a button anywhere in the desk. */
export function openGlobalSearch(): void {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

/** The keys that open it, as this computer writes them. */
export const SEARCH_SHORTCUT = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl K";

/** Somewhere the search can take a person. Kept small, so the last few can be remembered on this device. */
export type Destination =
  | { kind: "request"; ticket_id: string; desk: string; message_id?: string | null }
  | { kind: "thread"; channel_id: string; thread_id?: string | null }
  | { kind: "incident"; incident_id: string }
  | { kind: "alert"; alert_id: string }
  | { kind: "article"; article_id: string }
  | { kind: "person"; membership_id: string; you: boolean }
  | { kind: "organization"; organization_id: string }
  | { kind: "screen"; screen: string }
  | { kind: "settings"; section: string }
  | { kind: "search"; query: string };

interface Item {
  key: string;
  icon: LucideIcon;
  title: string;
  subtitle?: string | null;
  /** The words around a match, with the match between « and ». */
  snippet?: string | null;
  to: Destination;
}
interface Group {
  label: string;
  items: Item[];
}

/** The desk's own places, offered by name. */
const SCREENS: { screen: string; label: string; words: string; icon: LucideIcon }[] = [
  { screen: "inbox", label: "Inbox", words: "requests tickets queue open mine unassigned", icon: Inbox },
  { screen: "activity", label: "Activity", words: "mentions notifications replies inbox", icon: AtSign },
  { screen: "calendar", label: "Calendar", words: "due on call rota schedule away holidays", icon: CalendarDays },
  { screen: "alerts", label: "Alerts", words: "monitoring firing pages", icon: BellRing },
  { screen: "incidents", label: "Incidents", words: "outage status", icon: Siren },
  { screen: "channels", label: "Channels", words: "chat messages direct dm talk", icon: Hash },
  { screen: "directory", label: "Directory", words: "people team who", icon: Contact },
  { screen: "customers", label: "Customers", words: "organizations companies contacts", icon: Building2 },
  { screen: "views", label: "Views", words: "saved lists reminders", icon: SlidersHorizontal },
  { screen: "knowledge", label: "Knowledge", words: "articles help center docs", icon: BookOpen },
  { screen: "reports", label: "Reports", words: "metrics analytics numbers", icon: ChartColumn },
  { screen: "search", label: "Search everything", words: "find filters", icon: Search },
];

const HIT_ICON: Record<SearchType, LucideIcon> = {
  requests: Inbox,
  conversations: MessageSquareText,
  channels: Hash,
  incidents: Siren,
  alerts: TriangleAlert,
  articles: FileText,
  files: Paperclip,
};
const HIT_GROUP: Record<SearchType, string> = {
  requests: "Requests",
  conversations: "Said on requests",
  channels: "In channels",
  incidents: "Incidents",
  alerts: "Alerts",
  articles: "Articles",
  files: "Files",
};

function readRecent(): Item[] {
  try {
    const stored = JSON.parse(window.localStorage.getItem(RECENT_KEY) ?? "[]") as Omit<Item, "icon">[];
    return Array.isArray(stored) ? stored.map((item) => ({ ...item, icon: Clock })) : [];
  } catch {
    return [];
  }
}
function remember(item: Item): void {
  try {
    const { icon: _icon, snippet: _snippet, ...kept } = item;
    const rest = readRecent().filter((entry) => entry.key !== item.key).map(({ icon: _i, ...entry }) => entry);
    window.localStorage.setItem(RECENT_KEY, JSON.stringify([kept, ...rest].slice(0, MAX_RECENT)));
  } catch {
    // Remembering is a convenience.
  }
}

const hitTo = (hit: SearchHit): Destination =>
  hit.open.kind === "request"
    ? { kind: "request", ticket_id: hit.open.ticket_id, desk: hit.open.desk, message_id: hit.open.message_id ?? null }
    : hit.open.kind === "thread"
      ? { kind: "thread", channel_id: hit.open.channel_id, thread_id: hit.open.thread_id }
      : hit.open.kind === "incident"
        ? { kind: "incident", incident_id: hit.open.incident_id }
        : hit.open.kind === "alert"
          ? { kind: "alert", alert_id: hit.open.alert_id }
          : { kind: "article", article_id: hit.open.article_id };

/** «match» shown as a highlighted word. */
function Snippet({ text }: { text: string }): ReactNode {
  return text.split(/(«[^»]*»)/).map((part, index) =>
    part.startsWith("«") ? (
      <mark key={index} className="rounded-sm bg-primary-soft text-primary-ink">
        {part.slice(1, -1)}
      </mark>
    ) : (
      <span key={index}>{part}</span>
    ),
  );
}

export function GlobalSearch(props: { me: Me; settingsSections: { id: string; label: string }[]; onGo: (to: Destination) => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<{ hits: SearchHit[]; quick: Awaited<ReturnType<typeof api.quickFind>> | null } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const asked = useRef(0);
  const q = text.trim();

  // Ctrl+K or ⌘K anywhere, and "/" when not typing. Buttons ask through an event.
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      const typing = event.target instanceof HTMLElement && (event.target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(event.target.tagName));
      if ((event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey)) || (event.key === "/" && !typing && !event.metaKey && !event.ctrlKey)) {
        event.preventDefault();
        setOpen((current) => !current || event.key === "/");
      }
    };
    const onAsk = () => setOpen(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener(OPEN_EVENT, onAsk);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(OPEN_EVENT, onAsk);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    setText("");
    setFound(null);
    setActive(0);
    window.setTimeout(() => input.current?.focus(), 0);
  }, [open]);

  // Searches a moment after typing stops. An answer to an earlier question is dropped.
  useEffect(() => {
    if (!open || q.length < 2) {
      setFound(null);
      setBusy(false);
      return;
    }
    const turn = (asked.current += 1);
    setBusy(true);
    const timer = window.setTimeout(() => {
      Promise.all([discovery.search(q).catch(() => null), api.quickFind(q).catch(() => null)]).then(([search, quick]) => {
        if (asked.current !== turn) return;
        setFound({ hits: search?.results ?? [], quick });
        setBusy(false);
        setActive(0);
      });
    }, 200);
    return () => window.clearTimeout(timer);
  }, [q, open]);

  const groups = useMemo<Group[]>(() => {
    const needle = q.toLowerCase();
    const places: (Item & { words: string })[] = [
      ...SCREENS.map((screen) => ({
        key: `screen:${screen.screen}`,
        icon: screen.icon,
        title: screen.label,
        subtitle: "Go to",
        to: { kind: "screen" as const, screen: screen.screen },
        words: `${screen.label} ${screen.words}`.toLowerCase(),
      })),
      ...props.settingsSections.map((section) => ({
        key: `settings:${section.id}`,
        icon: SettingsIcon,
        title: section.label,
        subtitle: "Settings",
        to: { kind: "settings" as const, section: section.id },
        words: `${section.label} settings`.toLowerCase(),
      })),
    ];
    if (!needle) {
      const recent = readRecent();
      return [
        ...(recent.length ? [{ label: "Recent", items: recent }] : []),
        { label: "Go to", items: places.filter((place) => place.to.kind === "screen").slice(0, 8) },
      ];
    }
    const out: Group[] = [];
    const matchedPlaces = places.filter((place) => place.words.includes(needle)).slice(0, 5);
    if (matchedPlaces.length) out.push({ label: "Go to", items: matchedPlaces });
    const quick = found?.quick;
    if (quick?.people.length) {
      out.push({
        label: "People",
        items: quick.people.map((person) => ({
          key: `person:${person.id}`,
          icon: UserRound,
          title: person.you ? `${person.name} (you)` : person.name,
          subtitle: person.you ? "Your profile in the directory" : "Send a direct message",
          to: { kind: "person", membership_id: person.id, you: person.you },
        })),
      });
    }
    if (quick?.customers.length) {
      out.push({
        label: "Customers",
        items: quick.customers.map((customer) => ({
          key: `customer:${customer.id}`,
          icon: Users,
          title: customer.name ?? customer.email ?? "Customer",
          subtitle: `${customer.email ?? ""}${customer.email ? " · " : ""}latest request ${customer.reference}`,
          to: { kind: "request", ticket_id: customer.ticket_id, desk: customer.desk },
        })),
      });
    }
    const byType = new Map<SearchType, SearchHit[]>();
    for (const hit of found?.hits ?? []) byType.set(hit.type, [...(byType.get(hit.type) ?? []), hit]);
    for (const [type, hits] of byType) {
      out.push({
        label: HIT_GROUP[type],
        items: hits.slice(0, 5).map((hit) => ({ key: `hit:${hit.type}:${hit.id}`, icon: HIT_ICON[type], title: hit.title, subtitle: hit.context, snippet: hit.snippet, to: hitTo(hit) })),
      });
    }
    if (quick?.organizations.length) {
      out.push({
        label: "Organizations",
        items: quick.organizations.map((organization) => ({ key: `organization:${organization.id}`, icon: Building2, title: organization.name, subtitle: "Organization", to: { kind: "organization", organization_id: organization.id } })),
      });
    }
    if (q.length >= 2) out.push({ label: "", items: [{ key: "search-all", icon: Search, title: `See every result for “${q}”`, subtitle: "Search everything, with filters", to: { kind: "search", query: q } }] });
    return out;
  }, [q, found, props.settingsSections, props.me]);

  const flat = useMemo(() => groups.flatMap((group) => group.items), [groups]);
  const go = useCallback(
    (item: Item) => {
      if (item.to.kind !== "search" && item.key !== "search-all") remember(item);
      setOpen(false);
      props.onGo(item.to);
    },
    [props],
  );

  // Keeps the chosen line in view.
  useEffect(() => {
    list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((current) => Math.min(flat.length - 1, current + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((current) => Math.max(0, current - 1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      const item = flat[active];
      if (item) go(item);
    } else if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
    }
  };

  if (!open) return null;
  let index = -1;
  const searching = q.length >= 2 && busy;
  const nothing = q.length >= 2 && !busy && flat.length <= 1;
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center bg-ink/30 backdrop-blur-[3px] sm:px-4 sm:pt-[12vh]" onMouseDown={(event) => event.target === event.currentTarget && setOpen(false)}>
      <div role="dialog" aria-modal="true" aria-label="Search" className="flex h-full w-full flex-col overflow-hidden bg-surface shadow-2xl sm:h-auto sm:max-h-[70vh] sm:max-w-2xl sm:rounded-3xl sm:border sm:border-line">
        <div className="flex shrink-0 items-center gap-3 border-b border-line px-4 py-3 sm:px-5 sm:py-4">
          {searching ? <Loader2 size={18} className="shrink-0 animate-spin text-muted" aria-hidden="true" /> : <Search size={18} className="shrink-0 text-muted" aria-hidden="true" />}
          <input
            ref={input}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Search requests, people, customers, channels, settings…"
            className="h-9 min-w-0 flex-1 bg-transparent text-[16px] outline-none placeholder:text-muted"
            role="combobox"
            aria-expanded="true"
            aria-controls="global-search-results"
            aria-activedescendant={flat[active] ? `global-search-${active}` : undefined}
            autoComplete="off"
            spellCheck={false}
          />
          <kbd className="hidden shrink-0 rounded-md border border-line px-1.5 py-0.5 font-sans text-[11px] text-muted sm:block">Esc</kbd>
          <button type="button" onClick={() => setOpen(false)} className="grid size-9 shrink-0 place-items-center rounded-xl text-muted hover:bg-stage hover:text-ink sm:hidden" aria-label="Close the search">
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div ref={list} id="global-search-results" role="listbox" aria-label="Results" className="quiet-scroll min-h-0 flex-1 overflow-y-auto p-2">
          {q.length === 1 && <p className="px-3 py-6 text-center text-[13px] text-muted">Keep typing…</p>}
          {nothing && (
            <div className="px-4 py-8 text-center">
              <p className="font-semibold">Nothing found for “{q}”</p>
              <p className="mt-1 text-[13px] text-muted">Only what you can open is searched. Try fewer words, a request's reference, or someone's name.</p>
            </div>
          )}
          {groups.map((group) =>
            group.items.length === 0 ? null : (
              <div key={group.label || "all"} className="mb-1">
                {group.label && <p className="px-3 pb-1 pt-2.5 text-[11px] font-semibold uppercase tracking-[0.09em] text-muted">{group.label}</p>}
                {group.items.map((item) => {
                  index += 1;
                  const at = index;
                  const chosen = at === active;
                  return (
                    <button
                      key={item.key}
                      id={`global-search-${at}`}
                      data-index={at}
                      type="button"
                      role="option"
                      aria-selected={chosen}
                      onMouseMove={() => active !== at && setActive(at)}
                      onClick={() => go(item)}
                      className={`flex w-full items-start gap-3 rounded-xl px-3 py-2.5 text-left transition-colors ${chosen ? "bg-stage" : ""}`}
                    >
                      <span className={`mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg ${chosen ? "bg-ink text-white" : "bg-stage text-muted"}`} aria-hidden="true">
                        <item.icon size={15} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[14px] font-medium">{item.title}</span>
                        {item.snippet ? (
                          <span className="mt-0.5 line-clamp-2 block text-[13px] text-muted">
                            <Snippet text={item.snippet} />
                          </span>
                        ) : null}
                        {item.subtitle && <span className="mt-0.5 block truncate text-xs text-muted">{item.subtitle}</span>}
                      </span>
                      {chosen && <CornerDownLeft size={14} className="mt-2 hidden shrink-0 text-muted sm:block" aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            ),
          )}
        </div>

        <div className="hidden shrink-0 items-center gap-4 border-t border-line px-5 py-2.5 text-[11px] text-muted sm:flex">
          <span>
            <kbd className="font-sans font-semibold">↑ ↓</kbd> to move
          </span>
          <span>
            <kbd className="font-sans font-semibold">Enter</kbd> to open
          </span>
          <span className="ml-auto">
            <kbd className="font-sans font-semibold">{SEARCH_SHORTCUT}</kbd> anywhere
          </span>
        </div>
      </div>
    </div>
  );
}
