import { Copy, KeyRound, Link2, RefreshCw, ShieldCheck, TriangleAlert, UsersRound } from "lucide-react";
import { Loading } from "../../components/Loading.tsx";
import { useCallback, useEffect, useState } from "react";
import { PageHeading } from "../../components/Rail.tsx";
import { CardHeader, CardSection, FIELD_LABEL, SectionHeading, SETTINGS_CARD, StatusPill } from "../../components/SettingsKit.tsx";
import { api, type ScimOverview } from "../../lib/api.ts";
import { clockTime } from "../../lib/time.ts";
import { toast } from "../../lib/toast.tsx";
import { darkPill, pillButton, primaryPill, quietButton } from "../../lib/ui.tsx";

// Directory sync: the company's identity provider adds people to the team and
// takes them off it. This page hands out the address and the token the
// provider needs. The token is shown once, when it is made.

function Copyable({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className={FIELD_LABEL}>{label}</p>
      <div className="mt-2 flex items-center gap-2 rounded-xl bg-stage py-1.5 pl-3.5 pr-1.5">
        <code className="min-w-0 flex-1 break-all font-mono text-[13px]">{value}</code>
        <button type="button" onClick={() => void navigator.clipboard.writeText(value).then(() => toast.success("Copied."))} aria-label={`Copy ${label.toLowerCase()}`} className={quietButton}>
          <Copy size={13} aria-hidden="true" />
          Copy
        </button>
      </div>
    </div>
  );
}

const FOOTNOTE =
  "Your directory can add agents, rename them, remove them and restore them. It cannot make anyone an administrator and cannot remove your last one. Roles, desks and queues are still set here. What a removed person wrote is kept. Every change it makes is in the audit log.";

export function DirectorySyncSettings({ onError }: { onError: (caught: unknown) => void }) {
  const [overview, setOverview] = useState<ScimOverview | null>(null);
  /** The token just made. Held only while this page is open. */
  const [secret, setSecret] = useState<string | null>(null);
  const [asking, setAsking] = useState<"replace" | "off" | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api.scim().then(setOverview, onError), [onError]);
  useEffect(() => {
    void load();
  }, [load]);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    try {
      await work();
    } catch (error) {
      onError(error);
    } finally {
      setBusy(false);
      setAsking(null);
    }
  }
  const makeToken = () =>
    run(async () => {
      const made = await api.makeScimToken();
      setOverview(made);
      setSecret(made.secret);
    });
  const turnOff = () =>
    run(async () => {
      await api.removeScim();
      setSecret(null);
      await load();
      toast.success("Directory sync is off. Everyone it added is still on the team.");
    });

  const rules = (
    <CardSection className="bg-stage">
      <SectionHeading icon={ShieldCheck} title="What your directory may do" />
      <p className="mt-3 max-w-2xl text-[13px] leading-relaxed text-muted">{FOOTNOTE}</p>
    </CardSection>
  );

  return (
    <>
      <PageHeading trail="Settings" title="Directory sync">
        Let your identity provider (Okta, Microsoft Entra and others that speak SCIM) keep your team in step with your directory. Someone
        assigned there is added here as an agent; someone removed there is removed here at once and signed out.
      </PageHeading>

      {overview === null && <Loading />}

      {overview && !overview.token && (
        <section className={SETTINGS_CARD}>
          <CardHeader
            icon={UsersRound}
            tone="plain"
            title="Directory sync is off"
            description="People are added by invitation, and removed by an administrator, under People."
            meta={<StatusPill tone="muted">Off</StatusPill>}
            aside={
              <button onClick={() => void makeToken()} disabled={busy} className={primaryPill}>
                Turn on directory sync
              </button>
            }
          />
          {rules}
        </section>
      )}

      {overview?.token && (
        <div className="space-y-6">
          {secret && (
            <section className="rounded-3xl border border-note-line bg-note px-6 py-5 text-note-ink sm:px-7" role="status">
              <p className="flex items-center gap-2 font-semibold">
                <TriangleAlert size={16} aria-hidden="true" />
                Copy this token now. It is not shown again.
              </p>
              <div className="mt-3 flex items-center gap-2 rounded-xl bg-surface py-1.5 pl-3.5 pr-1.5 text-ink">
                <code className="min-w-0 flex-1 break-all font-mono text-[13px]">{secret}</code>
                <button type="button" onClick={() => void navigator.clipboard.writeText(secret).then(() => toast.success("Copied."))} className={quietButton}>
                  <Copy size={13} aria-hidden="true" />
                  Copy
                </button>
              </div>
            </section>
          )}

          <section className={SETTINGS_CARD}>
            <CardHeader
              icon={UsersRound}
              tone="good"
              title="Directory sync is on"
              description={
                <>
                  {overview.managed} {overview.managed === 1 ? "person on the team was" : "people on the team were"} added by your directory.{" "}
                  {overview.token.last_used_at ? `Last heard from ${clockTime(overview.token.last_used_at)}.` : "Your provider has not called yet."}
                </>
              }
              meta={
                <StatusPill tone="good" dot>
                  On
                </StatusPill>
              }
            />

            <CardSection>
              <SectionHeading icon={Link2} title="For your provider" />
              <div className="mt-4 space-y-5">
                <Copyable label="SCIM address (base URL), to give your provider" value={overview.base_url} />
                <div>
                  <p className={FIELD_LABEL}>Token (bearer token)</p>
                  <p className="mt-2 flex items-start gap-2.5 text-[14px] leading-relaxed">
                    <KeyRound size={15} className="mt-0.5 shrink-0 text-muted" aria-hidden="true" />
                    {secret ? "Shown above." : `Made ${clockTime(overview.token.created_at)}. It was shown once; make a new one if it is lost.`}
                  </p>
                </div>
              </div>
            </CardSection>

            <CardSection>
              <div className="flex flex-wrap items-center gap-2">
                {asking === "replace" ? (
                  <>
                    <span className="mr-1 text-[14px] text-muted">The token your provider has now will stop working at once.</span>
                    <button type="button" disabled={busy} onClick={() => void makeToken()} className={darkPill}>
                      Yes, make a new token
                    </button>
                    <button type="button" onClick={() => setAsking(null)} className={pillButton}>
                      Keep this one
                    </button>
                  </>
                ) : asking === "off" ? (
                  <>
                    <span className="mr-1 text-[14px] text-muted">Your provider will no longer add or remove anyone. People already on the team stay.</span>
                    <button type="button" disabled={busy} onClick={() => void turnOff()} className={darkPill}>
                      Yes, turn it off
                    </button>
                    <button type="button" onClick={() => setAsking(null)} className={pillButton}>
                      Keep it on
                    </button>
                  </>
                ) : (
                  <>
                    <button type="button" onClick={() => setAsking("replace")} className={pillButton}>
                      <RefreshCw size={14} aria-hidden="true" />
                      Make a new token
                    </button>
                    <button type="button" onClick={() => setAsking("off")} className={pillButton}>
                      Turn off
                    </button>
                  </>
                )}
              </div>
            </CardSection>

            {rules}
          </section>
        </div>
      )}
    </>
  );
}
