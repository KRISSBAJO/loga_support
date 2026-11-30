import { Check, FlaskConical, History, Undo2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Loading } from "../../components/Loading.tsx";
import { CardHeader, CardSection, IconTile, SETTINGS_CARD, SectionHeading, StatusPill } from "../../components/SettingsKit.tsx";
import { discovery, type PreviewedRequest, type RulePreview, type RuleVersion } from "../../lib/discovery.ts";
import { clockTime } from "../../lib/time.ts";
import { toast } from "../../lib/toast.tsx";
import { pillButton, quietButton } from "../../lib/ui.tsx";

// What lets a rule be trusted: trying it on the requests the desk has really
// had before it is switched on, and every version of it kept so a change can
// be undone.

function Reasons({ request }: { request: PreviewedRequest }) {
  return (
    <li className="px-4 py-3.5">
      <p className="flex flex-wrap items-baseline gap-x-2.5">
        <span className="rounded-md bg-stage px-1.5 py-0.5 font-mono text-[11px] text-muted">{request.reference}</span>
        <span className="min-w-0 font-semibold">{request.subject}</span>
      </p>
      <ul className="mt-2 space-y-1">
        {request.reasons.map((reason, index) => (
          <li key={index} className={`flex items-start gap-2 text-[13px] leading-relaxed ${reason.holds ? "text-muted" : "text-danger"}`}>
            {reason.holds ? <Check size={14} className="mt-0.5 shrink-0 text-verified" aria-hidden="true" /> : <X size={14} className="mt-0.5 shrink-0" aria-hidden="true" />}
            {reason.says}
          </li>
        ))}
      </ul>
    </li>
  );
}

/** Holds the rule being written against recent requests and shows what it would act on, and why. Changes nothing. */
export function DryRun(props: { conditions: object; actions: object[]; onError: (caught: unknown) => void }) {
  const [result, setResult] = useState<RulePreview | null>(null);
  const [busy, setBusy] = useState(false);
  // The rule has been edited since it was tried: what is shown no longer describes it.
  const [stale, setStale] = useState(false);
  const shape = JSON.stringify([props.conditions, props.actions]);
  useEffect(() => setStale(true), [shape]);

  function run() {
    setBusy(true);
    discovery.previewRule({ conditions: props.conditions, actions: props.actions }).then(
      (found) => {
        setResult(found);
        setStale(false);
        setBusy(false);
      },
      (error: unknown) => {
        setBusy(false);
        props.onError(error);
      },
    );
  }
  return (
    <div className="rounded-2xl border border-line bg-stage px-5 py-5">
      <div className="flex flex-wrap items-center gap-4">
        <IconTile icon={FlaskConical} tone="plain" size="sm" />
        <div className="min-w-0 flex-1 basis-64">
          <p className="font-semibold">Try it first</p>
          <p className="mt-0.5 text-[13px] leading-relaxed text-muted">See which recent requests this rule would act on, and why. Nothing is changed and nobody is written to.</p>
        </div>
        <button type="button" className={pillButton} disabled={busy} onClick={run}>
          <FlaskConical size={14} aria-hidden="true" />
          {result ? "Try again" : "Try on recent requests"}
        </button>
      </div>
      {busy && <Loading label="Trying the rule" />}
      {result && !busy && (
        <div className={`mt-5 space-y-4 border-t border-line pt-5 ${stale ? "opacity-50" : ""}`}>
          {stale && <p className="font-semibold text-note-ink">The rule has changed since this was tried. Try again.</p>}
          <p className="text-[15px]">
            Of the last <strong>{result.looked_at}</strong> requests it would have acted on <strong>{result.matched}</strong>.
          </p>
          {result.every_request && (
            <p className="rounded-xl bg-danger-soft px-4 py-2.5 text-[13px] font-medium text-danger">
              This rule has no conditions, so it acts on every request. Add one unless that is what you mean.
            </p>
          )}
          {result.would.length > 0 && <p className="text-[13px] leading-relaxed text-muted">On each: {result.would.join(" ")}</p>}
          {result.examples.length > 0 && (
            <div>
              <SectionHeading icon={Check} title="It would act on" />
              <ul className="mt-2.5 divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface">
                {result.examples.map((request) => (
                  <Reasons key={request.ticket_id} request={request} />
                ))}
              </ul>
            </div>
          )}
          {result.near_misses.length > 0 && (
            <div>
              <SectionHeading icon={X} title="It would leave alone, most nearly" />
              <ul className="mt-2.5 divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface">
                {result.near_misses.map((request) => (
                  <Reasons key={request.ticket_id} request={request} />
                ))}
              </ul>
            </div>
          )}
          <p className="text-xs leading-relaxed text-muted">Requests are judged as they stand now, which for some is not how they stood when they arrived.</p>
        </div>
      )}
    </div>
  );
}

