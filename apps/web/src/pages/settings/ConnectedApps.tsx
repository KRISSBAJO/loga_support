import { ArrowLeft, Check, Copy, KeyRound, Pencil, Plus, RefreshCw, RotateCw, Send, Wrench } from "lucide-react";
import { Loading } from "../../components/Loading.tsx";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { AppAvatar, appIcon, SeverityTag } from "../../components/AlertCard.tsx";
import { Eyebrow, PageHeading } from "../../components/Rail.tsx";
import {
  api,
  type AlertRule,
  type AppDelivery,
  type Channel,
  type DirectoryPerson,
  type Integration,
  type EscalationPolicy, type IntegrationDetail,
  type IntegrationTemplate,
  type Me,
  type RuleInput,
  type Severity,
} from "../../lib/api.ts";
import { clockTime, timeAgo } from "../../lib/time.ts";
import { toast } from "../../lib/toast.tsx";
import { fieldClass, pillButton, primaryPill, quietButton, Switch } from "../../lib/ui.tsx";
import { ConfirmButton } from "../Settings.tsx";

// Connected apps: the applications a workspace lets post into its channels and
// raise alerts. Each screen here is a page of its own with a way back; nothing
// is a form left open beside a list.

const CARD = "rounded-3xl border border-line bg-surface shadow-card";
const HEALTH: Record<Integration["health"], { label: string; tone: string }> = {
  healthy: { label: "Healthy", tone: "bg-verified-soft text-verified" },
  failing: { label: "Last request failed", tone: "bg-danger-soft text-danger" },
  quiet: { label: "Nothing received yet", tone: "bg-sunken text-muted" },
  off: { label: "Turned off", tone: "bg-sunken text-muted" },
};
const OUTCOME: Record<AppDelivery["outcome"], { label: string; tone: string }> = {
  accepted: { label: "Accepted", tone: "text-verified" },
  duplicate: { label: "Already had it", tone: "text-muted" },
  late: { label: "Arrived late", tone: "text-note-ink" },
  ignored: { label: "Ignored", tone: "text-muted" },
  suppressed: { label: "Silenced", tone: "text-muted" },
  rejected: { label: "Rejected", tone: "text-danger" },
  test: { label: "Test", tone: "text-muted" },
};
const list = (text: string) => text.split(/[\s,]+/).map((word) => word.trim()).filter(Boolean);

function Back({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className={`${quietButton} -ml-2 mb-3`}>
      <ArrowLeft size={14} aria-hidden="true" />
      {children}
    </button>
  );
}

function CopyLine({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div>
      <p className="text-xs font-medium text-muted">{label}</p>
      <div className="mt-1 flex items-center gap-2">
        <code className="min-w-0 flex-1 break-all rounded-xl bg-canvas px-3 py-2 font-mono text-[13px]">{value}</code>
        <button
          type="button"
          className={pillButton}
          onClick={() => {
            void navigator.clipboard.writeText(value).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            });
          }}
        >
          {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
    </div>
  );
}

type View = { page: "list" } | { page: "connect" } | { page: "app"; id: string; secret?: string } | { page: "rule"; id: string; rule: AlertRule | null } | { page: "work"; id: string };

