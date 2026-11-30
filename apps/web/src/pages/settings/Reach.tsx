import { BellRing, History, MessageSquareText, RefreshCw, Send, ShieldAlert, Users } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Loading } from "../../components/Loading.tsx";
import { PageHeading } from "../../components/Rail.tsx";
import { CardHeader, CardSection, EmptyState, FIELD_LABEL, Field, FormPage, SETTINGS_CARD, SectionHeading, Stat, StatusPill, ToggleRow, type Tone } from "../../components/SettingsKit.tsx";
import { api, type AdminDelivery, type DirectoryPerson, type Me, type NotificationPolicy, type PushKind } from "../../lib/api.ts";
import { clockTime, timeAgo } from "../../lib/time.ts";
import { toast } from "../../lib/toast.tsx";
import { fieldClass, pillButton, primaryPill, quietButton, Switch } from "../../lib/ui.tsx";
import { ConfirmButton } from "../Settings.tsx";

// What the workspace insists on about notifications, the Microsoft Teams
// channel that hears every page, and the record of what was sent to whom.

const KINDS: { key: PushKind; label: string }[] = [
  { key: "escalation", label: "Escalations and pages" },
  { key: "assigned", label: "Something handed to a person" },
  { key: "mention", label: "Mentions" },
  { key: "reply", label: "Replies" },
  { key: "reminder", label: "Reminders" },
];
const ROUTE: Record<string, string> = { push_web: "Browser", push_mobile: "Phone app", email: "Email", sms: "SMS", whatsapp: "WhatsApp", teams: "Teams" };
const STATUS: Record<string, { label: string; tone: Tone }> = {
  sent: { label: "Sent", tone: "good" },
  failed: { label: "Failed", tone: "danger" },
  held: { label: "Held", tone: "warn" },
  skipped: { label: "Not sent", tone: "muted" },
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

  const textable = policy && (policy.available.sms || policy.available.whatsapp);

  return (
    <>
      <PageHeading trail={`${me.workspace.name} / Settings`} title="Notifications">
        Each person chooses how they are notified. This is what the workspace decides for everyone, and the record of what was sent.
      </PageHeading>
      {policy === null && <Loading />}
      {policy && (
        <div className="space-y-6">
          <section className={SETTINGS_CARD}>
            <CardHeader
              icon={ShieldAlert}
              title="What nobody can turn off"
              description="People still choose their quiet hours. These kinds are always sent to their devices outside them."
            />
            <CardSection>
              <SectionHeading icon={BellRing} title="Always sent" />
              <div className="mt-4">
                {KINDS.map((kind) => {
                  const on = policy.mandatory_kinds.includes(kind.key);
                  return (
                    <ToggleRow
                      key={kind.key}
                      title={kind.label}
                      control={
                        <Switch
                          checked={on}
                          label={kind.label}
                          onChange={(next) => void save({ mandatory_kinds: next ? [...policy.mandatory_kinds, kind.key] : policy.mandatory_kinds.filter((entry) => entry !== kind.key) })}
                        />
                      }
                    />
                  );
                })}
              </div>
            </CardSection>
            <CardSection>
              <ToggleRow
                title="Escalations always get through"
                control={<Switch checked={policy.urgent_always_breaks} label="Escalations always get through" onChange={(next) => void save({ urgent_always_breaks: next })} />}
              >
                A page reaches a person during their pause or quiet hours, even if they have said it should wait.
              </ToggleRow>
            </CardSection>
          </section>

          <section className={SETTINGS_CARD}>
            <CardHeader
              icon={MessageSquareText}
              tone={textable ? "primary" : "muted"}
              title="Text messages"
              description={
                textable
                  ? `This server can send ${[policy.available.sms ? `SMS (${policy.available.sms_services.join(" and ")})` : null, policy.available.whatsapp ? "WhatsApp" : null].filter(Boolean).join(" and ")}. Each person adds and confirms their own number under Notification preferences, and is texted only about what they choose: by default, pages.`
                  : "No text service is set up on this server yet, so nothing can be texted. Push and email are not affected."
              }
              meta={
                policy.text_allowed ? (
                  <StatusPill tone="good" dot>
                    Allowed
                  </StatusPill>
                ) : (
                  <StatusPill tone="muted" dot>
                    Off
                  </StatusPill>
                )
              }
              aside={<Switch checked={policy.text_allowed} label="Allow text messages" onChange={(next) => void save({ text_allowed: next }, next ? "Text messages allowed" : "Text messages turned off")} />}
            />
          </section>

          <section className={SETTINGS_CARD}>
            <CardHeader
              icon={Users}
              tone={policy.teams_connected ? "ink" : "muted"}
              title="Microsoft Teams"
              description={
                policy.teams_connected ? (
                  <>
                    Every page about an alert is also posted to your Teams channel.{" "}
                    {policy.teams_ok_at ? `Teams last accepted one ${timeAgo(policy.teams_ok_at)}.` : "Nothing has been posted yet."}
                  </>
                ) : (
                  "Optional. A Teams channel can hear every page about an alert, with a link back here. Only what happened and who was paged is posted."
                )
              }
              meta={
                policy.teams_connected ? (
                  policy.teams_error ? (
                    <StatusPill tone="danger" dot>
                      Failing
                    </StatusPill>
                  ) : (
                    <StatusPill tone="good" dot>
                      Connected
                    </StatusPill>
                  )
                ) : (
                  <StatusPill tone="muted">Not connected</StatusPill>
                )
              }
              aside={
                <>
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
                </>
              }
            />
            {policy.teams_connected && policy.teams_error && (
              <CardSection>
                <p className="rounded-2xl bg-danger-soft px-4 py-3 text-[13px] text-danger">
                  <span className="font-semibold">Latest problem:</span> {policy.teams_error}
                </p>
              </CardSection>
            )}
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
  const steps = ["In Teams, open the channel that should hear pages.", 'Choose Workflows, then "Post to a channel when a webhook request is received".', "Finish the steps and copy the address Teams gives you."];
  return (
    <FormPage
      back={{ label: "Notifications", onClick: props.onBack }}
      icon={Users}
      tone="ink"
      title="Connect Microsoft Teams"
      description="A Teams channel hears every page about an alert, with a link back here."
      onSubmit={save}
      note="Anyone with this address can post to that channel, so it is stored encrypted and never shown again."
      actions={
        <>
          <button type="button" className={pillButton} onClick={props.onBack}>
            Cancel
          </button>
          <button type="submit" className={primaryPill} disabled={busy || !address.trim()}>
            Connect
          </button>
        </>
      }
    >
      <div>
        <p className={FIELD_LABEL}>In Teams</p>
        <ol className="mt-3 space-y-3">
          {steps.map((step, index) => (
            <li key={index} className="flex gap-3 text-[14px] leading-relaxed">
              <span className="grid size-6 shrink-0 place-items-center rounded-full bg-stage text-xs font-semibold text-muted" aria-hidden="true">
                {index + 1}
              </span>
              <span className="min-w-0">{step}</span>
            </li>
          ))}
        </ol>
      </div>
      <Field label="Webhook address">
        <input className={`${fieldClass} h-11`} type="url" value={address} onChange={(event) => setAddress(event.target.value)} required placeholder="https://…" autoComplete="off" />
      </Field>
    </FormPage>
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
  const filter = `${fieldClass} max-w-56 flex-1 basis-40`;

  return (
    <section className={SETTINGS_CARD}>
      <CardHeader
        icon={History}
        tone="plain"
        title="What was sent"
        description="Every notification to every person, by each way it went or was held back. It shows what happened and where, never what was written."
        aside={
          <button type="button" className={quietButton} onClick={() => void load()}>
            <RefreshCw size={13} aria-hidden="true" />
            Refresh
          </button>
        }
      />

      <CardSection>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {(["sent", "failed", "held", "skipped"] as const).map((key) => (
            <Stat key={key} label={`${STATUS[key]!.label}, last 7 days`} value={total(key)} tone={key === "failed" && total(key) > 0 ? "danger" : undefined} />
          ))}
        </div>
        {failedBy.length > 0 && (
          <p className="mt-3 rounded-2xl bg-danger-soft px-4 py-3 text-[13px] text-danger">
            <span className="font-semibold">Failing:</span> {failedBy.map((row) => `${ROUTE[row.route] ?? row.route} (${row.total})`).join(", ")}.
          </p>
        )}
      </CardSection>

      <CardSection>
        <div className="flex flex-wrap gap-2">
          <select className={filter} value={status} aria-label="Outcome" onChange={(event) => setStatus(event.target.value)}>
            <option value="">Every outcome</option>
            {Object.entries(STATUS).map(([key, value]) => (
              <option key={key} value={key}>
                {value.label}
              </option>
            ))}
          </select>
          <select className={filter} value={route} aria-label="Way it was sent" onChange={(event) => setRoute(event.target.value)}>
            <option value="">Every way</option>
            {Object.entries(ROUTE).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
          <select className={filter} value={member} aria-label="Person" onChange={(event) => setMember(event.target.value)}>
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
          <div className="mt-4">
            <EmptyState icon={BellRing} title="Nothing matches">
              Try another outcome, way or person, or clear the filters to see everything sent.
            </EmptyState>
          </div>
        ) : (
          <ul className="mt-4 divide-y divide-line overflow-hidden rounded-2xl border border-line">
            {rows.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center gap-x-4 gap-y-1.5 bg-surface px-4 py-3.5">
                <span className="w-20 shrink-0">
                  <StatusPill tone={STATUS[row.status]?.tone ?? "plain"} dot>
                    {STATUS[row.status]?.label ?? row.status}
                  </StatusPill>
                </span>
                <div className="min-w-0 flex-1 basis-64">
                  <p className="flex min-w-0 items-center gap-2">
                    {row.urgent && <StatusPill tone="danger">Page</StatusPill>}
                    <span className="truncate font-medium">{row.title}</span>
                  </p>
                  <p className="mt-0.5 text-[13px] text-muted">
                    <span className="font-medium text-ink">{row.person}</span> · {ROUTE[row.route] ?? row.route}
                    {row.via && (row.route === "sms" || row.route === "whatsapp") ? ` · ${row.via}` : ""}
                  </p>
                </div>
                <time className="shrink-0 text-[13px] text-muted" dateTime={row.created_at} title={clockTime(row.created_at)}>
                  {timeAgo(row.created_at)}
                  {row.opened_at ? " · opened" : ""}
                </time>
                {row.reason && <p className={`basis-full text-[13px] sm:pl-24 ${row.status === "failed" ? "text-danger" : "text-muted"}`}>{row.reason}</p>}
              </li>
            ))}
          </ul>
        )}
        {more && rows && rows.length > 0 && (
          <button type="button" className={`${pillButton} mt-4`} onClick={() => void load(rows.at(-1)!.id)}>
            Show older
          </button>
        )}
      </CardSection>
    </section>
  );
}
