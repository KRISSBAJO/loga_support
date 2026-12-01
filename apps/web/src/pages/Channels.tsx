import { Archive, ArrowLeft, ArrowUp, AtSign, Video, Bell, BellOff, CheckCircle2, ChevronRight, Eye, Hash, Inbox, Link2Off, Lock, MessageSquare, MessagesSquare, Pencil, Pin, PinOff, Plus, Siren, SmilePlus, Trash2, Sparkles, TriangleAlert, UserRound, UsersRound, X, type LucideIcon } from "lucide-react";
import { Loading } from "../components/Loading.tsx";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { AlertCard, AppAvatar, AppBadge } from "../components/AlertCard.tsx";
import { CatchUpPanel, DraftArticle, RemindMe } from "../components/Handoff.tsx";
import { NavHeading, NavItem, PANEL, RAIL, RailBrand } from "../components/Rail.tsx";
import { EmptyState, Field, FIELD_LABEL, FormPage, IconTile, SectionHeading, StatusPill } from "../components/SettingsKit.tsx";
import { api, ApiError, can, type Channel, type ChannelDetail, type ChannelNotify, type ChannelPost, type Me, type PostReaction, type RecordPreview } from "../lib/api.ts";
import { MentionArea, MentionText, plainMentions, withMentions, type Mentionable } from "../lib/mentions.tsx";
import { discovery } from "../lib/discovery.ts";
import { useLive } from "../lib/live.ts";
import { startCallAndJoin, useCallsEnabled } from "../lib/calls.ts";
import { PATVERO_LOGO } from "./settings/VideoCalls.tsx";
import { clockTime, dayLabel, hourTime, sameDay, timeAgo } from "../lib/time.ts";
import { toast } from "../lib/toast.tsx";
import { darkPill, fieldClass, initialsOf, pillButton, primaryPill, quietButton } from "../lib/ui.tsx";

// Channels: where a team talks. A list of channels, the posts of the one that
// is open, and a thread beside them. On a small screen these are one at a
// time, each with a way back.

/** A quiet line where the composer would be, saying why it is not. */
const NOTICE = "flex items-center gap-3 rounded-2xl bg-stage px-4 py-3.5 text-[13px] leading-relaxed text-muted";
// The server says when a channel moves. This is only for a connection that has quietly gone.
const REFRESH_MS = 30_000;

interface Props {
  me: Me;
  /** A channel, and optionally a thread in it, to open on. */
  opening?: { channelId: string; threadId?: string | null } | undefined;
  onBack: () => void;
  onOpenTicket: (ticketId: string, desk: string) => void;
  onOpenAlert: (alertId: string) => void;
  onSessionExpired: () => void;
}

/** A request or incident a post points at: its details for those who may see it, and a closed door for those who may not. */
function RecordCard({ record, onOpenTicket }: { record: RecordPreview; onOpenTicket: Props["onOpenTicket"] }) {
  if (!record.visible) {
    return (
      <p className="mt-2 flex max-w-md items-center gap-3 rounded-2xl border border-dashed border-line-strong px-3.5 py-2.5 text-[13px] text-muted">
        <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-stage" aria-hidden="true">
          <Lock size={14} />
        </span>
        A {record.type === "ticket" ? "request" : "incident"} you do not have access to.
      </p>
    );
  }
  if (record.type === "incident") {
    return (
      <p className="mt-2 flex max-w-md items-center gap-3 rounded-2xl border border-line bg-surface px-3.5 py-2.5 shadow-card">
        <IconTile icon={Siren} tone="danger" size="sm" />
        <span className="min-w-0">
          <span className="block truncate font-semibold">{record.title}</span>
          <span className="block text-xs text-muted">Incident · {record.status}</span>
        </span>
      </p>
    );
  }
  return (
    <button type="button" onClick={() => onOpenTicket(record.id, record.desk)} className="group/record mt-2 flex w-full max-w-md items-center gap-3 rounded-2xl border border-line bg-surface px-3.5 py-2.5 text-left shadow-card transition-colors hover:border-line-strong">
      <IconTile icon={Inbox} tone="primary" size="sm" />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-semibold">{record.subject}</span>
        <span className="block text-xs text-muted">
          <span className="font-mono">{record.reference}</span> · {record.status}
        </span>
      </span>
      <ChevronRight size={15} className="shrink-0 text-muted transition-transform group-hover/record:translate-x-0.5" aria-hidden="true" />
    </button>
  );
}

function Composer(props: { people: Mentionable[]; placeholder: string; label: string; disabled?: boolean; onSend: (body: string) => Promise<void> }) {
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<Mentionable[]>([]);
  const [busy, setBusy] = useState(false);
  async function send() {
    const body = withMentions(text.trim(), picked);
    if (!body || busy) return;
    setBusy(true);
    try {
      await props.onSend(body);
      setText("");
      setPicked([]);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        void send();
      }}
      className="rounded-2xl border border-line-strong bg-surface shadow-card transition-shadow focus-within:border-ink/30 focus-within:ring-4 focus-within:ring-primary/25"
    >
      <div className="min-w-0 px-1.5 pt-1.5">
        <MentionArea
          label={props.label}
          value={text}
          onChange={setText}
          people={props.people}
          picked={picked}
          onPicked={setPicked}
          onSubmit={() => void send()}
          placeholder={props.placeholder}
          rows={2}
          disabled={props.disabled}
          className="bare block w-full resize-none bg-transparent px-2 py-1.5 leading-relaxed outline-none placeholder:text-muted disabled:opacity-60"
        />
      </div>
      <div className="flex items-center gap-2 px-3 pb-2 pt-0.5">
        <p className="min-w-0 flex-1 truncate text-[11px] text-muted">
          <kbd className="rounded border border-line bg-canvas px-1 font-sans">@</kbd> to mention
          <span className="hidden sm:inline">
            {" · "}
            <kbd className="rounded border border-line bg-canvas px-1 font-sans">Ctrl</kbd> <kbd className="rounded border border-line bg-canvas px-1 font-sans">Enter</kbd> to send
          </span>
        </p>
        <button
          type="submit"
          disabled={busy || props.disabled || !text.trim()}
          aria-label="Send"
          title="Send"
          className="grid size-8 shrink-0 place-items-center rounded-full bg-ink text-white transition-all hover:scale-105 disabled:scale-100 disabled:bg-sunken disabled:text-muted"
        >
          <ArrowUp size={16} strokeWidth={2.5} aria-hidden="true" />
        </button>
      </div>
    </form>
  );
}

