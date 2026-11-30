import { ArrowLeft, RefreshCw, Send } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Loading } from "../../components/Loading.tsx";
import { PageHeading } from "../../components/Rail.tsx";
import { api, type AdminDelivery, type DirectoryPerson, type Me, type NotificationPolicy, type PushKind } from "../../lib/api.ts";
import { clockTime, timeAgo } from "../../lib/time.ts";
import { toast } from "../../lib/toast.tsx";
import { fieldClass, pillButton, primaryPill, quietButton, Switch } from "../../lib/ui.tsx";
import { ConfirmButton } from "../Settings.tsx";

// What the workspace insists on about notifications, the Microsoft Teams
// channel that hears every page, and the record of what was sent to whom.

const CARD = "rounded-3xl border border-line bg-surface shadow-card";
const KINDS: { key: PushKind; label: string }[] = [
  { key: "escalation", label: "Escalations and pages" },
  { key: "assigned", label: "Something handed to a person" },
  { key: "mention", label: "Mentions" },
  { key: "reply", label: "Replies" },
  { key: "reminder", label: "Reminders" },
];
const ROUTE: Record<string, string> = { push_web: "Browser", push_mobile: "Phone app", email: "Email", sms: "SMS", whatsapp: "WhatsApp", teams: "Teams" };
const STATUS: Record<string, { label: string; tone: string }> = {
  sent: { label: "Sent", tone: "text-verified" },
  failed: { label: "Failed", tone: "text-danger" },
  held: { label: "Held", tone: "text-muted" },
  skipped: { label: "Not sent", tone: "text-muted" },
};

