import { ArrowLeft, Plus, RefreshCw, RotateCw, Send } from "lucide-react";
import { Loading } from "../../components/Loading.tsx";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { PageHeading } from "../../components/Rail.tsx";
import { api, type Integration, type Me, type Severity, type SlackOverview } from "../../lib/api.ts";
import { clockTime, timeAgo } from "../../lib/time.ts";
import { toast } from "../../lib/toast.tsx";
import { fieldClass, pillButton, primaryPill, quietButton, Switch } from "../../lib/ui.tsx";
import { ConfirmButton } from "../Settings.tsx";

// Slack, for a company that also uses it. Optional: channels, alerts and
// incidents all work here without it. Connected, chosen alerts and incidents
// are also sent to Slack channels the administrator names.

const CARD = "rounded-3xl border border-line bg-surface shadow-card";
type Route = SlackOverview["routes"][number];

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

  return (
    <>
      <PageHeading trail={`${me.workspace.name} / Settings`} title="Slack">
        Optional. If your company also uses Slack, alerts and incidents can be sent to Slack channels you choose, each with a link back here. Requests,
        customers and internal notes are never sent to Slack.
      </PageHeading>
      {overview === null && <Loading />}
      {overview && (
        <div className="space-y-6">
          <section className={`${CARD} flex flex-wrap items-center justify-between gap-4 px-6 py-5 sm:px-7`}>
            <div className="min-w-0 flex-1 basis-72">
              <h2 className="text-lg font-medium tracking-tight">{overview.connection ? `Connected to ${overview.connection.team_name || "Slack"}` : "Not connected"}</h2>
              {overview.connection ? (
                <p className="mt-1 leading-relaxed text-muted">
                  Connected {timeAgo(overview.connection.connected_at)}
                  {overview.connection.connected_by ? ` by ${overview.connection.connected_by}` : ""}.{" "}
                  {overview.connection.last_ok_at ? `Slack last accepted a message ${timeAgo(overview.connection.last_ok_at)}.` : "Nothing has been sent yet."}
                  {overview.connection.last_error && overview.connection.last_error_at && (!overview.connection.last_ok_at || overview.connection.last_error_at > overview.connection.last_ok_at) && (
                    <span className="mt-1 block font-medium text-danger">Latest problem: {overview.connection.last_error}</span>
                  )}
                </p>
              ) : (
                <p className="mt-1 leading-relaxed text-muted">Nothing is sent to Slack. Everything else works without it.</p>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <button type="button" className={overview.connection ? pillButton : primaryPill} onClick={() => setPage("connect")}>
                {overview.connection ? "Connect again" : "Connect Slack"}
              </button>
              {overview.connection && <ConfirmButton label="Disconnect" question="Disconnect Slack? Nothing more is sent there. Your routes are kept for if you connect again." onConfirm={() => act(api.disconnectSlack(), "Disconnected")} />}
            </div>
          </section>

          <section className={`${CARD} px-6 py-5 sm:px-7`}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-lg font-medium tracking-tight">What is sent where</h2>
              <button type="button" className={pillButton} onClick={() => setPage({ route: null })}>
                <Plus size={14} aria-hidden="true" />
                Add a route
              </button>
            </div>
            {overview.routes.length === 0 && <p className="mt-3 text-muted">No routes yet, so nothing is sent.</p>}
            <ul className="mt-3 space-y-2">
              {overview.routes.map((route) => (
                <li key={route.id} className="flex flex-wrap items-center gap-3 rounded-2xl border border-line px-4 py-3">
                  <div className="min-w-0 flex-1 basis-56">
                    <p className="font-semibold">
                      {route.event === "incident" ? "Incidents" : `Alerts${route.integration_name ? ` from ${route.integration_name}` : ""}${route.min_severity && route.min_severity !== "info" ? `, ${route.min_severity} or worse` : ""}`}
                    </p>
                    <p className="text-muted">
                      to {route.slack_channel_name ? `#${route.slack_channel_name}` : route.slack_channel_id}
                      {!route.enabled ? " · off" : ""}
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
          </section>

          <section className={`${CARD} px-6 py-5 sm:px-7`}>
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-lg font-medium tracking-tight">What has been sent</h2>
              <button type="button" className={quietButton} onClick={() => void load()}>
                <RefreshCw size={13} aria-hidden="true" />
                Refresh
              </button>
            </div>
            <p className="mt-1 text-muted">The latest 50 messages. One that failed can be sent again; one that was sent never is.</p>
            {overview.messages.length === 0 ? (
              <p className="mt-3 text-muted">Nothing yet.</p>
            ) : (
              <ul className="mt-3 divide-y divide-line rounded-2xl border border-line">
                {overview.messages.map((message) => (
                  <li key={message.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
                    <span className={`font-semibold ${message.status === "sent" ? "text-verified" : message.status === "failed" ? "text-danger" : "text-muted"}`}>
                      {message.status === "sent" ? "Sent" : message.status === "failed" ? "Failed" : "Waiting"}
                    </span>
                    <time className="text-xs text-muted" dateTime={message.created_at} title={clockTime(message.created_at)}>
                      {timeAgo(message.created_at)}
                    </time>
                    <span className="min-w-0 flex-1 basis-56 truncate text-muted">{message.text}</span>
                    {message.status === "failed" && (
                      <button type="button" className={quietButton} onClick={() => void act(api.retrySlackMessage(message.id), "Trying again")}>
                        <RotateCw size={13} aria-hidden="true" />
                        Send again
                      </button>
                    )}
                    {message.last_error && message.status !== "sent" && <p className="basis-full text-danger">{message.last_error}</p>}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </>
  );
}

function Back({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className={`${quietButton} -ml-2 mb-3`}>
      <ArrowLeft size={14} aria-hidden="true" />
      Slack
    </button>
  );
}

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
  return (
    <>
      <Back onClick={props.onBack} />
      <PageHeading trail="Slack" title="Connect Slack">
        You make a Slack app in your own Slack workspace and give us two things from it. Both are kept encrypted and are never shown again.
      </PageHeading>
      <ol className={`${CARD} mb-6 max-w-2xl list-decimal space-y-2 px-6 py-5 pl-10 leading-relaxed`}>
        <li>
          At api.slack.com/apps, create an app in your workspace. Under OAuth and Permissions give the bot these scopes: <code className="font-mono text-[13px]">chat:write</code>,{" "}
          <code className="font-mono text-[13px]">users:read</code>, <code className="font-mono text-[13px]">users:read.email</code>, and install it.
        </li>
        <li>Invite the app to each Slack channel you want alerts in.</li>
        <li>
          For the Acknowledge button, turn on Interactivity with this address: <code className="break-all font-mono text-[13px]">{props.overview.interactions_url}</code>
        </li>
        <li>
          For replies in a Slack thread to come back here as internal replies, turn on Event Subscriptions with this address, and subscribe the bot to{" "}
          <code className="font-mono text-[13px]">message.channels</code>: <code className="break-all font-mono text-[13px]">{props.overview.events_url}</code>
        </li>
      </ol>
      <form onSubmit={connect} className={`${CARD} max-w-2xl px-6 py-6`}>
        <label className="block font-medium">
          Bot token
          <input type="password" autoComplete="off" className={`${fieldClass} mt-2 font-mono text-[13px]`} value={token} onChange={(event) => setToken(event.target.value)} placeholder="xoxb-…" required />
        </label>
        <label className="mt-5 block font-medium">
          Signing secret
          <input type="password" autoComplete="off" className={`${fieldClass} mt-2 font-mono text-[13px]`} value={secret} onChange={(event) => setSecret(event.target.value)} required />
          <span className="mt-1.5 block text-xs font-normal text-muted">Under Basic Information in the Slack app. It lets us check that a request really came from Slack.</span>
        </label>
        <div className="mt-6 flex flex-wrap gap-2">
          <button type="submit" disabled={busy || !token.trim() || !secret.trim()} className={primaryPill}>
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
    <>
      <Back onClick={props.onBack} />
      <PageHeading trail="Slack" title={route ? "Change a route" : "Add a route"}>
        A route says what is sent to one Slack channel. An alert is sent once; what happens to it afterwards is a reply under that message.
      </PageHeading>
      <form onSubmit={save} className={`${CARD} max-w-xl px-6 py-6`}>
        <label className="block font-medium">
          What to send
          <select className={`${fieldClass} mt-2`} value={event} onChange={(entry) => setEvent(entry.target.value as "alert" | "incident")}>
            <option value="alert">Alerts</option>
            <option value="incident">Incidents: opened, and each update published to customers</option>
          </select>
        </label>
        {event === "alert" && (
          <div className="mt-5 flex flex-wrap gap-3">
            <label className="min-w-0 flex-1 basis-48 font-medium">
              From
              <select className={`${fieldClass} mt-2`} value={app} onChange={(entry) => setApp(entry.target.value)}>
                <option value="">Every connected app</option>
                {props.apps.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="font-medium">
              At least
              <select className={`${fieldClass} mt-2 w-40`} value={floor} onChange={(entry) => setFloor(entry.target.value as Severity | "")}>
                <option value="">Any severity</option>
                <option value="warning">Warning</option>
                <option value="high">High</option>
                <option value="critical">Critical</option>
              </select>
            </label>
          </div>
        )}
        <label className="mt-5 block font-medium">
          Slack channel ID
          <input className={`${fieldClass} mt-2 font-mono text-[13px]`} value={channel} onChange={(entry) => setChannel(entry.target.value)} placeholder="C0123ABCD" required />
          <span className="mt-1.5 block text-xs font-normal text-muted">In Slack, open the channel's details: the ID is at the bottom. The app must have been invited to the channel.</span>
        </label>
        <label className="mt-5 block font-medium">
          Its name, for your own reference <span className="font-normal text-muted">(optional)</span>
          <input className={`${fieldClass} mt-2`} value={name} onChange={(entry) => setName(entry.target.value)} placeholder="ops-alerts" maxLength={100} />
        </label>
        <div className="mt-5">
          <label className="flex items-center gap-3 font-medium">
            <Switch checked={enabled} label="This route is on" onChange={setEnabled} />
            This route is on
          </label>
        </div>
        <div className="mt-6 flex flex-wrap gap-2">
          <button type="submit" disabled={busy || !channel.trim()} className={primaryPill}>
            Save route
          </button>
          <button type="button" className={pillButton} onClick={props.onBack}>
            Cancel
          </button>
        </div>
      </form>
    </>
  );
}
