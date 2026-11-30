import { LifeBuoy } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Loading } from "../../components/Loading.tsx";
import { PageHeading } from "../../components/Rail.tsx";
import { BRAND_NAME } from "../../lib/brand.tsx";
import { request, type Me } from "../../lib/api.ts";
import { clockTime } from "../../lib/time.ts";
import { toast } from "../../lib/toast.tsx";
import { darkPill, pillButton } from "../../lib/ui.tsx";

// Whether the platform's support team may look inside this workspace. Off
// unless an administrator here turns it on, for a length of time they choose.
// Every look is listed: who, why, from when to when.

const CARD = "rounded-3xl border border-line bg-surface shadow-card";
interface Overview {
  allowed_until: string | null;
  history: { id: string; operator_name: string; reason: string; started_at: string; expires_at: string; ended_at: string | null }[];
}
const CHOICES: [number, string][] = [
  [1, "1 hour"],
  [4, "4 hours"],
  [24, "A day"],
  [72, "3 days"],
];

export function SupportAccessSettings({ me, onError }: { me: Me; onError: (caught: unknown) => void }) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [choosing, setChoosing] = useState(false);
  const load = useCallback(() => request<Overview>("/v1/admin/support-access").then(setOverview, onError), [onError]);
  useEffect(() => {
    void load();
  }, [load]);
  const set = (hours: number, words: string) =>
    request<void>("/v1/admin/support-access", { method: "PUT", body: { hours } }).then(() => {
      toast.success(words);
      setChoosing(false);
      return load();
    }, onError);
  const allowed = overview?.allowed_until && new Date(overview.allowed_until) > new Date() ? overview.allowed_until : null;

  return (
    <>
      <PageHeading trail={`${me.workspace.name} / Settings`} title="Support access">
        {BRAND_NAME}'s support team cannot see inside your workspace. If you ask them for help and they need to look, you can let them, for as long as you choose. They see what an administrator sees, can change nothing, and every look is
        listed below with who it was and why.
      </PageHeading>
      {overview === null && <Loading />}
      {overview && (
        <div className="space-y-6">
          <section className={`${CARD} flex flex-wrap items-center gap-4 px-6 py-5 sm:px-7`}>
            <span className={`grid size-11 shrink-0 place-items-center rounded-2xl ${allowed ? "bg-note text-note-ink" : "bg-sunken"}`}>
              <LifeBuoy size={20} aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1 basis-64">
              <h2 className="text-lg font-medium tracking-tight">{allowed ? `Allowed until ${clockTime(allowed)}` : "Not allowed"}</h2>
              <p className="mt-0.5 text-muted">
                {allowed ? "Support can start a read-only look, of up to two hours at a time, until then. It stops by itself." : "Nobody from support can look inside this workspace."}
              </p>
            </div>
            {allowed ? (
              <button type="button" className={darkPill} onClick={() => void set(0, "Support access withdrawn. Any look in progress has ended.")}>
                Withdraw it now
              </button>
            ) : (
              <button type="button" className={pillButton} onClick={() => setChoosing(!choosing)} aria-expanded={choosing}>
                Allow support to look
              </button>
            )}
            {choosing && !allowed && (
              <div className="flex basis-full flex-wrap items-center gap-2 border-t border-line pt-4">
                <span className="text-muted">For</span>
                {CHOICES.map(([hours, label]) => (
                  <button key={hours} type="button" className={pillButton} onClick={() => void set(hours, `Support may look for the next ${label.toLowerCase()}`)}>
                    {label}
                  </button>
                ))}
              </div>
            )}
          </section>

          <section className={`${CARD} px-6 py-5 sm:px-7`}>
            <h2 className="text-lg font-medium tracking-tight">Every time support has looked</h2>
            <p className="mt-1 text-muted">Private channels and confidential employee requests are never opened by support access.</p>
            {overview.history.length === 0 ? (
              <p className="mt-4 text-muted">Never.</p>
            ) : (
              <ul className="mt-4 divide-y divide-line rounded-2xl border border-line">
                {overview.history.map((entry) => (
                  <li key={entry.id} className="px-4 py-3">
                    <p className="font-medium">{entry.operator_name}</p>
                    <p>{entry.reason}</p>
                    <p className="mt-0.5 text-xs text-muted">
                      {clockTime(entry.started_at)} to {entry.ended_at ? clockTime(entry.ended_at) : new Date(entry.expires_at) > new Date() ? `now (ends ${clockTime(entry.expires_at)})` : clockTime(entry.expires_at)}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </>
  );
}
