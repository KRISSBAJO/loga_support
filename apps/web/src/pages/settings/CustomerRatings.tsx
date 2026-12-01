import { Angry, Frown, Laugh, Meh, Smile } from "lucide-react";
import { useEffect, useState } from "react";
import { Loading } from "../../components/Loading.tsx";
import { PageHeading } from "../../components/Rail.tsx";
import { CardHeader, CardSection, SETTINGS_CARD, ToggleRow } from "../../components/SettingsKit.tsx";
import { api, type Me } from "../../lib/api.ts";
import { toast } from "../../lib/toast.tsx";
import { Switch } from "../../lib/ui.tsx";

// Whether customers are asked "How did we do?" once their request is resolved.

const FACES = [
  [Angry, "Very bad"],
  [Frown, "Bad"],
  [Meh, "Okay"],
  [Smile, "Good"],
  [Laugh, "Great"],
] as const;

export function CustomerRatingsSettings({ me, onError }: { me: Me; onError: (caught: unknown) => void }) {
  const [asking, setAsking] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const people = me.desk === "employee" ? "employees" : "customers";

  useEffect(() => {
    api.ratingSettings().then((settings) => setAsking(settings.ask_for_ratings), onError);
    // Once, when the page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function change(next: boolean) {
    setBusy(true);
    const before = asking;
    setAsking(next);
    try {
      await api.setRatingSettings(next);
      toast.success(next ? "Customers will be asked to rate" : "Rating emails are off");
    } catch (caught) {
      setAsking(before);
      onError(caught);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeading trail={`${me.workspace.name} / Settings`} title="Customer ratings">
        Half an hour after a request is resolved, the person who sent it gets one short email: how did we do? One click answers. Their score
        shows on the request and in Reports.
      </PageHeading>

      <section className={SETTINGS_CARD}>
        <CardHeader icon={Smile} title="Rating emails" description={`Sent once per request, to ${people} who have email turned on. Never for the demo workspace.`} />
        <CardSection>
          {asking === null ? (
            <Loading />
          ) : (
            <ToggleRow
              title="Ask for a rating when a request is resolved"
              control={<Switch checked={asking} label="Ask for a rating when a request is resolved" onChange={(next) => !busy && void change(next)} />}
            >
              If the request is reopened within the half hour, nothing is sent; the email goes when it is resolved again. Answers can be changed for
              30 days.
            </ToggleRow>
          )}
        </CardSection>
        <CardSection>
          <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">What they see</p>
          <div className="mt-3 rounded-2xl bg-stage px-5 py-5">
            <p className="text-[15px] font-semibold">How did we do?</p>
            <p className="mt-1 text-[13px] text-muted">Your request “Refund not received” was resolved. How was the help you got?</p>
            <div className="mt-4 grid max-w-md grid-cols-5 gap-2" aria-hidden="true">
              {FACES.map(([Face, label]) => (
                <span key={label} className="flex flex-col items-center gap-1 rounded-xl border border-line bg-surface px-1 py-2.5 text-[11px] font-semibold">
                  <Face size={20} strokeWidth={1.75} />
                  {label}
                </span>
              ))}
            </div>
            <p className="mt-3 text-xs text-muted">The score is the share of answers that are Good or Great.</p>
          </div>
        </CardSection>
      </section>
    </>
  );
}
