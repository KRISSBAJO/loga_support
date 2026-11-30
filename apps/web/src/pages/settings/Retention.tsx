import { CalendarClock, Pencil } from "lucide-react";
import { Loading } from "../../components/Loading.tsx";
import { useCallback, useEffect, useState } from "react";
import { PageHeading } from "../../components/Rail.tsx";
import { api, type RetentionSettings } from "../../lib/api.ts";
import { clockTime } from "../../lib/time.ts";
import { toast } from "../../lib/toast.tsx";
import { darkPill, pillButton, primaryPill } from "../../lib/ui.tsx";

// How long the workspace keeps what people wrote. Removing is for good, so the
// page shows what a period would remove before it is saved, and a saved
// period waits a day before it acts.

const CARD = "rounded-3xl border border-line bg-surface shadow-card";
const CHOICES = [null, 6, 12, 24, 36, 60, 84] as const;

const said = (months: number | null) =>
  months === null ? "Keep everything" : months % 12 === 0 ? `${months / 12} ${months === 12 ? "year" : "years"}` : `${months} months`;

export function RetentionSettings({ onError }: { onError: (caught: unknown) => void }) {
  const [saved, setSaved] = useState<RetentionSettings | null>(null);
  const [editing, setEditing] = useState(false);
  const [choice, setChoice] = useState<number | null>(null);
  const [preview, setPreview] = useState<{ requests: number; oldest: string | null } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api.retention().then(setSaved, onError), [onError]);
  useEffect(() => {
    void load();
  }, [load]);

  // What the period being considered would remove.
  useEffect(() => {
    setConfirming(false);
    setPreview(null);
    if (!editing || choice === null) return;
    let current = true;
    api.retentionPreview(choice).then((result) => current && setPreview(result), onError);
    return () => {
      current = false;
    };
  }, [editing, choice, onError]);

  async function save() {
    setBusy(true);
    try {
      const result = await api.saveRetention(choice);
      setSaved(result);
      setEditing(false);
      toast.success(choice === null ? "Everything will be kept." : `Saved. Nothing is removed until ${clockTime(result.takes_effect_at!)}.`);
    } catch (error) {
      onError(error);
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }

  const waiting = saved?.takes_effect_at && Date.parse(saved.takes_effect_at) > Date.now();

  return (
    <>
      <PageHeading trail="Settings" title="Retention">
        How long you keep what customers and employees wrote. Once a request has been closed for longer than the period, its messages, files
        and verified details are removed for good. The request's place in your history and reports stays.
      </PageHeading>

      {saved === null && <Loading />}

      {saved && !editing && (
        <section className={`${CARD} flex flex-wrap items-start gap-5 px-6 py-6`}>
          <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-stage">
            <CalendarClock size={19} aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1 basis-64">
            <p className="text-xs text-muted">Closed requests are kept for</p>
            <p className="mt-1 text-2xl font-medium tracking-tight">{saved.months === null ? "As long as the workspace exists" : said(saved.months)}</p>
            {saved.months !== null && (
              <p className="mt-2 leading-relaxed text-muted">
                {waiting
                  ? `This period was set recently. It starts removing on ${clockTime(saved.takes_effect_at!)}; change it before then if it is wrong.`
                  : "Checked every hour."}{" "}
                {saved.due && saved.due.requests > 0
                  ? `${saved.due.requests} closed ${saved.due.requests === 1 ? "request is" : "requests are"} past it${waiting ? "" : " and will be removed at the next check"}.`
                  : "Nothing is past it at the moment."}
              </p>
            )}
            {saved.removed > 0 && (
              <p className="mt-2 text-xs text-muted">
                So far the content of {saved.removed} {saved.removed === 1 ? "request has" : "requests have"} been removed.
              </p>
            )}
          </div>
          <button
            onClick={() => {
              setChoice(saved.months);
              setEditing(true);
            }}
            className={pillButton}
          >
            <Pencil size={14} aria-hidden="true" />
            Change
          </button>
        </section>
      )}

      {saved && editing && (
        <section className={`${CARD} px-6 py-6`}>
          <h2 className="text-lg font-medium tracking-tight">Keep closed requests for</h2>
          <div role="radiogroup" aria-label="Retention period" className="mt-4 flex flex-wrap gap-2">
            {CHOICES.map((months) => (
              <button
                key={String(months)}
                type="button"
                role="radio"
                aria-checked={choice === months}
                onClick={() => setChoice(months)}
                className={`h-10 rounded-full border px-4 font-medium transition-colors ${
                  choice === months ? "border-ink bg-ink text-white" : "border-line-strong hover:bg-canvas"
                }`}
              >
                {months === null ? "Always" : said(months)}
              </button>
            ))}
          </div>

          <div className="mt-5 rounded-2xl bg-canvas px-4 py-3 leading-relaxed" role="status">
            {choice === null ? (
              "Nothing will be removed. You can still erase one customer, or redact one message, by hand."
            ) : preview === null ? (
              "Counting…"
            ) : preview.requests === 0 ? (
              `No closed request is older than ${said(choice)} yet. Nothing would be removed today.`
            ) : (
              <>
                <strong>
                  {preview.requests} closed {preview.requests === 1 ? "request" : "requests"}
                </strong>{" "}
                {preview.requests === 1 ? "is" : "are"} already older than {said(choice)}
                {preview.oldest ? `, the oldest from ${new Date(preview.oldest).toLocaleDateString(undefined, { month: "long", year: "numeric" })}` : ""}. Their messages and
                files would be removed for good, starting a day after you save.
              </>
            )}
          </div>

          <div className="mt-5 flex flex-wrap items-center gap-2">
            {confirming ? (
              <>
                <span className="text-muted">This cannot be undone once it starts.</span>
                <button type="button" disabled={busy} onClick={() => void save()} className={darkPill}>
                  Yes, set {said(choice).toLowerCase()}
                </button>
                <button type="button" onClick={() => setConfirming(false)} className={pillButton}>
                  Go back
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  disabled={busy || choice === saved.months || (choice !== null && preview === null)}
                  // Removing people's words asks twice. Keeping more does not.
                  onClick={() => (choice !== null && preview && preview.requests > 0 ? setConfirming(true) : void save())}
                  className={primaryPill}
                >
                  Save
                </button>
                <button type="button" onClick={() => setEditing(false)} className={pillButton}>
                  Cancel
                </button>
              </>
            )}
          </div>
        </section>
      )}

      <p className="mt-6 max-w-2xl text-xs leading-relaxed text-muted">
        Open and recently closed requests are never touched. A customer whose every request has been removed is forgotten too: their name, their
        email address and their sign-ins. Each change to this setting, and each removal, is written to the audit log. The audit log itself is kept.
      </p>
    </>
  );
}
