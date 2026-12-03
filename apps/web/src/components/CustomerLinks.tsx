import { Link2, Mail, MessageCircle, UsersRound } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { api, ApiError, type CustomerProfile, type CustomerSummary } from "../lib/api.ts";
import { fieldClass, pillButton, primaryPill, quietButton } from "../lib/ui.tsx";
import { Field, FormPage } from "./SettingsKit.tsx";

// One customer across channels, on a request: the other ways this customer
// has reached you, their other requests, anyone who may be the same person,
// and (for those who manage customers) giving them an email address or
// WhatsApp number, or merging two customers into one.

export const CHANNEL_LABEL: Record<string, string> = {
  portal: "Help center",
  widget: "Chat widget",
  email: "Email",
  whatsapp: "WhatsApp",
  messenger: "Messenger",
  instagram: "Instagram",
  telegram: "Telegram",
  sms: "SMS",
  phone: "Phone",
  api: "Your app",
  desk: "Desk",
};
const channelLabel = (channel: string) => CHANNEL_LABEL[channel] ?? channel;
const STATUS: Record<string, string> = { open: "Open", resolved: "Resolved", closed: "Closed" };

type Work = (work: () => Promise<unknown>, done: string) => Promise<void>;

export function CustomerLinks(props: { contactId: string; ticketId: string; canManage: boolean; refresh: unknown; onWork: Work }) {
  const [profile, setProfile] = useState<CustomerProfile | null>(null);
  const [page, setPage] = useState<null | { link: true } | { merge: CustomerSummary }>(null);
  useEffect(() => {
    let live = true;
    api.customer(props.contactId).then((answer) => live && setProfile("merged_into_id" in answer ? null : answer), () => undefined);
    return () => {
      live = false;
    };
  }, [props.contactId, props.refresh]);
  if (!profile || profile.employee) return null;

  const others = profile.recent_requests.filter((request) => request.id !== props.ticketId);
  const close = () => setPage(null);

  return (
    <div className="mt-3 space-y-3 text-[13px] leading-relaxed">
      {profile.phone && (
        <p className="flex items-center gap-1.5 text-muted">
          <MessageCircle size={12} className="shrink-0" aria-hidden="true" />
          <span className="truncate">{profile.phone}</span>
        </p>
      )}
      {profile.accounts.map((account) => (
        <p key={`${account.channel}-${account.handle}`} className="flex items-center gap-1.5 text-muted">
          <MessageCircle size={12} className="shrink-0" aria-hidden="true" />
          <span className="truncate">
            {channelLabel(account.channel)}
            {account.handle ? ` @${account.handle}` : ""}
          </span>
        </p>
      ))}
      {profile.channels.length > 0 && (
        <div>
          <p className="text-xs text-muted">Has written by</p>
          <p className="mt-1 flex flex-wrap gap-1.5">
            {profile.channels.map((channel) => (
              <span key={channel} className="rounded-full bg-stage px-2 py-0.5 text-[11px] font-medium">
                {channelLabel(channel)}
              </span>
            ))}
          </p>
        </div>
      )}
      {others.length > 0 && (
        <div>
          <p className="text-xs text-muted">
            {profile.requests} requests in all. Others:
          </p>
          <ul className="mt-1 space-y-1">
            {others.slice(0, 4).map((request) => (
              <li key={request.id} className="truncate">
                <span className="font-mono text-[11px] text-muted">{request.reference}</span> {request.subject}{" "}
                <span className="text-muted">
                  · {STATUS[request.status] ?? request.status}
                  {request.channel ? `, ${channelLabel(request.channel)}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {profile.possible_matches.length > 0 && (
        <div className="rounded-xl border border-line px-3 py-2.5">
          <p className="flex items-center gap-1.5 text-xs font-semibold">
            <UsersRound size={12} aria-hidden="true" />
            May be the same person
          </p>
          <ul className="mt-1.5 space-y-2">
            {profile.possible_matches.map((match) => (
              <li key={match.id} className="flex items-center justify-between gap-2">
                <span className="min-w-0">
                  <span className="block truncate font-medium">{match.name ?? match.email ?? match.phone ?? "Unknown"}</span>
                  <span className="block truncate text-xs text-muted">
                    {match.reason === "email" ? "Same email" : "Same name"} · {match.requests} {match.requests === 1 ? "request" : "requests"}
                    {match.channels.length ? `, ${match.channels.map(channelLabel).join(", ")}` : ""}
                  </span>
                </span>
                {props.canManage && (
                  <button type="button" className={`${quietButton} shrink-0`} onClick={() => setPage({ merge: match })}>
                    Review
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {props.canManage && (
        <button type="button" className={`${pillButton} h-8 px-3 text-[12.5px]`} onClick={() => setPage({ link: true })}>
          <Link2 size={13} aria-hidden="true" />
          Link email or WhatsApp
        </button>
      )}

      {page && (
        <div className="fixed inset-0 z-40 overflow-y-auto bg-surface p-3 sm:p-6">
          <div className="mx-auto w-full max-w-2xl sm:pt-6">
            {"link" in page ? (
              <LinkPage profile={profile} onBack={close} onWork={props.onWork} onMerge={(other) => setPage({ merge: other })} />
            ) : (
              <MergePage profile={profile} other={page.merge} onBack={close} onWork={props.onWork} />
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function Who({ customer, label }: { customer: CustomerSummary; label: string }) {
  return (
    <div className="min-w-0 flex-1 basis-56 rounded-2xl border border-line px-4 py-3">
      <p className="text-[11px] font-semibold uppercase tracking-[0.09em] text-muted">{label}</p>
      <p className="mt-1.5 truncate text-[15px] font-semibold">{customer.name ?? "Unknown name"}</p>
      <p className="mt-1 flex items-center gap-1.5 text-xs text-muted">
        <Mail size={12} aria-hidden="true" />
        <span className="truncate">{customer.email ?? "No email"}</span>
      </p>
      <p className="mt-0.5 flex items-center gap-1.5 text-xs text-muted">
        <MessageCircle size={12} aria-hidden="true" />
        <span className="truncate">{customer.phone ?? "No WhatsApp number"}</span>
      </p>
      <p className="mt-1.5 text-xs text-muted">
        {customer.requests} {customer.requests === 1 ? "request" : "requests"}
        {customer.channels.length ? `, by ${customer.channels.map(channelLabel).join(", ")}` : ""}
      </p>
    </div>
  );
}

function LinkPage(props: { profile: CustomerProfile; onBack: () => void; onWork: Work; onMerge: (other: CustomerSummary) => void }) {
  const [email, setEmail] = useState(props.profile.email ?? "");
  const [phone, setPhone] = useState(props.profile.phone ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [taken, setTaken] = useState<CustomerSummary | null>(null);
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setTaken(null);
    const change: { email?: string | null; phone?: string | null } = {};
    if (email.trim() !== (props.profile.email ?? "")) change.email = email.trim() || null;
    if (phone.trim() !== (props.profile.phone ?? "")) change.phone = phone.trim() || null;
    try {
      await api.setCustomerAddresses(props.profile.id, change);
      await props.onWork(async () => undefined, "Customer updated");
      props.onBack();
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === "customer_exists") setTaken((caught.details as { other: CustomerSummary }).other);
      else setError(caught instanceof Error ? caught.message : "That could not be saved.");
      setBusy(false);
    }
  }
  return (
    <FormPage
      back={{ label: "Request", onClick: props.onBack }}
      icon={Link2}
      title="Link email or WhatsApp"
      description={`Give ${props.profile.name ?? "this customer"} their other address, so whatever they send from it comes to this customer.`}
      onSubmit={save}
      note="A WhatsApp message from this number, and a help-center sign-in with this email, will reach this customer."
      actions={
        <>
          <button type="button" className={pillButton} onClick={props.onBack}>
            Cancel
          </button>
          <button type="submit" disabled={busy} className={primaryPill}>
            Save
          </button>
        </>
      }
    >
      <Field label="Email address" optional>
        <input type="email" autoComplete="off" className={`${fieldClass} h-11`} value={email} onChange={(event) => setEmail(event.target.value)} placeholder="name@example.com" />
      </Field>
      <Field label="WhatsApp number" optional hint="With the country code, for example +234 801 234 5678.">
        <input type="tel" autoComplete="off" className={`${fieldClass} h-11`} value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="+234 801 234 5678" />
      </Field>
      {error && (
        <p role="alert" className="rounded-xl bg-danger-soft px-3.5 py-2.5 text-[13px] text-danger">
          {error}
        </p>
      )}
      {taken && (
        <div role="alert" className="space-y-3 rounded-2xl bg-note px-4 py-3.5 text-[13px] text-note-ink">
          <p>
            <span className="font-semibold">{taken.name ?? "Another customer"}</span> already has this email address or WhatsApp number. If they are the
            same person, merge the two.
          </p>
          <button type="button" className={primaryPill} onClick={() => props.onMerge(taken)}>
            Review and merge
          </button>
        </div>
      )}
    </FormPage>
  );
}

function MergePage(props: { profile: CustomerProfile; other: CustomerSummary; onBack: () => void; onWork: Work }) {
  const [busy, setBusy] = useState(false);
  const name = props.profile.name ?? "this customer";
  async function merge(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    await props.onWork(() => api.mergeCustomers(props.profile.id, props.other.id), "Customers merged");
    props.onBack();
  }
  return (
    <FormPage
      back={{ label: "Request", onClick: props.onBack }}
      icon={UsersRound}
      title="Merge two customers"
      description="Only when they are the same person. Everything of theirs moves to the customer on this request, and they become one customer."
      onSubmit={merge}
      wide
      note="This can't be undone from the desk."
      actions={
        <>
          <button type="button" className={pillButton} onClick={props.onBack}>
            Cancel
          </button>
          <button type="submit" disabled={busy} className={primaryPill}>
            Merge into {name}
          </button>
        </>
      }
    >
      <div className="flex flex-wrap gap-3">
        <Who customer={props.profile} label="Kept: on this request" />
        <Who customer={props.other} label="Merged into it" />
      </div>
      <ul className="list-disc space-y-1 pl-5 text-[13px] leading-relaxed text-muted">
        <li>
          Their {props.other.requests} {props.other.requests === 1 ? "request moves" : "requests move"} to {name}, with every message, file and rating.
        </li>
        <li>{name}'s name, email and number are kept; theirs fill in whatever is missing.</li>
        <li>From then on, email, help center and WhatsApp all reach the one customer.</li>
      </ul>
    </FormPage>
  );
}
