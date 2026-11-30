import { CircleAlert, Copy, Info, KeyRound, Mail, Pencil, RefreshCw, Trash2, Users } from "lucide-react";
import { Loading } from "../../components/Loading.tsx";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { PageHeading } from "../../components/Rail.tsx";
import { CardHeader, CardSection, FIELD_LABEL, FormPage, SectionHeading, SETTINGS_CARD, StatusPill, type Tone } from "../../components/SettingsKit.tsx";
import { api, type SendingOverview } from "../../lib/api.ts";
import { clockTime } from "../../lib/time.ts";
import { toast } from "../../lib/toast.tsx";
import { darkPill, fieldClass, pillButton, primaryPill, quietButton } from "../../lib/ui.tsx";

// The address customers and employees get email from. An address at the
// company's own domain is used only once the domain's DNS holds the signing
// key shown here; until then, and if the key ever goes, email comes from the
// shared address as before.

type Sender = NonNullable<SendingOverview["sender"]>;

/** Where setup stands, in one pill and one plain sentence. */
function standing(sender: Sender): { tone: Tone; label: string; record: string; line: string } {
  if (sender.verified_at)
    return {
      tone: "good",
      label: "In use",
      record: "Verified",
      line: `In use since ${clockTime(sender.verified_at)}. Email is signed as your domain, and the record is looked at again every day.`,
    };
  if (sender.last_check_error)
    return { tone: "warn", label: "Not found yet", record: "Not found", line: "The last check did not find the record below. Until it is found, email keeps coming from the shared address." };
  return { tone: "muted", label: "Waiting for DNS", record: "Waiting", line: "Publish the record below, then check. Until it is found, email keeps coming from the shared address." };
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
      <FormPage
        back={{ label: "Back to email sending", onClick: () => setEditing(false) }}
        icon={Mail}
        title={sender ? "Change the address" : "Send from your own address"}
        description="An address at a domain your company controls. It does not need a mailbox: replies go to the request they belong to, not to this address."
        onSubmit={save}
        note={
          sender?.verified_at
            ? "Changing only the name before the @ takes effect at once. A different domain needs a new record, and email comes from the shared address until it is found."
            : "You will be given one DNS record to add for the domain."
        }
        actions={
          <>
            <button type="button" onClick={() => setEditing(false)} className={pillButton}>
              Cancel
            </button>
            <button type="submit" disabled={busy || address.trim() === "" || address.trim().toLowerCase() === sender?.address} className={primaryPill}>
              Save
            </button>
          </>
        }
      >
        <div>
          <label className={`${FIELD_LABEL} block`} htmlFor="sending-address">
            Send email from
          </label>
          <input
            id="sending-address"
            type="email"
            className={`${fieldClass} mt-2 h-11 font-mono text-[14px]`}
            value={address}
            onChange={(event) => setAddress(event.target.value)}
            placeholder="support@yourcompany.com"
            autoComplete="off"
            spellCheck={false}
            autoFocus
            required
          />
        </div>
      </FormPage>
    );
  }

  const state = sender ? standing(sender) : null;

  return (
    <>
      <PageHeading trail="Settings" title="Email sending">
        The address your customers and employees get email from: replies to their requests, sign-in links and approval requests.
      </PageHeading>

      {overview === null && <Loading />}

      {overview && !sender && (
        <section className={SETTINGS_CARD}>
          <CardHeader
            icon={Mail}
            tone="plain"
            title="Sending from the shared address"
            description="From the address every workspace shares. You have not added one of your own."
            meta={<StatusPill tone="muted">Not set up</StatusPill>}
            aside={
              <button
                onClick={() => {
                  setAddress("");
                  setEditing(true);
                }}
                className={primaryPill}
              >
                Send from your own address
              </button>
            }
          />
          <CardSection>
            <SectionHeading icon={Users} title="Email is sent as" />
            <p className="mt-3 text-[15px] font-semibold tracking-tight">{workspaceName} Support</p>
          </CardSection>
        </section>
      )}

      {overview && sender && state && (
        <section className={SETTINGS_CARD}>
          <CardHeader
            icon={Mail}
            tone={state.tone === "good" ? "good" : "primary"}
            title={<span className="break-all">{sender.address}</span>}
            description={state.line}
            meta={
              <>
                <StatusPill tone={state.tone} dot>
                  {state.label}
                </StatusPill>
                {sender.last_checked_at && <span className="text-xs text-muted">Checked {clockTime(sender.last_checked_at)}</span>}
              </>
            }
            aside={
              <>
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
              </>
            }
          />

          {!sender.verified_at && sender.last_check_error && (
            <CardSection>
              <p className="flex items-start gap-2.5 rounded-2xl bg-note px-4 py-3 text-[13px] leading-relaxed text-note-ink" role="status">
                <CircleAlert size={16} className="mt-px shrink-0" aria-hidden="true" />
                <span>
                  {sender.last_check_error}
                  {sender.last_checked_at ? <span className="opacity-80"> Checked {clockTime(sender.last_checked_at)}.</span> : null}
                </span>
              </p>
            </CardSection>
          )}

          <CardSection>
            <SectionHeading icon={KeyRound} title={sender.verified_at ? "Its DNS record" : `Add this record where the DNS for ${sender.domain} is managed`} />
            <div className="mt-4 overflow-hidden rounded-2xl border border-line bg-surface px-5 py-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 font-semibold">
                    {sender.record.type} record
                    <span className="rounded-md bg-stage px-1.5 py-0.5 text-[11px] font-semibold text-muted">Signing key (DKIM)</span>
                  </p>
                  <p className="mt-0.5 text-[13px] leading-relaxed text-muted">
                    Holds the public half of your signing key.{" "}
                    {sender.verified_at ? "Keep it in place: if it goes, email drops back to the shared address." : "Copy the value whole; it is long."}
                  </p>
                </div>
                <StatusPill tone={state.tone} dot>
                  {state.record}
                </StatusPill>
              </div>
              <dl className="mt-4 grid gap-2 sm:grid-cols-[4.5rem_1fr] sm:items-start">
                <dt className={`${FIELD_LABEL} sm:pt-3`}>Type</dt>
                <dd className="font-mono text-[13px] sm:py-2.5">{sender.record.type}</dd>
                <dt className={`${FIELD_LABEL} sm:pt-3`}>Name</dt>
                <dd>
                  <Copyable value={sender.record.name} label="the record's name" />
                </dd>
                <dt className={`${FIELD_LABEL} sm:pt-3`}>Value</dt>
                <dd>
                  <Copyable value={sender.record.value} label="the record's value" />
                </dd>
              </dl>
            </div>
          </CardSection>

          <CardSection className="flex flex-wrap items-center justify-between gap-3">
            {removing ? (
              <>
                <span className="text-[13px] text-muted">Email will come from the shared address again, straight away.</span>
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
                <span className="text-[13px] text-muted">Email goes back to coming from the shared address.</span>
                <button type="button" onClick={() => setRemoving(true)} className={pillButton}>
                  <Trash2 size={14} aria-hidden="true" />
                  Remove address
                </button>
              </>
            )}
          </CardSection>
        </section>
      )}

      <p className="mt-6 flex max-w-2xl items-start gap-2 text-xs leading-relaxed text-muted">
        <Info size={14} className="mt-px shrink-0" aria-hidden="true" />
        <span>
          Replying by email keeps working: each email still carries the reply address of its request. Emails to your own team, such as invitations, come from the
          shared address. Changes here are written to the audit log.
        </span>
      </p>
    </>
  );
}