// A person's initials on a colour of their own, so who is speaking can be told at a glance.
const HUES: [string, string][] = [
  ["#ede9fe", "#5b21b6"],
  ["#dbeafe", "#1e40af"],
  ["#dcfce7", "#166534"],
  ["#fef3c7", "#92400e"],
  ["#fce7f3", "#9d174d"],
  ["#cffafe", "#155e75"],
  ["#ffedd5", "#9a3412"],
];
function PersonAvatar({ name, small }: { name: string | null; small?: boolean }) {
  let sum = 0;
  for (const letter of name ?? "") sum = (sum * 31 + letter.charCodeAt(0)) % 997;
  const [background, color] = HUES[sum % HUES.length]!;
  return (
    <span aria-hidden="true" style={{ background, color }} className={`grid shrink-0 place-items-center font-semibold tracking-tight ${small ? "size-6 rounded-lg text-[10px]" : "size-9 rounded-[11px] text-xs"}`}>
      {initialsOf(name)}
    </span>
  );
}

/** Something that happened to an alert, said in its thread: a small line, not a message. */
const HAPPENED: Record<string, { icon: LucideIcon; tone: string }> = {
  resolved: { icon: CheckCircle2, tone: "bg-verified-soft text-verified" },
  reopened: { icon: Siren, tone: "bg-danger-soft text-danger" },
  fired: { icon: Siren, tone: "bg-danger-soft text-danger" },
  acknowledged: { icon: Eye, tone: "bg-primary-soft text-primary-ink" },
  assigned: { icon: UserRound, tone: "bg-primary-soft text-primary-ink" },
  escalated: { icon: TriangleAlert, tone: "bg-note text-note-ink" },
  incident: { icon: Siren, tone: "bg-sunken text-ink" },
};

/** Whether a post reads as a continuation of the one before it: same person, minutes apart, nothing special about either. */
function follows(post: ChannelPost, before: ChannelPost | undefined): boolean {
  if (!before || post.alert || before.alert || post.deleted || before.deleted || post.app_event || before.app_event) return false;
  if (post.author_id === null || post.author_id !== before.author_id) return false;
  return Date.parse(post.created_at) - Date.parse(before.created_at) < 5 * 60_000;
}

function DayDivider({ iso }: { iso: string }) {
  return (
    <div className="sticky top-0 z-10 my-4 flex items-center gap-3 px-2" role="separator" aria-label={dayLabel(iso)}>
      <span className="h-px flex-1 bg-line" />
      <span className="rounded-full border border-line bg-surface px-3.5 py-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted shadow-sm">{dayLabel(iso)}</span>
      <span className="h-px flex-1 bg-line" />
    </div>
  );
}

/** A call started here: who and when, and the way in. The call itself is in Patvero. */
function CallCard({ call }: { call: NonNullable<ChannelPost["call"]> }) {
  return (
    <div className="mt-2 flex max-w-md flex-wrap items-center gap-3 rounded-2xl border border-line bg-surface p-3 shadow-card">
      <img src={PATVERO_LOGO} alt="" className="size-10 shrink-0 rounded-xl border border-line p-0.5" />
      <div className="min-w-0 flex-1 basis-40">
        <p className="truncate text-[14px] font-semibold">{call.title}</p>
        <p className="text-xs text-muted">
          Call on Patvero · started {timeAgo(call.started_at)}
          {call.invited > 0 ? ` · ${call.invited} invited` : ""}
        </p>
      </div>
      <a href={call.join_url} target="_blank" rel="noreferrer" className={primaryPill}>
        <Video size={14} aria-hidden="true" />
        Join call
      </a>
    </div>
  );
}

/** The reactions offered at a click. Any emoji can be sent through the API; these cover nearly everything people say with one. */
const QUICK_REACTIONS = ["👍", "❤️", "🎉", "👀", "✅", "🙏"];

/** The reactions on a post, as chips: mine are marked, and who reacted shows on hover. */
function Reactions(props: { reactions: PostReaction[]; onToggle?: (emoji: string, on: boolean) => void }) {
  if (props.reactions.length === 0) return null;
  return (
    <div className="mt-1.5 flex flex-wrap gap-1.5">
      {props.reactions.map((reaction) => (
        <button
          key={reaction.emoji}
          type="button"
          disabled={!props.onToggle}
          onClick={() => props.onToggle?.(reaction.emoji, !reaction.mine)}
          title={reaction.people.join(", ")}
          aria-label={`${reaction.emoji} ${reaction.count}: ${reaction.people.join(", ")}${reaction.mine ? ". Yours: click to take it back" : ""}`}
          aria-pressed={reaction.mine}
          className={`inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[13px] tabular-nums transition-colors disabled:cursor-default ${
            reaction.mine ? "border-primary bg-primary-soft text-primary-ink" : "border-line bg-surface text-ink hover:border-line-strong"
          }`}
        >
          <span className="text-[15px] leading-none">{reaction.emoji}</span>
          <span className="text-xs font-semibold">{reaction.count}</span>
        </button>
      ))}
    </div>
  );
}

/** Changing my own post's words, in place. */
function EditPost(props: { post: ChannelPost; onDone: () => void; onFail: (error: unknown) => void }) {
  const [body, setBody] = useState(props.post.body ?? "");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!body.trim() || body === props.post.body) return props.onDone();
    setBusy(true);
    try {
      await api.editPost(props.post.id, { body: body.trim() });
      toast.success("Saved");
      props.onDone();
    } catch (error) {
      props.onFail(error);
      setBusy(false);
    }
  };
  return (
    <div className="mt-1">
      <textarea
        className={`${fieldClass} min-h-20 py-2 text-[15px] leading-[1.55]`}
        value={body}
        autoFocus
        maxLength={10_000}
        aria-label="Edit your post"
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") props.onDone();
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void save();
        }}
      />
      <div className="mt-2 flex items-center gap-2 text-xs text-muted">
        <button type="button" className={primaryPill} disabled={busy || !body.trim()} onClick={() => void save()}>
          Save
        </button>
        <button type="button" className={pillButton} onClick={props.onDone}>
          Cancel
        </button>
        <span className="hidden sm:inline">Ctrl+Enter to save, Esc to cancel</span>
      </div>
    </div>
  );
}

