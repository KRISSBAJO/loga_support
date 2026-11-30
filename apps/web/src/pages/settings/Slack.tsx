import { BellRing, History, Link2, Plus, RefreshCw, RotateCw, Route as RouteIcon, Send, Siren, Hash } from "lucide-react";
import { Loading } from "../../components/Loading.tsx";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { PageHeading } from "../../components/Rail.tsx";
import { CardHeader, CardSection, EmptyState, FIELD_LABEL, Field, FormPage, LIST_ROW, SETTINGS_CARD, Segmented, SectionHeading, StatusPill, ToggleRow, IconTile, type Tone } from "../../components/SettingsKit.tsx";
import { api, type Integration, type Me, type Severity, type SlackOverview } from "../../lib/api.ts";
import { clockTime, timeAgo } from "../../lib/time.ts";
import { toast } from "../../lib/toast.tsx";
import { fieldClass, pillButton, primaryPill, quietButton, Switch } from "../../lib/ui.tsx";
import { ConfirmButton } from "../Settings.tsx";

// Slack, for a company that also uses it. Optional: channels, alerts and
// incidents all work here without it. Connected, chosen alerts and incidents
// are also sent to Slack channels the administrator names.

type Route = SlackOverview["routes"][number];
type Message = SlackOverview["messages"][number];

const MESSAGE_STATUS: Record<"sent" | "failed" | "waiting", { label: string; tone: Tone }> = {
  sent: { label: "Sent", tone: "good" },
  failed: { label: "Failed", tone: "danger" },
  waiting: { label: "Waiting", tone: "muted" },
};
const messageStatus = (message: Message) => MESSAGE_STATUS[message.status === "sent" ? "sent" : message.status === "failed" ? "failed" : "waiting"];

