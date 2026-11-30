import { Clock, EyeOff, History, LifeBuoy } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Loading } from "../../components/Loading.tsx";
import { PageHeading } from "../../components/Rail.tsx";
import { CardHeader, CardSection, EmptyState, IconTile, LIST_ROW, SectionHeading, SETTINGS_CARD, StatusPill } from "../../components/SettingsKit.tsx";
import { BRAND_NAME } from "../../lib/brand.tsx";
import { request, type Me } from "../../lib/api.ts";
import { clockTime } from "../../lib/time.ts";
import { toast } from "../../lib/toast.tsx";
import { darkPill, pillButton } from "../../lib/ui.tsx";

// Whether the platform's support team may look inside this workspace. Off
// unless an administrator here turns it on, for a length of time they choose.
// Every look is listed: who, why, from when to when.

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
          <section className={SETTINGS_CARD}>
            <CardHeader
              icon={LifeBuoy}
              tone={allowed ? "warn" : "plain"}
              title={allowed ? `Allowed until ${clockTime(allowed)}` : "Not allowed"}
              description={allowed ? "Support can start a read-only look, of up to two hours at a time, until then. It stops by itself." : "Nobody from support can look inside this workspace."}
              meta={allowed ? <StatusPill tone="warn" dot>Open to support</StatusPill> : <StatusPill tone="muted">Closed</StatusPill>}
              aside={
                allowed ? (
                  <button type="button" className={darkPill} onClick={() => void set(0, "Support access withdrawn. Any look in progress has ended.")}>
                    Withdraw it now
                  </button>
                ) : (
                  <button type="button" className={pillButton} onClick={() => setChoosing(!choosing)} aria-expanded={choosing}>
                    Allow support to look
                  </button>
                )
              }
            />
            {choosing && !allowed && (
              <CardSection>
                <SectionHeading icon={Clock} title="For how long" />
                <div className="mt-4 flex flex-wrap gap-2">
                  {CHOICES.map(([hours, label]) => (
                    <button key={hours} type="button" className={pillButton} onClick={() => void set(hours, `Support may look for the next ${label.toLowerCase()}`)}>
                      {label}
                    </button>
                  ))}
                </div>
                <p className="mt-3 text-[13px] leading-relaxed text-muted">Access ends by itself when the time is up. You can withdraw it sooner.</p>
              </CardSection>
            )}
          </section>

          <section className={SETTINGS_CARD}>
            <CardHeader icon={History} tone="plain" title="Every time support has looked" description="Private channels and confidential employee requests are never opened by support access." />
            <CardSection>
              {overview.history.length === 0 ? (
                <EmptyState icon={EyeOff} title="Support has never looked">
                  If you allow access above, every look is listed here with who it was, why, and for how long.
                </EmptyState>
              ) : (
                <ul className="space-y-2">
                  {overview.history.map((entry) => {
                    const live = !entry.ended_at && new Date(entry.expires_at) > new Date();
                    return (
                      <li key={entry.id} className={LIST_ROW}>
                        <IconTile icon={LifeBuoy} tone={live ? "warn" : "muted"} size="sm" />
                        <div className="min-w-0 flex-1 basis-56">
                          <p className="flex flex-wrap items-center gap-2 font-semibold">
                            {entry.operator_name}
                            {live && (
                              <StatusPill tone="warn" dot>
                                Looking now
                              </StatusPill>
                            )}
                          </p>
                          <p className="mt-0.5 text-[14px] leading-relaxed">{entry.reason}</p>
                          <p className="mt-1 text-[13px] text-muted">
                            {clockTime(entry.started_at)} to {entry.ended_at ? clockTime(entry.ended_at) : new Date(entry.expires_at) > new Date() ? `now (ends ${clockTime(entry.expires_at)})` : clockTime(entry.expires_at)}
                          </p>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </CardSection>
          </section>
        </div>
      )}
    </>
  );
}
