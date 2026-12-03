import { EmployeePanels } from "./EmployeePanels.tsx";
import { MessageCircle, Route, Video } from "lucide-react";
import type { ReplyChannel, ReplyChannels } from "../lib/api.ts";

/** Chat apps a customer can write from, as a message's channel says them. */
const CHAT_CHANNEL: Record<string, string> = { whatsapp: "WhatsApp", messenger: "Messenger", instagram: "Instagram", telegram: "Telegram", sms: "SMS", phone: "phone" };
import { DraftArticle, RemindMe, WhyDialog } from "./Handoff.tsx";
import { Loading } from "../components/Loading.tsx";
import { ArrowRightLeft, Bot, Check, ChevronLeft, CircleUserRound, Clock3, Hash, Info, Lock, Mail, MessagesSquare, PanelRight, SendHorizontal, ShieldCheck, SlidersHorizontal, Sparkles, Tag, UserPlus, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { toast } from "../lib/toast.tsx";
import { MentionArea, MentionText, plainMentions, withMentions, type Mentionable } from "../lib/mentions.tsx";
import { api, ApiError, can, type Channel, type Discussion, type Message, PRIORITIES, PRIORITY_LABEL, type Priority, type AiAnswer, type ArticleSummary, type Counts, type Incident, type Organization, type FieldValue, type Me, type Member, type SavedReply, type TicketDetail, type TicketField, type Viewer, type Visibility } from "../lib/api.ts";
import { AttachButton, AttachmentList, useUploads, type AttachmentLabels } from "../lib/attachments.tsx";
import { clockTime, dueLabel } from "../lib/time.ts";
import { Avatar, darkPill, fieldClass, IconButton, initialsOf, pillButton, primaryPill, QueueDot, quietButton, Switch } from "../lib/ui.tsx";
import { IncidentTag } from "../pages/Incidents.tsx";
import { ConfirmButton } from "../pages/Settings.tsx";
import { StatusPill } from "./SettingsKit.tsx";
import { startCallAndJoin, useCallsEnabled } from "../lib/calls.ts";
import { RATING_FACE, RATING_TONE, RatingDetails, useTicketRating } from "./TicketRating.tsx";
import { Smile } from "lucide-react";
import { AiAgentActivity, useAiAgentActivity } from "./AiAgentActivity.tsx";
import { useTicketWhatsApp, WhatsAppPanel } from "./WhatsAppPanel.tsx";
import { CustomerLinks } from "./CustomerLinks.tsx";
import { CallsPanel, useTicketCalls } from "./CallsPanel.tsx";
import { Phone } from "lucide-react";

export const WAITING_ON_LABEL = {
  team: "Waiting on us",
  customer: "Waiting on customer",
  third_party: "Waiting on third party",
};

const CUSTOMER_STATUS_LABEL = {
  request_received: "Request received",
  team_working: "Our team is working on it",
  needs_your_reply: "We need your reply",
  resolved: "Resolved",
};

const STATUS_LABEL = { open: "Open", resolved: "Resolved", closed: "Closed" };
const STATUS_DOT = { open: "bg-primary-ink", resolved: "bg-verified", closed: "bg-line-strong" };

// The composer's quiet pickers: saved replies and article links.
const COMPOSER_SELECT = "h-8 max-w-44 cursor-pointer rounded-full border border-line bg-surface px-3 text-xs font-medium text-muted transition-colors hover:border-line-strong hover:text-ink";

const FACT_TONE = { plain: "bg-stage text-ink", warn: "bg-note text-note-ink", danger: "bg-danger-soft text-danger" };

/** One fact about the request under its subject: a quiet label, an optional mark, and the value. */
function HeaderFact({ label, lead, tone = "plain", children }: { label: string; lead?: ReactNode; tone?: keyof typeof FACT_TONE; children: ReactNode }) {
  return (
    <span className={`inline-flex h-8 max-w-full items-center gap-2 rounded-full px-3.5 text-[13px] leading-none ${FACT_TONE[tone]}`}>
      <span className={tone === "plain" ? "text-muted" : "opacity-75"}>{label}</span>
      {lead}
      <span className="truncate font-semibold">{children}</span>
    </span>
  );
}

const PRESENCE_HEARTBEAT_MS = 15_000;
const FILE_LABELS: AttachmentLabels = {
  add: "Attach file",
  uploading: "Uploading…",
  checking: "Being checked",
  blocked: "Blocked by security check",
  remove: "Remove",
  failed: "That file could not be attached.",
};

/** What the agent should know about the email that announced a public reply. */
function deliveryNote(
  message: TicketDetail["messages"][number],
  undeliverable: boolean,
  wantsEmail: boolean,
): { text: string; tone: string } | null {
  const delivery = message.delivery;
  if (!delivery) return null;
  switch (delivery.status) {
    case "sent":
      return { text: "Emailed to customer", tone: "text-muted" };
    case "failed":
      return { text: `Email not delivered. ${delivery.error ?? ""}`.trim(), tone: "font-medium text-danger" };
    case "suppressed":
      // Their choice, not a failure: the reply is waiting in the help center.
      if (!undeliverable && !wantsEmail) {
        return { text: "No email sent: the customer turned off reply emails", tone: "text-muted" };
      }
      return {
        text: undeliverable ? "No email sent: this address is not accepting mail" : "No email sent: no address on file",
        tone: "font-medium text-danger",
      };
    case "pending":
      return Date.now() - Date.parse(delivery.created_at) > 60_000
        ? { text: "Email delivery delayed. The reply is visible in the help center.", tone: "font-medium text-note-ink" }
        : { text: "Sending email…", tone: "text-muted" };
  }
}

interface Props {
  me: Me;
  /** The workspace has no plan: the conversation can be read but not worked on. */
  paused: boolean;
  /** Paused because this person's role only reads, not because of the plan. */
  readOnlyRole?: boolean;
  ticket: TicketDetail;
  members: Member[];
  teams: Counts["teams"];
  savedReplies: SavedReply[];
  /** Published articles on this desk, to link from a reply. */
  articles: ArticleSummary[];
  /** Other agents on this ticket right now. */
  others: Viewer[];
  onBack: () => void;
  onSend: (body: string, visibility: Visibility, attachmentIds: string[], replyToId?: string) => Promise<void>;
  /** Opens a channel, at one thread, where this request is being talked about. */
  onOpenChannel: (channelId: string, threadId: string) => void;
  onClaim: () => Promise<void>;
  onAssign: (change: { assignee_id?: string | null; team_id?: string | null }) => Promise<void>;
  onResolve: (reason: string) => Promise<void>;
  onSaveReply: (title: string, body: string) => Promise<void>;
  /** Permanently removes one message's text. */
  onRedact: (messageId: string) => Promise<void>;
  /** Permanently erases this customer's personal data. Administrators only. */
  onErase: () => Promise<void>;
  /** Sets one custom field on this request. Null clears it. */
  onSetField: (field: TicketField, value: FieldValue) => Promise<void>;
  /** Changes one of an employee request's steps, then reloads it. */
  onTask: (work: () => Promise<unknown>, done: string) => Promise<void>;
}

export function Conversation(props: Props) {
  const { me, ticket, others } = props;
  // Who is on the other side of this conversation.
  const who = ticket.employee ? "Employee" : "Customer";
  // Where this desk's readers open an article.
  const articleBase = ((me.desk === "employee" ? me.employee_portal_url : me.help_center_url) ?? "").replace(/\/$/, "") || null;
  const [mode, setMode] = useState<Visibility>("public");
  const [draft, setDraft] = useState("");
  // Who the note being written mentions, and the note it answers, if any.
  const [picked, setPicked] = useState<Mentionable[]>([]);
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const mentionable = useMemo<Mentionable[]>(
    () => [
      ...props.members.filter((member) => member.id !== me.membership_id).map((member) => ({ kind: "member" as const, id: member.id, name: member.display_name })),
      ...props.teams.map((team) => ({ kind: "team" as const, id: team.id, name: team.name })),
    ],
    [props.members, props.teams, me.membership_id],
  );
  const [sending, setSending] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [reason, setReason] = useState("");
  const [savingTitle, setSavingTitle] = useState<string | null>(null);
  const [showDetails, setShowDetails] = useState(false);
  const uploads = useUploads(api.upload);
  // AI assistance. Both results are text for the agent; nothing is sent or changed by asking.
  const aiOn = me.ai.available && me.ai.enabled;
  const [summary, setSummary] = useState<AiAnswer | "loading" | null>(null);
  const [drafting, setDrafting] = useState(false);
  const [aiDraft, setAiDraft] = useState<{ answer: AiAnswer; replaced: string } | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const callsOn = useCallsEnabled();
  const [calling, setCalling] = useState(false);

  const aiFailure = (caught: unknown) =>
    setAiError(caught instanceof ApiError && caught.message ? caught.message : "The AI service could not answer. Please try again.");

  async function summarize() {
    setSummary("loading");
    setAiError(null);
    try {
      setSummary(await api.aiSummary(ticket.id));
    } catch (caught) {
      setSummary(null);
      aiFailure(caught);
    }
  }

  async function draftWithAi() {
    setDrafting(true);
    setAiError(null);
    try {
      const answer = await api.aiDraft(ticket.id);
      // A draft is always a reply to the customer, and what was there before can be brought back.
      setAiDraft({ answer, replaced: draft });
      setMode("public");
      setDraft(answer.text);
    } catch (caught) {
      aiFailure(caught);
    } finally {
      setDrafting(false);
    }
  }
  const end = useRef<HTMLDivElement>(null);
  const typing = useRef(false);
  typing.current = draft.trim().length > 0;

  const customer = ticket.customer_name ?? ticket.customer_email ?? "the customer";
  const open = ticket.status === "open";
  const rating = useTicketRating(ticket.id, ticket, !open);
  const agentTurns = useAiAgentActivity(ticket.id, ticket, ticket.messages.some((message) => message.channel === "ai_agent"));
  const onWhatsApp = useTicketWhatsApp(ticket.id, ticket, ticket.messages.some((message) => message.channel === "whatsapp"));
  const phoneCalls = useTicketCalls(ticket.id, ticket, !ticket.employee);
  const owner = props.members.find((member) => member.id === ticket.assignee_id)?.display_name ?? "Unassigned";
  const internal = mode === "internal";

  useEffect(() => {
    // A link from Activity names the note it is about: go there. Otherwise, the latest.
    const named = window.location.hash.startsWith("#note-") ? document.getElementById(window.location.hash.slice(1)) : null;
    if (named) named.scrollIntoView({ block: "center" });
    else end.current?.scrollIntoView({ block: "end" });
  }, [ticket.messages.length]);

  // Opening a request reads what Activity said about it.
  useEffect(() => {
    api.readActivity({ ticket_id: ticket.id }).catch(() => undefined);
  }, [ticket.id, ticket.messages.length]);

  // Tell teammates this ticket is open here, and whether a reply is being written.
  useEffect(() => {
    const beat = () => void api.presence(ticket.id, typing.current ? "typing" : "viewing").catch(() => undefined);
    beat();
    const timer = window.setInterval(beat, PRESENCE_HEARTBEAT_MS);
    return () => {
      window.clearInterval(timer);
      void api.presence(ticket.id, "left").catch(() => undefined);
    };
  }, [ticket.id]);

  // Report the change between viewing and typing straight away.
  const isTyping = draft.trim().length > 0;
  useEffect(() => {
    void api.presence(ticket.id, isTyping ? "typing" : "viewing").catch(() => undefined);
  }, [ticket.id, isTyping]);

  // A reply to the customer is read back once before it goes: what they will see, and whether they are emailed.
  // Notes for the team go at once. Changing the text or the mode goes back to writing.
  const [reviewing, setReviewing] = useState(false);
  // On a phone the reply box starts as one line, so the conversation has the room; it opens when tapped.
  const [composing, setComposing] = useState(false);
  useEffect(() => setReviewing(false), [draft, mode, ticket.id]);
  // Where the next reply goes: email, WhatsApp, or the help center only.
  const [channels, setChannels] = useState<ReplyChannels | null>(null);
  useEffect(() => {
    if (ticket.employee) return setChannels(null);
    let live = true;
    api.replyChannels(ticket.id).then((answer) => live && setChannels(answer), () => undefined);
    return () => {
      live = false;
    };
  }, [ticket.id, ticket, ticket.employee]);
  const goesTo = channels?.next ?? (!ticket.customer_email_undeliverable && ticket.customer_email ? "email" : "help_center");
  const emailed = goesTo === "email";
  const onChat = goesTo !== "email" && goesTo !== "help_center";
  async function chooseChannel(choice: ReplyChannel) {
    try {
      setChannels(await api.setReplyChannel(ticket.id, choice));
    } catch (caught) {
      setAiError(caught instanceof Error ? caught.message : "That could not be changed.");
    }
  }

  async function send(event: FormEvent) {
    event.preventDefault();
    if (!draft.trim()) return;
    if (mode === "public" && !reviewing) {
      setReviewing(true);
      return;
    }
    setSending(true);
    // Only a team-only note carries mentions and answers another note.
    const note = mode === "internal";
    await props.onSend(note ? withMentions(draft.trim(), picked) : draft.trim(), mode, uploads.files.map((file) => file.id), note ? replyTo?.id : undefined);
    setDraft("");
    setPicked([]);
    setReplyTo(null);
    setAiDraft(null);
    uploads.clear();
    setReviewing(false);
    setSending(false);
  }

  const replying = others.filter((viewer) => viewer.state === "typing");
  const viewing = others.filter((viewer) => viewer.state === "viewing");
  const expanded = composing || draft.trim() !== "" || reviewing || uploads.files.length > 0 || aiDraft !== null;
  const notices = aiError !== null || (summary !== null && summary !== "loading") || others.length > 0 || resolving;

  return (
    <>
      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="shrink-0 border-b border-line px-3 pb-2.5 pt-2.5 sm:px-8 sm:pb-5 sm:pt-6">
          <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2.5 sm:gap-y-4">
            <div className="flex min-w-0 flex-1 basis-64 items-start gap-2">
              <IconButton label="Back to inbox" onClick={props.onBack} className="-ml-2 text-muted hover:bg-ink/5 hover:text-ink lg:hidden">
                <ChevronLeft size={18} />
              </IconButton>
              <div className="min-w-0">
                <p className="inline-flex items-center rounded-full bg-stage px-2.5 py-0.5 font-mono text-[11px] font-medium text-muted">{ticket.reference}</p>
                <h2 title={ticket.subject} className="mt-1 line-clamp-2 text-[1.0625rem] font-semibold leading-snug tracking-[-0.02em] sm:mt-2 sm:line-clamp-none sm:text-[1.5rem] sm:leading-tight sm:tracking-[-0.025em]">{ticket.subject}</h2>
              </div>
            </div>
            <div className="flex min-w-0 max-w-full items-center gap-1.5 max-sm:w-full max-sm:pl-7 sm:shrink-0 sm:flex-wrap sm:gap-2">
              {open && !props.paused && ticket.assignee_id !== me.membership_id && (
                <button onClick={() => void props.onClaim()} className={`${pillButton} max-sm:h-9 max-sm:px-3`} title="Assign to me">
                  <UserPlus size={15} aria-hidden="true" />
                  <span className="max-sm:sr-only">Assign to me</span>
                </button>
              )}
              {callsOn && open && !props.paused && can(me, "requests.work") && (
                <button
                  onClick={() => {
                    setCalling(true);
                    void startCallAndJoin({ ticket_id: ticket.id }, (caught) => setAiError(caught instanceof Error ? caught.message : "The call could not be started.")).then(() => setCalling(false));
                  }}
                  disabled={calling}
                  className={`${pillButton} max-sm:h-9 max-sm:px-3`}
                  title="Start a call on Patvero with whoever owns this request. A team-only note keeps the link."
                >
                  <Video size={15} aria-hidden="true" />
                  <span className="max-sm:sr-only">{calling ? "Starting…" : "Call"}</span>
                </button>
              )}
              {aiOn && !props.paused && (
                <button onClick={() => void summarize()} disabled={summary === "loading"} className={`${pillButton} max-sm:h-9 max-sm:px-3`} title="Summarize">
                  <Sparkles size={15} aria-hidden="true" />
                  <span className="max-sm:sr-only">{summary === "loading" ? "Summarizing…" : "Summarize"}</span>
                </button>
              )}
              {open && !resolving && !props.paused && (
                <button onClick={() => setResolving(true)} className={`${darkPill} max-sm:ml-auto max-sm:h-9`}>
                  <Check size={15} aria-hidden="true" />
                  Resolve
                </button>
              )}
              <IconButton
                label="Show details"
                onClick={() => setShowDetails(true)}
                className="border border-line-strong text-ink hover:bg-canvas max-sm:size-9 min-[1400px]:hidden"
              >
                <PanelRight size={16} />
              </IconButton>
            </div>
          </div>
          <div className="-mx-3 mt-2.5 flex items-center gap-1.5 overflow-x-auto px-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden max-sm:[&>*]:shrink-0 sm:mx-0 sm:mt-4 sm:flex-wrap sm:gap-2 sm:overflow-visible sm:px-0">
            <HeaderFact
              label="Owner"
              lead={
                ticket.assignee_id ? (
                  <span className="grid size-5 shrink-0 place-items-center rounded-md bg-ink text-[9px] font-semibold tracking-tight text-white" aria-hidden="true">
                    {initialsOf(owner)}
                  </span>
                ) : (
                  <span className="size-4 shrink-0 rounded-md border border-dashed border-line-strong" aria-hidden="true" />
                )
              }
            >
              {owner}
            </HeaderFact>
            <HeaderFact label="Status" lead={<span className={`size-1.5 shrink-0 rounded-full ${STATUS_DOT[ticket.status]}`} aria-hidden="true" />}>
              {STATUS_LABEL[ticket.status]}
            </HeaderFact>
            {ticket.priority !== "normal" && (
              <HeaderFact label="Priority" tone={ticket.priority === "urgent" ? "danger" : ticket.priority === "high" ? "warn" : "plain"}>
                {PRIORITY_LABEL[ticket.priority]}
              </HeaderFact>
            )}
            {open ? (
              <HeaderFact label="Next action">
                {ticket.employee?.approval?.status === "pending" ? "Manager’s approval" : ticket.employee && ticket.waiting_on === "customer" ? "Waiting on employee" : WAITING_ON_LABEL[ticket.waiting_on]}
              </HeaderFact>
            ) : (
              ticket.resolution_reason && <HeaderFact label="Reason">{ticket.resolution_reason}</HeaderFact>
            )}
            {rating?.score && (
              <span className={`inline-flex h-8 items-center gap-2 rounded-full px-3.5 text-[13px] leading-none ${RATING_TONE[rating.score]}`} title={rating.comment ?? undefined}>
                <span className="opacity-75">Rated</span>
                {(() => { const Face = RATING_FACE[rating.score]; return <Face size={14} aria-hidden="true" />; })()}
                <span className="font-semibold">{rating.label}</span>
              </span>
            )}
          </div>
        </header>

        {notices && (
          <div className="shrink-0 px-3 pt-3 sm:px-8 sm:pt-5">
            <div className="mx-auto max-w-3xl space-y-2.5">
              {aiError && (
                <p role="alert" className="flex items-center justify-between gap-3 rounded-2xl bg-danger-soft px-4 py-3 text-[13px] text-danger">
                  {aiError}
                  <button onClick={() => setAiError(null)} className="shrink-0 text-xs font-semibold underline-offset-2 hover:underline">
                    Dismiss
                  </button>
                </p>
              )}

              {summary && summary !== "loading" && (
                <section aria-label="AI summary" className="quiet-scroll max-h-52 overflow-y-auto rounded-2xl border border-primary/30 bg-primary-soft/50 px-5 py-4">
                  <div className="flex items-center justify-between gap-3">
                    <h3 className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.09em] text-primary-ink">
                      <Sparkles size={13} aria-hidden="true" />
                      AI summary
                    </h3>
                    <button onClick={() => setSummary(null)} className="text-xs font-medium text-muted underline-offset-2 hover:text-ink hover:underline">
                      Hide
                    </button>
                  </div>
                  <p className="mt-2.5 whitespace-pre-wrap text-[14px] leading-relaxed">{summary.text}</p>
                  <p className="mt-2.5 text-xs leading-relaxed text-muted">
                    Written by AI from {summary.based_on.messages} messages, including team-only notes. Check it against the
                    conversation before you rely on it.
                  </p>
                </section>
              )}

              {others.length > 0 && (
                <p role="status" className="flex items-center gap-2.5 rounded-2xl bg-primary-soft px-4 py-3 text-[13px] font-medium text-primary-ink">
                  <span className="size-2 shrink-0 rounded-full bg-primary-ink" aria-hidden="true" />
                  {replying.length > 0
                    ? `${names(replying)} ${replying.length === 1 ? "is" : "are"} writing a reply. Check before you send.`
                    : `${names(viewing)} ${viewing.length === 1 ? "is" : "are"} also viewing this ticket.`}
                </p>
              )}

              {resolving && (
                <form
                  className="flex flex-wrap items-center gap-2 rounded-2xl border border-line bg-surface p-2 pl-4 shadow-card"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (reason.trim()) void props.onResolve(reason.trim()).then(() => setResolving(false));
                  }}
                >
                  <Check size={16} className="shrink-0 text-muted" aria-hidden="true" />
                  <input
                    autoFocus
                    aria-label="Resolution reason"
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                    placeholder="Resolution reason, for example: Refund issued"
                    className="bare h-10 min-w-0 flex-1 basis-56 bg-transparent px-1 text-sm outline-none placeholder:text-muted"
                  />
                  <button type="submit" className={primaryPill}>
                    Confirm
                  </button>
                  <button type="button" onClick={() => setResolving(false)} className={quietButton}>
                    Cancel
                  </button>
                </form>
              )}
            </div>
          </div>
        )}

        <div className="quiet-scroll min-h-0 flex-1 overflow-y-auto px-3 py-4 sm:px-8 sm:py-8">
          <div className="mx-auto max-w-3xl space-y-6">
            {ticket.messages.map((message) => {
              const note = message.visibility === "internal";
              const fromCustomer = message.author_type === "contact";
              // The AI agent writes as the system, but its replies read as replies and are marked as its own.
              const aiAgent = message.channel === "ai_agent";
              const system = message.author_type === "system" && !aiAgent;
              const author = message.author_name ?? (fromCustomer ? who : aiAgent ? "AI agent" : message.channel === "automation" ? "Automation" : "System");
              const delivery = deliveryNote(message, ticket.customer_email_undeliverable, ticket.customer_email_notifications);
              const SystemIcon = message.channel === "automation" ? Bot : Info;
              return (
                <article
                  key={message.id}
                  id={`note-${message.id}`}
                  className={`flex items-start gap-3 ${message.reply_to_id ? "ml-12" : ""} ${window.location.hash === `#note-${message.id}` ? "rounded-2xl ring-2 ring-primary ring-offset-4" : ""}`}
                >
                  {aiAgent ? (
                    <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-primary-soft text-primary-ink" aria-hidden="true">
                      <Sparkles size={16} />
                    </span>
                  ) : system && !note ? (
                    <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-stage text-muted" aria-hidden="true">
                      <SystemIcon size={16} />
                    </span>
                  ) : (
                    <span
                      className={`grid size-9 shrink-0 place-items-center rounded-xl text-xs font-semibold tracking-tight ${
                        note ? "bg-note text-note-ink ring-1 ring-inset ring-note-line" : fromCustomer ? "bg-stage text-ink" : "bg-ink text-white"
                      }`}
                      aria-hidden="true"
                    >
                      {initialsOf(author)}
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    <header className="flex min-h-9 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                      <span className="text-[14px] font-semibold text-ink">{author}</span>
                      {aiAgent && <StatusPill tone="primary">AI</StatusPill>}
                      {note ? (
                        <StatusPill tone="warn">
                          <Lock size={10} aria-hidden="true" />
                          Team only
                        </StatusPill>
                      ) : (
                        <span>{fromCustomer ? who : `Reply to ${who.toLowerCase()}`}</span>
                      )}
                      {CHAT_CHANNEL[message.channel] && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-stage px-2 py-0.5 text-[11px] font-medium">
                          <MessageCircle size={10} aria-hidden="true" />
                          on {CHAT_CHANNEL[message.channel]}
                        </span>
                      )}
                      {message.channel === "email" && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-stage px-2 py-0.5 text-[11px] font-medium">
                          <Mail size={10} aria-hidden="true" />
                          by email
                        </span>
                      )}
                      <span aria-hidden="true">·</span>
                      <time dateTime={message.created_at} className="tabular-nums">
                        {clockTime(message.created_at)}
                      </time>
                      <span className="flex-1" aria-hidden="true" />
                      {note && !message.redacted && !props.paused && ticket.status !== "closed" && (
                        <button
                          type="button"
                          className="rounded-full px-2 py-0.5 font-semibold text-note-ink transition-colors hover:bg-note"
                          onClick={() => {
                            setReplyTo(message);
                            setMode("internal");
                          }}
                        >
                          Reply
                        </button>
                      )}
                      {!message.redacted && (
                        <ConfirmButton label="Redact" question="Remove this text for good?" onConfirm={() => props.onRedact(message.id)} />
                      )}
                    </header>
                    <div
                      className={`mt-1 rounded-2xl rounded-tl-md px-4 py-3 ${
                        note
                          ? "border border-note-line bg-note/70"
                          : fromCustomer
                            ? "bg-stage"
                            : system
                              ? "border border-dashed border-line-strong"
                              : "border border-line bg-surface shadow-card"
                      }`}
                    >
                      {message.redacted ? (
                        <p className="text-[14px] italic text-muted">This message was redacted.</p>
                      ) : (
                        <p className={`whitespace-pre-wrap leading-relaxed ${system && !note ? "text-[14px] text-muted" : "text-[15px] text-ink"}`}>
                          {note ? <MentionText text={message.body ?? ""} me={me.membership_id} /> : message.body}
                        </p>
                      )}
                      <AttachmentList attachments={message.attachments} labels={FILE_LABELS} getLink={api.attachmentLink} />
                    </div>
                    {delivery && <p className={`mt-1.5 px-1 text-xs ${delivery.tone}`}>{delivery.text}</p>}
                  </div>
                </article>
              );
            })}
            <div ref={end} />
          </div>
        </div>

        {props.paused && (
          <div className="shrink-0 px-3 pb-3 sm:px-8 sm:pb-6">
            <div className="mx-auto flex max-w-3xl items-start gap-4 rounded-3xl border border-line bg-stage px-5 py-4">
              <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-surface text-muted" aria-hidden="true">
                <Lock size={16} />
              </span>
              <p className="min-w-0 flex-1 pt-1.5 text-[14px] leading-relaxed text-muted">
                {props.me.demo ? (
                  <span>
                    <span className="font-semibold text-ink">This is where an agent replies.</span> In the demo you can read everything and nothing is
                    sent or saved.{" "}
                    <a href="/signup" className="font-semibold text-ink underline underline-offset-2">
                      Start free
                    </a>{" "}
                    to answer a request of your own.
                  </span>
                ) : props.readOnlyRole ? (
                  <span>
                    <span className="font-semibold text-ink">Your role is read-only.</span> You can read everything here. Replying and changing a
                    request are for people whose role allows it; a workspace administrator can change yours.
                  </span>
                ) : (
                  <span>
                    <span className="font-semibold text-ink">Replying is paused.</span> This workspace has no plan. Everything here can
                    still be read, and the customer's messages keep arriving. Replies start again as soon as{" "}
                    {me.role === "admin" ? "you choose a plan under Settings, Billing" : "an administrator chooses a plan"}.
                  </span>
                )}
              </p>
            </div>
          </div>
        )}

        {!props.paused && ticket.status !== "closed" && (
          <form
            onSubmit={send}
            onFocus={() => setComposing(true)}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null) && !draft.trim() && uploads.files.length === 0 && !reviewing) setComposing(false);
            }}
            className="shrink-0 px-3 pb-3 sm:px-8 sm:pb-6"
          >
            <div
              className={`mx-auto max-w-3xl rounded-2xl border transition-colors sm:rounded-3xl ${
                internal ? "border-note-line bg-note/60" : "border-line-strong bg-surface shadow-card focus-within:border-ink/40"
              }`}
            >
              <div className={`flex-wrap items-center gap-2 px-3 pt-3 sm:px-3.5 sm:pt-3.5 ${expanded ? "flex" : "hidden sm:flex"}`}>
                <div
                  role="tablist"
                  aria-label="Message type"
                  className={`inline-flex rounded-full p-1 text-[13px] ${internal ? "bg-note-line/50" : "bg-stage"}`}
                >
                  {(["public", "internal"] as const).map((option) => (
                    <button
                      key={option}
                      type="button"
                      role="tab"
                      aria-selected={mode === option}
                      onClick={() => setMode(option)}
                      className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 font-semibold transition-colors ${
                        mode === option
                          ? `bg-surface shadow-sm ${option === "internal" ? "text-note-ink" : "text-ink"}`
                          : internal
                            ? "text-note-ink/70 hover:text-note-ink"
                            : "text-muted hover:text-ink"
                      }`}
                    >
                      {option === "public" ? <Mail size={13} aria-hidden="true" /> : <Lock size={13} aria-hidden="true" />}
                      {option === "public" ? `Reply to ${who.toLowerCase()}` : "Internal note"}
                    </button>
                  ))}
                </div>

                <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
                  {props.savedReplies.length > 0 && (
                    <select
                      aria-label="Insert a saved reply"
                      value=""
                      onChange={(event) => {
                        const chosen = props.savedReplies.find((reply) => reply.id === event.target.value);
                        if (chosen) setDraft((current) => (current.trim() ? `${current.trimEnd()}\n\n${chosen.body}` : chosen.body));
                      }}
                      className={COMPOSER_SELECT}
                    >
                      <option value="">Insert saved reply…</option>
                      {props.savedReplies.map((reply) => (
                        <option key={reply.id} value={reply.id}>
                          {reply.title}
                        </option>
                      ))}
                    </select>
                  )}

                  {props.articles.length > 0 && articleBase && (
                    <select
                      aria-label="Insert a link to an article"
                      value=""
                      onChange={(event) => {
                        const chosen = props.articles.find((article) => article.id === event.target.value);
                        if (!chosen) return;
                        const line = `${chosen.title}: ${articleBase}/articles/${chosen.slug}`;
                        setDraft((current) => (current.trim() ? `${current.trimEnd()}\n\n${line}` : line));
                      }}
                      className={COMPOSER_SELECT}
                    >
                      <option value="">Link an article…</option>
                      {props.articles.map((article) => (
                        <option key={article.id} value={article.id}>
                          {article.title}
                        </option>
                      ))}
                    </select>
                  )}

                  {draft.trim() && savingTitle === null && (
                    <button type="button" onClick={() => setSavingTitle("")} className={quietButton}>
                      Save as saved reply
                    </button>
                  )}
                  {savingTitle !== null && (
                    <span className="flex items-center gap-1.5">
                      <input
                        autoFocus
                        aria-label="Saved reply title"
                        value={savingTitle}
                        onChange={(event) => setSavingTitle(event.target.value)}
                        placeholder="Title"
                        className="h-8 w-40 rounded-full border border-line bg-surface px-3 text-xs placeholder:text-muted"
                      />
                      <button
                        type="button"
                        disabled={!savingTitle.trim()}
                        onClick={() => void props.onSaveReply(savingTitle.trim(), draft.trim()).then(() => setSavingTitle(null))}
                        className="h-8 rounded-full bg-ink px-3.5 text-xs font-semibold text-white transition-colors hover:bg-ink/85 disabled:opacity-50"
                      >
                        Save
                      </button>
                      <button type="button" onClick={() => setSavingTitle(null)} className={quietButton}>
                        Cancel
                      </button>
                    </span>
                  )}
                </div>
              </div>

              {internal && replyTo && (
                <p className="mx-4 mt-3 flex items-center gap-2 rounded-xl bg-note-line/40 px-3.5 py-2 text-xs text-note-ink">
                  <span className="min-w-0 flex-1 truncate">
                    Answering {replyTo.author_name ?? "a note"}: {plainMentions(replyTo.body ?? "").slice(0, 80)}
                  </span>
                  <button type="button" className="shrink-0 font-semibold underline underline-offset-2" onClick={() => setReplyTo(null)}>
                    Cancel
                  </button>
                </p>
              )}
              {/* Typing @ offers people and teams only in a note for the team. A reply to the customer mentions nobody. */}
              {reviewing ? (
                <div role="region" aria-label="Review your reply" className="px-5 py-4">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.09em] text-muted">Read it once more. This is what {customer} will see</p>
                  <div className="mt-2.5 max-h-64 overflow-y-auto whitespace-pre-wrap rounded-2xl border border-line bg-stage px-4 py-3 text-[15px] leading-relaxed">{draft.trim()}</div>
                  <p className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                    {onChat ? <MessageCircle size={12} className="shrink-0" aria-hidden="true" /> : <Mail size={12} className="shrink-0" aria-hidden="true" />}
                    {goesTo === "whatsapp"
                      ? `${customer} gets it on WhatsApp at ${channels?.phone ?? "their number"}.`
                      : onChat
                        ? `${customer} gets it on ${CHAT_CHANNEL[goesTo]}.`
                      : emailed
                        ? `${customer} is emailed at ${channels?.email ?? ticket.customer_email}.`
                        : `Shown in the help center only. It can't be sent to them.`}
                    {uploads.files.length > 0 && ` ${uploads.files.length} ${uploads.files.length === 1 ? "file goes" : "files go"} with it.`}
                  </p>
                </div>
              ) : (
                <MentionArea
                  value={draft}
                  onChange={setDraft}
                  people={internal ? mentionable : []}
                  picked={picked}
                  onPicked={setPicked}
                  rows={3}
                  label={mode === "public" ? `Reply to ${who.toLowerCase()}` : "Internal note"}
                  placeholder={mode === "public" ? `Write a reply to ${customer}…` : "Write a note only your team can see. Type @ to ask a colleague or a team."}
                  className={`bare block w-full bg-transparent text-[15px] leading-relaxed outline-none placeholder:text-muted sm:max-h-64 sm:min-h-24 sm:resize-y sm:px-5 sm:py-3.5 ${
                    expanded ? "max-h-48 min-h-20 resize-none px-4 py-3" : "h-12 min-h-0 resize-none overflow-hidden px-4 py-3"
                  }`}
                />
              )}

              {(aiDraft || uploads.files.length > 0 || uploads.error !== null) && (
                <div className="px-5 pb-3">
                  {aiDraft && (
                    <p className="rounded-2xl bg-primary-soft px-4 py-3 text-xs leading-relaxed text-primary-ink">
                      AI draft, built from {aiDraft.answer.based_on.messages} messages
                      {aiDraft.answer.based_on.verified_facts > 0 && `, ${aiDraft.answer.based_on.verified_facts} verified facts`}
                      {aiDraft.answer.based_on.saved_replies > 0 && ` and your saved replies`}. Read and edit it before you send:
                      nothing is sent until you press Send.{" "}
                      <button
                        type="button"
                        className="font-semibold underline underline-offset-2"
                        onClick={() => {
                          setDraft(aiDraft.replaced);
                          setAiDraft(null);
                        }}
                      >
                        Undo
                      </button>
                      {aiDraft.answer.sources.length > 0 && (
                        <span className="mt-1.5 block">
                          Based on{" "}
                          {aiDraft.answer.sources.map((source, index) => (
                            <span key={source.url}>
                              {index > 0 && ", "}
                              <a href={source.url} target="_blank" rel="noopener noreferrer" className="font-semibold underline underline-offset-2">
                                {source.title}
                              </a>
                            </span>
                          ))}
                          . Check the draft against {aiDraft.answer.sources.length === 1 ? "it" : "them"}.
                        </span>
                      )}
                      {aiDraft.answer.sources.length === 0 && aiDraft.answer.based_on.articles > 0 && (
                        <span className="mt-1.5 block">No published article was used for this draft.</span>
                      )}
                      {aiDraft.answer.gap && (
                        <span className="mt-1.5 block">
                          No article answers “{aiDraft.answer.gap}”. It has been added to Knowledge as something to write.
                        </span>
                      )}
                    </p>
                  )}
                  <AttachmentList attachments={uploads.files} labels={FILE_LABELS} getLink={api.attachmentLink} onRemove={uploads.remove} />
                  {uploads.error !== null && (
                    <p role="alert" className="mt-2 text-xs text-danger">
                      {uploads.error || FILE_LABELS.failed}
                    </p>
                  )}
                </div>
              )}

              <div className={`flex-wrap items-center gap-x-3 gap-y-2 border-t px-3 py-2.5 sm:px-3.5 sm:py-3 ${expanded ? "flex" : "hidden sm:flex"} ${internal ? "border-note-line/70" : "border-line"}`}>
                <AttachButton labels={FILE_LABELS} uploading={uploads.uploading} onPick={(files) => void uploads.add(files)} />
                {aiOn && open && (
                  <button type="button" disabled={drafting} onClick={() => void draftWithAi()} className={quietButton}>
                    <Sparkles size={14} aria-hidden="true" />
                    {drafting ? "Drafting…" : "Draft with AI"}
                  </button>
                )}
                <p className={`flex min-w-0 items-center gap-1.5 text-xs max-sm:order-last max-sm:basis-full sm:flex-1 sm:basis-48 sm:justify-end ${internal ? "font-medium text-note-ink" : "text-muted"}`}>
                  {internal ? (
                    <Lock size={12} className="shrink-0" aria-hidden="true" />
                  ) : onChat ? (
                    <MessageCircle size={12} className="shrink-0" aria-hidden="true" />
                  ) : (
                    <Mail size={12} className="shrink-0" aria-hidden="true" />
                  )}
                  <span className="min-w-0">
                    {internal
                      ? "Team only. The customer never sees this."
                      : onChat
                        ? `Sent to ${customer} on ${CHAT_CHANNEL[goesTo]}.`
                        : goesTo === "email"
                          ? `Visible to ${customer}, who is notified by email.`
                          : `Visible to ${customer} in the help center. It can't be sent to them.`}
                  </span>
                  {!internal && channels?.can_choose && (
                    <select
                      aria-label="Reply by"
                      value={channels.reply_by ?? (goesTo === "help_center" ? "email" : goesTo)}
                      onChange={(event) => void chooseChannel(event.target.value as ReplyChannel)}
                      className="h-7 shrink-0 rounded-full border border-line bg-surface px-2 text-xs font-medium text-ink"
                    >
                      {channels.options.map((option) => (
                        <option key={option} value={option}>
                          {option === "email" ? "Reply by email" : `Reply on ${CHAT_CHANNEL[option]}`}
                        </option>
                      ))}
                    </select>
                  )}
                </p>
                {!internal && channels?.note && <p className="basis-full text-xs text-note-ink max-sm:order-last">{channels.note}</p>}
                {reviewing && (
                  <button type="button" className={pillButton} disabled={sending} onClick={() => setReviewing(false)}>
                    Edit
                  </button>
                )}
                <button
                  type="submit"
                  disabled={sending || !draft.trim()}
                  className={`max-sm:ml-auto ${
                    internal
                      ? "inline-flex h-9 shrink-0 items-center gap-2 rounded-full bg-note-ink px-4 text-sm font-semibold text-white transition-colors hover:bg-note-ink/90 disabled:opacity-50"
                      : primaryPill
                  }`}
                >
                  {mode === "internal" ? "Add note" : !reviewing ? "Review reply" : onChat ? `Send on ${CHAT_CHANNEL[goesTo]}` : emailed ? "Send reply and email" : "Post reply"}
                  {mode === "public" && reviewing && <SendHorizontal size={15} aria-hidden="true" />}
                </button>
              </div>
            </div>
          </form>
        )}
      </main>

      <aside
        aria-label="Ticket details"
        className={`quiet-scroll w-[19.5rem] shrink-0 overflow-y-auto border-l border-line bg-surface min-[1400px]:static min-[1400px]:block min-[1400px]:shadow-none ${
          showDetails ? "fixed inset-y-0 right-0 z-10 block shadow-lift" : "hidden"
        }`}
      >
        <div className="flex items-center justify-between border-b border-line px-5 py-3 min-[1400px]:hidden">
          <p className="text-sm font-semibold">Details</p>
          <IconButton label="Close details" onClick={() => setShowDetails(false)}>
            <X size={16} />
          </IconButton>
        </div>

        <Panel title={ticket.employee ? "Employee" : "Customer"} icon={<CircleUserRound size={13} aria-hidden="true" />}>
          {ticket.customer_erased ? (
            <p className="text-muted">This customer's personal data has been erased.</p>
          ) : (
            <>
              <div className="rounded-2xl bg-stage px-4 py-4">
                <div className="flex items-center gap-3.5">
                  <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-ink text-sm font-semibold tracking-tight text-white" aria-hidden="true">
                    {initialsOf(ticket.customer_name ?? ticket.customer_email)}
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-[17px] font-semibold leading-tight tracking-tight">{ticket.customer_name ?? "Unknown name"}</p>
                    <p className="mt-1 flex items-center gap-1.5 text-xs text-muted">
                      <Mail size={12} className="shrink-0" aria-hidden="true" />
                      <span className="truncate">{ticket.customer_email ?? "No email on file"}</span>
                    </p>
                  </div>
                </div>
              </div>
              {ticket.customer_email_undeliverable && (
                <p className="mt-3 rounded-xl bg-danger-soft px-3 py-2 text-xs leading-relaxed text-danger">
                  Email to this address is failing. The customer can still read replies in the help center.
                </p>
              )}
              {!ticket.employee && (
                <CustomerLinks contactId={ticket.contact_id} ticketId={ticket.id} canManage={can(me, "customers.manage") && !props.paused} refresh={ticket} onWork={props.onTask} />
              )}
              {ticket.employee && (ticket.employee.requester.department || ticket.employee.requester.manager) && (
                <dl className="mt-3 border-t border-line pt-3">
                  {ticket.employee.requester.department && <Fact label="Department" value={ticket.employee.requester.department} />}
                  {ticket.employee.requester.manager && <Fact label="Manager" value={ticket.employee.requester.manager} />}
                </dl>
              )}
              {can(me, "data.manage") && !ticket.employee && (
                <p className="mt-3 text-right">
                  <ConfirmButton
                    label="Erase customer data"
                    question="Erase their name, email, sign-ins and all request text? This cannot be undone."
                    onConfirm={props.onErase}
                  />
                </p>
              )}
            </>
          )}
        </Panel>
        {phoneCalls && (phoneCalls.calls.length > 0 || phoneCalls.can_call) && (
          <Panel title="Phone calls" icon={<Phone size={13} aria-hidden="true" />}>
            <CallsPanel ticketId={ticket.id} state={phoneCalls} canWork={can(me, "requests.work") && !props.paused} />
          </Panel>
        )}
        {onWhatsApp && (
          <Panel title="WhatsApp" icon={<MessageCircle size={13} aria-hidden="true" />}>
            <WhatsAppPanel state={onWhatsApp} />
          </Panel>
        )}
        {agentTurns && agentTurns.length > 0 && (
          <Panel title="AI agent" icon={<Sparkles size={13} aria-hidden="true" />}>
            <AiAgentActivity turns={agentTurns} />
          </Panel>
        )}
        {rating && (
          <Panel title="Customer rating" icon={<Smile size={13} aria-hidden="true" />}>
            <RatingDetails rating={rating} />
          </Panel>
        )}

        {ticket.employee ? (
          <EmployeePanels ticketId={ticket.id} request={ticket.employee} members={props.members} editable={!props.paused} onChange={props.onTask} />
        ) : (
        <Panel
          title="Application context"
          icon={<ShieldCheck size={13} aria-hidden="true" />}
          aside={
            ticket.verified_context && (
              <span className="inline-flex items-center gap-1 rounded-full bg-primary-soft px-2 py-0.5 text-[11px] font-semibold text-primary-ink">
                <ShieldCheck size={12} aria-hidden="true" />
                Verified
              </span>
            )
          }
        >
          {ticket.verified_context ? (
            <>
              <dl>
                {ticket.verified_context.fields.map((field) => (
                  <Fact key={field.key} label={field.label} value={String(field.value)} mono />
                ))}
              </dl>
              <p className="mt-3 text-xs leading-relaxed text-muted">
                Signed by {ticket.application_name}’s backend. Captured {clockTime(ticket.verified_context.captured_at)}; it may
                have changed since.
              </p>
            </>
          ) : (
            <p className="rounded-xl border border-dashed border-line-strong px-3.5 py-3 text-[13px] leading-relaxed text-muted">No verified context was sent with this request.</p>
          )}
        </Panel>
        )}

        {!ticket.employee && !ticket.customer_erased && <OrganizationPanel ticket={ticket} paused={props.paused || !can(me, "customers.manage")} onTask={props.onTask} />}

        <IncidentPanel ticket={ticket} paused={props.paused || !can(me, "incidents.manage")} onTask={props.onTask} />

        <Panel title="Service targets" icon={<Clock3 size={13} aria-hidden="true" />}>
          <TargetCard
            label={ticket.first_response_at ? "Next reply" : "First reply"}
            due={ticket.next_response_due_at}
            missed={Boolean(ticket.response_breached_at)}
            idle={open ? "Nothing owed right now" : "Closed"}
          />
          <dl className="mt-3">
            {ticket.sla.resolution_target_minutes !== null && (
              <Fact
                label="Resolution"
                value={
                  !open
                    ? ticket.resolution_breached_at
                      ? "Target missed"
                      : "Met"
                    : ticket.resolution_paused
                      ? "Paused"
                      : ticket.resolution_due_at
                        ? `${ticket.resolution_breached_at || Date.parse(ticket.resolution_due_at) < Date.now() ? "Was due" : "Due"} ${clockTime(ticket.resolution_due_at)}`
                        : "No target"
                }
              />
            )}
          </dl>
          {ticket.resolution_breached_at && <p className="mt-3 rounded-xl bg-danger-soft px-3 py-2 text-xs leading-relaxed text-danger">The resolution target was missed.</p>}
          <p className="mt-3 text-[11px] leading-relaxed text-muted">
            {ticket.resolution_paused && open && `The resolution clock is stopped while you wait for the ${who.toLowerCase()}. `}
            {ticket.sla.working_hours ? `Counted in working hours (${ticket.sla.timezone.replaceAll("_", " ")}).` : "Every hour counts: no working hours are set."}
          </p>
        </Panel>

        <Panel title="Ownership" icon={<ArrowRightLeft size={13} aria-hidden="true" />}>
          <label className={PICK_ROW}>
            <span className="flex w-14 shrink-0 text-xs text-muted">Owner</span>
            {ticket.assignee_id ? (
              <Avatar name={props.members.find((member) => member.id === ticket.assignee_id)?.display_name ?? "?"} size="sm" tone="note" />
            ) : (
              <span className="size-7 shrink-0 rounded-full border border-dashed border-line-strong" aria-hidden="true" />
            )}
            <select
              disabled={!open}
              value={ticket.assignee_id ?? ""}
              onChange={(event) => void props.onAssign({ assignee_id: event.target.value || null })}
              className={PICK}
            >
              <option value="">Unassigned</option>
              {props.members.map((member) => (
                <option key={member.id} value={member.id}>
                  {member.display_name}
                  {member.id === me.membership_id ? " (you)" : ""}
                </option>
              ))}
            </select>
          </label>
          <label className={`${PICK_ROW} mt-2`}>
            <span className="flex w-14 shrink-0 text-xs text-muted">Queue</span>
            <span className="grid size-7 shrink-0 place-items-center" aria-hidden="true">
              <QueueDot color={props.teams.find((team) => team.id === ticket.team_id)?.color} />
            </span>
            <select
              disabled={!open}
              value={ticket.team_id ?? ""}
              onChange={(event) => void props.onAssign({ team_id: event.target.value || null })}
              className={PICK}
            >
              <option value="">No team</option>
              {props.teams.map((team) => (
                <option key={team.id} value={team.id}>
                  {team.name}
                </option>
              ))}
            </select>
          </label>
        </Panel>

        {ticket.fields.length > 0 && (
          <Panel title="Fields" icon={<SlidersHorizontal size={13} aria-hidden="true" />}>
            <div className="space-y-3.5">
              {ticket.fields.map((field) => (
                <FieldEditor key={field.key} field={field} onChange={(value) => props.onSetField(field, value)} />
              ))}
            </div>
          </Panel>
        )}

        <DiscussionsPanel ticketId={ticket.id} reference={ticket.reference} canShare={!props.paused} onOpenChannel={props.onOpenChannel} />

        <HandoffPanel ticketId={ticket.id} />

        <Panel title="Ticket" icon={<Tag size={13} aria-hidden="true" />}>
          <label className={`${PICK_ROW} mb-3`}>
            <span className="flex w-14 shrink-0 text-xs text-muted">Priority</span>
            <select
              className={PICK}
              value={ticket.priority}
              disabled={props.paused}
              onChange={(event) => {
                const next = event.target.value as Priority;
                void props.onTask(() => api.setPriority(ticket.id, next), `Priority set to ${PRIORITY_LABEL[next].toLowerCase()}`);
              }}
            >
              {PRIORITIES.map((priority) => (
                <option key={priority} value={priority}>
                  {PRIORITY_LABEL[priority]}
                </option>
              ))}
            </select>
          </label>
          <dl>
            <Fact
              label="Next action"
              value={!open ? "None" : ticket.employee?.approval?.status === "pending" ? "Manager's approval" : WAITING_ON_LABEL[ticket.waiting_on]}
            />
            {!ticket.employee && <Fact label="Category" value={ticket.category ?? "Not set"} />}
            {!ticket.employee && <Fact label="Application" value={`${ticket.application_name} (${ticket.environment_name})`} />}
            <Fact label={ticket.employee ? "Employee sees" : "Customer sees"} value={CUSTOMER_STATUS_LABEL[ticket.customer_status]} />
          </dl>
        </Panel>
      </aside>
    </>
  );
}

