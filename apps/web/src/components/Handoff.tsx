import { AlarmClock, BookPlus, Check, Route, Sparkles, TriangleAlert, X, Zap } from "lucide-react";
import { useEffect, useState } from "react";
import { ApiError } from "../lib/api.ts";
import { discovery, laterChoices, type CatchUp, type ReminderTarget, type WhyHere } from "../lib/discovery.ts";
import { clockTime, hourTime } from "../lib/time.ts";
import { toast } from "../lib/toast.tsx";
import { quietButton } from "../lib/ui.tsx";
import { Dialog } from "./Dialog.tsx";
import { Loading } from "./Loading.tsx";

// Small things for handing work on and picking it up: "catch me up", "why is
// this here?", "remind me", and "make an article of this".

const said = (error: unknown) => toast.error(error instanceof Error && error.message ? error.message : "Something went wrong.");

const HEADING: Record<CatchUp["sections"][number]["heading"], string> = {
  FACTS: "What is established",
  DECISIONS: "What was decided",
  "OPEN QUESTIONS": "Still open",
  "NEXT ACTIONS": "Who does what next",
};

/**
 * An AI summary of a discussion, for someone who was not there. Every point
 * shows the numbers of the messages it rests on; a point that rests on none
 * is marked, so nothing is taken on trust.
 */
