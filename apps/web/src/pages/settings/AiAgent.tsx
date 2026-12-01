import { Bot, CircleAlert, MessageSquareText, PenLine, Send, Sparkles } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Loading } from "../../components/Loading.tsx";
import { PageHeading } from "../../components/Rail.tsx";
import { CardHeader, CardSection, Field, FormPage, SETTINGS_CARD, StatusPill, ToggleRow } from "../../components/SettingsKit.tsx";
import { api, type AdminQueue, type AiAgentSettings, type AiAgentSetup, type AiAgentTry, type Me } from "../../lib/api.ts";
import { toast } from "../../lib/toast.tsx";
import { fieldClass, pillButton, primaryPill, Switch } from "../../lib/ui.tsx";

// The AI agent that answers customers from the help center's published
// articles and hands everything else to the team. Switched on here; its
// setup and a way to try it each open on a page of their own.

const ACTION_LABEL: Record<AiAgentTry["action"], string> = {
  answer: "Would answer",
  resolve: "Would close it as solved",
  handover: "Would hand it to the team",
};

export function AiAgentSettingsPage({ me, onError, onOpenSection }: { me: Me; onError: (caught: unknown) => void; onOpenSection?: (section: "ai") => void }) {
  const [setup, setSetup] = useState<AiAgentSetup | null>(null);
  const [queues, setQueues] = useState<AdminQueue[]>([]);
  const [page, setPage] = useState<"main" | "edit" | "try">("main");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api.aiAgent().then(setSetup, onError);
    api.adminQueues().then((overview) => setQueues(overview.queues), () => undefined);
  }, [onError]);
  useEffect(load, [load]);

  async function save(input: Partial<AiAgentSettings>, done?: string) {
    setBusy(true);
    try {
      setSetup(await api.saveAiAgent(input));
      if (done) toast.success(done);
      return true;
    } catch (caught) {
      onError(caught);
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (!setup) return <Loading />;
  if (page === "edit") return <EditAgent setup={setup} queues={queues} busy={busy} onBack={() => setPage("main")} onSave={(input) => save(input, "AI agent saved").then((ok) => ok && setPage("main"))} />;
  if (page === "try") return <TryAgent name={setup.agent.name} onBack={() => setPage("main")} onError={onError} />;

  const { agent } = setup;
  const blocked = !setup.ai_available ? "server" : !setup.ai_enabled ? "workspace" : null;
  const queueNames = agent.team_ids ? queues.filter((queue) => agent.team_ids!.includes(queue.id)).map((queue) => queue.name) : null;
  return (
    <>
      <PageHeading trail={`${me.workspace.name} / Settings`} title="AI agent">
        Answers customers straight away from your published help articles, any time of day. Whatever the articles do not cover, or a person has to act on,
        it hands to your team with a short summary. It never acts on an account, and it steps back as soon as someone on the team replies.
      </PageHeading>

      {blocked && (
        <p role="status" className="mb-5 flex items-start gap-2.5 rounded-2xl bg-note px-4 py-3 text-[13px] leading-relaxed text-note-ink">
          <CircleAlert size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
          {blocked === "server" ? (
            <span>
              This server has no AI provider yet, so the agent cannot answer. Whoever runs LogaRelay sets <code className="font-mono">ANTHROPIC_API_KEY</code>{" "}
              (or another provider's key) in the server's environment and restarts it.
            </span>
          ) : (
            <span>
              AI assistance is switched off for this workspace, so the agent cannot answer.{" "}
              {onOpenSection ? (
                <button type="button" className="font-semibold underline underline-offset-2" onClick={() => onOpenSection("ai")}>
                  Turn it on in AI assistance
                </button>
              ) : (
                "Turn it on in Settings, AI assistance."
              )}
            </span>
          )}
        </p>
      )}

      <div className="space-y-6">
        <section className={SETTINGS_CARD}>
          <CardHeader
            icon={Bot}
            title={agent.name}
            description="The name customers see beside its replies, with a line saying it is an AI assistant and how to reach a person."
            meta={
              <StatusPill tone={agent.enabled && !blocked ? "good" : "plain"} dot>
                {agent.enabled ? (blocked ? "On, but cannot answer" : "Answering customers") : "Off"}
              </StatusPill>
            }
            aside={
              <button type="button" className={pillButton} onClick={() => setPage("edit")}>
                <PenLine size={14} aria-hidden="true" />
                Edit setup
              </button>
            }
          />
          <CardSection>
            <ToggleRow
              title="Answer customers"
              control={<Switch checked={agent.enabled} label="Answer customers" onChange={(next) => !busy && void save({ enabled: next }, next ? `${agent.name} is answering customers` : `${agent.name} is off`)} />}
            >
              New messages in the help center, the widget and by email. Requests already with a person are left alone.
            </ToggleRow>
          </CardSection>
          <CardSection>
            <dl className="grid gap-x-6 gap-y-3 text-[13px] sm:grid-cols-[11rem_1fr]">
              <dt className="text-muted">Queues</dt>
              <dd className="font-medium">{queueNames ? queueNames.join(", ") || "None" : "Every queue"}</dd>
              <dt className="text-muted">Replies per request</dt>
              <dd className="font-medium">Up to {agent.max_replies}, then it hands over</dd>
              <dt className="text-muted">Your instructions</dt>
              <dd className="whitespace-pre-wrap">{agent.instructions ?? <span className="text-muted">None. It follows its built-in rules.</span>}</dd>
            </dl>
          </CardSection>
        </section>

        <section className={SETTINGS_CARD}>
          <CardHeader
            icon={MessageSquareText}
            title="Try it"
            description="Ask a question as a customer would and see what it would do, with the articles it would use. Nothing is sent to anyone."
            aside={
              <button type="button" className={primaryPill} onClick={() => setPage("try")} disabled={Boolean(blocked)}>
                <Sparkles size={14} aria-hidden="true" />
                Try a question
              </button>
            }
          />
          <CardSection>
            <ul className="space-y-2 text-[13px] leading-relaxed text-muted">
              <li><span className="font-semibold text-ink">It answers</span> only from published articles, and shows the team which ones it used.</li>
              <li><span className="font-semibold text-ink">It hands over</span> refunds, changes to bookings or accounts, complaints, anything unclear, and whatever your instructions name.</li>
              <li><span className="font-semibold text-ink">It closes a request</span> only when the customer says it is sorted; a reply opens it again.</li>
              <li><span className="font-semibold text-ink">Questions it could not answer</span> appear under Knowledge as articles to write.</li>
            </ul>
          </CardSection>
        </section>
      </div>
    </>
  );
}

function EditAgent(props: { setup: AiAgentSetup; queues: AdminQueue[]; busy: boolean; onBack: () => void; onSave: (input: Partial<AiAgentSettings>) => void }) {
  const { agent } = props.setup;
  const [name, setName] = useState(agent.name);
  const [instructions, setInstructions] = useState(agent.instructions ?? "");
  const [everyQueue, setEveryQueue] = useState(agent.team_ids === null);
  const [teamIds, setTeamIds] = useState<string[]>(agent.team_ids ?? []);
  const [maxReplies, setMaxReplies] = useState(agent.max_replies);

  function submit(event: FormEvent) {
    event.preventDefault();
    props.onSave({ name: name.trim(), instructions: instructions.trim() || null, team_ids: everyQueue ? null : teamIds, max_replies: maxReplies });
  }

  return (
    <FormPage
      back={{ label: "AI agent", onClick: props.onBack }}
      icon={Bot}
      title="Set up the AI agent"
      description="Its name, where it answers, and anything your company wants it to do or never do."
      onSubmit={submit}
      actions={
        <>
          <button type="button" className={pillButton} onClick={props.onBack}>Cancel</button>
          <button type="submit" className={primaryPill} disabled={props.busy || !name.trim() || (!everyQueue && teamIds.length === 0)}>
            {props.busy ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      <Field label="Name" hint="Shown to customers, for example “Ada” or “Tidewater assistant”. Every reply also says it is an AI assistant.">
        <input className={`${fieldClass} h-11`} value={name} maxLength={40} onChange={(event) => setName(event.target.value)} required autoFocus />
      </Field>
      <Field label="Your instructions" optional hint="Tone, and topics to always hand over. They cannot override its built-in rules: it never invents policy, never acts on an account, and hands over when unsure.">
        <textarea
          className={`${fieldClass} min-h-32 py-3 leading-relaxed`}
          value={instructions}
          maxLength={2000}
          onChange={(event) => setInstructions(event.target.value)}
          placeholder={"Be warm and brief. Use British spelling.\nAlways hand over anything about lost property or accessibility."}
        />
      </Field>
      <fieldset>
        <legend className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">Queues it answers in</legend>
        <label className="mt-3 flex items-center gap-2.5 text-sm">
          <input type="radio" checked={everyQueue} onChange={() => setEveryQueue(true)} />
          Every queue
        </label>
        <label className="mt-2 flex items-center gap-2.5 text-sm">
          <input type="radio" checked={!everyQueue} onChange={() => setEveryQueue(false)} />
          Only these
        </label>
        {!everyQueue && (
          <div className="mt-3 grid gap-2 pl-6 sm:grid-cols-2">
            {props.queues.map((queue) => (
              <label key={queue.id} className="flex items-center gap-2.5 text-sm">
                <input
                  type="checkbox"
                  checked={teamIds.includes(queue.id)}
                  onChange={(event) => setTeamIds((current) => (event.target.checked ? [...current, queue.id] : current.filter((id) => id !== queue.id)))}
                />
                {queue.name}
              </label>
            ))}
          </div>
        )}
      </fieldset>
      <Field label="Replies per request" hint="After this many replies on one request, it hands over to the team.">
        <select className={`${fieldClass} h-11 w-40`} value={maxReplies} onChange={(event) => setMaxReplies(Number(event.target.value))}>
          {[1, 2, 3, 4, 5, 6, 8, 10].map((count) => (
            <option key={count} value={count}>{count}</option>
          ))}
        </select>
      </Field>
    </FormPage>
  );
}

function TryAgent({ name, onBack, onError }: { name: string; onBack: () => void; onError: (caught: unknown) => void }) {
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<AiAgentTry | null>(null);

  async function ask(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setResult(null);
    try {
      setResult(await api.tryAiAgent(question.trim()));
    } catch (caught) {
      onError(caught);
    } finally {
      setBusy(false);
    }
  }

  return (
    <FormPage
      back={{ label: "AI agent", onClick: onBack }}
      icon={MessageSquareText}
      title={`Try ${name}`}
      description="Write what a customer might ask. It is answered exactly as a real message would be, and nothing is sent or saved."
      onSubmit={ask}
      actions={
        <>
          <button type="button" className={pillButton} onClick={onBack}>Done</button>
          <button type="submit" className={primaryPill} disabled={busy || question.trim().length < 3}>
            <Send size={14} aria-hidden="true" />
            {busy ? "Thinking…" : "Ask"}
          </button>
        </>
      }
    >
      <Field label="The customer's question">
        <textarea className={`${fieldClass} min-h-24 py-3 leading-relaxed`} value={question} maxLength={2000} onChange={(event) => setQuestion(event.target.value)} placeholder="How do I change my seat?" autoFocus />
      </Field>
      {result && (
        <div className="space-y-3" aria-live="polite">
          <StatusPill tone={result.action === "handover" ? "warn" : "good"} dot>{ACTION_LABEL[result.action]}</StatusPill>
          <div className="rounded-2xl border border-line bg-surface px-4 py-3 shadow-card">
            <p className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-muted">
              <Sparkles size={12} aria-hidden="true" />
              {name} · what the customer would see
            </p>
            <p className="whitespace-pre-wrap text-[15px] leading-relaxed">{result.reply}</p>
            <p className="mt-2 text-[13px] text-muted">{result.signature}</p>
          </div>
          {result.sources.length > 0 && (
            <p className="text-[13px] text-muted">
              Based on {result.sources.map((source, index) => (
                <span key={source.url}>{index > 0 && ", "}<a href={source.url} target="_blank" rel="noreferrer" className="font-medium text-ink underline underline-offset-2">{source.title}</a></span>
              ))}
            </p>
          )}
          {result.action === "handover" && (
            <div className="rounded-2xl bg-note px-4 py-3 text-[13px] leading-relaxed text-note-ink">
              <p className="font-semibold">Why it would hand over: {result.reason ?? "it needs a person"}</p>
              {result.summary && <p className="mt-1 whitespace-pre-wrap">{result.summary}</p>}
              {result.articles_found === 0 && <p className="mt-1">No published article matched this question. Writing one would let it answer.</p>}
            </div>
          )}
        </div>
      )}
    </FormPage>
  );
}
