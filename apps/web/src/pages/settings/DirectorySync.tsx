import { Copy, RefreshCw, TriangleAlert, UsersRound } from "lucide-react";
import { Loading } from "../../components/Loading.tsx";
import { useCallback, useEffect, useState } from "react";
import { PageHeading } from "../../components/Rail.tsx";
import { api, type ScimOverview } from "../../lib/api.ts";
import { clockTime } from "../../lib/time.ts";
import { toast } from "../../lib/toast.tsx";
import { darkPill, pillButton, primaryPill, quietButton } from "../../lib/ui.tsx";

// Directory sync: the company's identity provider adds people to the team and
// takes them off it. This page hands out the address and the token the
// provider needs. The token is shown once, when it is made.

const CARD = "rounded-3xl border border-line bg-surface shadow-card";

function Copyable({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-xs text-muted">{label}</p>
      <div className="mt-1 flex items-center gap-2 rounded-xl bg-canvas py-1.5 pl-3 pr-1.5">
        <code className="min-w-0 flex-1 break-all font-mono text-[13px]">{value}</code>
        <button type="button" onClick={() => void navigator.clipboard.writeText(value).then(() => toast.success("Copied."))} aria-label={`Copy ${label.toLowerCase()}`} className={quietButton}>
          <Copy size={13} aria-hidden="true" />
          Copy
        </button>
      </div>
    </div>
  );
}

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

  return (
    <>
      <PageHeading trail="Settings" title="Directory sync">
        Let your identity provider (Okta, Microsoft Entra and others that speak SCIM) keep your team in step with your directory. Someone
        assigned there is added here as an agent; someone removed there is removed here at once and signed out.
      </PageHeading>

      {overview === null && <Loading />}

      {overview && !overview.token && (
        <section className={`${CARD} flex flex-wrap items-start gap-5 px-6 py-6`}>
          <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-stage">
            <UsersRound size={19} aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1 basis-64">
            <p className="text-lg font-medium tracking-tight">Directory sync is off</p>
            <p className="mt-1 leading-relaxed text-muted">People are added by invitation, and removed by an administrator, under People.</p>
          </div>
          <button onClick={() => void makeToken()} disabled={busy} className={primaryPill}>
            Turn on directory sync
          </button>
        </section>
      )}

      {overview?.token && (
        <>
          {secret && (
            <section className="mb-4 rounded-3xl border border-note-line bg-note px-6 py-5 text-note-ink" role="status">
              <p className="flex items-center gap-2 font-medium">
                <TriangleAlert size={16} aria-hidden="true" />
                Copy this token now. It is not shown again.
              </p>
              <div className="mt-3 flex items-center gap-2 rounded-xl bg-surface py-1.5 pl-3 pr-1.5 text-ink">
                <code className="min-w-0 flex-1 break-all font-mono text-[13px]">{secret}</code>
                <button type="button" onClick={() => void navigator.clipboard.writeText(secret).then(() => toast.success("Copied."))} className={quietButton}>
                  <Copy size={13} aria-hidden="true" />
                  Copy
                </button>
              </div>
            </section>
          )}

          <section className={`${CARD} px-6 py-6`}>
            <div className="flex flex-wrap items-start gap-5">
              <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-stage">
                <UsersRound size={19} aria-hidden="true" />
              </span>
              <div className="min-w-0 flex-1 basis-64">
                <p className="text-lg font-medium tracking-tight">Directory sync is on</p>
                <p className="mt-1 leading-relaxed text-muted">
                  {overview.managed} {overview.managed === 1 ? "person on the team was" : "people on the team were"} added by your directory.{" "}
                  {overview.token.last_used_at ? `Last heard from ${clockTime(overview.token.last_used_at)}.` : "Your provider has not called yet."}
                </p>
              </div>
            </div>
            <div className="mt-5 space-y-3">
              <Copyable label="SCIM address (base URL), to give your provider" value={overview.base_url} />
              <div>
                <p className="text-xs text-muted">Token (bearer token)</p>
                <p className="mt-1">{secret ? "Shown above." : `Made ${clockTime(overview.token.created_at)}. It was shown once; make a new one if it is lost.`}</p>
              </div>
            </div>
          </section>

          <div className="mt-5 flex flex-wrap items-center gap-2">
            {asking === "replace" ? (
              <>
                <span className="text-muted">The token your provider has now will stop working at once.</span>
                <button type="button" disabled={busy} onClick={() => void makeToken()} className={darkPill}>
                  Yes, make a new token
                </button>
                <button type="button" onClick={() => setAsking(null)} className={pillButton}>
                  Keep this one
                </button>
              </>
            ) : asking === "off" ? (
              <>
                <span className="text-muted">Your provider will no longer add or remove anyone. People already on the team stay.</span>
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
        </>
      )}

      <p className="mt-6 max-w-2xl text-xs leading-relaxed text-muted">
        Your directory can add agents, rename them, remove them and restore them. It cannot make anyone an administrator and cannot remove
        your last one. Roles, desks and queues are still set here. What a removed person wrote is kept. Every change it makes is in the audit
        log.
      </p>
    </>
  );
}