function Post(props: {
  post: ChannelPost;
  me: Me;
  inThread?: boolean;
  /** Carries on from the post above: the name and picture are not repeated. */
  grouped?: boolean;
  canModerate: boolean;
  onOpenThread?: () => void;
  onOpenTicket: Props["onOpenTicket"];
  onOpenAlert: Props["onOpenAlert"];
  onChanged: () => void;
  onFail: (error: unknown) => void;
}) {
  const { post, me, grouped } = props;
  const [editing, setEditing] = useState(false);
  const [picking, setPicking] = useState(false);
  // Sent by a connected app: its own name and picture, and a badge that says so.
  const fromApp = post.app !== null && post.author_id === null;
  const mine = post.author_id === me.membership_id;
  const who = fromApp ? post.app!.name : (post.author_name ?? "Someone");
  const act = (work: Promise<unknown>, said?: string) =>
    work.then(() => {
      if (said) toast.success(said);
      props.onChanged();
    }, props.onFail);

  // "Resolved.", "Acknowledged.", "Assigned to Kemi.": what happened, as one quiet line.
  const happened = !post.deleted && !post.alert && post.app_event ? HAPPENED[post.app_event] : undefined;
  if (happened) {
    return (
      <div id={`post-${post.id}`} className="px-3 py-1.5">
        <p className="flex items-center gap-3.5 text-[13px] text-muted">
          <span className="grid w-9 shrink-0 place-items-center">
            <span className={`grid size-6 place-items-center rounded-full ${happened.tone}`}>
              <happened.icon size={12} aria-hidden="true" />
            </span>
          </span>
          <span className="min-w-0">
            <span className="font-semibold text-ink">{who}</span> <span>{(post.body ?? "").replace(/\.$/, "")}</span>
            {post.via_slack && <span> · from Slack</span>}
            <span className="text-xs">
              {" · "}
              <time dateTime={post.created_at} title={clockTime(post.created_at)}>
                {hourTime(post.created_at)}
              </time>
            </span>
          </span>
        </p>
        {post.record && (
          <div className="ml-[3.125rem]">
            <RecordCard record={post.record} onOpenTicket={props.onOpenTicket} />
          </div>
        )}
      </div>
    );
  }

  const tool = "grid size-8 place-items-center rounded-lg text-muted transition-colors hover:bg-canvas hover:text-ink";
  const react = (emoji: string, on: boolean) => {
    setPicking(false);
    void api.reactToPost(post.id, emoji, on).then(props.onChanged, props.onFail);
  };
  return (
    <article id={`post-${post.id}`} className={`group relative flex items-start gap-3.5 rounded-2xl px-3 transition-colors hover:bg-canvas ${grouped ? "py-1" : "mt-1.5 pb-1.5 pt-2.5"}`}>
      {grouped ? (
        <time dateTime={post.created_at} className="w-9 shrink-0 pt-1 text-right text-[10px] tabular-nums text-muted opacity-0 group-hover:opacity-100">
          {hourTime(post.created_at).replace(/\s?[AP]M$/i, "")}
        </time>
      ) : fromApp ? (
        <AppAvatar app={post.app!} />
      ) : (
        <PersonAvatar name={post.author_name} />
      )}
      <div className="min-w-0 flex-1">
        {!grouped && (
          <header className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted">
            <span className="text-[15px] font-semibold leading-tight tracking-tight text-ink">{who}</span>
            {mine && <StatusPill tone="muted">you</StatusPill>}
            {fromApp && <AppBadge />}
            {post.via_slack && <span className="rounded-[5px] border border-line-strong px-1 py-px text-[9.5px] font-bold uppercase tracking-[0.06em]">Slack</span>}
            <time dateTime={post.created_at} title={clockTime(post.created_at)}>
              {hourTime(post.created_at)}
            </time>
            {post.edited_at && <span>edited</span>}
          </header>
        )}
        {post.pinned_at && (
          <p className="mt-1">
            <StatusPill tone="warn">
              <Pin size={11} aria-hidden="true" />
              Pinned
            </StatusPill>
          </p>
        )}
        {post.deleted ? (
          <p className="italic text-muted">This post was removed.</p>
        ) : post.alert ? (
          <AlertCard
            alert={post.alert}
            onOpen={() => props.onOpenAlert(post.alert!.id)}
            onAcknowledge={can(me, "incidents.manage") ? () => void act(api.acknowledgeAlert(post.alert!.id), "Acknowledged") : undefined}
          />
        ) : editing ? (
          <EditPost
            post={post}
            onFail={props.onFail}
            onDone={() => {
              setEditing(false);
              props.onChanged();
            }}
          />
        ) : (
          <p className="whitespace-pre-wrap break-words text-[15px] leading-[1.55]">
            <MentionText text={post.body ?? ""} me={me.membership_id} />
          </p>
        )}
        {post.call && <CallCard call={post.call} />}
        {post.record && (
          <div className="flex items-start gap-1.5">
            <div className="min-w-0 flex-1">
              <RecordCard record={post.record} onOpenTicket={props.onOpenTicket} />
            </div>
            {mine && !fromApp && (
              <button
                type="button"
                className={`${tool} mt-2 shrink-0 opacity-0 focus:opacity-100 group-hover:opacity-100`}
                aria-label="Take the link off this post"
                title="Take the link off this post"
                onClick={() => void act(api.editPost(post.id, post.record!.type === "ticket" ? { ticket_id: null } : { incident_id: null }), "Link removed")}
              >
                <Link2Off size={14} aria-hidden="true" />
              </button>
            )}
          </div>
        )}
        {!post.deleted && <Reactions reactions={post.reactions ?? []} onToggle={react} />}
        {!props.inThread && props.onOpenThread && post.reply_count > 0 && (
          <button type="button" onClick={props.onOpenThread} className="group/thread -ml-2 mt-1.5 inline-flex max-w-full items-center gap-2 rounded-xl border border-transparent px-2 py-1.5 text-xs transition-colors hover:border-line hover:bg-surface hover:shadow-card">
            <MessageSquare size={13} className="shrink-0 text-primary-ink" aria-hidden="true" />
            <span className="font-semibold text-primary-ink">
              {post.reply_count} {post.reply_count === 1 ? "reply" : "replies"}
            </span>
            {post.last_reply_at && <span className="truncate text-muted">last {timeAgo(post.last_reply_at)}</span>}
            <span className="hidden items-center text-muted group-hover/thread:inline-flex">
              View thread
              <ChevronRight size={12} aria-hidden="true" />
            </span>
          </button>
        )}
      </div>

      {/* What can be done with a post, kept out of the way until it is pointed at or reached by keyboard. */}
      {!post.deleted && !editing && (
        <div className={`absolute -top-3.5 right-3 z-10 flex rounded-xl border border-line bg-surface p-0.5 shadow-card transition-opacity focus-within:opacity-100 group-hover:opacity-100 ${picking ? "opacity-100" : "opacity-0"}`}>
          {picking ? (
            <span className="flex items-center" role="group" aria-label="React">
              {QUICK_REACTIONS.map((emoji) => {
                const had = post.reactions?.find((reaction) => reaction.emoji === emoji)?.mine ?? false;
                return (
                  <button key={emoji} type="button" className={`${tool} text-[17px] ${had ? "bg-primary-soft" : ""}`} aria-label={`React ${emoji}`} onClick={() => react(emoji, !had)}>
                    {emoji}
                  </button>
                );
              })}
              <button type="button" className={tool} aria-label="Close" onClick={() => setPicking(false)}>
                <X size={14} aria-hidden="true" />
              </button>
            </span>
          ) : (
            <button type="button" className={tool} aria-label="React" title="React" onClick={() => setPicking(true)}>
              <SmilePlus size={15} aria-hidden="true" />
            </button>
          )}
          {!picking && mine && !fromApp && !post.alert && (
            <button type="button" className={tool} aria-label="Edit" title="Edit" onClick={() => setEditing(true)}>
              <Pencil size={15} aria-hidden="true" />
            </button>
          )}
          {!picking && !props.inThread && props.onOpenThread && (
            <button type="button" className={tool} aria-label="Reply in thread" title="Reply in thread" onClick={props.onOpenThread}>
              <MessageSquare size={15} aria-hidden="true" />
            </button>
          )}
          {!picking && can(me, "requests.work") && (
            <button type="button" className={tool} aria-label={post.pinned_at ? "Unpin" : "Pin"} title={post.pinned_at ? "Unpin" : "Pin to the channel"} onClick={() => void act(api.pinPost(post.id, !post.pinned_at), post.pinned_at ? "Unpinned" : "Pinned")}>
              {post.pinned_at ? <PinOff size={15} aria-hidden="true" /> : <Pin size={15} aria-hidden="true" />}
            </button>
          )}
          {!picking && (mine || props.canModerate) && (
            <button
              type="button"
              className={`${tool} hover:bg-danger-soft hover:text-danger`}
              aria-label="Remove"
              title="Remove"
              onClick={() => {
                if (window.confirm("Remove this post? Its words are deleted for everyone.")) void act(api.deletePost(post.id), "Removed");
              }}
            >
              <Trash2 size={15} aria-hidden="true" />
            </button>
          )}
        </div>
      )}
    </article>
  );
}

