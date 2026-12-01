import { useLive } from "../lib/live.ts";
import { AlarmClock, ArrowLeft, AtSign, Bell, Check, Clock, Lock, MessageSquare, UserRoundCheck } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { DESK_PAGE, DESK_ROW, DESK_ROW_UNREAD, DeskHeader, FilterChips, LIST_CARD, Meta, RowTile, Toolbar } from "../components/DeskKit.tsx";
import { NavHeading, NavItem, PANEL, RAIL, RailBrand } from "../components/Rail.tsx";
import { EmptyState, StatusPill } from "../components/SettingsKit.tsx";
import { api, ApiError, type ActivityFilter, type ActivityItem, type Me } from "../lib/api.ts";
import { discovery, laterChoices } from "../lib/discovery.ts";
import { timeAgo } from "../lib/time.ts";
import { toast } from "../lib/toast.tsx";
import { pillButton, quietButton } from "../lib/ui.tsx";
import { PhoneBar, usePhoneNav } from "../components/PhoneNav.tsx";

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
  // A direct message: who wrote, and how many times.
  if (item.where?.type === "channel" && item.where.direct && item.kind !== "reminder") {
    return many ? `${who(item.actors)} sent you ${item.events} messages` : `${who(item.actors)} sent you a message`;
  }
  if (item.kind === "reminder") {
    const about = item.where?.type === "ticket" ? item.where.reference : item.where?.type === "alert" || item.where?.type === "incident" ? item.where.title : item.where?.type === "channel" ? (item.where.direct ? `your conversation with ${item.where.channel_name}` : `a thread in #${item.where.channel_name}`) : "something";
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

  const unread = items?.filter((item) => !item.read).length ?? 0;

  const phone = usePhoneNav();
  return (
    <div className={`flex h-full gap-3 overflow-hidden bg-surface p-3 text-sm ${phone.page}`}>
      <PhoneBar nav={phone} title="Activity" subtitle={me.workspace.name} />
      <nav onClick={phone.onRailClick} aria-label="Activity" className={`${RAIL} ${phone.rail} w-60 p-4`}>
        <RailBrand title={me.workspace.name} subtitle="Activity" />
        <NavHeading>Show</NavHeading>
        <div className="space-y-0.5">
          {FILTERS.map((entry) => (
            <NavItem key={entry.id} icon={entry.id === "mentions" ? AtSign : entry.id === "assigned" ? UserRoundCheck : Bell} label={entry.label} count={null} active={filter === entry.id} onClick={() => setFilter(entry.id)} />
          ))}
        </div>
        <div className="mt-auto border-t border-line-strong/60 pt-3">
          <NavItem icon={ArrowLeft} label="Back to inbox" count={null} active={false} onClick={onBack} />
        </div>
      </nav>

      <div className={`${PANEL} quiet-scroll min-w-0 flex-1 overflow-y-auto`}>
        <div className={DESK_PAGE}>
          <button onClick={onBack} className={`${pillButton} mb-6 md:hidden`}>
            <ArrowLeft size={15} aria-hidden="true" />
            Inbox
          </button>
          <DeskHeader
            icon={Bell}
            eyebrow="Activity"
            title="What needs you"
            description="Mentions, answers in conversations you are part of, requests and alerts handed to you, and replies about to be late. What your systems are reporting is under Alerts."
          />

          {/* On a small screen the filters are here, since the side panel is not. */}
          <FilterChips label="Show" items={FILTERS} value={filter} onChange={setFilter} className="mb-5 md:hidden" />

          <Toolbar
            actions={
              unread > 0 && (
                <button type="button" className={pillButton} onClick={() => void api.readActivity({ all: true }).then(changed, fail)}>
                  <Check size={14} aria-hidden="true" />
                  Mark all read
                </button>
              )
            }
          >
            {items === null ? (
              "Loading…"
            ) : items.length === 0 ? null : (
              <>
                <span className="font-semibold text-ink">
                  {items.length}
                  {next ? "+" : ""} {items.length === 1 ? "item" : "items"}
                </span>
                {unread > 0 && filter !== "unread" && <StatusPill tone="primary">{unread} unread</StatusPill>}
              </>
            )}
          </Toolbar>

          {items !== null && items.length === 0 && (
            <EmptyState icon={filter === "unread" ? Check : Bell} tone={filter === "unread" ? "good" : "muted"} title={filter === "unread" ? "You are up to date" : "Nothing here"}>
              {filter === "unread" ? "When a teammate mentions you or answers you, it shows here." : "Nothing matches this filter yet."}
            </EmptyState>
          )}

          {items && items.length > 0 && (
            <ul className={LIST_CARD}>
              {items.map((item) => {
                const Icon = ICON[item.kind];
                return (
                  <li key={item.id} className={`group ${DESK_ROW} ${item.read ? "" : DESK_ROW_UNREAD}`}>
                    <RowTile icon={Icon} tone={item.kind === "escalation" ? "warn" : item.read ? "plain" : "primary"} />
                    <div className="min-w-0 flex-1">
                      {item.accessible ? (
                        <button type="button" onClick={() => open(item)} className="block w-full text-left">
                          <span className={`block text-[15px] leading-snug tracking-tight ${item.read ? "text-ink/85" : "font-semibold text-ink"}`}>{headline(item)}</span>
                          {item.where?.type === "ticket" && <span className="mt-0.5 block truncate text-[13px] text-muted">{item.where.subject}</span>}
                          {item.note && <span className="mt-2 block rounded-xl bg-note px-3 py-2 text-[13px] leading-relaxed text-note-ink">{item.note}</span>}
                          {item.excerpt && <span className="mt-2 block truncate border-l-2 border-line-strong pl-3 text-[13px] text-muted">{item.excerpt}</span>}
                        </button>
                      ) : (
                        <p className="flex items-center gap-2 text-[13px] text-muted">
                          <Lock size={14} className="shrink-0" aria-hidden="true" />
                          You no longer have access to what this was about.
                        </p>
                      )}
                      <Meta>
                        {[
                          !item.read && (
                            <span className="inline-flex items-center gap-1.5 font-semibold text-primary-ink">
                              <span className="size-1.5 rounded-full bg-primary" aria-hidden="true" />
                              New
                            </span>
                          ),
                          timeAgo(item.updated_at),
                        ]}
                      </Meta>
                      {putting === item.id && (
                        <div className="mt-3 flex flex-wrap items-center gap-1.5">
                          <span className="mr-1 text-[11px] font-semibold uppercase tracking-[0.09em] text-muted">Remind me</span>
                          {laterChoices().map((choice) => (
                            <button
                              key={choice.label}
                              type="button"
                              className="inline-flex h-8 items-center rounded-full border border-line-strong bg-surface px-3 text-xs font-medium transition-colors hover:bg-canvas"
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
                    <div className="flex shrink-0 flex-col items-end gap-1 sm:flex-row sm:items-center">
                      {item.accessible && !item.read && (
                        <button type="button" className={quietButton} aria-expanded={putting === item.id} title="Put it aside and be reminded later. Nothing about the request changes." onClick={() => setPutting(putting === item.id ? null : item.id)}>
                          <AlarmClock size={13} aria-hidden="true" />
                          Later
                        </button>
                      )}
                      <button type="button" className={quietButton} onClick={() => void mark([item.id], item.read)}>
                        {item.read ? "Mark unread" : "Mark read"}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
