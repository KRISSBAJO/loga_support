import { CircleAlert, Copy, Globe, Info, ListChecks, Pencil, RefreshCw, Trash2 } from "lucide-react";
import { Loading } from "../../components/Loading.tsx";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { PageHeading } from "../../components/Rail.tsx";
import { CardHeader, CardSection, FIELD_LABEL, FormPage, SectionHeading, SETTINGS_CARD, StatusPill, type Tone } from "../../components/SettingsKit.tsx";
import { api, type DomainOverview } from "../../lib/api.ts";
import { clockTime } from "../../lib/time.ts";
import { toast } from "../../lib/toast.tsx";
import { darkPill, fieldClass, pillButton, primaryPill, quietButton } from "../../lib/ui.tsx";

// The workspace's own address for its customer help center. A name is only a
// claim until its DNS holds the value shown here; the page says which two
// records to publish and checks the first of them on request.

const RECORD_USE: Record<string, string> = {
  ownership: "Shows the domain is yours. This is the record the check reads.",
  traffic: "Sends the name's visitors to your help center.",
};
const RECORD_TITLE: Record<string, string> = {
  ownership: "Ownership",
  traffic: "Traffic",
};

type Domain = NonNullable<DomainOverview["domain"]>;

/** Where setup stands, in one pill and one plain sentence. */
function standing(domain: Domain): { tone: Tone; label: string; line: string } {
  if (domain.verified_at && domain.missing_since)
    return {
      tone: "danger",
      label: "Record missing",
      line: `Its TXT record has not been found since ${clockTime(domain.missing_since)}. Put it back, or the name stops serving your help center.`,
    };
  if (domain.verified_at)
    return { tone: "good", label: "Verified", line: `Shown to be yours on ${clockTime(domain.verified_at)}. Links in emails and from the desk now use this name.` };
  if (domain.last_check_error)
    return { tone: "warn", label: "Not found yet", line: "The last check did not find the first record below. Nothing is served on this name until it is found." };
  return { tone: "muted", label: "Waiting for DNS", line: "Publish the two records below, then check. Nothing is served on this name until the first one is found." };
}

/** Each record's own state. Only the ownership record is read by the check. */
function recordState(domain: Domain, purpose: string): { tone: Tone; label: string } {
  if (purpose !== "ownership") return { tone: "muted", label: "Not checked" };
  if (domain.verified_at && domain.missing_since) return { tone: "danger", label: "Missing" };
  if (domain.verified_at) return { tone: "good", label: "Verified" };
  if (domain.last_check_error) return { tone: "warn", label: "Not found" };
  return { tone: "muted", label: "Waiting" };
}

function Copyable({ value, label }: { value: string; label: string }) {
  return (
    <div className="flex items-start gap-2 rounded-xl border border-line bg-stage py-1.5 pl-3 pr-1.5">
      <code className="min-w-0 flex-1 break-all py-1 font-mono text-[13px] leading-relaxed text-ink">{value}</code>
      <button
        type="button"
        onClick={() => void navigator.clipboard.writeText(value).then(() => toast.success("Copied."))}
        aria-label={`Copy ${label}`}
        className={`${quietButton} shrink-0 bg-surface`}
      >
        <Copy size={13} aria-hidden="true" />
        Copy
      </button>
    </div>
  );
}