export function ReachSettings({ me, onError }: { me: Me; onError: (caught: unknown) => void }) {
  const [policy, setPolicy] = useState<NotificationPolicy | null>(null);
  const [page, setPage] = useState<"main" | "teams">("main");
  const load = useCallback(() => api.notificationPolicy().then(setPolicy, onError), [onError]);
  useEffect(() => {
    void load();
  }, [load]);
  const save = (change: Parameters<typeof api.saveNotificationPolicy>[0], said = "Saved") =>
    api.saveNotificationPolicy(change).then((next) => {
      setPolicy(next);
      toast.success(said);
    }, onError);

  if (page === "teams") {
    return (
      <TeamsForm
        onBack={() => {
          setPage("main");
          void load();
        }}
        onError={onError}
      />
    );
  }

  return (
    <>
      <PageHeading trail={`${me.workspace.name} / Settings`} title="Notifications">
        Each person chooses how they are notified. This is what the workspace decides for everyone, and the record of what was sent.
      </PageHeading>
      {policy === null && <Loading />}
      {policy && (
        <div className="space-y-6">
          <section className={`${CARD} px-6 py-5 sm:px-7`}>
            <h2 className="text-lg font-medium tracking-tight">What nobody can turn off</h2>
            <p className="mt-1 text-muted">People still choose their quiet hours. These kinds are always sent to their devices outside them.</p>
            <ul className="mt-3 space-y-2">
              {KINDS.map((kind) => (
                <li key={kind.key}>
                  <label className="flex items-center gap-3">
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-ink"
                      checked={policy.mandatory_kinds.includes(kind.key)}
                      onChange={(event) => void save({ mandatory_kinds: event.target.checked ? [...policy.mandatory_kinds, kind.key] : policy.mandatory_kinds.filter((entry) => entry !== kind.key) })}
                    />
                    <span>{kind.label}</span>
                  </label>
                </li>
              ))}
            </ul>
            <div className="mt-5 flex items-start justify-between gap-4 border-t border-line pt-4">
              <div>
                <p className="font-medium">Escalations always get through</p>
                <p className="text-muted">A page reaches a person during their pause or quiet hours, even if they have said it should wait.</p>
              </div>
              <Switch checked={policy.urgent_always_breaks} label="Escalations always get through" onChange={(next) => void save({ urgent_always_breaks: next })} />
            </div>
          </section>

          <section className={`${CARD} px-6 py-5 sm:px-7`}>
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-lg font-medium tracking-tight">Text messages</h2>
                <p className="mt-1 text-muted">
                  {policy.available.sms || policy.available.whatsapp
                    ? `This server can send ${[policy.available.sms ? `SMS (${policy.available.sms_services.join(" and ")})` : null, policy.available.whatsapp ? "WhatsApp" : null].filter(Boolean).join(" and ")}. Each person adds and confirms their own number under Notification preferences, and is texted only about what they choose: by default, pages.`
                    : "No text service is set up on this server yet, so nothing can be texted. Push and email are not affected."}
                </p>
              </div>
              <Switch checked={policy.text_allowed} label="Allow text messages" onChange={(next) => void save({ text_allowed: next }, next ? "Text messages allowed" : "Text messages turned off")} />
            </div>
          </section>

          <section className={`${CARD} flex flex-wrap items-center justify-between gap-4 px-6 py-5 sm:px-7`}>
            <div className="min-w-0 flex-1 basis-72">
              <h2 className="text-lg font-medium tracking-tight">Microsoft Teams</h2>
              {policy.teams_connected ? (
                <p className="mt-1 text-muted">
                  Every page about an alert is also posted to your Teams channel. {policy.teams_ok_at ? `Teams last accepted one ${timeAgo(policy.teams_ok_at)}.` : "Nothing has been posted yet."}
                  {policy.teams_error && <span className="mt-1 block font-medium text-danger">Latest problem: {policy.teams_error}</span>}
                </p>
              ) : (
                <p className="mt-1 text-muted">Optional. A Teams channel can hear every page about an alert, with a link back here. Only what happened and who was paged is posted.</p>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              {policy.teams_connected && (
                <button
                  type="button"
                  className={pillButton}
                  onClick={() => void api.testTeams().then((result) => (result.ok ? toast.success("Posted. Look in the Teams channel.") : toast.error(result.error ?? "Teams refused it.")), onError).then(load)}
                >
                  <Send size={14} aria-hidden="true" />
                  Test
                </button>
              )}
              <button type="button" className={policy.teams_connected ? pillButton : primaryPill} onClick={() => setPage("teams")}>
                {policy.teams_connected ? "Change address" : "Connect Teams"}
              </button>
              {policy.teams_connected && <ConfirmButton label="Disconnect" question="Stop posting pages to Teams?" onConfirm={() => save({ teams_webhook_url: null }, "Teams disconnected")} />}
            </div>
          </section>

          <DeliveryLog onError={onError} />
        </div>
      )}
    </>
  );
}

function TeamsForm(props: { onBack: () => void; onError: (caught: unknown) => void }) {
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState(false);
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await api.saveNotificationPolicy({ teams_webhook_url: address.trim() });
      toast.success("Teams connected. Send a test to see it arrive.");
      props.onBack();
    } catch (error) {
      props.onError(error);
      setBusy(false);
    }
  }
  return (
    <>
      <button type="button" onClick={props.onBack} className={`${quietButton} -ml-2 mb-3`}>
        <ArrowLeft size={14} aria-hidden="true" />
        Notifications
      </button>
      <form onSubmit={save} className={`${CARD} max-w-2xl space-y-5 px-6 py-6 sm:px-7`}>
        <h2 className="text-xl font-medium tracking-tight">Connect Microsoft Teams</h2>
        <ol className="list-decimal space-y-1.5 pl-5 text-muted">
          <li>In Teams, open the channel that should hear pages.</li>
          <li>Choose Workflows, then "Post to a channel when a webhook request is received".</li>
          <li>Finish the steps and copy the address Teams gives you.</li>
        </ol>
        <label className="block font-medium">
          Webhook address
          <input className={`${fieldClass} mt-2`} type="url" value={address} onChange={(event) => setAddress(event.target.value)} required placeholder="https://…" autoComplete="off" />
        </label>
        <p className="text-[13px] text-muted">Anyone with this address can post to that channel, so it is stored encrypted and never shown again.</p>
        <div className="flex gap-3">
          <button type="submit" className={primaryPill} disabled={busy || !address.trim()}>
            Connect
          </button>
          <button type="button" className={pillButton} onClick={props.onBack}>
            Cancel
          </button>
        </div>
      </form>
    </>
  );
}

