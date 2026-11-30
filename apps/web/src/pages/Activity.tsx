import { useLive } from "../lib/live.ts";
import { AlarmClock, ArrowLeft, AtSign, Bell, Check, Clock, Lock, MessageSquare, UserRoundCheck } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { NavItem, PageHeading, PANEL, RAIL, RailBrand } from "../components/Rail.tsx";
import { api, ApiError, type ActivityFilter, type ActivityItem, type Me } from "../lib/api.ts";
import { discovery, laterChoices } from "../lib/discovery.ts";
import { timeAgo } from "../lib/time.ts";
import { toast } from "../lib/toast.tsx";
import { pillButton, quietButton } from "../lib/ui.tsx";

// Activity: what needs this person's attention. Mentions, answers in
// conversations they are part of, requests handed to them, replies about to
// be late. Each line leads to the exact note, request or thread.

const FILTERS: { id: ActivityFilter; label: string }[] = [
  { id: "unread", label: "Unread" },
  { id: "all", label: "Everything" },
  { id: "mentions", label: "Mentions" },
  { id: "assigned", label: "Assigned and due" },
];
const ICON = { mention: AtSign, reply: MessageSquare, assigned: UserRoundCheck, escalation: Clock, reminder: AlarmClock };

/** "Amaka", "Amaka and Tunde", "Amaka and 2 others". */
function who(actors: string[]): string {
  if (actors.length === 0) return "";
  if (actors.length === 1) return actors[0]!;
  if (actors.length === 2) return `${actors[0]} and ${actors[1]}`;
  return `${actors[0]} and ${actors.length - 1} others`;
}

function headline(item: ActivityItem): string {
  const place = item.where?.type === "channel" ? `in #${item.where.channel_name}` : item.where?.type === "ticket" ? `on ${item.where.reference}` : "";
  const many = item.events > 1;
  if (item.kind === "reminder") {
    const about = item.where?.type === "ticket" ? item.where.reference : item.where?.type === "alert" || item.where?.type === "incident" ? item.where.title : item.where?.type === "channel" ? `a thread in #${item.where.channel_name}` : "something";
    return `You asked to be reminded of ${about}`;
  }
  if (item.where?.type === "alert") {
    return item.kind === "escalation" ? `Nobody has acknowledged an alert: ${item.where.title}` : `${who(item.actors) || "Someone"} gave you an alert: ${item.where.title}`;
  }
  if (item.where?.type === "incident") return `${who(item.actors) || "Someone"} made you the lead of an incident: ${item.where.title}`;
  switch (item.kind) {
    case "mention":
      return `${who(item.actors)} mentioned you ${place}${many ? `, with ${item.events - 1} more ${item.events === 2 ? "update" : "updates"}` : ""}`;
    case "reply":
      return `${who(item.actors)} ${many ? `added ${item.events} replies` : "replied"} ${place}`;
    case "assigned":
      return `${who(item.actors) || "Someone"} gave you ${item.where?.type === "ticket" ? item.where.reference : "a request"}`;
    default:
      return `A reply is due soon ${place}`;
  }
}

interface Props {
  me: Me;
  onBack: () => void;
  onOpenTicket: (ticketId: string, desk: string, messageId?: string | null) => void;
  onOpenThread: (channelId: string, threadId: string | null) => void;
  onOpenAlert: (alertId: string) => void;
  onOpenIncident: (incidentId: string) => void;
  onSessionExpired: () => void;
  onChanged: () => void;
}

