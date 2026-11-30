import { AlarmClock, BookPlus, Bookmark, Check, ChevronRight, Route, Sparkles, TriangleAlert, X, Zap } from "lucide-react";
import { useEffect, useState } from "react";
import { ApiError } from "../lib/api.ts";
import { discovery, laterChoices, type CatchUp, type ReminderTarget, type WhyHere } from "../lib/discovery.ts";
import { clockTime, hourTime } from "../lib/time.ts";
import { toast } from "../lib/toast.tsx";
import { quietButton } from "../lib/ui.tsx";
import { Dialog } from "./Dialog.tsx";
import { Loading } from "./Loading.tsx";
import { FIELD_LABEL, IconTile, StatusPill } from "./SettingsKit.tsx";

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
    <div className="mx-2 my-3 overflow-hidden rounded-2xl border border-line bg-surface text-sm shadow-card">
      <div className="flex items-center gap-3 border-b border-line bg-primary-soft/50 px-4 py-3">
        <IconTile icon={Sparkles} tone="primary" size="sm" />
        <div className="min-w-0 flex-1">
          <p className="text-[14px] font-semibold leading-tight">Catch-up</p>
          <p className="mt-0.5 truncate text-xs text-muted">Written by AI. Every point names its messages.</p>
        </div>
        <button type="button" className={quietButton} onClick={props.onClose} aria-label="Close the catch-up">
          <X size={14} aria-hidden="true" />
        </button>
      </div>
      <div className="px-4 py-4">
        {!summary && !failed && <Loading label="Reading the discussion" />}
        {failed && <p className="text-[13px] leading-relaxed text-muted">{failed}</p>}
        {summary && (
          <div className="space-y-5">
            {summary.sections.length === 0 && <p className="text-[13px] leading-relaxed text-muted">The model found nothing it could point to.</p>}
            {summary.sections.map((section) => (
              <section key={section.heading}>
                <h3 className={FIELD_LABEL}>{HEADING[section.heading]}</h3>
                <ul className="mt-2 space-y-2">
                  {section.points.map((point, index) => (
                    <li key={index} className="flex gap-2.5 leading-relaxed">
                      <span className="mt-[0.55em] size-1.5 shrink-0 rounded-full bg-line-strong" aria-hidden="true" />
                      <span className="min-w-0">
                        {point.text}{" "}
                        {point.sources.map((n) => (
                          <button
                            key={n}
                            type="button"
                            onClick={() => setShowing(showing === n ? null : n)}
                            aria-pressed={showing === n}
                            title="Show the message this rests on"
                            className={`ml-0.5 inline-grid h-[18px] min-w-[18px] place-items-center rounded-md px-1 align-[1px] text-[10.5px] font-semibold tabular-nums transition-colors ${
                              showing === n ? "bg-ink text-white" : "bg-primary-soft text-primary-ink hover:bg-primary/20"
                            }`}
                          >
                            {n}
                          </button>
                        ))}
                        {point.unverified && (
                          <span className="ml-1.5 inline-flex items-center gap-1 rounded-full bg-note px-2 py-px align-[1px] text-[11px] font-medium text-note-ink" title="The model named no message for this, or one that was not in the discussion. Check it before relying on it.">
                            <TriangleAlert size={11} aria-hidden="true" />
                            not backed by a message
                          </span>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
            {source && (
              <div className="rounded-xl bg-stage px-3.5 py-3">
                <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted">
                  <span className="inline-grid h-[18px] min-w-[18px] place-items-center rounded-md bg-ink px-1 text-[10.5px] font-semibold tabular-nums text-white">{source.n}</span>
                  <span className="font-semibold text-ink">{source.author}</span>
                  <span aria-hidden="true">·</span>
                  {clockTime(source.at)}
                </p>
                <p className="mt-1.5 leading-relaxed">{source.excerpt}</p>
                {props.onOpenSource && (
                  <button type="button" className={`${quietButton} -ml-2.5 mt-1`} onClick={() => props.onOpenSource!(source)}>
                    Go to it
                    <ChevronRight size={12} aria-hidden="true" />
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
      {summary && (
        <p className="border-t border-line bg-canvas px-4 py-3 text-xs leading-relaxed text-muted">
          Written by AI from {summary.based_on.items} messages you can read. Press a number to see the message a point rests on.
          {summary.unverified > 0 ? ` ${summary.unverified} point${summary.unverified === 1 ? " is" : "s are"} not backed by any message.` : ""}
        </p>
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
        <div className="mt-7 space-y-6">
          <section>
            <h3 className={FIELD_LABEL}>How it got here</h3>
            <ol className="mt-3">
              {why.steps.map((step, index) => (
                <li key={index} className="relative flex gap-3.5 pb-4 last:pb-0">
                  {index < why.steps.length - 1 && <span className="absolute bottom-0 left-[11px] top-6 w-px bg-line" aria-hidden="true" />}
                  <span className={`grid size-6 shrink-0 place-items-center rounded-lg ${step.automatic ? "bg-primary-soft text-primary-ink" : "bg-stage text-muted"}`}>
                    {step.automatic ? <Zap size={12} aria-hidden="true" /> : <Check size={12} aria-hidden="true" />}
                  </span>
                  <span className="min-w-0 pt-0.5 leading-relaxed">
                    {step.what} <span className="ml-1 whitespace-nowrap text-xs text-muted">{clockTime(step.at)}</span>
                  </span>
                </li>
              ))}
            </ol>
          </section>
          {why.rules.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-line-strong px-4 py-3.5 text-[13px] leading-relaxed text-muted">No automation rule has acted on this request.</p>
          ) : (
            <section className="space-y-3">
              <h3 className={FIELD_LABEL}>Rules that acted</h3>
              {why.rules.map((rule) => (
                <section key={rule.id} className="rounded-2xl border border-line bg-surface px-4 py-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-semibold">{rule.name}</p>
                    {rule.version !== null && <StatusPill tone="muted">version {rule.version}</StatusPill>}
                  </div>
                  <p className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted">
                    <StatusPill tone={rule.outcome === "applied" ? "primary" : rule.outcome === "would_apply" ? "plain" : "warn"} dot>
                      {rule.outcome === "applied" ? "Acted" : rule.outcome === "would_apply" ? "Would have acted (testing)" : "Was stopped by loop protection"}
                    </StatusPill>
                    <span aria-hidden="true">·</span>
                    {clockTime(rule.at)}
                  </p>
                  <div className="mt-4 grid gap-4 border-t border-line pt-3.5 sm:grid-cols-2">
                    <div>
                      <p className={FIELD_LABEL}>Because</p>
                      <ul className="mt-1.5 space-y-1 leading-relaxed">
                        {rule.because.map((reason, index) => (
                          <li key={index}>{reason}</li>
                        ))}
                      </ul>
                    </div>
                    <div>
                      <p className={FIELD_LABEL}>So it</p>
                      <ul className="mt-1.5 space-y-1 leading-relaxed">
                        {rule.did.map((step, index) => (
                          <li key={index} className={step.done ? "" : "text-muted"}>
                            {step.says}
                            {!step.done && step.why_not ? ` Not done: ${step.why_not}` : ""}
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                </section>
              ))}
            </section>
          )}
          <p className="text-xs leading-relaxed text-muted">Each rule's reasons are checked against the request as it stands now.</p>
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
  const choice = "flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm transition-colors hover:bg-canvas";
  return (
    <span className="relative inline-flex">
      <button type="button" className={props.className ?? quietButton} aria-expanded={open} title="Only you are reminded. Nothing about it changes for the team." onClick={() => setOpen(!open)}>
        <AlarmClock size={14} aria-hidden="true" />
        {props.label ?? "Remind me"}
      </button>
      {open && (
        <span className="absolute right-0 top-full z-20 mt-1.5 flex w-64 flex-col rounded-2xl border border-line bg-surface p-1.5 shadow-lift" role="menu">
          <span className={`${FIELD_LABEL} px-3 pb-1 pt-2`} aria-hidden="true">
            Remind only me
          </span>
          {laterChoices().map((entry) => (
            <button key={entry.label} type="button" role="menuitem" className={choice} onClick={() => void keep(entry.at, `You will be reminded ${entry.label.toLowerCase()}`)}>
              <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-stage text-muted" aria-hidden="true">
                <AlarmClock size={13} />
              </span>
              <span className="min-w-0 flex-1 font-medium">{entry.label}</span>
              <span className="shrink-0 text-xs tabular-nums text-muted">{hourTime(entry.at.toISOString())}</span>
            </button>
          ))}
          <span className="mx-2 my-1 h-px bg-line" aria-hidden="true" />
          <button type="button" role="menuitem" className={choice} onClick={() => void keep(null, "Saved for later")}>
            <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-stage text-muted" aria-hidden="true">
              <Bookmark size={13} />
            </span>
            <span className="min-w-0">
              <span className="block font-medium">Just save it for later</span>
              <span className="block text-xs text-muted">No time. It waits under Views, Later.</span>
            </span>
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