export function Channels({ me, opening, onBack, onOpenTicket, onOpenAlert, onSessionExpired }: Props) {
  const [channels, setChannels] = useState<Channel[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(opening?.channelId ?? null);
  const [detail, setDetail] = useState<ChannelDetail | null>(null);
  const [posts, setPosts] = useState<{ posts: ChannelPost[]; pinned: ChannelPost[] } | null>(null);
  const [threadId, setThreadId] = useState<string | null>(opening?.threadId ?? null);
  const [thread, setThread] = useState<{ post: ChannelPost; replies: ChannelPost[] } | null>(null);
  const [creating, setCreating] = useState(false);
  const [messaging, setMessaging] = useState(false);
  const [showMembers, setShowMembers] = useState(false);
  const [catchingUp, setCatchingUp] = useState(false);
  const [people, setPeople] = useState<Mentionable[]>([]);
  const end = useRef<HTMLDivElement>(null);
  const canWrite = can(me, "requests.work");
  const callsOn = useCallsEnabled();
  const [calling, setCalling] = useState(false);

  const fail = useCallback(
    (error: unknown) => {
      if (error instanceof ApiError && error.status === 401) onSessionExpired();
      else toast.error(error instanceof Error && error.message ? error.message : "Something went wrong.");
    },
    [onSessionExpired],
  );

  const loadChannels = useCallback(() => api.channels().then((result) => setChannels(result.channels), fail), [fail]);
  const loadPosts = useCallback(
    (id: string, quiet = false) =>
      api.channelPosts(id).then(
        (result) => setPosts(result),
        (error: unknown) => {
          if (!quiet) fail(error);
        },
      ),
    [fail],
  );
  const loadThread = useCallback((id: string, quiet = false) => api.thread(id).then(setThread, (error: unknown) => (quiet ? undefined : fail(error))), [fail]);

  useEffect(() => {
    void loadChannels();
    Promise.all([api.members(), api.counts()]).then(([members, counts]) => {
      setPeople([
        ...members.members.filter((member) => member.id !== me.membership_id).map((member) => ({ kind: "member" as const, id: member.id, name: member.display_name })),
        ...counts.teams.map((team) => ({ kind: "team" as const, id: team.id, name: team.name })),
      ]);
    }, () => undefined);
  }, [loadChannels, me.membership_id]);

  // The open channel: its details and posts, kept fresh while it is on screen, and read as it is seen.
  useEffect(() => {
    setDetail(null);
    setPosts(null);
    setShowMembers(false);
    if (!openId) return;
    api.channel(openId).then(setDetail, (error: unknown) => {
      fail(error);
      setOpenId(null);
    });
    void loadPosts(openId).then(() => api.readChannel(openId).then(loadChannels, () => undefined));
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      void loadPosts(openId, true).then(() => api.readChannel(openId).then(loadChannels, () => undefined));
    }, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [openId, fail, loadPosts, loadChannels]);

  useEffect(() => {
    setThread(null);
    setCatchingUp(false);
    if (!threadId) return;
    void loadThread(threadId);
    // Opening a thread reads what the inbox said about it.
    api.readActivity({ thread_id: threadId }).catch(() => undefined);
    const timer = window.setInterval(() => !document.hidden && void loadThread(threadId, true), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [threadId, loadThread]);

  // Someone posted, somewhere in the workspace: read again what is on screen.
  useLive(["channels"], () => {
    if (document.hidden) return;
    void loadChannels();
    if (openId) void loadPosts(openId, true).then(() => api.readChannel(openId).then(loadChannels, () => undefined));
    if (threadId) void loadThread(threadId, true);
  });

  // Newest at the bottom, as a conversation reads.
  const ordered = useMemo(() => [...(posts?.posts ?? [])].reverse(), [posts]);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [ordered.length, openId]);

  const mine = channels?.filter((channel) => channel.my_role && channel.kind !== "direct") ?? [];
  const directs = channels?.filter((channel) => channel.kind === "direct") ?? [];
  const others = channels?.filter((channel) => !channel.my_role) ?? [];
  const isDirect = detail?.kind === "direct";
  /** What to call the open channel: #name, or the people in a direct conversation. */
  const title = detail ? (isDirect ? detail.label : `#${detail.name}`) : "";
  const openChannel = (id: string) => {
    setCreating(false);
    setMessaging(false);
    setThreadId(null);
    setOpenId(id);
  };
  const canModerate = me.role === "admin" || detail?.my_role === "owner";
  const refresh = () => {
    if (openId) void loadPosts(openId, true);
    if (threadId) void loadThread(threadId, true);
  };

  return (
    <div className="flex h-full gap-3 overflow-hidden bg-surface p-3 text-sm">
      {/* The list of channels. On a small screen it is the first thing shown, and gives way to the channel that is opened. */}
      <nav aria-label="Channels" className={`${RAIL} w-full p-4 md:flex md:w-64 ${openId || creating || messaging ? "hidden" : "flex"}`}>
        <RailBrand title={me.workspace.name} subtitle="Channels" />
        <div className="quiet-scroll -mx-1 min-h-0 flex-1 overflow-y-auto px-1 pb-2">
          <NavHeading action={canWrite ? { label: "New", onClick: () => setCreating(true) } : undefined}>Your channels</NavHeading>
          <div className="space-y-1">
            {channels === null && <Loading />}
            {channels !== null && mine.length === 0 && <p className="px-2.5 py-1 text-[13px] leading-relaxed text-muted">You are not in a channel yet.</p>}
            {mine.map((channel) => (
              <NavItem
                key={channel.id}
                icon={channel.visibility === "private" ? Lock : Hash}
                label={channel.name}
                count={channel.unread > 0 ? channel.unread : null}
                active={openId === channel.id}
                onClick={() => {
                  setCreating(false);
                  setThreadId(null);
                  setOpenId(channel.id);
                }}
              />
            ))}
          </div>
          <NavHeading
            action={
              canWrite
                ? {
                    label: "New",
                    onClick: () => {
                      setCreating(false);
                      setMessaging(true);
                    },
                  }
                : undefined
            }
          >
            Direct messages
          </NavHeading>
          <div className="space-y-1">
            {channels !== null && directs.length === 0 && <p className="px-2.5 py-1 text-[13px] leading-relaxed text-muted">Message someone, or a few people, privately.</p>}
            {directs.map((channel) => (
              <NavItem
                key={channel.id}
                icon={(channel.direct_with?.length ?? 1) > 1 ? UsersRound : UserRound}
                label={channel.label}
                count={channel.unread > 0 ? channel.unread : null}
                active={openId === channel.id}
                onClick={() => openChannel(channel.id)}
              />
            ))}
          </div>
          {others.length > 0 && (
            <>
              <NavHeading>Others you can join</NavHeading>
              <div className="space-y-1">
                {others.map((channel) => (
                  <NavItem
                    key={channel.id}
                    icon={Hash}
                    label={channel.name}
                    count={null}
                    active={openId === channel.id}
                    onClick={() => {
                      setCreating(false);
                      setThreadId(null);
                      setOpenId(channel.id);
                    }}
                  />
                ))}
              </div>
            </>
          )}
        </div>
        <div className="shrink-0 border-t border-line-strong/60 pt-3">
          <NavItem icon={ArrowLeft} label="Back to inbox" count={null} active={false} onClick={onBack} />
        </div>
      </nav>

      {messaging ? (
        <div className={`${PANEL} quiet-scroll min-w-0 flex-1 overflow-y-auto`}>
          <div className="mx-auto max-w-2xl px-5 py-8 sm:px-10 sm:py-10">
            <NewDirect
              people={people.filter((person) => person.kind === "member")}
              onBack={() => setMessaging(false)}
              onFail={fail}
              onOpened={(found) => {
                void loadChannels();
                openChannel(found.id);
              }}
            />
          </div>
        </div>
      ) : creating ? (
        <div className={`${PANEL} quiet-scroll min-w-0 flex-1 overflow-y-auto`}>
          <div className="mx-auto max-w-2xl px-5 py-8 sm:px-10 sm:py-10">
            <NewChannel
              people={people}
              onBack={() => setCreating(false)}
              onFail={fail}
              onCreated={(made) => {
                setCreating(false);
                void loadChannels();
                setOpenId(made.id);
                toast.success(`#${made.name} is ready`);
              }}
            />
          </div>
        </div>
      ) : !openId ? (
        <div className={`${PANEL} hidden min-w-0 flex-1 place-items-center md:grid`}>
          <div className="flex max-w-sm flex-col items-center px-6 text-center">
            <IconTile icon={MessagesSquare} tone="ink" size="lg" />
            <p className="mt-5 text-xl font-semibold tracking-tight">Choose a channel</p>
            <p className="mt-2 text-[14px] leading-relaxed text-muted">Channels are where your team talks: about a queue's work, something that crosses teams, or one incident.</p>
            {canWrite && (
              <button type="button" className={`${pillButton} mt-6`} onClick={() => setCreating(true)}>
                <Plus size={14} aria-hidden="true" />
                New channel
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          <section aria-label={detail ? title : "Channel"} className={`${PANEL} min-w-0 flex-1 flex-col ${threadId ? "hidden lg:flex" : "flex"}`}>
            <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-5 py-4 sm:px-6">
              <button type="button" onClick={() => setOpenId(null)} className={`${quietButton} -ml-2 md:hidden`} aria-label="Back to channels">
                <ArrowLeft size={16} aria-hidden="true" />
              </button>
              <span className="hidden sm:block">
                <IconTile icon={isDirect ? ((detail?.direct_with?.length ?? 1) > 1 ? UsersRound : AtSign) : detail?.visibility === "private" ? Lock : Hash} tone="primary" />
              </span>
              <div className="min-w-0 flex-1 basis-48">
                <h1 className="flex items-center gap-2 text-[17px] font-semibold leading-tight tracking-tight">
                  <span className="truncate">{detail ? (isDirect ? detail.label : detail.name) : "…"}</span>
                  {detail?.visibility === "private" && !isDirect && <StatusPill tone="muted">Private</StatusPill>}
                  {detail?.archived_at && <StatusPill tone="muted">Archived</StatusPill>}
                </h1>
                {detail && (
                  <p className="mt-1 flex min-w-0 items-center gap-1.5 text-[13px] text-muted">
                    {detail.topic && (
                      <>
                        <span className="truncate">{detail.topic}</span>
                        <span aria-hidden="true">·</span>
                      </>
                    )}
                    <span className="shrink-0 whitespace-nowrap">
                      {isDirect ? "Direct message · only the people in it can read it" : `${detail.member_count} ${detail.member_count === 1 ? "member" : "members"}`}
                    </span>
                  </p>
                )}
              </div>
              <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2 sm:shrink-0">
              {detail?.my_role && !detail.archived_at && (
                <label className={`${pillButton} cursor-pointer gap-1.5 pr-2 text-muted hover:text-ink`} title="How much of this channel you are notified about">
                  {detail.my_notify === "none" ? <BellOff size={14} aria-hidden="true" /> : <Bell size={14} aria-hidden="true" />}
                  <span className="sr-only">Notify me about this channel</span>
                  <select
                    className="cursor-pointer bg-transparent text-[13px] font-medium text-ink outline-none"
                    value={detail.my_notify ?? "all"}
                    onChange={(event) => {
                      const notify = event.target.value as ChannelNotify;
                      void api.setChannelNotify(detail.id, notify).then(() => {
                        setDetail({ ...detail, my_notify: notify });
                        toast.success(notify === "all" ? "You will be notified of everything here." : notify === "mentions" ? "Only mentions here will notify you." : "This channel is muted. It still shows in Activity.");
                      }, fail);
                    }}
                  >
                    <option value="all">Everything</option>
                    <option value="mentions">Mentions only</option>
                    <option value="none">Muted</option>
                  </select>
                </label>
              )}
              {callsOn && canWrite && detail?.my_role && !detail.archived_at && (
                <button
                  type="button"
                  className={pillButton}
                  disabled={calling}
                  title="Start a call on Patvero with everyone here"
                  onClick={() => {
                    setCalling(true);
                    void startCallAndJoin({ channel_id: detail.id }, fail).then(() => {
                      setCalling(false);
                      void loadPosts(detail.id, true);
                    });
                  }}
                >
                  <Video size={14} aria-hidden="true" />
                  <span className="max-sm:sr-only">{calling ? "Starting…" : "Start a call"}</span>
                </button>
              )}
              {detail && !isDirect && (
                <button type="button" onClick={() => setShowMembers(!showMembers)} className={`${pillButton} tabular-nums ${showMembers ? "border-ink/40 bg-canvas" : ""}`} aria-expanded={showMembers}>
                  <UsersRound size={14} aria-hidden="true" />
                  {detail.member_count}
                </button>
              )}
              {detail && !detail.my_role && !detail.archived_at && canWrite && (
                <button
                  type="button"
                  className={primaryPill}
                  onClick={() =>
                    void api.joinChannel(detail.id).then(() => {
                      void loadChannels();
                      void api.channel(detail.id).then(setDetail);
                    }, fail)
                  }
                >
                  Join
                </button>
              )}
              </div>
            </header>

            {showMembers && detail && (
              <Members
                detail={detail}
                me={me}
                people={people}
                canManage={canModerate}
                onFail={fail}
                onChanged={(next) => {
                  if (next) setDetail(next);
                  else setOpenId(null);
                  void loadChannels();
                }}
              />
            )}

            {posts && posts.pinned.length > 0 && (
              <div className="flex shrink-0 items-start gap-3 border-b border-line bg-note/40 px-5 py-2.5 sm:px-6">
                <span className="mt-0.5 shrink-0 text-[11px] font-semibold uppercase tracking-[0.09em] text-note-ink/80">Pinned</span>
                <div className="min-w-0 flex-1">
                  {posts.pinned.slice(0, 3).map((pin) => (
                    <button key={pin.id} type="button" onClick={() => setThreadId(pin.parent_id ?? pin.id)} className="flex w-full items-center gap-2 rounded-lg py-0.5 text-left text-[13px] text-note-ink transition-opacity hover:opacity-80">
                      <Pin size={12} className="shrink-0" aria-hidden="true" />
                      <span className="truncate">
                        <span className="font-semibold">{pin.author_name}:</span> {plainMentions(pin.body ?? "")}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="quiet-scroll min-h-0 flex-1 overflow-y-auto px-3 py-3 sm:px-4">
              {posts === null && <Loading />}
              {posts !== null && ordered.length === 0 && (
                <div className="mx-auto max-w-md px-2 py-10">
                  <EmptyState icon={MessageSquare} title="Nothing here yet">
                    {isDirect ? `This is the start of your conversation with ${detail?.label ?? "them"}.` : "Say what this channel is for."}
                  </EmptyState>
                </div>
              )}
              {ordered.map((post, index) => {
                const before = ordered[index - 1];
                const newDay = !before || !sameDay(before.created_at, post.created_at);
                return (
                  <div key={post.id}>
                    {newDay && <DayDivider iso={post.created_at} />}
                    <Post post={post} me={me} grouped={!newDay && follows(post, before)} canModerate={canModerate} onOpenThread={() => setThreadId(post.id)} onOpenTicket={onOpenTicket} onOpenAlert={onOpenAlert} onChanged={refresh} onFail={fail} />
                  </div>
                );
              })}
              <div ref={end} />
            </div>

            <div className="shrink-0 px-3 pb-3 sm:px-4 sm:pb-4">
              {detail?.archived_at ? (
                <p className={NOTICE}>
                  <Archive size={15} className="shrink-0" aria-hidden="true" />
                  This channel is archived. It can be read, and nothing more can be posted in it.
                </p>
              ) : !canWrite ? (
                <p className={NOTICE}>
                  <Eye size={15} className="shrink-0" aria-hidden="true" />
                  {me.demo ? "In the demo you can read every channel. Nothing is posted or saved." : "Your role can read channels and not post in them."}
                </p>
              ) : (
                <Composer
                  label={`Message ${title || "the channel"}`}
                  placeholder={isDirect ? `Message ${detail?.label ?? ""}` : detail && !detail.my_role ? "Posting joins this channel. Type @ to mention someone." : "Write to the channel. Type @ to mention someone."}
                  people={people}
                  onSend={async (body) => {
                    try {
                      await api.createPost(openId, { body });
                      await loadPosts(openId, true);
                      void loadChannels();
                    } catch (error) {
                      fail(error);
                      throw error;
                    }
                  }}
                />
              )}
            </div>
          </section>

          {threadId && (
            <aside aria-label="Thread" className={`${PANEL} flex min-w-0 flex-1 flex-col lg:max-w-md`}>
              <header className="flex shrink-0 items-center gap-3 border-b border-line px-5 py-4">
                <button type="button" onClick={() => setThreadId(null)} className={`${quietButton} -ml-2 lg:hidden`} aria-label="Back to the channel">
                  <ArrowLeft size={16} aria-hidden="true" />
                </button>
                <IconTile icon={MessageSquare} tone="plain" size="sm" />
                <div className="min-w-0 flex-1">
                  <h2 className="text-[17px] font-semibold leading-tight tracking-tight">Thread</h2>
                  {detail && <p className="mt-0.5 truncate text-[13px] text-muted">{title}</p>}
                </div>
                {thread && (
                  <button
                    type="button"
                    className={`${quietButton} ${thread.post.following ? "text-ink" : ""}`}
                    onClick={() =>
                      void api.followThread(threadId, !thread.post.following).then(() => {
                        toast.success(thread.post.following ? "You will not be told about new replies" : "You will be told about new replies");
                        void loadThread(threadId, true);
                      }, fail)
                    }
                  >
                    {thread.post.following ? <BellOff size={13} aria-hidden="true" /> : <Bell size={13} aria-hidden="true" />}
                    {thread.post.following ? "Unfollow" : "Follow"}
                  </button>
                )}
                <button type="button" onClick={() => setThreadId(null)} className={`${quietButton} hidden lg:inline-flex`} aria-label="Close the thread">
                  <X size={15} aria-hidden="true" />
                </button>
              </header>
              {thread && (
                <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-line bg-canvas/60 px-3.5 py-2">
                  {thread.replies.length > 0 && canWrite && (
                    <button type="button" className={quietButton} onClick={() => setCatchingUp(true)} disabled={catchingUp}>
                      <Sparkles size={14} className="text-primary-ink" aria-hidden="true" />
                      Catch me up
                    </button>
                  )}
                  <RemindMe target={{ post_id: thread.post.id }} />
                  {can(me, "knowledge.write") && thread.replies.length > 0 && <DraftArticle from={{ postId: thread.post.id }} />}
                </div>
              )}
              <div className="quiet-scroll min-h-0 flex-1 overflow-y-auto px-3 py-3">
                {catchingUp && threadId && (
                  <CatchUpPanel
                    load={() => discovery.catchUpThread(threadId)}
                    onClose={() => setCatchingUp(false)}
                    onOpenSource={(source) => document.getElementById(`post-${source.id}`)?.scrollIntoView({ block: "center", behavior: "smooth" })}
                  />
                )}
                {thread === null && <Loading />}
                {thread && (
                  <>
                    <Post post={thread.post} me={me} inThread canModerate={canModerate} onOpenTicket={onOpenTicket} onOpenAlert={onOpenAlert} onChanged={refresh} onFail={fail} />
                    <p className="my-3 flex items-center gap-3 px-3 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">
                      {thread.replies.length} {thread.replies.length === 1 ? "reply" : "replies"}
                      <span className="h-px flex-1 bg-line" />
                    </p>
                    {thread.replies.map((reply, index) => (
                      <Post key={reply.id} post={reply} grouped={follows(reply, thread.replies[index - 1])} me={me} inThread canModerate={canModerate} onOpenTicket={onOpenTicket} onOpenAlert={onOpenAlert} onChanged={refresh} onFail={fail} />
                    ))}
                  </>
                )}
              </div>
              {canWrite && !detail?.archived_at && (
                <div className="shrink-0 px-3 pb-3 sm:px-4 sm:pb-4">
                  <Composer
                    label="Reply in thread"
                    placeholder="Reply in this thread"
                    people={people}
                    onSend={async (body) => {
                      try {
                        await api.createPost(openId, { body, parent_id: threadId });
                        await loadThread(threadId, true);
                        void loadPosts(openId, true);
                      } catch (error) {
                        fail(error);
                        throw error;
                      }
                    }}
                  />
                </div>
              )}
            </aside>
          )}
        </>
      )}
    </div>
  );
}

/** Starting a direct message: choose the people, then the conversation with them opens. A page of its own, with a way back. */
function NewDirect(props: { people: Mentionable[]; onBack: () => void; onOpened: (found: ChannelDetail) => void; onFail: (error: unknown) => void }) {
  const [chosen, setChosen] = useState<string[]>([]);
  const [find, setFind] = useState("");
  const [busy, setBusy] = useState(false);
  const needle = find.trim().toLowerCase();
  const shown = props.people.filter((person) => !needle || person.name.toLowerCase().includes(needle));
  const nameOf = (id: string) => props.people.find((person) => person.id === id)?.name ?? "Someone";
  async function open(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      props.onOpened(await api.openDirect(chosen));
    } catch (error) {
      props.onFail(error);
      setBusy(false);
    }
  }
  return (
    <FormPage
      back={{ label: "Back to channels", onClick: props.onBack }}
      icon={AtSign}
      title="New message"
      description="A private conversation with one person, or a few. Only the people in it can read it. Messaging the same people again brings you back to the same conversation."
      onSubmit={open}
      actions={
        <>
          <button type="button" onClick={props.onBack} className={pillButton}>
            Cancel
          </button>
          <button type="submit" disabled={busy || chosen.length === 0} className={primaryPill}>
            <MessageSquare size={14} aria-hidden="true" />
            {chosen.length > 1 ? `Message ${chosen.length} people` : "Message"}
          </button>
        </>
      }
    >
      {chosen.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {chosen.map((id) => (
            <span key={id} className="inline-flex h-8 items-center gap-1.5 rounded-full bg-ink pl-3 pr-1.5 text-[13px] font-medium text-white">
              {nameOf(id)}
              <button type="button" aria-label={`Take ${nameOf(id)} out`} className="grid size-5 place-items-center rounded-full hover:bg-white/20" onClick={() => setChosen(chosen.filter((entry) => entry !== id))}>
                <X size={12} aria-hidden="true" />
              </button>
            </span>
          ))}
        </div>
      )}
      <Field label="To" hint={chosen.length >= 7 ? "Up to seven people. For more, make a channel." : undefined}>
        <input className={fieldClass} value={find} onChange={(event) => setFind(event.target.value)} placeholder="Find someone on the team" autoFocus />
      </Field>
      <ul className="max-h-80 divide-y divide-line overflow-y-auto rounded-2xl border border-line">
        {shown.length === 0 && <li className="px-4 py-3 text-[13px] text-muted">Nobody on the team matches "{find}".</li>}
        {shown.map((person) => {
          const on = chosen.includes(person.id);
          return (
            <li key={person.id}>
              <button
                type="button"
                aria-pressed={on}
                disabled={!on && chosen.length >= 7}
                onClick={() => setChosen(on ? chosen.filter((entry) => entry !== person.id) : [...chosen, person.id])}
                className={`flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors disabled:opacity-50 ${on ? "bg-primary-soft" : "hover:bg-canvas"}`}
              >
                <PersonAvatar name={person.name} small />
                <span className="min-w-0 flex-1 truncate font-medium">{person.name}</span>
                {on && <CheckCircle2 size={16} className="shrink-0 text-primary-ink" aria-hidden="true" />}
              </button>
            </li>
          );
        })}
      </ul>
    </FormPage>
  );
}

/** Making a channel: a page of its own, with a way back. */
function NewChannel(props: { people: Mentionable[]; onBack: () => void; onCreated: (made: ChannelDetail) => void; onFail: (error: unknown) => void }) {
  const [name, setName] = useState("");
  const [topic, setTopic] = useState("");
  const [isPrivate, setIsPrivate] = useState(false);
  const [busy, setBusy] = useState(false);
  const shown = name.trim().toLowerCase().replace(/^#+/, "").replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  async function create(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      props.onCreated(await api.createChannel({ name, topic: topic.trim() || null, visibility: isPrivate ? "private" : "workspace" }));
    } catch (error) {
      props.onFail(error);
      setBusy(false);
    }
  }
  return (
    <FormPage
      back={{ label: "Back to channels", onClick: props.onBack }}
      icon={Hash}
      title="New channel"
      description="A place for a team, for work that crosses teams, or for one piece of work. Talking about a request in a channel never changes who owns it."
      onSubmit={create}
      actions={
        <>
          <button type="button" onClick={props.onBack} className={pillButton}>
            Cancel
          </button>
          <button type="submit" disabled={busy || !shown} className={primaryPill}>
            <Plus size={14} aria-hidden="true" />
            Create channel
          </button>
        </>
      }
    >
        <Field label="Name" hint={shown ? `It will be called #${shown}.` : "Letters, numbers and dashes."}>
          <span className="relative block">
            <Hash size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" aria-hidden="true" />
            <input className={`${fieldClass} pl-8`} value={name} onChange={(event) => setName(event.target.value)} placeholder="fulfilment" maxLength={60} required autoFocus />
          </span>
        </Field>
        <Field label="What it is for" optional>
          <input className={fieldClass} value={topic} onChange={(event) => setTopic(event.target.value)} placeholder="Orders that are stuck, and who is chasing them" maxLength={250} />
        </Field>
        <fieldset>
          <legend className={FIELD_LABEL}>Who can read it</legend>
          <div role="radiogroup" className="mt-2 grid gap-2.5 sm:grid-cols-2">
            {[
              { value: false, title: "Everyone on the team", detail: "Anyone in the workspace can read it and join." },
              { value: true, title: "Only its members", detail: "Nobody else can see that it exists." },
            ].map((choice) => (
              <button
                key={String(choice.value)}
                type="button"
                role="radio"
                aria-checked={isPrivate === choice.value}
                onClick={() => setIsPrivate(choice.value)}
                className={`flex items-start gap-3 rounded-2xl border px-4 py-3.5 text-left transition-colors ${isPrivate === choice.value ? "border-ink bg-canvas ring-1 ring-ink" : "border-line hover:border-line-strong"}`}
              >
                <IconTile icon={choice.value ? Lock : Hash} tone={isPrivate === choice.value ? "ink" : "plain"} size="sm" />
                <span className="min-w-0">
                  <span className="block font-semibold">{choice.title}</span>
                  <span className="mt-0.5 block text-xs leading-relaxed text-muted">{choice.detail}</span>
                </span>
              </button>
            ))}
          </div>
        </fieldset>
    </FormPage>
  );
}

/** Who is in a channel, and the things its owner can do to it. */
function Members(props: { detail: ChannelDetail; me: Me; people: Mentionable[]; canManage: boolean; onChanged: (next: ChannelDetail | null) => void; onFail: (error: unknown) => void }) {
  const { detail, me } = props;
  const [adding, setAdding] = useState("");
  const [confirming, setConfirming] = useState<"leave" | "archive" | null>(null);
  const inIt = new Set(detail.members.map((member) => member.id));
  const candidates = props.people.filter((entry) => entry.kind === "member" && !inIt.has(entry.id));
  const mayAdd = props.canManage || (detail.visibility === "workspace" && detail.my_role !== null);
  const change = (work: Promise<ChannelDetail | void>) => work.then((next) => props.onChanged(next ?? detail), props.onFail);
  return (
    <div className="quiet-scroll max-h-[45%] shrink-0 overflow-y-auto border-b border-line bg-canvas px-5 py-5 sm:px-6">
      <SectionHeading icon={UsersRound} title={`Members · ${detail.members.length}`} />
      <ul className="mt-3 flex flex-wrap gap-2">
        {detail.members.map((member) => (
          <li key={member.id} className="inline-flex items-center gap-2 rounded-xl border border-line bg-surface py-1 pl-1 pr-2 shadow-card">
            <PersonAvatar name={member.display_name} small />
            <span className="text-[13px] font-medium">{member.display_name}</span>
            {member.role === "owner" && <StatusPill tone="muted">owner</StatusPill>}
            {props.canManage && member.id !== me.membership_id && (
              <button type="button" aria-label={`Remove ${member.display_name}`} className="-mr-0.5 grid size-6 place-items-center rounded-lg text-muted transition-colors hover:bg-danger-soft hover:text-danger" onClick={() => void change(api.setChannelMember(detail.id, { membership_id: member.id, remove: true }))}>
                <X size={12} aria-hidden="true" />
              </button>
            )}
          </li>
        ))}
      </ul>
      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-4">
        {mayAdd && candidates.length > 0 && (
          <>
            <select aria-label="Someone to add" className={`${fieldClass} h-9 w-auto! rounded-full`} value={adding} onChange={(event) => setAdding(event.target.value)}>
              <option value="">Add someone…</option>
              {candidates.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                </option>
              ))}
            </select>
            <button type="button" disabled={!adding} className={pillButton} onClick={() => void change(api.setChannelMember(detail.id, { membership_id: adding })).then(() => setAdding(""))}>
              Add
            </button>
          </>
        )}
        <span className="ml-auto flex flex-wrap items-center gap-2">
          {confirming === "leave" ? (
            <>
              <span className="text-[13px] text-muted">Leave #{detail.name}?</span>
              <button type="button" className={darkPill} onClick={() => void api.leaveChannel(detail.id).then(() => props.onChanged(null), props.onFail)}>
                Leave
              </button>
              <button type="button" className={pillButton} onClick={() => setConfirming(null)}>
                Stay
              </button>
            </>
          ) : confirming === "archive" ? (
            <>
              <span className="text-[13px] text-muted">Archive it? It can still be read.</span>
              <button type="button" className={darkPill} onClick={() => void api.updateChannel(detail.id, { archived: true }).then(() => props.onChanged(null), props.onFail)}>
                Archive
              </button>
              <button type="button" className={pillButton} onClick={() => setConfirming(null)}>
                Keep
              </button>
            </>
          ) : (
            <>
              {detail.my_role && (
                <button type="button" className={quietButton} onClick={() => setConfirming("leave")}>
                  Leave channel
                </button>
              )}
              {props.canManage && !detail.archived_at && (
                <button type="button" className={quietButton} onClick={() => setConfirming("archive")}>
                  Archive
                </button>
              )}
            </>
          )}
        </span>
      </div>
    </div>
  );
}