/**
 * Where this request is being talked about, and a way to start. Sharing a
 * request in a channel changes nothing about the request: its owner and its
 * queue stay as they are, and only people who may see it see what it is.
 */
/** Picking a request up and putting it down: why it is where it is, a reminder for oneself, and an article from what was learned. */
function HandoffPanel({ ticketId }: { ticketId: string }) {
  const [asking, setAsking] = useState(false);
  return (
    <Panel title="Hand over and follow up" icon={<Hash size={13} aria-hidden="true" />}>
      <div className="flex flex-wrap gap-1.5">
        <button type="button" className={quietButton} onClick={() => setAsking(true)}>
          <Route size={14} aria-hidden="true" />
          Why is this here?
        </button>
        <RemindMe target={{ ticket_id: ticketId }} />
        <DraftArticle from={{ ticketId }} />
      </div>
      {asking && <WhyDialog ticketId={ticketId} onClose={() => setAsking(false)} />}
    </Panel>
  );
}

function DiscussionsPanel(props: { ticketId: string; reference: string; canShare: boolean; onOpenChannel: (channelId: string, threadId: string) => void }) {
  const [discussions, setDiscussions] = useState<Discussion[] | null>(null);
  const [channels, setChannels] = useState<Channel[] | null>(null);
  const [channelId, setChannelId] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api.discussions(props.ticketId).then((result) => setDiscussions(result.discussions), () => setDiscussions([])), [props.ticketId]);
  useEffect(() => {
    setChannels(null);
    void load();
  }, [load]);

  async function share(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await api.createPost(channelId, { body: text.trim() || `Can someone look at ${props.reference}?`, ticket_id: props.ticketId });
      toast.success("Shared", { detail: "The request's owner and queue are unchanged" });
      setChannels(null);
      setText("");
      await load();
    } catch (error) {
      toast.error(error instanceof Error && error.message ? error.message : "Could not share it.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel title="Discussed in" icon={<MessagesSquare size={13} aria-hidden="true" />}>
      {discussions === null && <Loading />}
      {discussions?.length === 0 && channels === null && <p className="text-[13px] text-muted">Not shared in a channel yet.</p>}
      <ul className="space-y-2">
        {discussions?.map((entry) => (
          <li key={entry.id}>
            <button type="button" onClick={() => props.onOpenChannel(entry.channel_id, entry.thread_id)} className="block w-full rounded-xl border border-line bg-surface px-3 py-2 text-left hover:border-line-strong">
              <span className="flex items-center justify-between gap-2 text-xs text-muted">
                <span className="truncate font-medium text-ink">#{entry.channel_name}</span>
                <span className="shrink-0">{entry.reply_count === 0 ? "No replies" : `${entry.reply_count} ${entry.reply_count === 1 ? "reply" : "replies"}`}</span>
              </span>
              <span className="mt-0.5 block truncate text-muted">
                {entry.author_name}: {plainMentions(entry.excerpt ?? "")}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {props.canShare &&
        (channels === null ? (
          <button
            type="button"
            className={`${quietButton} mt-2 -ml-2`}
            onClick={() =>
              void api.channels().then((result) => {
                const joined = result.channels.filter((channel) => channel.my_role);
                setChannels(joined);
                setChannelId(joined[0]?.id ?? "");
              }, () => setChannels([]))
            }
          >
            Discuss in a channel
          </button>
        ) : channels.length === 0 ? (
          <p className="mt-2 text-muted">Join a channel first, under Channels.</p>
        ) : (
          <form onSubmit={share} className="mt-3 space-y-2">
            <select aria-label="Channel" className={`${fieldClass} h-9`} value={channelId} onChange={(event) => setChannelId(event.target.value)}>
              {channels.map((channel) => (
                <option key={channel.id} value={channel.id}>
                  #{channel.name}
                </option>
              ))}
            </select>
            <textarea aria-label="What to say" rows={2} className="w-full resize-y rounded-xl border border-line bg-surface px-3 py-2 placeholder:text-muted" value={text} onChange={(event) => setText(event.target.value)} placeholder="What do you need from them?" maxLength={2000} />
            <p className="text-xs leading-relaxed text-muted">Only people who may see this request will see what it is. Its owner and queue do not change.</p>
            <div className="flex gap-2">
              <button type="submit" disabled={busy || !channelId} className={primaryPill}>
                Share
              </button>
              <button type="button" className={pillButton} onClick={() => setChannels(null)}>
                Cancel
              </button>
            </div>
          </form>
        ))}
    </Panel>
  );
}

function names(viewers: Viewer[]): string {
  return new Intl.ListFormat(undefined, { type: "conjunction" }).format(viewers.map((viewer) => viewer.display_name));
}

// A row that reads as a value and opens as a choice: label, a small mark, and what is chosen.
const PICK_ROW = "flex items-center gap-2.5 rounded-xl bg-stage px-3 py-1.5 transition-colors focus-within:ring-2 focus-within:ring-primary/40 hover:bg-sunken";
const PICK = "h-8 min-w-0 flex-1 cursor-pointer truncate bg-transparent text-[13px] font-semibold text-ink outline-none disabled:cursor-default disabled:opacity-60";

/** One part of the details rail: a small heading and what belongs under it, ruled off from the next. */
function Panel({ title, aside, icon, children }: { title: string; aside?: ReactNode; icon?: ReactNode; children: ReactNode }) {
  return (
    <section className="border-b border-line px-5 py-5 last:border-b-0">
      <div className="mb-3.5 flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.09em] text-muted">
          {icon}
          {title}
        </h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** A target as a state before it is a time: late, close, or comfortably ahead. */
function TargetCard({ label, due, missed, idle }: { label: string; due: string | null; missed: boolean; idle: string }) {
  const state = dueLabel(due);
  const late = Boolean(state?.overdue) || missed;
  const close = !late && due !== null && Date.parse(due) - Date.now() < 3_600_000;
  const tone = !state ? "border-line bg-stage text-ink" : late ? "border-danger/20 bg-danger-soft text-danger" : close ? "border-note-line bg-note text-note-ink" : "border-line bg-stage text-ink";
  return (
    <div className={`rounded-2xl border px-4 py-3.5 ${tone}`}>
      <p className="text-[11px] font-semibold uppercase tracking-[0.08em] opacity-70">{label}</p>
      <p className="mt-1 text-[22px] font-semibold leading-tight tracking-tight">{state ? state.text : idle}</p>
      {due && (
        <p className="mt-1 text-xs opacity-80">
          {late ? "Was due" : "Due"} {clockTime(due)}
        </p>
      )}
    </div>
  );
}

/** One custom field. Text, numbers and dates are saved when the agent leaves the box or presses Enter. */
function FieldEditor({ field, onChange }: { field: TicketField; onChange: (value: FieldValue) => Promise<void> }) {
  const stored = field.value === null ? "" : String(field.value);
  const [draft, setDraft] = useState(stored);
  // Another agent, or the application, may change it while this request is open.
  useEffect(() => setDraft(stored), [stored]);

  if (field.type === "checkbox") {
    return (
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs text-muted">{field.label}</span>
        <Switch checked={field.value === true} label={field.label} onChange={(next) => void onChange(next)} />
      </div>
    );
  }

  const commit = () => {
    if (draft === stored) return;
    if (draft === "") return void onChange(null);
    if (field.type === "number") {
      const number = Number(draft);
      if (!Number.isFinite(number)) return setDraft(stored);
      return void onChange(number);
    }
    void onChange(draft);
  };

  return (
    <label className="block text-xs text-muted">
      {field.label}
      {field.type === "select" ? (
        <select value={stored} onChange={(event) => void onChange(event.target.value || null)} className={`${fieldClass} mt-1.5 font-medium text-ink`}>
          <option value="">Not set</option>
          {field.options.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      ) : (
        <input
          type={field.type === "number" ? "number" : field.type === "date" ? "date" : "text"}
          step={field.type === "number" ? "any" : undefined}
          value={draft}
          maxLength={field.type === "text" ? 500 : undefined}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
            if (event.key === "Escape") setDraft(stored);
          }}
          placeholder="Not set"
          className={`${fieldClass} mt-1.5 font-medium text-ink`}
        />
      )}
    </label>
  );
}

function Fact({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5 first:pt-0 last:pb-0">
      <dt className="shrink-0 text-[13px] text-muted">{label}</dt>
      <dd className={`min-w-0 break-words text-right text-[13px] font-semibold ${mono ? "font-mono" : ""}`}>{value}</dd>
    </div>
  );
}

/**
 * Whether this request is about an incident. Linking it means the incident's
 * updates are posted here too, so this customer is told along with the rest.
 */
function IncidentPanel(props: { ticket: TicketDetail; paused: boolean; onTask: (work: () => Promise<unknown>, done: string) => Promise<void> }) {
  const { ticket } = props;
  const [going, setGoing] = useState<Incident[] | null>(null);
  const linked = ticket.incident;

  // The incidents still going on this desk, to choose from.
  useEffect(() => {
    if (linked) return;
    let current = true;
    api.incidents().then(
      (result) => current && setGoing(result.incidents.filter((incident) => incident.status !== "resolved")),
      () => current && setGoing([]),
    );
    return () => {
      current = false;
    };
  }, [linked, ticket.id]);

  if (!linked && (!going || going.length === 0)) return null;

  return (
    <Panel title="Incident">
      {linked ? (
        <>
          <p className="font-medium leading-snug">{linked.title}</p>
          <p className="mt-2">
            <IncidentTag status={linked.status} />
          </p>
          <p className="mt-3 text-xs leading-relaxed text-muted">Updates posted on the incident appear in this conversation.</p>
          {!props.paused && (
            <button type="button" onClick={() => void props.onTask(() => api.unlinkIncident(linked.id, ticket.id), "Unlinked from the incident")} className={`${quietButton} mt-2 -ml-2.5`}>
              Unlink
            </button>
          )}
        </>
      ) : (
        <>
          <p className="text-xs leading-relaxed text-muted">Is this about a problem already being handled? Link it, and its updates are posted here.</p>
          <select
            aria-label="Link to an incident"
            value=""
            disabled={props.paused}
            onChange={(event) => {
              const id = event.target.value;
              if (id) void props.onTask(() => api.linkIncident(id, ticket.id), "Linked to the incident");
            }}
            className="mt-2 h-9 w-full rounded-lg border border-line bg-surface px-2 text-xs font-medium"
          >
            <option value="">Link to an incident…</option>
            {going!.map((incident) => (
              <option key={incident.id} value={incident.id}>
                {incident.title}
              </option>
            ))}
          </select>
        </>
      )}
    </Panel>
  );
}

/** The company this customer belongs to: what else it has open, the team's notes on it, and a way to set or change it. */
function OrganizationPanel(props: { ticket: TicketDetail; paused: boolean; onTask: (work: () => Promise<unknown>, done: string) => Promise<void> }) {
  const { ticket } = props;
  const [all, setAll] = useState<Organization[] | null>(null);
  const [choosing, setChoosing] = useState(false);
  const current = ticket.organization;

  useEffect(() => {
    setChoosing(false);
    let live = true;
    api.organizations().then(
      (result) => live && setAll(result.organizations),
      () => live && setAll([]),
    );
    return () => {
      live = false;
    };
  }, [ticket.id, current?.id]);

  // Nothing to show or choose until the workspace has an organization.
  if (!current && (!all || all.length === 0)) return null;

  const picker = (
    <select
      aria-label="Organization"
      value={current?.id ?? ""}
      disabled={props.paused}
      onChange={(event) => {
        const id = event.target.value || null;
        void props.onTask(() => api.setContactOrganization(ticket.contact_id, id), id ? "Organization set" : "Removed from the organization");
      }}
      className="mt-2 h-9 w-full rounded-lg border border-line bg-surface px-2 text-xs font-medium"
    >
      <option value="">No organization</option>
      {(all ?? []).map((organization) => (
        <option key={organization.id} value={organization.id}>
          {organization.name}
        </option>
      ))}
    </select>
  );

  return (
    <Panel title="Organization">
      {current ? (
        <>
          <p className="font-medium leading-snug">{current.name}</p>
          <p className="mt-1 text-xs text-muted">
            {current.other_open === 0 ? "No other open requests." : `${current.other_open} other open ${current.other_open === 1 ? "request" : "requests"}.`}
          </p>
          {current.notes && <p className="mt-3 whitespace-pre-line rounded-xl bg-note px-3 py-2 text-xs leading-relaxed text-note-ink">{current.notes}</p>}
          {choosing ? (
            picker
          ) : (
            !props.paused && (
              <button type="button" onClick={() => setChoosing(true)} className={`${quietButton} mt-2 -ml-2.5`}>
                Change
              </button>
            )
          )}
        </>
      ) : (
        <>
          <p className="text-xs leading-relaxed text-muted">This customer is in no organization. Choosing one moves all their requests there.</p>
          {picker}
        </>
      )}
    </Panel>
  );
}