export function CustomDomainSettings({ onError, onChanged }: { onError: (caught: unknown) => void; onChanged: () => void }) {
  const [overview, setOverview] = useState<DomainOverview | null>(null);
  const [editing, setEditing] = useState(false);
  const [hostname, setHostname] = useState("");
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api.domain().then(setOverview, onError), [onError]);
  useEffect(() => {
    void load();
  }, [load]);

  async function run(work: () => Promise<DomainOverview>, after: (result: DomainOverview) => void) {
    setBusy(true);
    try {
      const result = await work();
      setOverview(result);
      after(result);
    } catch (error) {
      onError(error);
    } finally {
      setBusy(false);
    }
  }

  const save = (event: FormEvent) => {
    event.preventDefault();
    void run(
      () => api.saveDomain(hostname),
      () => {
        setEditing(false);
        onChanged();
        toast.success("Saved. Publish the two records, then check.");
      },
    );
  };
  const check = () =>
    run(api.verifyDomain, (result) => {
      if (result.domain?.verified_at && !result.domain.missing_since) {
        onChanged();
        toast.success(`${result.domain.hostname} is yours. Links to your help center use it.`);
      }
    });
  const remove = () =>
    run(
      async () => {
        await api.removeDomain();
        return api.domain();
      },
      () => {
        setRemoving(false);
        onChanged();
        toast.success("Removed. Your help center is at its original address.");
      },
    );

  const domain = overview?.domain ?? null;

  if (overview && editing) {
    return (
      <FormPage
        back={{ label: "Back to custom domain", onClick: () => setEditing(false) }}
        icon={Globe}
        title={domain ? "Change the domain" : "Use your own domain"}
        description="A name you control, for your customer help center. Most companies use a part of their own site's name, such as help.yourcompany.com."
        onSubmit={save}
        note={domain?.verified_at ? `Saving a different name stops ${domain.hostname} serving your help center straight away.` : "You will be given two DNS records to publish next."}
        actions={
          <>
            <button type="button" onClick={() => setEditing(false)} className={pillButton}>
              Cancel
            </button>
            <button type="submit" disabled={busy || hostname.trim() === "" || hostname.trim().toLowerCase() === domain?.hostname} className={primaryPill}>
              Save
            </button>
          </>
        }
      >
        <div>
          <label className={`${FIELD_LABEL} block`} htmlFor="custom-domain">
            Domain name
          </label>
          <input
            id="custom-domain"
            className={`${fieldClass} mt-2 h-11 font-mono text-[14px]`}
            value={hostname}
            onChange={(event) => setHostname(event.target.value)}
            placeholder="help.yourcompany.com"
            autoComplete="off"
            spellCheck={false}
            autoFocus
            required
          />
          <p className="mt-1.5 text-xs leading-relaxed text-muted">The name alone, with no https:// and no path.</p>
        </div>
      </FormPage>
    );
  }

  const state = domain ? standing(domain) : null;

  return (
    <>
      <PageHeading trail="Settings" title="Custom domain">
        Serve your customer help center on an address of your own. The address you were given keeps working beside it.
      </PageHeading>

      {overview === null && <Loading />}

      {overview && !domain && (
        <section className={SETTINGS_CARD}>
          <CardHeader
            icon={Globe}
            tone="plain"
            title="No domain of your own yet"
            description="Your help center is served at the address you were given. Add a name you control and customers will see that instead."
            meta={<StatusPill tone="muted">Not set up</StatusPill>}
            aside={
              <button
                onClick={() => {
                  setHostname("");
                  setEditing(true);
                }}
                className={primaryPill}
              >
                Use your own domain
              </button>
            }
          />
          <CardSection>
            <SectionHeading icon={Globe} title="Your help center is at" />
            <p className="mt-3 break-all font-mono text-[15px] text-ink">{overview.default_url.replace(/^https?:\/\//, "")}</p>
          </CardSection>
        </section>
      )}

      {overview && domain && state && (
        <section className={SETTINGS_CARD}>
          <CardHeader
            icon={Globe}
            tone={state.tone === "good" ? "good" : state.tone === "danger" ? "danger" : "primary"}
            title={<span className="break-all">{domain.hostname}</span>}
            description={state.line}
            meta={
              <>
                <StatusPill tone={state.tone} dot>
                  {state.label}
                </StatusPill>
                {domain.last_checked_at && <span className="text-xs text-muted">Checked {clockTime(domain.last_checked_at)}</span>}
              </>
            }
            aside={
              <>
                {(!domain.verified_at || domain.missing_since) && (
                  <button onClick={() => void check()} disabled={busy} className={primaryPill}>
                    <RefreshCw size={14} aria-hidden="true" />
                    {busy ? "Checking…" : "Check now"}
                  </button>
                )}
                <button
                  onClick={() => {
                    setHostname(domain.hostname);
                    setEditing(true);
                  }}
                  className={pillButton}
                >
                  <Pencil size={14} aria-hidden="true" />
                  Change
                </button>
              </>
            }
          />

          {(!domain.verified_at || domain.missing_since) && domain.last_check_error && (
            <CardSection>
              <p
                className={`flex items-start gap-2.5 rounded-2xl px-4 py-3 text-[13px] leading-relaxed ${domain.missing_since ? "bg-danger-soft text-danger" : "bg-note text-note-ink"}`}
                role="status"
              >
                <CircleAlert size={16} className="mt-px shrink-0" aria-hidden="true" />
                <span>
                  {domain.last_check_error}
                  {domain.last_checked_at ? <span className="opacity-80"> Checked {clockTime(domain.last_checked_at)}.</span> : null}
                </span>
              </p>
            </CardSection>
          )}

          <CardSection>
            <SectionHeading icon={ListChecks} title={domain.verified_at ? "Its DNS records" : "Add these two records where the domain's DNS is managed"} />
            <ol className="mt-4 divide-y divide-line overflow-hidden rounded-2xl border border-line">
              {domain.records.map((entry, index) => {
                const recordStatus = recordState(domain, entry.purpose);
                return (
                  <li key={entry.type} className="bg-surface px-5 py-5">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex min-w-0 items-start gap-3">
                        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-stage font-mono text-[12px] font-semibold text-ink" aria-hidden="true">
                          {index + 1}
                        </span>
                        <div className="min-w-0">
                          <p className="flex flex-wrap items-center gap-2 font-semibold">
                            {entry.type} record
                            <span className="rounded-md bg-stage px-1.5 py-0.5 text-[11px] font-semibold text-muted">{RECORD_TITLE[entry.purpose] ?? entry.purpose}</span>
                          </p>
                          <p className="mt-0.5 text-[13px] leading-relaxed text-muted">{RECORD_USE[entry.purpose]}</p>
                        </div>
                      </div>
                      <StatusPill tone={recordStatus.tone} dot>
                        {recordStatus.label}
                      </StatusPill>
                    </div>
                    <dl className="mt-4 grid gap-2 sm:grid-cols-[4.5rem_1fr] sm:items-start sm:pl-12">
                      <dt className={`${FIELD_LABEL} sm:pt-3`}>Type</dt>
                      <dd className="font-mono text-[13px] sm:py-2.5">{entry.type}</dd>
                      <dt className={`${FIELD_LABEL} sm:pt-3`}>Name</dt>
                      <dd>
                        <Copyable value={entry.name} label={`the ${entry.type} record's name`} />
                      </dd>
                      <dt className={`${FIELD_LABEL} sm:pt-3`}>Value</dt>
                      <dd>
                        <Copyable value={entry.value} label={`the ${entry.type} record's value`} />
                      </dd>
                    </dl>
                  </li>
                );
              })}
            </ol>
          </CardSection>

          <CardSection className="flex flex-wrap items-center justify-between gap-3">
            {removing ? (
              <>
                <span className="text-[13px] text-muted">
                  {domain.verified_at ? `${domain.hostname} will stop serving your help center straight away.` : "The name will be given up."}
                </span>
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={() => setRemoving(false)} className={pillButton}>
                    Keep it
                  </button>
                  <button type="button" disabled={busy} onClick={() => void remove()} className={darkPill}>
                    Yes, remove it
                  </button>
                </div>
              </>
            ) : (
              <>
                <span className="text-[13px] text-muted">Your help center goes back to its original address.</span>
                <button type="button" onClick={() => setRemoving(true)} className={pillButton}>
                  <Trash2 size={14} aria-hidden="true" />
                  Remove domain
                </button>
              </>
            )}
          </CardSection>
        </section>
      )}

      <p className="mt-6 flex max-w-2xl items-start gap-2 text-xs leading-relaxed text-muted">
        <Info size={14} className="mt-px shrink-0" aria-hidden="true" />
        <span>
          A domain serves one workspace. Keep the TXT record in place: it is looked at every day, and a domain whose record has been missing for three days stops
          serving your help center. Adding, proving and removing one are written to the audit log. The employee portal stays at its own address.
        </span>
      </p>
    </>
  );
}