export function SlackSettings({ me, onError }: { me: Me; onError: (caught: unknown) => void }) {
  const [overview, setOverview] = useState<SlackOverview | null>(null);
  const [apps, setApps] = useState<Integration[]>([]);
  const [page, setPage] = useState<"main" | "connect" | { route: Route | null }>("main");

  const load = useCallback(() => api.slack().then(setOverview, onError), [onError]);
  useEffect(() => {
    void load();
    void api.integrations().then((result) => setApps(result.integrations), () => undefined);
  }, [load]);
  const back = () => {
    setPage("main");
    void load();
  };
  const act = (work: Promise<unknown>, said: string) =>
    work.then(() => {
      toast.success(said);
      return load();
    }, onError);

  if (page === "connect" && overview) return <Connect overview={overview} onBack={back} onError={onError} />;
  if (typeof page === "object") return <RouteForm route={page.route} apps={apps} onBack={back} onError={onError} />;

  const connection = overview?.connection;
  const failing = !!connection?.last_error && !!connection.last_error_at && (!connection.last_ok_at || connection.last_error_at > connection.last_ok_at);

  return (
    <>
      <PageHeading trail={`${me.workspace.name} / Settings`} title="Slack">
        Optional. If your company also uses Slack, alerts and incidents can be sent to Slack channels you choose, each with a link back here. Requests,
        customers and internal notes are never sent to Slack.
      </PageHeading>
      {overview === null && <Loading />}
      {overview && (
        <div className="space-y-6">
          <section className={SETTINGS_CARD}>
            <CardHeader
              icon={Hash}
              tone={connection ? "ink" : "muted"}
              title={connection ? `Connected to ${connection.team_name || "Slack"}` : "Not connected"}
              description={
                connection ? (
                  <>
                    Connected {timeAgo(connection.connected_at)}
                    {connection.connected_by ? ` by ${connection.connected_by}` : ""}.{" "}
                    {connection.last_ok_at ? `Slack last accepted a message ${timeAgo(connection.last_ok_at)}.` : "Nothing has been sent yet."}
                  </>
                ) : (
                  "Nothing is sent to Slack. Everything else works without it."
                )
              }
              meta={
                connection ? (
                  failing ? (
                    <StatusPill tone="danger" dot>
                      Failing
                    </StatusPill>
                  ) : connection.last_ok_at ? (
                    <StatusPill tone="good" dot>
                      Healthy
                    </StatusPill>
                  ) : (
                    <StatusPill tone="muted" dot>
                      Quiet
                    </StatusPill>
                  )
                ) : undefined
              }
              aside={
                <>
                  <button type="button" className={connection ? pillButton : primaryPill} onClick={() => setPage("connect")}>
                    {!connection && <Link2 size={14} aria-hidden="true" />}
                    {connection ? "Connect again" : "Connect Slack"}
                  </button>
                  {connection && <ConfirmButton label="Disconnect" question="Disconnect Slack? Nothing more is sent there. Your routes are kept for if you connect again." onConfirm={() => act(api.disconnectSlack(), "Disconnected")} />}
                </>
              }
            />
            {connection && failing && (
              <CardSection>
                <p className="rounded-2xl bg-danger-soft px-4 py-3 text-[13px] text-danger">
                  <span className="font-semibold">Latest problem:</span> {connection.last_error}
                </p>
              </CardSection>
            )}
          </section>

          <section className={SETTINGS_CARD}>
            <CardHeader
              icon={RouteIcon}
              title="What is sent where"
              description="Each route sends alerts or incidents to one Slack channel."
              aside={
                <button type="button" className={pillButton} onClick={() => setPage({ route: null })}>
                  <Plus size={14} aria-hidden="true" />
                  Add a route
                </button>
              }
            />
            <CardSection>
              {overview.routes.length === 0 ? (
                <EmptyState icon={RouteIcon} title="No routes yet, so nothing is sent">
                  Add a route to choose which alerts or incidents go to which Slack channel.
                </EmptyState>
              ) : (
                <ul className="space-y-2.5">
                  {overview.routes.map((route) => (
                    <li key={route.id} className={`${LIST_ROW} ${route.enabled ? "" : "bg-stage"}`}>
                      <IconTile icon={route.event === "incident" ? Siren : BellRing} tone={!route.enabled ? "muted" : route.event === "incident" ? "warn" : "primary"} size="sm" />
                      <div className="min-w-0 flex-1 basis-56">
                        <p className="flex flex-wrap items-center gap-2 font-semibold">
                          {route.event === "incident" ? "Incidents" : `Alerts${route.integration_name ? ` from ${route.integration_name}` : ""}${route.min_severity && route.min_severity !== "info" ? `, ${route.min_severity} or worse` : ""}`}
                          {!route.enabled && <StatusPill tone="muted">Off</StatusPill>}
                        </p>
                        <p className="mt-0.5 text-[13px] text-muted">
                          to <span className="font-medium text-ink">{route.slack_channel_name ? `#${route.slack_channel_name}` : route.slack_channel_id}</span>
                        </p>
                      </div>
                      <button type="button" className={pillButton} disabled={!overview.connection} onClick={() => void act(api.testSlackRoute(route.id), "A test message is on its way. Refresh in a moment to see how it went.")}>
                        <Send size={14} aria-hidden="true" />
                        Test
                      </button>
                      <button type="button" className={pillButton} onClick={() => setPage({ route })}>
                        Edit
                      </button>
                      <ConfirmButton label="Remove" question="Remove this route?" onConfirm={() => act(api.removeSlackRoute(route.id), "Route removed")} />
                    </li>
                  ))}
                </ul>
              )}
            </CardSection>
          </section>

          <section className={SETTINGS_CARD}>
            <CardHeader
              icon={History}
              tone="plain"
              title="What has been sent"
              description="The latest 50 messages. One that failed can be sent again; one that was sent never is."
              aside={
                <button type="button" className={quietButton} onClick={() => void load()}>
                  <RefreshCw size={13} aria-hidden="true" />
                  Refresh
                </button>
              }
            />
            <CardSection>
              {overview.messages.length === 0 ? (
                <EmptyState icon={Send} title="Nothing sent yet">
                  Messages show here as soon as a route sends one. Use Test on a route to try it.
                </EmptyState>
              ) : (
                <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line">
                  {overview.messages.map((message) => {
                    const status = messageStatus(message);
                    return (
                      <li key={message.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 bg-surface px-4 py-3.5">
                        <span className="w-20 shrink-0">
                          <StatusPill tone={status.tone} dot>
                            {status.label}
                          </StatusPill>
                        </span>
                        <div className="min-w-0 flex-1 basis-56">
                          <p className="truncate text-[14px]">{message.text}</p>
                          <time className="mt-0.5 block text-[13px] text-muted" dateTime={message.created_at} title={clockTime(message.created_at)}>
                            {timeAgo(message.created_at)}
                          </time>
                        </div>
                        {message.status === "failed" && (
                          <button type="button" className={quietButton} onClick={() => void act(api.retrySlackMessage(message.id), "Trying again")}>
                            <RotateCw size={13} aria-hidden="true" />
                            Send again
                          </button>
                        )}
                        {message.last_error && message.status !== "sent" && <p className="basis-full text-[13px] text-danger">{message.last_error}</p>}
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

const code = "rounded-md bg-stage px-1.5 py-0.5 font-mono text-[12px] text-ink";

function Connect(props: { overview: SlackOverview; onBack: () => void; onError: (caught: unknown) => void }) {
  const [token, setToken] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  async function connect(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await api.connectSlack({ bot_token: token.trim(), signing_secret: secret.trim() });
      toast.success("Slack connected");
      props.onBack();
    } catch (error) {
      props.onError(error);
      setBusy(false);
    }
  }
  const steps = [
    <>
      At api.slack.com/apps, create an app in your workspace. Under OAuth and Permissions give the bot these scopes: <code className={code}>chat:write</code>,{" "}
      <code className={code}>users:read</code>, <code className={code}>users:read.email</code>, and install it.
    </>,
    <>Invite the app to each Slack channel you want alerts in.</>,
    <>
      For the Acknowledge button, turn on Interactivity with this address: <code className={`${code} break-all`}>{props.overview.interactions_url}</code>
    </>,
    <>
      For replies in a Slack thread to come back here as internal replies, turn on Event Subscriptions with this address, and subscribe the bot to{" "}
      <code className={code}>message.channels</code>: <code className={`${code} break-all`}>{props.overview.events_url}</code>
    </>,
  ];
  return (
    <FormPage
      back={{ label: "Slack", onClick: props.onBack }}
      icon={Hash}
      tone="ink"
      title="Connect Slack"
      description="You make a Slack app in your own Slack workspace and give us two things from it."
      onSubmit={connect}
      wide
      note="Both are kept encrypted and are never shown again."
      actions={
        <>
          <button type="button" className={pillButton} onClick={props.onBack}>
            Cancel
          </button>
          <button type="submit" disabled={busy || !token.trim() || !secret.trim()} className={primaryPill}>
            Connect
          </button>
        </>
      }
    >
      <div>
        <p className={FIELD_LABEL}>In Slack</p>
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
      <Field label="Bot token">
        <input type="password" autoComplete="off" className={`${fieldClass} h-11 font-mono text-[13px]`} value={token} onChange={(event) => setToken(event.target.value)} placeholder="xoxb-…" required />
      </Field>
      <Field label="Signing secret" hint="Under Basic Information in the Slack app. It lets us check that a request really came from Slack.">
        <input type="password" autoComplete="off" className={`${fieldClass} h-11 font-mono text-[13px]`} value={secret} onChange={(event) => setSecret(event.target.value)} required />
      </Field>
    </FormPage>
  );
}

const EVENTS = [
  ["alert", "Alerts"],
  ["incident", "Incidents"],
] as const;
const FLOORS = [
  ["", "Any severity"],
  ["warning", "Warning"],
  ["high", "High"],
  ["critical", "Critical"],
] as const;

function RouteForm(props: { route: Route | null; apps: Integration[]; onBack: () => void; onError: (caught: unknown) => void }) {
  const { route } = props;
  const [event, setEvent] = useState<"alert" | "incident">(route?.event ?? "alert");
  const [app, setApp] = useState(route?.integration_id ?? "");
  const [floor, setFloor] = useState<Severity | "">(route?.min_severity ?? "");
  const [channel, setChannel] = useState(route?.slack_channel_id ?? "");
  const [name, setName] = useState(route?.slack_channel_name ?? "");
  const [enabled, setEnabled] = useState(route?.enabled ?? true);
  const [busy, setBusy] = useState(false);
  async function save(submitted: FormEvent) {
    submitted.preventDefault();
    setBusy(true);
    try {
      await api.saveSlackRoute(route?.id ?? null, { event, integration_id: app || null, min_severity: floor || null, slack_channel_id: channel.trim().toUpperCase(), slack_channel_name: name.trim() || null, enabled });
      toast.success("Route saved");
      props.onBack();
    } catch (error) {
      props.onError(error);
      setBusy(false);
    }
  }
  return (
    <FormPage
      back={{ label: "Slack", onClick: props.onBack }}
      icon={RouteIcon}
      title={route ? "Change a route" : "Add a route"}
      description="A route says what is sent to one Slack channel."
      onSubmit={save}
      note="An alert is sent once; what happens to it afterwards is a reply under that message."
      actions={
        <>
          <button type="button" className={pillButton} onClick={props.onBack}>
            Cancel
          </button>
          <button type="submit" disabled={busy || !channel.trim()} className={primaryPill}>
            Save route
          </button>
        </>
      }
    >
      <fieldset>
        <legend className={FIELD_LABEL}>What to send</legend>
        <div className="mt-2">
          <Segmented label="What to send" options={EVENTS} value={event} onChange={setEvent} />
        </div>
        <p className="mt-1.5 text-xs leading-relaxed text-muted">
          {event === "alert" ? "Alerts from connected apps." : "Incidents: opened, and each update published to customers."}
        </p>
      </fieldset>
      {event === "alert" && (
        <>
          <Field label="From">
            <select className={`${fieldClass} h-11`} value={app} onChange={(entry) => setApp(entry.target.value)}>
              <option value="">Every connected app</option>
              {props.apps.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name}
                </option>
              ))}
            </select>
          </Field>
          <fieldset>
            <legend className={FIELD_LABEL}>At least</legend>
            <div className="mt-2">
              <Segmented label="At least" options={FLOORS} value={floor} onChange={(next) => setFloor(next as Severity | "")} />
            </div>
          </fieldset>
        </>
      )}
      <Field label="Slack channel ID" hint="In Slack, open the channel's details: the ID is at the bottom. The app must have been invited to the channel.">
        <input className={`${fieldClass} h-11 font-mono text-[13px]`} value={channel} onChange={(entry) => setChannel(entry.target.value)} placeholder="C0123ABCD" required />
      </Field>
      <Field label="Its name, for your own reference" optional>
        <input className={`${fieldClass} h-11 text-[15px]`} value={name} onChange={(entry) => setName(entry.target.value)} placeholder="ops-alerts" maxLength={100} />
      </Field>
      <ToggleRow title="This route is on" control={<Switch checked={enabled} label="This route is on" onChange={setEnabled} />}>
        When off, nothing is sent through it. It is kept for later.
      </ToggleRow>
    </FormPage>
  );
}
