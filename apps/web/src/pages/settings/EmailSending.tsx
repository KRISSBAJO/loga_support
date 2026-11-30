import { ArrowLeft, CircleCheck, CircleDashed, Copy, Mail, Pencil, RefreshCw, Trash2 } from "lucide-react";
import { Loading } from "../../components/Loading.tsx";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { PageHeading } from "../../components/Rail.tsx";
import { api, type SendingOverview } from "../../lib/api.ts";
import { clockTime } from "../../lib/time.ts";
import { toast } from "../../lib/toast.tsx";
import { darkPill, fieldClass, pillButton, primaryPill, quietButton } from "../../lib/ui.tsx";

// The address customers and employees get email from. An address at the
// company's own domain is used only once the domain's DNS holds the signing
// key shown here; until then, and if the key ever goes, email comes from the
// shared address as before.

const CARD = "rounded-3xl border border-line bg-surface shadow-card";

function Copyable({ value, label }: { value: string; label: string }) {
  return (
    <div className="flex items-start gap-2 rounded-xl bg-canvas py-1.5 pl-3 pr-1.5">
      <code className="min-w-0 flex-1 break-all py-1 font-mono text-[13px] leading-relaxed">{value}</code>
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

export function EmailSendingSettings({ workspaceName, onError }: { workspaceName: string; onError: (caught: unknown) => void }) {
  const [overview, setOverview] = useState<SendingOverview | null>(null);
  const [editing, setEditing] = useState(false);
  const [address, setAddress] = useState("");
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api.sendingDomain().then(setOverview, onError), [onError]);
  useEffect(() => {
    void load();
  }, [load]);

  async function run(work: () => Promise<SendingOverview>, after: (result: SendingOverview) => void) {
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
      () => api.saveSendingDomain(address),
      (result) => {
        setEditing(false);
        toast.success(result.sender?.verified_at ? "Saved." : "Saved. Publish the record, then check.");
      },
    );
  };
  const check = () =>
    run(api.verifySendingDomain, (result) => {
      if (result.sender?.verified_at) toast.success(`Email to your customers now comes from ${result.sender.address}.`);
    });
  const remove = () =>
    run(
      async () => {
        await api.removeSendingDomain();
        return api.sendingDomain();
      },
      () => {
        setRemoving(false);
        toast.success("Removed. Email comes from the shared address again.");
      },
    );

  const sender = overview?.sender ?? null;

  if (overview && editing) {
    return (
      <>
        <button type="button" onClick={() => setEditing(false)} className={`${quietButton} -ml-2 mb-3`}>
          <ArrowLeft size={14} aria-hidden="true" />
          Back to email sending
        </button>
        <PageHeading trail="Settings / Email sending" title={sender ? "Change the address" : "Send from your own address"}>
          An address at a domain your company controls. It does not need a mailbox: replies go to the request they belong to, not to this
          address.
        </PageHeading>
        <form onSubmit={save} className={`${CARD} max-w-xl px-6 py-6`}>
          <label className="block font-medium" htmlFor="sending-address">
            Send email from
          </label>
          <input
            id="sending-address"
            type="email"
            className={`${fieldClass} mt-2 font-mono text-[13px]`}
            value={address}
            onChange={(event) => setAddress(event.target.value)}
            placeholder="support@yourcompany.com"
            autoComplete="off"
            spellCheck={false}
            autoFocus
            required
          />
          <p className="mt-2 text-xs leading-relaxed text-muted">
            {sender?.verified_at
              ? `Changing only the name before the @ takes effect at once. A different domain needs a new record, and email comes from the shared address until it is found.`
              : "You will be given one DNS record to add for the domain."}
          </p>
          <div className="mt-5 flex flex-wrap gap-2">
            <button type="submit" disabled={busy || address.trim() === "" || address.trim().toLowerCase() === sender?.address} className={primaryPill}>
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
      <PageHeading trail="Settings" title="Email sending">
        The address your customers and employees get email from: replies to their requests, sign-in links and approval requests.
      </PageHeading>

      {overview === null && <Loading />}

      {overview && !sender && (
        <section className={`${CARD} flex flex-wrap items-start gap-5 px-6 py-6`}>
          <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-stage">
            <Mail size={19} aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1 basis-64">
            <p className="text-xs text-muted">Email is sent as</p>
            <p className="mt-1 text-lg font-medium tracking-tight">{workspaceName} Support</p>
            <p className="mt-2 leading-relaxed text-muted">From the address every workspace shares. You have not added one of your own.</p>
          </div>
          <button
            onClick={() => {
              setAddress("");
              setEditing(true);
            }}
            className={primaryPill}
          >
            Send from your own address
          </button>
        </section>
      )}

      {overview && sender && (
        <>
          <section className={`${CARD} px-6 py-6`}>
            <div className="flex flex-wrap items-start gap-5">
              <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-stage">
                <Mail size={19} aria-hidden="true" />
              </span>
              <div className="min-w-0 flex-1 basis-64">
                <p className="break-all text-2xl font-medium tracking-tight">{sender.address}</p>
                <p className="mt-2 flex items-center gap-1.5 font-medium">
                  {sender.verified_at ? (
                    <>
                      <CircleCheck size={15} className="text-verified" aria-hidden="true" />
                      In use since {clockTime(sender.verified_at)}
                    </>
                  ) : (
                    <>
                      <CircleDashed size={15} className="text-muted" aria-hidden="true" />
                      Waiting for its DNS record
                    </>
                  )}
                </p>
                <p className="mt-1 leading-relaxed text-muted">
                  {sender.verified_at
                    ? "Email is signed as your domain. The record is looked at again every day."
                    : "Until the record below is found, email keeps coming from the shared address."}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {!sender.verified_at && (
                  <button onClick={() => void check()} disabled={busy} className={primaryPill}>
                    <RefreshCw size={14} aria-hidden="true" />
                    {busy ? "Checking…" : "Check now"}
                  </button>
                )}
                <button
                  onClick={() => {
                    setAddress(sender.address);
                    setEditing(true);
                  }}
                  className={pillButton}
                >
                  <Pencil size={14} aria-hidden="true" />
                  Change
                </button>
              </div>
            </div>

            {!sender.verified_at && sender.last_check_error && (
              <p className="mt-5 rounded-2xl bg-canvas px-4 py-3 leading-relaxed" role="status">
                {sender.last_check_error}
                {sender.last_checked_at ? <span className="text-muted"> Checked {clockTime(sender.last_checked_at)}.</span> : null}
              </p>
            )}
          </section>

          <section className={`${CARD} mt-4 px-6 py-6`}>
            <h2 className="text-lg font-medium tracking-tight">
              {sender.verified_at ? "Its DNS record" : `Add this record where the DNS for ${sender.domain} is managed`}
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-muted">
              A TXT record holding the public half of your signing key (DKIM). {sender.verified_at ? "Keep it in place: if it goes, email drops back to the shared address." : "Copy the value whole; it is long."}
            </p>
            <dl className="mt-4 grid gap-2 sm:grid-cols-[5rem_1fr] sm:items-start">
              <dt className="pt-2.5 text-xs text-muted">Type</dt>
              <dd className="py-2 font-mono text-[13px]">{sender.record.type}</dd>
              <dt className="pt-2.5 text-xs text-muted">Name</dt>
              <dd>
                <Copyable value={sender.record.name} label="the record's name" />
              </dd>
              <dt className="pt-2.5 text-xs text-muted">Value</dt>
              <dd>
                <Copyable value={sender.record.value} label="the record's value" />
              </dd>
            </dl>
          </section>

          <div className="mt-5 flex flex-wrap items-center gap-2">
            {removing ? (
              <>
                <span className="text-muted">Email will come from the shared address again, straight away.</span>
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
                Remove address
              </button>
            )}
          </div>
        </>
      )}

      <p className="mt-6 max-w-2xl text-xs leading-relaxed text-muted">
        Replying by email keeps working: each email still carries the reply address of its request. Emails to your own team, such as
        invitations, come from the shared address. Changes here are written to the audit log.
      </p>
    </>
  );
}