function DeliveryLog({ onError }: { onError: (caught: unknown) => void }) {
  const [rows, setRows] = useState<AdminDelivery[] | null>(null);
  const [summary, setSummary] = useState<{ route: string; status: string; total: number }[]>([]);
  const [people, setPeople] = useState<DirectoryPerson[]>([]);
  const [status, setStatus] = useState("");
  const [route, setRoute] = useState("");
  const [member, setMember] = useState("");
  const [more, setMore] = useState(false);

  const load = useCallback(
    (before?: string) =>
      api.adminDeliveries({ ...(status ? { status } : {}), ...(route ? { route } : {}), ...(member ? { member_id: member } : {}), ...(before ? { before } : {}) }).then((result) => {
        setRows((current) => (before && current ? [...current, ...result.deliveries] : result.deliveries));
        setSummary(result.summary);
        setMore(result.deliveries.length === 100);
      }, onError),
    [status, route, member, onError],
  );
  useEffect(() => {
    setRows(null);
    void load();
  }, [load]);
  useEffect(() => {
    void api.directory().then((result) => setPeople(result.people), () => undefined);
  }, []);

  const total = (wanted: string) => summary.filter((row) => row.status === wanted).reduce((sum, row) => sum + row.total, 0);
  const failedBy = summary.filter((row) => row.status === "failed" && row.total > 0);

  return (
    <section className={`${CARD} px-6 py-5 sm:px-7`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-medium tracking-tight">What was sent</h2>
        <button type="button" className={quietButton} onClick={() => void load()}>
          <RefreshCw size={13} aria-hidden="true" />
          Refresh
        </button>
      </div>
      <p className="mt-1 text-muted">Every notification to every person, by each way it went or was held back. It shows what happened and where, never what was written.</p>

      <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {(["sent", "failed", "held", "skipped"] as const).map((key) => (
          <div key={key} className="rounded-2xl border border-line px-4 py-3">
            <dt className="text-[13px] text-muted">{STATUS[key]!.label}, last 7 days</dt>
            <dd className={`mt-0.5 text-2xl font-medium tracking-tight ${key === "failed" && total(key) > 0 ? "text-danger" : ""}`}>{total(key)}</dd>
          </div>
        ))}
      </dl>
      {failedBy.length > 0 && <p className="mt-2 text-[13px] text-danger">Failing: {failedBy.map((row) => `${ROUTE[row.route] ?? row.route} (${row.total})`).join(", ")}.</p>}

      <div className="mt-4 flex flex-wrap gap-2">
        <select className={`${fieldClass} max-w-56 flex-1 basis-40 py-1.5`} value={status} aria-label="Outcome" onChange={(event) => setStatus(event.target.value)}>
          <option value="">Every outcome</option>
          {Object.entries(STATUS).map(([key, value]) => (
            <option key={key} value={key}>
              {value.label}
            </option>
          ))}
        </select>
        <select className={`${fieldClass} max-w-56 flex-1 basis-40 py-1.5`} value={route} aria-label="Way it was sent" onChange={(event) => setRoute(event.target.value)}>
          <option value="">Every way</option>
          {Object.entries(ROUTE).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
        <select className={`${fieldClass} max-w-56 flex-1 basis-40 py-1.5`} value={member} aria-label="Person" onChange={(event) => setMember(event.target.value)}>
          <option value="">Everyone</option>
          {people.map((person) => (
            <option key={person.id} value={person.id}>
              {person.display_name}
            </option>
          ))}
        </select>
      </div>

      {rows === null ? (
        <Loading />
      ) : rows.length === 0 ? (
        <p className="mt-4 text-muted">Nothing matches.</p>
      ) : (
        <ul className="mt-4 divide-y divide-line rounded-2xl border border-line">
          {rows.map((row) => (
            <li key={row.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-2.5">
              <span className={`w-16 shrink-0 font-semibold ${STATUS[row.status]?.tone ?? ""}`}>{STATUS[row.status]?.label ?? row.status}</span>
              <span className="w-24 shrink-0 text-muted">
                {ROUTE[row.route] ?? row.route}
                {row.via && (row.route === "sms" || row.route === "whatsapp") ? ` · ${row.via}` : ""}
              </span>
              <span className="w-32 shrink-0 truncate font-medium">{row.person}</span>
              <span className="min-w-0 flex-1 basis-56 truncate">
                {row.urgent && <span className="mr-1.5 rounded-full bg-danger-soft px-1.5 py-0.5 text-[11px] font-semibold text-danger">Page</span>}
                {row.title}
              </span>
              <time className="shrink-0 text-xs text-muted" dateTime={row.created_at} title={clockTime(row.created_at)}>
                {timeAgo(row.created_at)}
                {row.opened_at ? " · opened" : ""}
              </time>
              {row.reason && <p className={`basis-full pl-[4.75rem] text-[13px] ${row.status === "failed" ? "text-danger" : "text-muted"}`}>{row.reason}</p>}
            </li>
          ))}
        </ul>
      )}
      {more && rows && rows.length > 0 && (
        <button type="button" className={`${pillButton} mt-3`} onClick={() => void load(rows.at(-1)!.id)}>
          Show older
        </button>
      )}
    </section>
  );
}
