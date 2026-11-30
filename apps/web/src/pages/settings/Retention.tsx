import { CalendarClock, Inbox, Pencil, ScrollText, ShieldCheck, UserX } from "lucide-react";
import { Loading } from "../../components/Loading.tsx";
import { useCallback, useEffect, useState } from "react";
import { PageHeading } from "../../components/Rail.tsx";
import { CardHeader, CardSection, FIELD_LABEL, FormPage, SectionHeading, SETTINGS_CARD, Stat, StatusPill } from "../../components/SettingsKit.tsx";
import { api, type RetentionSettings } from "../../lib/api.ts";
import { clockTime } from "../../lib/time.ts";
import { toast } from "../../lib/toast.tsx";
import { darkPill, pillButton, primaryPill } from "../../lib/ui.tsx";

// How long the workspace keeps what people wrote. Removing is for good, so the
// page shows what a period would remove before it is saved, and a saved
// period waits a day before it acts.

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
        <section className={SETTINGS_CARD}>
          <CardHeader
            icon={CalendarClock}
            tone="ink"
            title="Retention period"
            description="How long a closed request keeps what was written in it."
            meta={
              saved.months === null ? (
                <StatusPill tone="muted">Keeping everything</StatusPill>
              ) : waiting ? (
                <StatusPill tone="warn" dot>
                  Starts {clockTime(saved.takes_effect_at!)}
                </StatusPill>
              ) : (
                <StatusPill tone="good" dot>
                  In force
                </StatusPill>
              )
            }
            aside={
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
            }
          />

          <CardSection>
            <div className={`grid gap-4 ${saved.months === null ? "sm:grid-cols-2" : "sm:grid-cols-3"}`}>
              <Stat label="Closed requests are kept for" value={saved.months === null ? "Always" : said(saved.months)} />
              {saved.months !== null && <Stat label="Past the period now" value={saved.due?.requests ?? 0} tone={saved.due && saved.due.requests > 0 ? "warn" : undefined} />}
              <Stat label="Removed so far" value={saved.removed} />
            </div>
            {saved.months === null ? (
              <p className="mt-4 px-1 text-[14px] leading-relaxed text-muted">Closed requests are kept as long as the workspace exists.</p>
            ) : (
              <p className="mt-4 px-1 text-[14px] leading-relaxed text-muted">
                {waiting
                  ? `This period was set recently. It starts removing on ${clockTime(saved.takes_effect_at!)}; change it before then if it is wrong.`
                  : "Checked every hour."}{" "}
                {saved.due && saved.due.requests > 0
                  ? `${saved.due.requests} closed ${saved.due.requests === 1 ? "request is" : "requests are"} past it${waiting ? "" : " and will be removed at the next check"}.`
                  : "Nothing is past it at the moment."}
              </p>
            )}
            {saved.removed > 0 && (
              <p className="mt-1.5 px-1 text-[13px] text-muted">
                So far the content of {saved.removed} {saved.removed === 1 ? "request has" : "requests have"} been removed.
              </p>
            )}
          </CardSection>

          <CardSection>
            <SectionHeading icon={ShieldCheck} title="What is never touched" />
            <ul className="mt-4 space-y-3 text-[14px] leading-relaxed text-muted">
              <li className="flex items-start gap-3">
                <Inbox size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                Open and recently closed requests are never touched. The request's place in your history and reports stays.
              </li>
              <li className="flex items-start gap-3">
                <UserX size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                A customer whose every request has been removed is forgotten too: their name, their email address and their sign-ins.
              </li>
              <li className="flex items-start gap-3">
                <ScrollText size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                Each change to this setting, and each removal, is written to the audit log. The audit log itself is kept.
              </li>
            </ul>
          </CardSection>
        </section>
      )}

      {saved && editing && (
        <FormPage
          back={{ label: "Retention", onClick: () => setEditing(false) }}
          icon={CalendarClock}
          tone="ink"
          title="Keep closed requests for"
          description="Pick how long a closed request keeps its messages, files and verified details."
          side={
            <div>
              <p className={FIELD_LABEL}>What this would remove</p>
              <div className="mt-3 text-[14px] leading-relaxed" role="status">
                {choice === null ? (
                  "Nothing will be removed. You can still erase one customer, or redact one message, by hand."
                ) : preview === null ? (
                  <span className="text-muted">Counting…</span>
                ) : preview.requests === 0 ? (
                  `No closed request is older than ${said(choice)} yet. Nothing would be removed today.`
                ) : (
                  <>
                    <strong>
                      {preview.requests} closed {preview.requests === 1 ? "request" : "requests"}
                    </strong>{" "}
                    {preview.requests === 1 ? "is" : "are"} already older than {said(choice)}
                    {preview.oldest ? `, the oldest from ${new Date(preview.oldest).toLocaleDateString(undefined, { month: "long", year: "numeric" })}` : ""}. Their
                    messages and files would be removed for good, starting a day after you save.
                  </>
                )}
              </div>
            </div>
          }
          note={confirming ? <span className="font-semibold text-danger">This cannot be undone once it starts.</span> : "Each change is written to the audit log, and a new period waits a day before it removes anything."}
          actions={
            confirming ? (
              <>
                <button type="button" onClick={() => setConfirming(false)} className={pillButton}>
                  Go back
                </button>
                <button type="button" disabled={busy} onClick={() => void save()} className={darkPill}>
                  Yes, set {said(choice).toLowerCase()}
                </button>
              </>
            ) : (
              <>
                <button type="button" onClick={() => setEditing(false)} className={pillButton}>
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busy || choice === saved.months || (choice !== null && preview === null)}
                  // Removing people's words asks twice. Keeping more does not.
                  onClick={() => (choice !== null && preview && preview.requests > 0 ? setConfirming(true) : void save())}
                  className={primaryPill}
                >
                  Save
                </button>
              </>
            )
          }
        >
          <div>
            <p className={FIELD_LABEL}>Retention period</p>
            <div role="radiogroup" aria-label="Retention period" className="mt-3 flex flex-wrap gap-1 rounded-3xl bg-stage p-1">
              {CHOICES.map((months) => (
                <button
                  key={String(months)}
                  type="button"
                  role="radio"
                  aria-checked={choice === months}
                  onClick={() => setChoice(months)}
                  className={`h-9 whitespace-nowrap rounded-full px-4 text-[13px] font-semibold transition-colors ${
                    choice === months ? "bg-ink text-white shadow-sm" : "text-muted hover:bg-surface hover:text-ink"
                  }`}
                >
                  {months === null ? "Always" : said(months)}
                </button>
              ))}
            </div>
            <p className="mt-3 text-[13px] leading-relaxed text-muted">
              Once a request has been closed for longer than this, its messages, files and verified details are removed for good.
            </p>
          </div>
        </FormPage>
      )}
    </>
  );
}