/** Every version of a rule, newest first, with the way back to any of them. */
export function RuleHistory(props: { ruleId: string; onRolledBack: () => void; onError: (caught: unknown) => void }) {
  const [versions, setVersions] = useState<RuleVersion[] | null>(null);
  const [asking, setAsking] = useState<number | null>(null);
  useEffect(() => {
    discovery.ruleVersions(props.ruleId).then((result) => setVersions(result.versions), () => setVersions([]));
  }, [props.ruleId]);
  if (versions === null) return <Loading />;
  const newest = versions[0]?.version;
  return (
    <section className={`${SETTINGS_CARD} mt-6 max-w-4xl`}>
      <CardHeader
        icon={History}
        tone="plain"
        title="Versions"
        description="Each time the rule is saved the earlier one is kept. Going back makes an earlier version the newest; nothing is lost."
      />
      <CardSection>
        <ol className="space-y-2">
          {versions.map((entry) => {
            const current = entry.version === newest;
            return (
              <li key={entry.version} className={`flex flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl border bg-surface px-4 py-3.5 ${current ? "border-line-strong" : "border-line"}`}>
                <span
                  className={`grid size-10 shrink-0 place-items-center rounded-xl text-xs font-semibold tabular-nums ${current ? "bg-ink text-white" : "bg-stage text-ink"}`}
                >
                  v{entry.version}
                </span>
                <div className="min-w-0 flex-1 basis-56">
                  <p className="flex flex-wrap items-center gap-2 font-semibold">
                    {entry.snapshot.name}
                    {current && (
                      <StatusPill tone="good" dot>
                        Current
                      </StatusPill>
                    )}
                    <StatusPill tone={entry.snapshot.mode === "live" ? "primary" : "warn"}>{entry.snapshot.mode === "live" ? "Live" : "Testing"}</StatusPill>
                  </p>
                  <p className="mt-1 text-[13px] text-muted">
                    {entry.note ? `${entry.note} · ` : ""}
                    {entry.saved_by ?? "Someone"} · {clockTime(entry.saved_at)}
                    {entry.applied > 0 ? ` · acted on ${entry.applied} request${entry.applied === 1 ? "" : "s"}` : ""}
                  </p>
                </div>
                {!current &&
                  (asking === entry.version ? (
                    <span className="flex basis-full flex-wrap items-center justify-end gap-2 text-[13px]">
                      Make version {entry.version} the current rule?
                      <button
                        type="button"
                        className={pillButton}
                        onClick={() =>
                          void discovery.rollbackRule(props.ruleId, entry.version).then(() => {
                            toast.success(`Back to version ${entry.version}`);
                            props.onRolledBack();
                          }, props.onError)
                        }
                      >
                        Go back to it
                      </button>
                      <button type="button" className={quietButton} onClick={() => setAsking(null)}>
                        Keep the current one
                      </button>
                    </span>
                  ) : (
                    <button type="button" className={quietButton} onClick={() => setAsking(entry.version)}>
                      <Undo2 size={13} aria-hidden="true" />
                      Go back to this
                    </button>
                  ))}
              </li>
            );
          })}
        </ol>
      </CardSection>
    </section>
  );
}
