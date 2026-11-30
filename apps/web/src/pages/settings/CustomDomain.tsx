import { ArrowLeft, CircleCheck, CircleDashed, Copy, Globe, Pencil, RefreshCw, Trash2 } from "lucide-react";
import { Loading } from "../../components/Loading.tsx";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { PageHeading } from "../../components/Rail.tsx";
import { api, type DomainOverview } from "../../lib/api.ts";
import { clockTime } from "../../lib/time.ts";
import { toast } from "../../lib/toast.tsx";
import { darkPill, fieldClass, pillButton, primaryPill, quietButton } from "../../lib/ui.tsx";

// The workspace's own address for its customer help center. A name is only a
// claim until its DNS holds the value shown here; the page says which two
// records to publish and checks the first of them on request.

const CARD = "rounded-3xl border border-line bg-surface shadow-card";
const RECORD_USE: Record<string, string> = {
  ownership: "Shows the domain is yours. This is the record the check reads.",
  traffic: "Sends the name's visitors to your help center.",
};

function Copyable({ value, label }: { value: string; label: string }) {
  return (
    <div className="flex items-center gap-2 rounded-xl bg-canvas py-1.5 pl-3 pr-1.5">
      <code className="min-w-0 flex-1 break-all font-mono text-[13px]">{value}</code>
      <button
        type="button"
        onClick={() => void navigator.clipboard.writeText(value).then(() => toast.success("Copied."))}
        aria-label={`Copy ${label}`}
        className={quietButton}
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
      <>
        <button type="button" onClick={() => setEditing(false)} className={`${quietButton} -ml-2 mb-3`}>
          <ArrowLeft size={14} aria-hidden="true" />
          Back to custom domain
        </button>
        <PageHeading trail="Settings / Custom domain" title={domain ? "Change the domain" : "Use your own domain"}>
          A name you control, for your customer help center. Most companies use a part of their own site's name, such as help.yourcompany.com.
        </PageHeading>
        <form onSubmit={save} className={`${CARD} max-w-xl px-6 py-6`}>
          <label className="block font-medium" htmlFor="custom-domain">
            Domain name
          </label>
          <input
            id="custom-domain"
            className={`${fieldClass} mt-2 font-mono text-[13px]`}
            value={hostname}
            onChange={(event) => setHostname(event.target.value)}
            placeholder="help.yourcompany.com"
            autoComplete="off"
            spellCheck={false}
            autoFocus
            required
          />
          <p className="mt-2 text-xs leading-relaxed text-muted">
            The name alone, with no https:// and no path.
            {domain?.verified_at ? ` Saving a different name stops ${domain.hostname} serving your help center straight away.` : ""}
          </p>
          <div className="mt-5 flex flex-wrap gap-2">
            <button type="submit" disabled={busy || hostname.trim() === "" || hostname.trim().toLowerCase() === domain?.hostname} className={primaryPill}>
              Save
            </button>
            <button type="button" onClick={() => setEditing(false)} className={pillButton}>
              Cancel
            </button>
          </div>
        </form>
      </>
    );
  }

  return (
    <>
      <PageHeading trail="Settings" title="Custom domain">
        Serve your customer help center on an address of your own. The address you were given keeps working beside it.
      </PageHeading>

      {overview === null && <Loading />}

      {overview && !domain && (
        <section className={`${CARD} flex flex-wrap items-start gap-5 px-6 py-6`}>
          <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-stage">
            <Globe size={19} aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1 basis-64">
            <p className="text-xs text-muted">Your help center is at</p>
            <p className="mt-1 break-all text-lg font-medium tracking-tight">{overview.default_url.replace(/^https?:\/\//, "")}</p>
            <p className="mt-2 leading-relaxed text-muted">You have not added a domain of your own.</p>
          </div>
          <button
            onClick={() => {
              setHostname("");
              setEditing(true);
            }}
            className={primaryPill}
          >
            Use your own domain
          </button>
        </section>
      )}

      {overview && domain && (
        <>
          <section className={`${CARD} px-6 py-6`}>
            <div className="flex flex-wrap items-start gap-5">
              <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-stage">
                <Globe size={19} aria-hidden="true" />
              </span>
              <div className="min-w-0 flex-1 basis-64">
                <p className="break-all text-2xl font-medium tracking-tight">{domain.hostname}</p>
                <p className="mt-2 flex items-center gap-1.5 font-medium">
                  {domain.verified_at ? (
                    <>
                      <CircleCheck size={15} className="text-verified" aria-hidden="true" />
                      Shown to be yours on {clockTime(domain.verified_at)}
                    </>
                  ) : (
                    <>
                      <CircleDashed size={15} className="text-muted" aria-hidden="true" />
                      Waiting for its DNS record
                    </>
                  )}
                </p>
                <p className="mt-1 leading-relaxed text-muted">
                  {domain.verified_at
                    ? "Links in emails and from the desk now use this name."
                    : "Nothing is served on this name until the first record below is found."}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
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
              </div>
            </div>

            {(!domain.verified_at || domain.missing_since) && domain.last_check_error && (
              <p className={`mt-5 rounded-2xl px-4 py-3 leading-relaxed ${domain.missing_since ? "bg-note text-note-ink" : "bg-canvas"}`} role="status">
                {domain.last_check_error}
                {domain.last_checked_at ? <span className="text-muted"> Checked {clockTime(domain.last_checked_at)}.</span> : null}
              </p>
            )}
          </section>

          <section className={`${CARD} mt-4 px-6 py-6`}>
            <h2 className="text-lg font-medium tracking-tight">{domain.verified_at ? "Its DNS records" : "Add these two records where the domain's DNS is managed"}</h2>
            <ol className="mt-4 space-y-5">
              {domain.records.map((entry, index) => (
                <li key={entry.type}>
                  <p className="font-medium">
                    {index + 1}. {entry.type} record
                  </p>
                  <p className="mt-0.5 text-xs text-muted">{RECORD_USE[entry.purpose]}</p>
                  <dl className="mt-2 grid gap-2 sm:grid-cols-[5rem_1fr] sm:items-center">
                    <dt className="text-xs text-muted">Name</dt>
                    <dd>
                      <Copyable value={entry.name} label={`the ${entry.type} record's name`} />
                    </dd>
                    <dt className="text-xs text-muted">Value</dt>
                    <dd>
                      <Copyable value={entry.value} label={`the ${entry.type} record's value`} />
                    </dd>
                  </dl>
                </li>
              ))}
            </ol>
          </section>

          <div className="mt-5 flex flex-wrap items-center gap-2">
            {removing ? (
              <>
                <span className="text-muted">
                  {domain.verified_at ? `${domain.hostname} will stop serving your help center straight away.` : "The name will be given up."}
                </span>
                <button type="button" disabled={busy} onClick={() => void remove()} className={darkPill}>
                  Yes, remove it
                </button>
                <button type="button" onClick={() => setRemoving(false)} className={pillButton}>
                  Keep it
                </button>
              </>
            ) : (
              <button type="button" onClick={() => setRemoving(true)} className={pillButton}>
                <Trash2 size={14} aria-hidden="true" />
                Remove domain
              </button>
            )}
          </div>
        </>
      )}

      <p className="mt-6 max-w-2xl text-xs leading-relaxed text-muted">
        A domain serves one workspace. Keep the TXT record in place: it is looked at every day, and a domain whose record has been missing
        for three days stops serving your help center. Adding, proving and removing one are written to the audit log. The employee portal stays at its own
        address.
      </p>
    </>
  );
}