export function ConnectedAppsSettings({ me, onError }: { me: Me; onError: (caught: unknown) => void }) {
  const [view, setView] = useState<View>({ page: "list" });
  const [apps, setApps] = useState<Integration[] | null>(null);
  const [templates, setTemplates] = useState<IntegrationTemplate[]>([]);
  const [icons, setIcons] = useState<string[]>([]);
  const [eventsUrl, setEventsUrl] = useState("");
  const [channels, setChannels] = useState<Channel[]>([]);
  const [people, setPeople] = useState<DirectoryPerson[]>([]);

  const load = useCallback(
    () =>
      api.integrations().then((result) => {
        setApps(result.integrations);
        setTemplates(result.templates);
        setIcons(result.icons);
        setEventsUrl(result.events_url);
      }, onError),
    [onError],
  );
  useEffect(() => {
    void load();
    void api.channels().then((result) => setChannels(result.channels.filter((channel) => !channel.archived_at)), () => undefined);
    void api.directory().then((result) => setPeople(result.people), () => undefined);
  }, [load]);
  const toList = () => {
    setView({ page: "list" });
    void load();
  };

  if (view.page === "connect") {
    return <Connect templates={templates} icons={icons} channels={channels} onBack={toList} onError={onError} onConnected={(made) => setView({ page: "app", id: made.id, ...(made.secret ? { secret: made.secret } : {}) })} />;
  }
  if (view.page === "app") {
    return (
      <OneApp
        id={view.id}
        newSecret={view.secret}
        eventsUrl={eventsUrl}
        icons={icons}
        channels={channels}
        people={people}
        onBack={toList}
        onError={onError}
        onEditRule={(rule) => setView({ page: "rule", id: view.id, rule })}
        onPlanWork={() => setView({ page: "work", id: view.id })}
      />
    );
  }
  if (view.page === "rule") return <RuleForm integrationId={view.id} rule={view.rule} channels={channels} onBack={() => setView({ page: "app", id: view.id })} onError={onError} />;
  if (view.page === "work") return <PlannedWork integrationId={view.id} onBack={() => setView({ page: "app", id: view.id })} onError={onError} />;

  return (
    <>
      <PageHeading trail={`${me.workspace.name} / Settings`} title="Apps and alerts">
        Let Grafana, or an application of your own, post into your channels and raise alerts. Each app has its own name and picture, posts only where
        you allow, and is marked as an app wherever it speaks.
      </PageHeading>
      <button type="button" className={`${primaryPill} mb-6`} onClick={() => setView({ page: "connect" })}>
        <Plus size={15} aria-hidden="true" />
        Connect an app
      </button>
      {apps === null && <Loading />}
      {apps !== null && apps.length === 0 && (
        <p className="rounded-2xl border border-dashed border-line-strong px-5 py-14 text-center text-muted">No apps are connected yet. Nothing posts into your channels but your team.</p>
      )}
      <ul className="space-y-3">
        {apps?.map((app) => (
          <li key={app.id}>
            <button type="button" onClick={() => setView({ page: "app", id: app.id })} className={`${CARD} flex w-full flex-wrap items-center gap-4 px-6 py-5 text-left transition-colors hover:border-line-strong`}>
              <AppAvatar app={app} size="lg" />
              <span className="min-w-0 flex-1 basis-56">
                <span className="flex flex-wrap items-center gap-2 font-semibold">
                  {app.name}
                  <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${HEALTH[app.health].tone}`}>{HEALTH[app.health].label}</span>
                </span>
                <span className="mt-0.5 block text-muted">
                  {app.kind === "monitoring" ? "Monitoring alerts" : "Its own events"} ·{" "}
                  {app.channels.length === 0 ? "posts nowhere yet" : `posts to ${app.channels.map((channel) => `#${channel.name}`).join(", ")}`}
                </span>
                <span className="mt-0.5 block text-xs text-muted">
                  {app.last_success_at ? `Last accepted ${timeAgo(app.last_success_at)}` : "Nothing accepted yet"}
                  {app.health === "failing" && app.last_failure ? ` · ${app.last_failure}` : ""}
                </span>
              </span>
              {app.firing > 0 && <span className="rounded-full bg-danger-soft px-2.5 py-1 text-xs font-semibold text-danger">{app.firing} firing</span>}
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

function ChannelPicker(props: { channels: Channel[]; chosen: string[]; onChange: (next: string[]) => void }) {
  if (props.channels.length === 0) return <p className="mt-2 text-muted">There are no channels yet. Make one under Team, Channels, then come back.</p>;
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {props.channels.map((channel) => {
        const on = props.chosen.includes(channel.id);
        return (
          <button
            key={channel.id}
            type="button"
            role="checkbox"
            aria-checked={on}
            onClick={() => props.onChange(on ? props.chosen.filter((id) => id !== channel.id) : [...props.chosen, channel.id])}
            className={`h-9 rounded-full border px-3.5 font-medium ${on ? "border-ink bg-ink text-white" : "border-line-strong hover:border-ink"}`}
          >
            #{channel.name}
            {channel.visibility === "private" ? " (private)" : ""}
          </button>
        );
      })}
    </div>
  );
}

function IconPicker(props: { icons: string[]; value: string; onChange: (icon: string) => void }) {
  return (
    <div className="mt-2 flex flex-wrap gap-1.5" role="radiogroup" aria-label="Picture">
      {props.icons.map((icon) => {
        const Icon = appIcon(icon);
        return (
          <button key={icon} type="button" role="radio" aria-checked={props.value === icon} aria-label={icon} title={icon} onClick={() => props.onChange(icon)} className={`grid size-10 place-items-center rounded-xl border ${props.value === icon ? "border-ink bg-ink text-white" : "border-line-strong hover:border-ink"}`}>
            <Icon size={17} aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );
}

function Connect(props: { templates: IntegrationTemplate[]; icons: string[]; channels: Channel[]; onBack: () => void; onConnected: (made: IntegrationDetail) => void; onError: (caught: unknown) => void }) {
  const [template, setTemplate] = useState<IntegrationTemplate | null>(null);
  const [kind, setKind] = useState<"monitoring" | "events">("monitoring");
  const [name, setName] = useState("");
  const [icon, setIcon] = useState("chart");
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  function start(from: IntegrationTemplate | null) {
    setTemplate(from);
    setKind(from?.integration.kind ?? "monitoring");
    setName(from?.integration.name ?? "");
    setIcon(from?.integration.icon ?? "chart");
  }
  async function connect(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const made = await api.connectIntegration({ ...(template?.integration ?? {}), kind, name: name.trim(), icon, channel_ids: chosen });
      // A template's rules come with it. They are the workspace's from then on, to change or remove.
      for (const rule of template?.rules ?? []) await api.saveAlertRule(made.id, null, rule);
      props.onConnected(made);
    } catch (error) {
      props.onError(error);
      setBusy(false);
    }
  }
  return (
    <>
      <Back onClick={props.onBack}>Apps and alerts</Back>
      <PageHeading trail="Apps and alerts" title="Connect an app">
        Start from an example or from nothing. An example fills in names and rules you can change afterwards; none of it is fixed.
      </PageHeading>
      <div className="mb-6 grid gap-2 sm:grid-cols-2">
        {[null, ...props.templates].map((entry) => (
          <button
            key={entry?.id ?? "blank"}
            type="button"
            aria-pressed={template === entry}
            onClick={() => start(entry)}
            className={`rounded-2xl border px-4 py-3 text-left ${template === entry ? "border-ink bg-canvas" : "border-line hover:border-line-strong"}`}
          >
            <span className="block font-semibold">{entry?.label ?? "Start from nothing"}</span>
            <span className="mt-0.5 block text-muted">{entry?.summary ?? "Name it and choose what it sends yourself."}</span>
          </button>
        ))}
      </div>
      <form onSubmit={connect} className={`${CARD} max-w-2xl px-6 py-6`}>
        {!template && (
          <fieldset className="mb-5">
            <legend className="font-medium">What it sends</legend>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {(
                [
                  ["monitoring", "Monitoring alerts", "Grafana, Alertmanager, or anything that says what is firing and what has recovered."],
                  ["events", "Its own events", "Your application reports what happens. You decide how many of what is an alert."],
                ] as const
              ).map(([value, label, detail]) => (
                <button key={value} type="button" role="radio" aria-checked={kind === value} onClick={() => setKind(value)} className={`rounded-2xl border px-4 py-3 text-left ${kind === value ? "border-ink bg-canvas" : "border-line hover:border-line-strong"}`}>
                  <span className="block font-semibold">{label}</span>
                  <span className="mt-0.5 block text-muted">{detail}</span>
                </button>
              ))}
            </div>
          </fieldset>
        )}
        <label className="block font-medium">
          Name its messages are sent under
          <input className={`${fieldClass} mt-2`} value={name} onChange={(event) => setName(event.target.value)} placeholder="Hoist Operator Alerts" maxLength={60} required />
        </label>
        <p className="mt-5 font-medium">Picture</p>
        <IconPicker icons={props.icons} value={icon} onChange={setIcon} />
        <p className="mt-5 font-medium">Channels it may post to</p>
        <ChannelPicker channels={props.channels} chosen={chosen} onChange={setChosen} />
        <p className="mt-2 text-xs text-muted">The first one chosen is where its alerts go unless a rule says otherwise. It can post nowhere else.</p>
        <div className="mt-6 flex flex-wrap gap-2">
          <button type="submit" disabled={busy || !name.trim()} className={primaryPill}>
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

function OneApp(props: {
  id: string;
  newSecret?: string | undefined;
  eventsUrl: string;
  icons: string[];
  channels: Channel[];
  people: DirectoryPerson[];
  onBack: () => void;
  onError: (caught: unknown) => void;
  onEditRule: (rule: AlertRule | null) => void;
  onPlanWork: () => void;
}) {
  const { id, onError } = props;
  const [app, setApp] = useState<IntegrationDetail | null>(null);
  const [secret, setSecret] = useState<string | null>(props.newSecret ?? null);
  const [deliveries, setDeliveries] = useState<AppDelivery[]>([]);
  const [sent, setSent] = useState<{ id: string; payload: unknown } | null>(null);
  const [name, setName] = useState("");
  const [events, setEvents] = useState("");
  const [fields, setFields] = useState("");

  const took = useCallback((next: IntegrationDetail) => {
    setApp(next);
    setName(next.name);
    setEvents(next.allowed_events.join(", "));
    setFields(next.allowed_fields.join(", "));
  }, []);
  const loadDeliveries = useCallback(() => api.appDeliveries(id).then((result) => setDeliveries(result.deliveries), onError), [id, onError]);
  useEffect(() => {
    void api.integration(id).then(took, onError);
    void loadDeliveries();
  }, [id, took, loadDeliveries, onError]);

  const [chains, setChains] = useState<EscalationPolicy[]>([]);
  useEffect(() => {
    void api.escalationPolicies().then((result) => setChains(result.policies), () => undefined);
  }, []);

  const save = (work: Promise<IntegrationDetail>, said?: string) =>
    work.then((next) => {
      took(next);
      if (said) toast.success(said);
    }, onError);

  if (!app) return <Loading />;
  const sample =
    app.kind === "monitoring"
      ? `curl -X POST ${props.eventsUrl} \\\n  -H "Authorization: Bearer YOUR_SECRET" -H "Content-Type: application/json" \\\n  -d '{"status":"firing","key":"hoist-7-overload","title":"Hoist 7 load above safe limit","severity":"critical","service":"hoist-7","environment":"production"}'`
      : `curl -X POST ${props.eventsUrl} \\\n  -H "Authorization: Bearer YOUR_SECRET" -H "Content-Type: application/json" \\\n  -d '{"event":"${app.rules[0]?.event ?? "shipment.sync_failed"}","id":"evt-1001","fields":{"warehouse":"Lagos"}}'`;

  return (
    <>
      <Back onClick={props.onBack}>Apps and alerts</Back>
      <div className="mb-6 flex flex-wrap items-center gap-4">
        <AppAvatar app={app} size="lg" />
        <div className="min-w-0 flex-1">
          <h1 className="text-[1.75rem] font-medium leading-tight tracking-[-0.03em]">{app.name}</h1>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-muted">
            <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${HEALTH[app.health].tone}`}>{HEALTH[app.health].label}</span>
            {app.last_success_at ? `Last accepted ${timeAgo(app.last_success_at)}` : "Nothing accepted yet"}
            {app.last_failure_at && app.last_failure ? ` · last failure ${timeAgo(app.last_failure_at)}: ${app.last_failure}` : ""}
          </p>
        </div>
        <Switch checked={app.enabled} label={`Accept what ${app.name} sends`} onChange={(enabled) => void save(api.updateIntegration(id, { enabled }), enabled ? "Turned on" : "Turned off")} />
      </div>

      <div className="space-y-6">
        {secret && (
          <section className="rounded-3xl border border-note-line bg-note px-6 py-5 text-note-ink">
            <h2 className="text-lg font-medium tracking-tight">Copy this secret now</h2>
            <p className="mt-1 leading-relaxed">It is shown this once. Only a fingerprint of it is kept, so it cannot be shown again. If you lose it, make a new one.</p>
            <div className="mt-3">
              <CopyLine label="Secret" value={secret} />
            </div>
            <button type="button" className={`${pillButton} mt-3`} onClick={() => setSecret(null)}>
              I have copied it
            </button>
          </section>
        )}

        <section className={`${CARD} px-6 py-5 sm:px-7`}>
          <h2 className="text-lg font-medium tracking-tight">How to send to it</h2>
          <p className="mt-1 leading-relaxed text-muted">
            {app.kind === "monitoring"
              ? "In Grafana, add a contact point of type Webhook with this address, and put the secret in its Authorization header as a Bearer credential. Recoveries are sent by the same contact point: leave \"Disable resolved message\" off."
              : "Send a POST with a JSON body to this address, with the secret as a Bearer token. Give each event an id, so one sent twice is counted once."}
          </p>
          <div className="mt-3 space-y-3">
            <CopyLine label="Address" value={props.eventsUrl} />
            <div>
              <p className="text-xs font-medium text-muted">Try it</p>
              <pre className="mt-1 overflow-x-auto rounded-xl bg-canvas px-3 py-2 font-mono text-[12px] leading-relaxed">{sample}</pre>
            </div>
            <p className="flex flex-wrap items-center gap-2 text-muted">
              <KeyRound size={14} aria-hidden="true" />
              Secret <code className="font-mono text-[13px] text-ink">{app.token_hint}</code>
              {app.old_secret_still_works && app.previous_token_expires_at && <span>· the one before it still works until {clockTime(app.previous_token_expires_at)}</span>}
            </p>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <ConfirmButton
              label="Make a new secret"
              question="Make a new secret? The current one keeps working for 24 hours, so you can move the app over without losing anything."
              onConfirm={() =>
                api.rotateIntegrationSecret(id).then((next) => {
                  took(next);
                  setSecret(next.secret ?? null);
                }, onError)
              }
            />
            {app.old_secret_still_works && (
              <ConfirmButton
                label="End the old secret now"
                question="Make another new secret and stop both earlier ones working at once? Use this if a secret has leaked."
                onConfirm={() =>
                  api.rotateIntegrationSecret(id, true).then((next) => {
                    took(next);
                    setSecret(next.secret ?? null);
                  }, onError)
                }
              />
            )}
            <button
              type="button"
              className={pillButton}
              onClick={() =>
                void api.testIntegration(id).then((result) => {
                  if (result.posted) toast.success(result.detail);
                  else toast.error(result.detail);
                  void loadDeliveries();
                }, onError)
              }
            >
              <Send size={14} aria-hidden="true" />
              Post a test message
            </button>
          </div>
        </section>

        <section className={`${CARD} px-6 py-5 sm:px-7`}>
          <h2 className="text-lg font-medium tracking-tight">How it appears</h2>
          <form
            className="mt-3 flex flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void save(api.updateIntegration(id, { name: name.trim() }), "Saved");
            }}
          >
            <label className="min-w-0 flex-1 basis-60 font-medium">
              Name
              <input className={`${fieldClass} mt-2`} value={name} onChange={(event) => setName(event.target.value)} maxLength={60} required />
            </label>
            <button type="submit" className={pillButton} disabled={!name.trim() || name.trim() === app.name}>
              Save name
            </button>
          </form>
          <p className="mt-5 font-medium">Picture</p>
          <IconPicker icons={props.icons} value={app.icon} onChange={(icon) => void save(api.updateIntegration(id, { icon }))} />
        </section>

        <section className={`${CARD} px-6 py-5 sm:px-7`}>
          <h2 className="text-lg font-medium tracking-tight">Where it may post</h2>
          <ChannelPicker channels={props.channels} chosen={app.channels.map((channel) => channel.id)} onChange={(next) => void save(api.updateIntegration(id, { channel_ids: next, ...(app.default_channel_id ? {} : { default_channel_id: next[0] ?? null }) }))} />
          <label className="mt-5 block font-medium">
            Its alerts go to
            <select className={`${fieldClass} mt-2 max-w-sm`} value={app.default_channel_id ?? ""} onChange={(event) => void save(api.updateIntegration(id, { default_channel_id: event.target.value || null }))}>
              <option value="">No channel: alerts appear under Alerts only</option>
              {app.channels.map((channel) => (
                <option key={channel.id} value={channel.id}>
                  #{channel.name}
                </option>
              ))}
            </select>
          </label>
        </section>

        <section className={`${CARD} px-6 py-5 sm:px-7`}>
          <h2 className="text-lg font-medium tracking-tight">When nobody acknowledges an alert</h2>
          <div className="mt-3 flex flex-wrap items-end gap-3">
            <label className="font-medium">
              Escalate after
              <select className={`${fieldClass} mt-2 w-44`} value={app.escalate_after_minutes ?? ""} onChange={(event) => void save(api.updateIntegration(id, { escalate_after_minutes: event.target.value ? Number(event.target.value) : null }))}>
                <option value="">Never</option>
                {[5, 10, 15, 30, 60, 120].map((minutes) => (
                  <option key={minutes} value={minutes}>
                    {minutes < 60 ? `${minutes} minutes` : `${minutes / 60} hour${minutes === 60 ? "" : "s"}`}
                  </option>
                ))}
              </select>
            </label>
            <label className="font-medium">
              To
              <select className={`${fieldClass} mt-2 w-64`} value={app.escalate_to ?? ""} onChange={(event) => void save(api.updateIntegration(id, { escalate_to: event.target.value || null }))}>
                <option value="">The escalation contact of the channel's queue</option>
                {props.people.map((person) => (
                  <option key={person.id} value={person.id}>
                    {person.display_name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <p className="mt-2 text-xs text-muted">They are told in their Activity, and it is said in the alert's conversation. An alert is escalated once each time it fires.</p>
          <label className="mt-4 block border-t border-line pt-4 font-medium">
            Or follow a chain
            <select className={`${fieldClass} mt-2 w-64`} value={app.escalation_policy_id ?? ""} onChange={(event) => void save(api.updateIntegration(id, { escalation_policy_id: event.target.value || null }), event.target.value ? "This app now follows the chain" : "Back to a single escalation")}>
              <option value="">No chain</option>
              {chains.map((chain) => (
                <option key={chain.id} value={chain.id}>
                  {chain.name}
                </option>
              ))}
            </select>
          </label>
          <p className="mt-2 text-xs text-muted">
            A chain pages whoever is on call at once, then the next person if nobody acknowledges, and so on. While a chain is chosen, the two settings above are not used.
            {chains.length === 0 ? " Make one under On call." : ""}
          </p>
        </section>

        {app.kind === "events" && (
          <section className={`${CARD} px-6 py-5 sm:px-7`}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-lg font-medium tracking-tight">Rules: when events become an alert</h2>
              <button type="button" className={pillButton} onClick={() => props.onEditRule(null)}>
                <Plus size={14} aria-hidden="true" />
                Add a rule
              </button>
            </div>
            {app.rules.length === 0 && <p className="mt-3 text-muted">No rules yet. Until there is one, this app's events are not counted and raise nothing.</p>}
            <ul className="mt-3 space-y-2">
              {app.rules.map((rule) => (
                <li key={rule.id} className="flex flex-wrap items-center gap-3 rounded-2xl border border-line px-4 py-3">
                  <div className="min-w-0 flex-1 basis-64">
                    <p className="flex flex-wrap items-center gap-2 font-semibold">
                      {rule.name}
                      <SeverityTag severity={rule.severity} />
                      {!rule.enabled && <span className="text-xs font-normal text-muted">off</span>}
                    </p>
                    <p className="mt-0.5 text-muted">
                      {rule.threshold} or more <code className="font-mono text-[13px] text-ink">{rule.event}</code> within {rule.window_minutes} minutes
                      {rule.group_by.length > 0 ? `, for the same ${rule.group_by.join(" and ")}` : ""}
                      {rule.resolve_event ? `. Over when ${rule.resolve_event} arrives` : ""}
                      {rule.quiet_minutes ? `${rule.resolve_event ? ", or" : ". Over"} after ${rule.quiet_minutes} quiet minutes` : ""}.
                    </p>
                  </div>
                  <button type="button" className={pillButton} onClick={() => props.onEditRule(rule)}>
                    <Pencil size={14} aria-hidden="true" />
                    Edit
                  </button>
                  <ConfirmButton label="Remove" question={`Remove the rule "${rule.name}"? Alerts it already raised are kept.`} onConfirm={() => save(api.removeAlertRule(id, rule.id), "Rule removed")} />
                </li>
              ))}
            </ul>

            <form
              className="mt-6 border-t border-line pt-5"
              onSubmit={(event) => {
                event.preventDefault();
                void save(api.updateIntegration(id, { allowed_events: list(events), allowed_fields: list(fields) }), "Saved");
              }}
            >
              <Eyebrow>What is accepted and kept</Eyebrow>
              <label className="mt-3 block font-medium">
                Events it may send <span className="font-normal text-muted">(leave empty for any)</span>
                <input className={`${fieldClass} mt-2 font-mono text-[13px]`} value={events} onChange={(event) => setEvents(event.target.value)} placeholder="shipment.sync_failed, shipment.sync_recovered" />
              </label>
              <label className="mt-4 block font-medium">
                Fields kept from each event <span className="font-normal text-muted">(leave empty to keep every simple field)</span>
                <input className={`${fieldClass} mt-2 font-mono text-[13px]`} value={fields} onChange={(event) => setFields(event.target.value)} placeholder="warehouse, order_id" />
              </label>
              <p className="mt-2 text-xs text-muted">Anything not listed is dropped when the event arrives and is never stored.</p>
              <button type="submit" className={`${pillButton} mt-3`}>
                Save
              </button>
            </form>
          </section>
        )}

        <section className={`${CARD} px-6 py-5 sm:px-7`}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-medium tracking-tight">Planned work</h2>
            <button type="button" className={pillButton} onClick={props.onPlanWork}>
              <Wrench size={14} aria-hidden="true" />
              Silence alerts for planned work
            </button>
          </div>
          <p className="mt-1 text-muted">An alert that fires during planned work is kept and nobody is told. If it is still firing when the work ends, it is announced then.</p>
          <ul className="mt-3 space-y-2">
            {app.maintenance.map((window) => (
              <li key={window.id} className="flex flex-wrap items-center gap-3 rounded-2xl border border-line px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">
                    {clockTime(window.starts_at)} to {clockTime(window.ends_at)}
                    {window.active && <span className="ml-2 rounded-full bg-note px-2 py-0.5 text-[11px] font-semibold text-note-ink">Now</span>}
                  </p>
                  <p className="text-muted">
                    {window.service ? `Only ${window.service}` : "Everything from this app"}
                    {window.reason ? ` · ${window.reason}` : ""}
                  </p>
                </div>
                {new Date(window.ends_at) > new Date() && (
                  <ConfirmButton label={window.active ? "End now" : "Cancel"} question={window.active ? "End this planned work now? Alerts still firing will be announced within a minute." : "Cancel this planned work?"} onConfirm={() => save(api.endMaintenance(id, window.id), "Done")} />
                )}
              </li>
            ))}
          </ul>
        </section>

        <section className={`${CARD} px-6 py-5 sm:px-7`}>
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-lg font-medium tracking-tight">What it has sent</h2>
            <button type="button" className={quietButton} onClick={() => void loadDeliveries()}>
              <RefreshCw size={13} aria-hidden="true" />
              Refresh
            </button>
          </div>
          <p className="mt-1 text-muted">Every request, and what became of it. What was sent is kept for 30 days so it can be looked at and sent again. Sending again never repeats what was already done.</p>
          {deliveries.length === 0 ? (
            <p className="mt-3 text-muted">Nothing has arrived yet.</p>
          ) : (
            <ul className="mt-3 divide-y divide-line rounded-2xl border border-line">
              {deliveries.map((delivery) => (
                <li key={delivery.id} className="px-4 py-3">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className={`font-semibold ${OUTCOME[delivery.outcome].tone}`}>{OUTCOME[delivery.outcome].label}</span>
                    <time className="text-xs text-muted" dateTime={delivery.received_at} title={clockTime(delivery.received_at)}>
                      {timeAgo(delivery.received_at)}
                    </time>
                    {delivery.replay_of && <span className="text-xs text-muted">sent again{delivery.replayed_by ? ` by ${delivery.replayed_by}` : ""}</span>}
                    <span className="ml-auto flex gap-1">
                      {delivery.can_replay && (
                        <>
                          <button type="button" className={quietButton} onClick={() => void api.appDelivery(id, delivery.id).then((found) => setSent(sent?.id === delivery.id ? null : { id: delivery.id, payload: found.payload }), onError)}>
                            {sent?.id === delivery.id ? "Hide" : "What was sent"}
                          </button>
                          <button
                            type="button"
                            className={quietButton}
                            onClick={() =>
                              void api.replayDelivery(id, delivery.id).then((result) => {
                                toast.say(result.outcome === "duplicate" ? "Sent again. Everything in it had already been done, so nothing changed." : `Sent again: ${result.outcome}.${result.detail ? ` ${result.detail}` : ""}`);
                                void loadDeliveries();
                                void api.integration(id).then(took, onError);
                              }, onError)
                            }
                          >
                            <RotateCw size={13} aria-hidden="true" />
                            Send again
                          </button>
                        </>
                      )}
                    </span>
                  </div>
                  {delivery.detail && <p className="mt-0.5 text-muted">{delivery.detail}</p>}
                  {delivery.results.length > 0 && (
                    <p className="mt-0.5 truncate text-xs text-muted">
                      {delivery.results
                        .slice(0, 4)
                        .map((result) => `${result.what} (${result.outcome})`)
                        .join(" · ")}
                      {delivery.results.length > 4 ? ` · and ${delivery.results.length - 4} more` : ""}
                    </p>
                  )}
                  {sent?.id === delivery.id && <pre className="mt-2 max-h-72 overflow-auto rounded-xl bg-canvas px-3 py-2 font-mono text-[12px] leading-relaxed">{JSON.stringify(sent.payload, null, 2)}</pre>}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="flex justify-end">
          <ConfirmButton
            label="Disconnect this app"
            question={`Disconnect ${app.name}? Its secret stops working and its alerts, rules and delivery history are removed. Messages it posted stay in their channels.`}
            onConfirm={() =>
              api.removeIntegration(id).then(() => {
                toast.success("Disconnected");
                props.onBack();
              }, onError)
            }
          />
        </section>
      </div>
    </>
  );
}

function RuleForm(props: { integrationId: string; rule: AlertRule | null; channels: Channel[]; onBack: () => void; onError: (caught: unknown) => void }) {
  const { rule } = props;
  const [name, setName] = useState(rule?.name ?? "");
  const [event, setEvent] = useState(rule?.event ?? "");
  const [groupBy, setGroupBy] = useState(rule?.group_by.join(", ") ?? "");
  const [threshold, setThreshold] = useState(String(rule?.threshold ?? 5));
  const [windowMinutes, setWindowMinutes] = useState(String(rule?.window_minutes ?? 10));
  const [severity, setSeverity] = useState<Severity>(rule?.severity ?? "high");
  const [title, setTitle] = useState(rule?.title ?? "");
  const [resolveEvent, setResolveEvent] = useState(rule?.resolve_event ?? "");
  const [quiet, setQuiet] = useState(rule?.quiet_minutes ? String(rule.quiet_minutes) : "30");
  const [enabled, setEnabled] = useState(rule?.enabled ?? true);
  const [allowed, setAllowed] = useState<{ id: string; name: string }[]>([]);
  const [channelId, setChannelId] = useState(rule?.channel_id ?? "");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void api.integration(props.integrationId).then((app) => setAllowed(app.channels), () => undefined);
  }, [props.integrationId]);

  const groups = list(groupBy);
  async function save(submitted: FormEvent) {
    submitted.preventDefault();
    setBusy(true);
    const input: RuleInput = {
      name: name.trim(),
      event: event.trim(),
      group_by: groups,
      threshold: Number(threshold),
      window_minutes: Number(windowMinutes),
      severity,
      title: title.trim(),
      resolve_event: resolveEvent.trim() || null,
      quiet_minutes: quiet ? Number(quiet) : null,
      channel_id: channelId || null,
      enabled,
    };
    try {
      await api.saveAlertRule(props.integrationId, rule?.id ?? null, input);
      toast.success("Rule saved");
      props.onBack();
    } catch (error) {
      props.onError(error);
      setBusy(false);
    }
  }
  return (
    <>
      <Back onClick={props.onBack}>Back to the app</Back>
      <PageHeading trail="Apps and alerts" title={rule ? "Change a rule" : "Add a rule"}>
        A rule counts one kind of event. When enough arrive close together, they become one alert, and more of the same join it.
      </PageHeading>
      <form onSubmit={save} className={`${CARD} max-w-2xl px-6 py-6`}>
        <label className="block font-medium">
          Name of the rule
          <input className={`${fieldClass} mt-2`} value={name} onChange={(entry) => setName(entry.target.value)} placeholder="Shipments failing to synchronise" maxLength={100} required autoFocus />
        </label>
        <label className="mt-5 block font-medium">
          Event to count
          <input className={`${fieldClass} mt-2 font-mono text-[13px]`} value={event} onChange={(entry) => setEvent(entry.target.value)} placeholder="shipment.sync_failed" maxLength={100} required />
        </label>
        <div className="mt-5 flex flex-wrap gap-3">
          <label className="font-medium">
            How many
            <input type="number" min={1} max={10000} className={`${fieldClass} mt-2 w-28`} value={threshold} onChange={(entry) => setThreshold(entry.target.value)} required />
          </label>
          <label className="font-medium">
            Within (minutes)
            <input type="number" min={1} max={1440} className={`${fieldClass} mt-2 w-32`} value={windowMinutes} onChange={(entry) => setWindowMinutes(entry.target.value)} required />
          </label>
          <label className="font-medium">
            How serious
            <select className={`${fieldClass} mt-2 w-36`} value={severity} onChange={(entry) => setSeverity(entry.target.value as Severity)}>
              {(["critical", "high", "warning", "info"] as const).map((option) => (
                <option key={option} value={option}>
                  {option[0]!.toUpperCase() + option.slice(1)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="mt-5 block font-medium">
          Count separately for each <span className="font-normal text-muted">(optional: fields of the event)</span>
          <input className={`${fieldClass} mt-2 font-mono text-[13px]`} value={groupBy} onChange={(entry) => setGroupBy(entry.target.value)} placeholder="warehouse" />
        </label>
        <label className="mt-5 block font-medium">
          What the alert is called
          <input className={`${fieldClass} mt-2`} value={title} onChange={(entry) => setTitle(entry.target.value)} placeholder="{count} shipments failed to synchronise at {warehouse}" maxLength={200} required />
          <span className="mt-1.5 block text-xs font-normal text-muted">
            {"{count}"} is filled in with how many{groups.length > 0 ? `, and ${groups.map((field) => `{${field}}`).join(", ")} with the event's own value` : ""}.
          </span>
        </label>
        <div className="mt-5 flex flex-wrap gap-3">
          <label className="min-w-0 flex-1 basis-56 font-medium">
            Event that says it is over <span className="font-normal text-muted">(optional)</span>
            <input className={`${fieldClass} mt-2 font-mono text-[13px]`} value={resolveEvent} onChange={(entry) => setResolveEvent(entry.target.value)} placeholder="shipment.sync_recovered" maxLength={100} />
          </label>
          <label className="font-medium">
            Or after this many quiet minutes
            <input type="number" min={1} max={10080} className={`${fieldClass} mt-2 w-40`} value={quiet} onChange={(entry) => setQuiet(entry.target.value)} placeholder="Never" />
          </label>
        </div>
        <label className="mt-5 block font-medium">
          Post it to
          <select className={`${fieldClass} mt-2 max-w-sm`} value={channelId} onChange={(entry) => setChannelId(entry.target.value)}>
            <option value="">The app's usual channel</option>
            {allowed.map((channel) => (
              <option key={channel.id} value={channel.id}>
                #{channel.name}
              </option>
            ))}
          </select>
        </label>
        <div className="mt-5">
          <label className="flex items-center gap-3 font-medium">
            <Switch checked={enabled} label="This rule is on" onChange={setEnabled} />
            This rule is on
          </label>
        </div>
        <div className="mt-6 flex flex-wrap gap-2">
          <button type="submit" disabled={busy} className={primaryPill}>
            Save rule
          </button>
          <button type="button" className={pillButton} onClick={props.onBack}>
            Cancel
          </button>
        </div>
      </form>
    </>
  );
}

/** A local date and time as the browser's own field wants it. */
const fieldTime = (date: Date) => new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

function PlannedWork(props: { integrationId: string; onBack: () => void; onError: (caught: unknown) => void }) {
  const [starts, setStarts] = useState(fieldTime(new Date()));
  const [ends, setEnds] = useState(fieldTime(new Date(Date.now() + 3_600_000)));
  const [service, setService] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await api.addMaintenance(props.integrationId, { starts_at: new Date(starts).toISOString(), ends_at: new Date(ends).toISOString(), service: service.trim() || null, reason: reason.trim() || null });
      toast.success("Planned work saved");
      props.onBack();
    } catch (error) {
      props.onError(error);
      setBusy(false);
    }
  }
  return (
    <>
      <Back onClick={props.onBack}>Back to the app</Back>
      <PageHeading trail="Apps and alerts" title="Silence alerts for planned work">
        Between these times, alerts from this app are kept and nobody is told. Anything still firing when the work ends is announced then.
      </PageHeading>
      <form onSubmit={save} className={`${CARD} max-w-xl px-6 py-6`}>
        <div className="flex flex-wrap gap-3">
          <label className="font-medium">
            From
            <input type="datetime-local" className={`${fieldClass} mt-2`} value={starts} onChange={(event) => setStarts(event.target.value)} required />
          </label>
          <label className="font-medium">
            Until
            <input type="datetime-local" className={`${fieldClass} mt-2`} value={ends} min={starts} onChange={(event) => setEnds(event.target.value)} required />
          </label>
        </div>
        <label className="mt-5 block font-medium">
          Only this service <span className="font-normal text-muted">(optional)</span>
          <input className={`${fieldClass} mt-2`} value={service} onChange={(event) => setService(event.target.value)} placeholder="hoist-7" maxLength={100} />
        </label>
        <label className="mt-5 block font-medium">
          What the work is <span className="font-normal text-muted">(optional)</span>
          <input className={`${fieldClass} mt-2`} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Database upgrade" maxLength={200} />
        </label>
        <div className="mt-6 flex flex-wrap gap-2">
          <button type="submit" disabled={busy} className={primaryPill}>
            Save
          </button>
          <button type="button" className={pillButton} onClick={props.onBack}>
            Cancel
          </button>
        </div>
      </form>
    </>
  );
}
