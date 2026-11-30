import { ArrowLeft, Bell, BellOff, Hash, Lock, MessageSquare, Pin, Plus, SendHorizontal, Trash2, UsersRound, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { AlertCard, AppAvatar, AppBadge } from "../components/AlertCard.tsx";
import { NavHeading, NavItem, PageHeading, PANEL, RAIL, RailBrand } from "../components/Rail.tsx";
import { api, ApiError, can, type Channel, type ChannelDetail, type ChannelPost, type Me, type RecordPreview } from "../lib/api.ts";
import { MentionArea, MentionText, plainMentions, withMentions, type Mentionable } from "../lib/mentions.tsx";
import { clockTime, timeAgo } from "../lib/time.ts";
import { toast } from "../lib/toast.tsx";
import { Avatar, darkPill, fieldClass, pillButton, primaryPill, quietButton } from "../lib/ui.tsx";

// Channels: where a team talks. A list of channels, the posts of the one that
// is open, and a thread beside them. On a small screen these are one at a
// time, each with a way back.

const CARD = "rounded-3xl border border-line bg-surface shadow-card";
const REFRESH_MS = 6000;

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
      <p className="mt-2 flex items-center gap-2 rounded-xl border border-dashed border-line-strong px-3 py-2 text-muted">
        <Lock size={14} className="shrink-0" aria-hidden="true" />
        A {record.type === "ticket" ? "request" : "incident"} you do not have access to.
      </p>
    );
  }
  if (record.type === "incident") {
    return (
      <p className="mt-2 rounded-xl border border-line bg-canvas px-3 py-2">
        <span className="text-xs text-muted">Incident · {record.status}</span>
        <span className="block font-medium">{record.title}</span>
      </p>
    );
  }
  return (
    <button type="button" onClick={() => onOpenTicket(record.id, record.desk)} className="mt-2 block w-full rounded-xl border border-line bg-canvas px-3 py-2 text-left transition-colors hover:border-line-strong">
      <span className="font-mono text-xs text-muted">
        {record.reference} · {record.status}
      </span>
      <span className="block font-medium">{record.subject}</span>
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
      className="flex items-end gap-2 rounded-2xl border border-line bg-surface p-2 shadow-card"
    >
      <div className="min-w-0 flex-1">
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
      <button type="submit" disabled={busy || props.disabled || !text.trim()} className={primaryPill} aria-label="Send">
        <SendHorizontal size={15} aria-hidden="true" />
        <span className="hidden sm:inline">Send</span>
      </button>
    </form>
  );
}