export function CatchUpPanel(props: { load: () => Promise<CatchUp>; onClose: () => void; onOpenSource?: ((source: CatchUp["sources"][number]) => void) | undefined }) {
  const [summary, setSummary] = useState<CatchUp | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [showing, setShowing] = useState<number | null>(null);
  const { load } = props;
  useEffect(() => {
    load().then(setSummary, (error: unknown) => setFailed(error instanceof ApiError ? error.message : "The summary could not be made just now."));
    // Asked for once, when the panel opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const source = summary?.sources.find((entry) => entry.n === showing) ?? null;
  return (
    <div className="mx-2 my-2 rounded-2xl border border-primary/50 bg-primary-soft/40 px-4 py-3.5">
      <div className="flex items-center gap-2">
        <Sparkles size={15} className="text-primary-ink" aria-hidden="true" />
        <p className="flex-1 font-semibold">Catch-up</p>
        <button type="button" className={quietButton} onClick={props.onClose} aria-label="Close the catch-up">
          <X size={14} aria-hidden="true" />
        </button>
      </div>
      {!summary && !failed && <Loading label="Reading the discussion" />}
      {failed && <p className="mt-2 text-muted">{failed}</p>}
      {summary && (
        <>
          {summary.sections.length === 0 && <p className="mt-2 text-muted">The model found nothing it could point to.</p>}
          {summary.sections.map((section) => (
            <section key={section.heading} className="mt-3">
              <h3 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">{HEADING[section.heading]}</h3>
              <ul className="mt-1 space-y-1.5">
                {section.points.map((point, index) => (
                  <li key={index} className="leading-snug">
                    {point.text}{" "}
                    {point.sources.map((n) => (
                      <button key={n} type="button" onClick={() => setShowing(showing === n ? null : n)} aria-pressed={showing === n} title="Show the message this rests on" className={`ml-0.5 rounded px-1 text-[11px] font-semibold tabular-nums ${showing === n ? "bg-ink text-white" : "bg-surface text-primary-ink hover:bg-primary-soft"}`}>
                        {n}
                      </button>
                    ))}
                    {point.unverified && (
                      <span className="ml-1 inline-flex items-center gap-1 rounded bg-note px-1.5 text-[11px] font-medium text-note-ink" title="The model named no message for this, or one that was not in the discussion. Check it before relying on it.">
                        <TriangleAlert size={11} aria-hidden="true" />
                        not backed by a message
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ))}
          {source && (
            <div className="mt-3 rounded-xl border border-line bg-surface px-3 py-2.5">
              <p className="text-xs text-muted">
                <span className="font-semibold text-ink">
                  {source.n}. {source.author}
                </span>{" "}
                · {clockTime(source.at)}
              </p>
              <p className="mt-1 leading-snug">{source.excerpt}</p>
              {props.onOpenSource && (
                <button type="button" className={`${quietButton} -ml-2 mt-1`} onClick={() => props.onOpenSource!(source)}>
                  Go to it
                </button>
              )}
            </div>
          )}
          <p className="mt-3 text-xs text-muted">
            Written by AI from {summary.based_on.items} messages you can read. Press a number to see the message a point rests on.
            {summary.unverified > 0 ? ` ${summary.unverified} point${summary.unverified === 1 ? " is" : "s are"} not backed by any message.` : ""}
          </p>
        </>
      )}
    </div>
  );
}

/** How a request came to be in its queue and with its owner: every move, who or what made it, and each rule's reasons. */
export function WhyDialog(props: { ticketId: string; onClose: () => void }) {
  const [why, setWhy] = useState<WhyHere | null>(null);
  useEffect(() => {
    discovery.why(props.ticketId).then(setWhy, (error: unknown) => {
      said(error);
      props.onClose();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.ticketId]);
  return (
    <Dialog
      title="Why is this here?"
      icon={<Route size={20} aria-hidden="true" />}
      subtitle={why ? `${why.reference} is in ${why.now.queue ? `the ${why.now.queue} queue` : "no queue"}, with ${why.now.owner ?? "nobody"}.` : "Working it out…"}
      onClose={props.onClose}
    >
      {!why && <Loading />}
      {why && (
        <div className="mt-5 space-y-5">
          <ol className="space-y-0">
            {why.steps.map((step, index) => (
              <li key={index} className="flex gap-3 border-l-2 border-line py-1.5 pl-4">
                <span className={`mt-0.5 grid size-5 shrink-0 place-items-center rounded-full ${step.automatic ? "bg-primary-soft text-primary-ink" : "bg-sunken text-muted"}`}>
                  {step.automatic ? <Zap size={11} aria-hidden="true" /> : <Check size={11} aria-hidden="true" />}
                </span>
                <span className="min-w-0">
                  {step.what} <span className="text-xs text-muted">{clockTime(step.at)}</span>
                </span>
              </li>
            ))}
          </ol>
          {why.rules.length === 0 ? (
            <p className="text-muted">No automation rule has acted on this request.</p>
          ) : (
            why.rules.map((rule) => (
              <section key={rule.id} className="rounded-2xl border border-line px-4 py-3">
                <p className="font-semibold">
                  {rule.name}
                  {rule.version !== null && <span className="ml-2 rounded-md bg-sunken px-1.5 py-0.5 text-[11px] font-medium text-muted">version {rule.version}</span>}
                </p>
                <p className="text-xs text-muted">
                  {rule.outcome === "applied" ? "Acted" : rule.outcome === "would_apply" ? "Would have acted (testing)" : "Was stopped by loop protection"} · {clockTime(rule.at)}
                </p>
                <p className="mt-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">Because</p>
                <ul className="mt-1 space-y-0.5">
                  {rule.because.map((reason, index) => (
                    <li key={index}>{reason}</li>
                  ))}
                </ul>
                <p className="mt-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">So it</p>
                <ul className="mt-1 space-y-0.5">
                  {rule.did.map((step, index) => (
                    <li key={index} className={step.done ? "" : "text-muted"}>
                      {step.says}
                      {!step.done && step.why_not ? ` Not done: ${step.why_not}` : ""}
                    </li>
                  ))}
                </ul>
              </section>
            ))
          )}
          <p className="text-xs text-muted">Each rule's reasons are checked against the request as it stands now.</p>
        </div>
      )}
    </Dialog>
  );
}

/** "Remind me": puts something aside for this person alone, with a time to bring it back or without one. */
export function RemindMe(props: { target: ReminderTarget; className?: string; label?: string }) {
  const [open, setOpen] = useState(false);
  const keep = (at: Date | null, words: string) =>
    discovery.remind(props.target, at ? at.toISOString() : null).then(() => {
      toast.success(words);
      setOpen(false);
    }, said);
  return (
    <span className="relative inline-flex">
      <button type="button" className={props.className ?? quietButton} aria-expanded={open} title="Only you are reminded. Nothing about it changes for the team." onClick={() => setOpen(!open)}>
        <AlarmClock size={14} aria-hidden="true" />
        {props.label ?? "Remind me"}
      </button>
      {open && (
        <span className="absolute right-0 top-full z-20 mt-1 flex w-56 flex-col rounded-2xl border border-line bg-surface p-1.5 shadow-lift" role="menu">
          {laterChoices().map((choice) => (
            <button key={choice.label} type="button" role="menuitem" className="rounded-lg px-3 py-2 text-left hover:bg-canvas" onClick={() => void keep(choice.at, `You will be reminded ${choice.label.toLowerCase()}`)}>
              {choice.label}
              <span className="block text-xs text-muted">{hourTime(choice.at.toISOString())}</span>
            </button>
          ))}
          <button type="button" role="menuitem" className="rounded-lg px-3 py-2 text-left hover:bg-canvas" onClick={() => void keep(null, "Saved for later")}>
            Just save it for later
            <span className="block text-xs text-muted">No time. It waits under Views, Later.</span>
          </button>
        </span>
      )}
    </span>
  );
}

/** Starts a knowledge article from a discussion. The draft is not published, and needs a second reader before it can be. */
export function DraftArticle(props: { from: { postId: string } | { ticketId: string }; className?: string }) {
  const [busy, setBusy] = useState(false);
  function draft() {
    if (!window.confirm("Start a draft article from this? It will hold what the team wrote, for you to rewrite. It is not published, and someone else must review it before it can be.")) return;
    setBusy(true);
    const work = "postId" in props.from ? discovery.articleFromThread(props.from.postId) : discovery.articleFromRequest(props.from.ticketId);
    work.then(
      (article) => {
        setBusy(false);
        toast.success(`Draft made: “${article.title}”. It is under Knowledge.`);
      },
      (error: unknown) => {
        setBusy(false);
        said(error);
      },
    );
  }
  return (
    <button type="button" className={props.className ?? quietButton} disabled={busy} onClick={draft}>
      <BookPlus size={14} aria-hidden="true" />
      Draft an article
    </button>
  );
}