export function Activity({ me, onBack, onOpenTicket, onOpenThread, onOpenAlert, onOpenIncident, onSessionExpired, onChanged }: Props) {
  const [filter, setFilter] = useState<ActivityFilter>("unread");
  const [items, setItems] = useState<ActivityItem[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  // The line whose "remind me" choices are showing.
  const [putting, setPutting] = useState<string | null>(null);

  const fail = useCallback(
    (error: unknown) => {
      if (error instanceof ApiError && error.status === 401) onSessionExpired();
      else toast.error(error instanceof Error && error.message ? error.message : "Something went wrong.");
    },
    [onSessionExpired],
  );
  const load = useCallback(
    () =>
      api.activity(filter).then((result) => {
        setItems(result.items);
        setNext(result.next);
      }, fail),
    [filter, fail],
  );
  useEffect(() => {
    setItems(null);
    void load();
    const timer = window.setInterval(() => !document.hidden && void load(), 60_000);
    return () => window.clearInterval(timer);
  }, [load]);
  useLive(["activity"], () => !document.hidden && void load());

  const changed = () => {
    void load();
    onChanged();
  };
  const mark = (ids: string[], unread = false) => api.readActivity({ ids, unread }).then(changed, fail);

  function open(item: ActivityItem) {
    if (!item.where) return;
    if (!item.read) void api.readActivity({ ids: [item.id] }).then(onChanged, () => undefined);
    if (item.where.type === "ticket") onOpenTicket(item.where.ticket_id, item.where.desk, item.where.message_id);
    else if (item.where.type === "alert") onOpenAlert(item.where.alert_id);
    else if (item.where.type === "incident") onOpenIncident(item.where.incident_id);
    else onOpenThread(item.where.channel_id, item.where.thread_id);
  }

  return (
    <div className="flex h-full gap-3 overflow-hidden bg-surface p-3 text-sm">
      <nav aria-label="Activity" className={`${RAIL} hidden w-60 p-4 md:flex`}>
        <RailBrand title={me.workspace.name} subtitle="Activity" />
        <div className="mt-6 space-y-1">
          {FILTERS.map((entry) => (
            <NavItem key={entry.id} icon={entry.id === "mentions" ? AtSign : entry.id === "assigned" ? UserRoundCheck : Bell} label={entry.label} count={null} active={filter === entry.id} onClick={() => setFilter(entry.id)} />
          ))}
        </div>
        <div className="mt-auto">
          <NavItem icon={ArrowLeft} label="Back to inbox" count={null} active={false} onClick={onBack} />
        </div>
      </nav>

      <div className={`${PANEL} quiet-scroll min-w-0 flex-1 overflow-y-auto`}>
        <div className="mx-auto max-w-3xl px-5 py-8 sm:px-10 sm:py-12">
          <button onClick={onBack} className={`${pillButton} mb-6 md:hidden`}>
            <ArrowLeft size={15} aria-hidden="true" />
            Inbox
          </button>
          <PageHeading trail="Activity" title="What needs you">
            Mentions, answers in conversations you are part of, requests and alerts handed to you, and replies about to be late. What your
            systems are reporting is under Alerts.
          </PageHeading>

          {/* On a small screen the filters are here, since the side panel is not. */}
          <div role="tablist" aria-label="Show" className="mb-4 flex flex-wrap gap-1.5 md:hidden">
            {FILTERS.map((entry) => (
              <button key={entry.id} role="tab" aria-selected={filter === entry.id} onClick={() => setFilter(entry.id)} className={`h-9 rounded-full border px-3.5 font-medium ${filter === entry.id ? "border-ink bg-ink text-white" : "border-line-strong"}`}>
                {entry.label}
              </button>
            ))}
          </div>

          <div className="mb-3 flex items-center justify-between gap-3">
            <p className="text-muted">{items === null ? "Loading…" : items.length === 0 ? "" : `${items.length}${next ? "+" : ""} ${items.length === 1 ? "item" : "items"}`}</p>
            {items && items.some((item) => !item.read) && (
              <button type="button" className={pillButton} onClick={() => void api.readActivity({ all: true }).then(changed, fail)}>
                <Check size={14} aria-hidden="true" />
                Mark all read
              </button>
            )}
          </div>

          {items !== null && items.length === 0 && (
            <div className="rounded-3xl border border-line px-6 py-14 text-center">
              <span className="mx-auto grid size-12 place-items-center rounded-2xl bg-stage">
                <Bell size={20} aria-hidden="true" />
              </span>
              <p className="mt-4 text-lg font-medium tracking-tight">{filter === "unread" ? "You are up to date" : "Nothing here"}</p>
              <p className="mt-1 text-muted">{filter === "unread" ? "When a teammate mentions you or answers you, it shows here." : "Nothing matches this filter yet."}</p>
            </div>
          )}

          <ul className="space-y-2">
            {items?.map((item) => {
              const Icon = ICON[item.kind];
              return (
                <li key={item.id} className={`group flex items-start gap-3 rounded-2xl border px-4 py-3.5 ${item.read ? "border-line bg-surface" : "border-primary/60 bg-primary-soft/40"}`}>
                  <span className={`mt-0.5 grid size-8 shrink-0 place-items-center rounded-xl ${item.kind === "escalation" ? "bg-note text-note-ink" : "bg-surface text-ink"} border border-line`}>
                    <Icon size={15} aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1">
                    {item.accessible ? (
                      <button type="button" onClick={() => open(item)} className="block w-full text-left">
                        <span className={`block leading-snug ${item.read ? "" : "font-semibold"}`}>{headline(item)}</span>
                        {item.where?.type === "ticket" && <span className="mt-0.5 block truncate text-muted">{item.where.subject}</span>}
                        {item.note && <span className="mt-1 block rounded-lg bg-note px-2.5 py-1.5 text-note-ink">{item.note}</span>}
                        {item.excerpt && <span className="mt-1 block truncate rounded-lg bg-canvas px-2.5 py-1.5 text-muted">{item.excerpt}</span>}
                      </button>
                    ) : (
                      <p className="flex items-center gap-2 text-muted">
                        <Lock size={14} className="shrink-0" aria-hidden="true" />
                        You no longer have access to what this was about.
                      </p>
                    )}
                    <p className="mt-1.5 text-xs text-muted">{timeAgo(item.updated_at)}</p>
                    {putting === item.id && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {laterChoices().map((choice) => (
                          <button
                            key={choice.label}
                            type="button"
                            className={pillButton}
                            onClick={() =>
                              void discovery.snooze(item.id, choice.at.toISOString()).then(() => {
                                toast.success(`It will come back ${choice.label.toLowerCase()}`);
                                setPutting(null);
                                changed();
                              }, fail)
                            }
                          >
                            {choice.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  {item.accessible && !item.read && (
                    <button type="button" className={`${quietButton} shrink-0`} aria-expanded={putting === item.id} title="Put it aside and be reminded later. Nothing about the request changes." onClick={() => setPutting(putting === item.id ? null : item.id)}>
                      <AlarmClock size={13} aria-hidden="true" />
                      Later
                    </button>
                  )}
                  <button type="button" className={`${quietButton} shrink-0`} onClick={() => void mark([item.id], item.read)}>
                    {item.read ? "Mark unread" : "Mark read"}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </div>
  );
}