function Post(props: {
  post: ChannelPost;
  me: Me;
  inThread?: boolean;
  canModerate: boolean;
  onOpenThread?: () => void;
  onOpenTicket: Props["onOpenTicket"];
  onOpenAlert: Props["onOpenAlert"];
  onChanged: () => void;
  onFail: (error: unknown) => void;
}) {
  const { post, me } = props;
  // Sent by a connected app: its own name and picture, and a badge that says so.
  const fromApp = post.app !== null && post.author_id === null;
  const mine = post.author_id === me.membership_id;
  const act = (work: Promise<unknown>, said?: string) =>
    work.then(() => {
      if (said) toast.success(said);
      props.onChanged();
    }, props.onFail);
  return (
    <article id={`post-${post.id}`} className="group flex items-start gap-3 rounded-2xl px-2 py-2.5 hover:bg-canvas">
      {fromApp ? <AppAvatar app={post.app!} /> : <Avatar name={post.author_name} tone={mine ? "primary" : "plain"} />}
      <div className="min-w-0 flex-1">
        <header className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted">
          <span className="text-sm font-semibold text-ink">{fromApp ? post.app!.name : (post.author_name ?? "Someone")}</span>
          {fromApp && <AppBadge />}
          {post.via_slack && <span className="rounded bg-sunken px-1.5 py-px text-[10px] font-semibold text-muted">from Slack</span>}
          <time dateTime={post.created_at} title={clockTime(post.created_at)}>
            {timeAgo(post.created_at)}
          </time>
          {post.edited_at && <span>edited</span>}
          {post.pinned_at && (
            <span className="inline-flex items-center gap-1 font-medium text-note-ink">
              <Pin size={11} aria-hidden="true" />
              Pinned
            </span>
          )}
          <span className="ml-auto flex gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
            {!post.deleted && can(me, "requests.work") && (
              <button type="button" className={quietButton} onClick={() => void act(api.pinPost(post.id, !post.pinned_at), post.pinned_at ? "Unpinned" : "Pinned")}>
                <Pin size={13} aria-hidden="true" />
                {post.pinned_at ? "Unpin" : "Pin"}
              </button>
            )}
            {!post.deleted && (mine || props.canModerate) && (
              <button type="button" className={quietButton} onClick={() => void act(api.deletePost(post.id), "Removed")}>
                <Trash2 size={13} aria-hidden="true" />
                Remove
              </button>
            )}
          </span>
        </header>
        {post.deleted ? (
          <p className="italic text-muted">This post was removed.</p>
        ) : post.alert ? (
          <AlertCard
            alert={post.alert}
            onOpen={() => props.onOpenAlert(post.alert!.id)}
            onAcknowledge={can(me, "incidents.manage") ? () => void act(api.acknowledgeAlert(post.alert!.id), "Acknowledged") : undefined}
          />
        ) : (
          <p className={`whitespace-pre-wrap break-words text-[15px] leading-relaxed ${post.app_event && post.app_event !== "message" ? "text-muted" : ""}`}>
            <MentionText text={post.body ?? ""} me={me.membership_id} />
          </p>
        )}
        {post.record && <RecordCard record={post.record} onOpenTicket={props.onOpenTicket} />}
        {!props.inThread && props.onOpenThread && (
          <button type="button" onClick={props.onOpenThread} className="mt-1.5 inline-flex items-center gap-1.5 rounded-lg px-1.5 py-1 text-xs font-medium text-primary-ink hover:bg-primary-soft">
            <MessageSquare size={13} aria-hidden="true" />
            {post.reply_count === 0 ? "Reply" : `${post.reply_count} ${post.reply_count === 1 ? "reply" : "replies"}`}
            {post.last_reply_at && <span className="font-normal text-muted">· last {timeAgo(post.last_reply_at)}</span>}
          </button>
        )}
      </div>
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
  const [showMembers, setShowMembers] = useState(false);
  const [people, setPeople] = useState<Mentionable[]>([]);
  const end = useRef<HTMLDivElement>(null);
  const canWrite = can(me, "requests.work");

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
    if (!threadId) return;
    void loadThread(threadId);
    // Opening a thread reads what the inbox said about it.
    api.readActivity({ thread_id: threadId }).catch(() => undefined);
    const timer = window.setInterval(() => !document.hidden && void loadThread(threadId, true), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [threadId, loadThread]);

  // Newest at the bottom, as a conversation reads.
  const ordered = useMemo(() => [...(posts?.posts ?? [])].reverse(), [posts]);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [ordered.length, openId]);

  const mine = channels?.filter((channel) => channel.my_role) ?? [];
  const others = channels?.filter((channel) => !channel.my_role) ?? [];
  const canModerate = me.role === "admin" || detail?.my_role === "owner";
  const refresh = () => {
    if (openId) void loadPosts(openId, true);
    if (threadId) void loadThread(threadId, true);
  };

  return (
    <div className="flex h-full gap-3 overflow-hidden bg-surface p-3 text-sm">
      {/* The list of channels. On a small screen it is the first thing shown, and gives way to the channel that is opened. */}
      <nav aria-label="Channels" className={`${RAIL} w-full p-4 md:flex md:w-64 ${openId || creating ? "hidden" : "flex"}`}>
        <RailBrand title={me.workspace.name} subtitle="Channels" />
        <div className="quiet-scroll -mx-1 min-h-0 flex-1 overflow-y-auto px-1 pb-2">
          <NavHeading action={canWrite ? { label: "New", onClick: () => setCreating(true) } : undefined}>Your channels</NavHeading>
          <div className="space-y-1">
            {channels === null && <p className="px-3 text-muted">Loading…</p>}
            {channels !== null && mine.length === 0 && <p className="px-3 leading-relaxed text-muted">You are not in a channel yet.</p>}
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

      {creating ? (
        <div className={`${PANEL} quiet-scroll min-w-0 flex-1 overflow-y-auto`}>
          <div className="mx-auto max-w-2xl px-6 py-8 sm:px-10 sm:py-12">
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
          <div className="max-w-sm px-6 text-center">
            <span className="mx-auto grid size-12 place-items-center rounded-2xl bg-stage">
              <Hash size={20} aria-hidden="true" />
            </span>
            <p className="mt-4 text-lg font-medium tracking-tight">Choose a channel</p>
            <p className="mt-2 leading-relaxed text-muted">Channels are where your team talks: about a queue's work, something that crosses teams, or one incident.</p>
          </div>
        </div>
      ) : (
        <>
          <section aria-label={detail ? `#${detail.name}` : "Channel"} className={`${PANEL} min-w-0 flex-1 flex-col ${threadId ? "hidden lg:flex" : "flex"}`}>
            <header className="flex shrink-0 items-start gap-3 border-b border-line px-5 py-4">
              <button type="button" onClick={() => setOpenId(null)} className={`${quietButton} -ml-2 md:hidden`} aria-label="Back to channels">
                <ArrowLeft size={16} aria-hidden="true" />
              </button>
              <div className="min-w-0 flex-1">
                <h1 className="flex items-center gap-1.5 text-lg font-medium tracking-tight">
                  {detail?.visibility === "private" ? <Lock size={15} aria-hidden="true" /> : <Hash size={16} aria-hidden="true" />}
                  <span className="truncate">{detail?.name ?? "…"}</span>
                  {detail?.archived_at && <span className="rounded-full bg-sunken px-2 py-0.5 text-[11px] font-semibold text-muted">Archived</span>}
                </h1>
                {detail?.topic && <p className="mt-0.5 truncate text-muted">{detail.topic}</p>}
              </div>
              {detail && (
                <button type="button" onClick={() => setShowMembers(!showMembers)} className={pillButton} aria-expanded={showMembers}>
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
              <div className="shrink-0 border-b border-line bg-note/50 px-5 py-2">
                {posts.pinned.slice(0, 3).map((pin) => (
                  <button key={pin.id} type="button" onClick={() => setThreadId(pin.parent_id ?? pin.id)} className="flex w-full items-center gap-2 py-0.5 text-left text-note-ink">
                    <Pin size={12} className="shrink-0" aria-hidden="true" />
                    <span className="truncate">
                      <span className="font-medium">{pin.author_name}:</span> {plainMentions(pin.body ?? "")}
                    </span>
                  </button>
                ))}
              </div>
            )}

            <div className="quiet-scroll min-h-0 flex-1 overflow-y-auto px-3 py-3">
              {posts === null && <p className="px-2 text-muted">Loading…</p>}
              {posts !== null && ordered.length === 0 && <p className="px-2 py-8 text-center leading-relaxed text-muted">Nothing here yet. Say what this channel is for.</p>}
              {ordered.map((post) => (
                <Post key={post.id} post={post} me={me} canModerate={canModerate} onOpenThread={() => setThreadId(post.id)} onOpenTicket={onOpenTicket} onOpenAlert={onOpenAlert} onChanged={refresh} onFail={fail} />
              ))}
              <div ref={end} />
            </div>

            <div className="shrink-0 px-3 pb-3">
              {detail?.archived_at ? (
                <p className="rounded-2xl bg-canvas px-4 py-3 text-muted">This channel is archived. It can be read, and nothing more can be posted in it.</p>
              ) : !canWrite ? (
                <p className="rounded-2xl bg-canvas px-4 py-3 text-muted">{me.demo ? "In the demo you can read every channel. Nothing is posted or saved." : "Your role can read channels and not post in them."}</p>
              ) : (
                <Composer
                  label={`Message #${detail?.name ?? "channel"}`}
                  placeholder={detail && !detail.my_role ? "Posting joins this channel. Type @ to mention someone." : "Write to the channel. Type @ to mention someone."}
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
              <header className="flex shrink-0 items-center gap-2 border-b border-line px-5 py-4">
                <button type="button" onClick={() => setThreadId(null)} className={`${quietButton} -ml-2 lg:hidden`} aria-label="Back to the channel">
                  <ArrowLeft size={16} aria-hidden="true" />
                </button>
                <h2 className="flex-1 text-lg font-medium tracking-tight">Thread</h2>
                {thread && (
                  <button
                    type="button"
                    className={quietButton}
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
              <div className="quiet-scroll min-h-0 flex-1 overflow-y-auto px-3 py-3">
                {thread === null && <p className="px-2 text-muted">Loading…</p>}
                {thread && (
                  <>
                    <Post post={thread.post} me={me} inThread canModerate={canModerate} onOpenTicket={onOpenTicket} onOpenAlert={onOpenAlert} onChanged={refresh} onFail={fail} />
                    <p className="my-2 border-t border-line px-2 pt-2 text-xs text-muted">
                      {thread.replies.length} {thread.replies.length === 1 ? "reply" : "replies"}
                    </p>
                    {thread.replies.map((reply) => (
                      <Post key={reply.id} post={reply} me={me} inThread canModerate={canModerate} onOpenTicket={onOpenTicket} onOpenAlert={onOpenAlert} onChanged={refresh} onFail={fail} />
                    ))}
                  </>
                )}
              </div>
              {canWrite && !detail?.archived_at && (
                <div className="shrink-0 px-3 pb-3">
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
    <>
      <button type="button" onClick={props.onBack} className={`${quietButton} -ml-2 mb-3`}>
        <ArrowLeft size={14} aria-hidden="true" />
        Back to channels
      </button>
      <PageHeading trail="Channels" title="New channel">
        A place for a team, for work that crosses teams, or for one piece of work. Talking about a request in a channel never changes who owns it.
      </PageHeading>
      <form onSubmit={create} className={`${CARD} px-6 py-6`}>
        <label className="block font-medium">
          Name
          <input className={`${fieldClass} mt-2`} value={name} onChange={(event) => setName(event.target.value)} placeholder="fulfilment" maxLength={60} required autoFocus />
          <span className="mt-1.5 block text-xs font-normal text-muted">{shown ? `It will be called #${shown}.` : "Letters, numbers and dashes."}</span>
        </label>
        <label className="mt-5 block font-medium">
          What it is for <span className="font-normal text-muted">(optional)</span>
          <input className={`${fieldClass} mt-2`} value={topic} onChange={(event) => setTopic(event.target.value)} placeholder="Orders that are stuck, and who is chasing them" maxLength={250} />
        </label>
        <fieldset className="mt-5">
          <legend className="font-medium">Who can read it</legend>
          <div role="radiogroup" className="mt-2 grid gap-2 sm:grid-cols-2">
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
                className={`rounded-2xl border px-4 py-3 text-left transition-colors ${isPrivate === choice.value ? "border-ink bg-canvas" : "border-line hover:border-line-strong"}`}
              >
                <span className="flex items-center gap-2 font-medium">
                  {choice.value ? <Lock size={14} aria-hidden="true" /> : <Hash size={14} aria-hidden="true" />}
                  {choice.title}
                </span>
                <span className="mt-1 block text-xs leading-relaxed text-muted">{choice.detail}</span>
              </button>
            ))}
          </div>
        </fieldset>
        <div className="mt-6 flex flex-wrap gap-2">
          <button type="submit" disabled={busy || !shown} className={primaryPill}>
            <Plus size={14} aria-hidden="true" />
            Create channel
          </button>
          <button type="button" onClick={props.onBack} className={pillButton}>
            Cancel
          </button>
        </div>
      </form>
    </>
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
    <div className="shrink-0 border-b border-line bg-canvas px-5 py-4">
      <ul className="flex flex-wrap gap-1.5">
        {detail.members.map((member) => (
          <li key={member.id} className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface py-1 pl-2.5 pr-1.5">
            <span className="font-medium">{member.display_name}</span>
            {member.role === "owner" && <span className="text-xs text-muted">owner</span>}
            {props.canManage && member.id !== me.membership_id && (
              <button type="button" aria-label={`Remove ${member.display_name}`} className="grid size-5 place-items-center rounded-full text-muted hover:bg-ink/10 hover:text-ink" onClick={() => void change(api.setChannelMember(detail.id, { membership_id: member.id, remove: true }))}>
                <X size={12} aria-hidden="true" />
              </button>
            )}
          </li>
        ))}
      </ul>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {mayAdd && candidates.length > 0 && (
          <>
            <select aria-label="Someone to add" className={`${fieldClass} h-9 w-auto!`} value={adding} onChange={(event) => setAdding(event.target.value)}>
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
              <span className="text-muted">Leave #{detail.name}?</span>
              <button type="button" className={darkPill} onClick={() => void api.leaveChannel(detail.id).then(() => props.onChanged(null), props.onFail)}>
                Leave
              </button>
              <button type="button" className={pillButton} onClick={() => setConfirming(null)}>
                Stay
              </button>
            </>
          ) : confirming === "archive" ? (
            <>
              <span className="text-muted">Archive it? It can still be read.</span>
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
