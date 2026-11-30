import { BellOff, Check, CircleAlert, CircleDashed, Copy, Filter, Hash, History, KeyRound, LayoutTemplate, ListChecks, Palette, Pencil, Plug, Plus, RefreshCw, RotateCw, Send, Siren, Wrench } from "lucide-react";
import { Loading } from "../../components/Loading.tsx";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { AppAvatar, appIcon, SeverityTag } from "../../components/AlertCard.tsx";
import { PageHeading } from "../../components/Rail.tsx";
import {
  BackLink,
  CARD_BAND,
  CardHeader,
  CardSection,
  EmptyState,
  FIELD_LABEL,
  Field,
  FormPage,
  IconTile,
  LIST_ROW,
  SETTINGS_CARD,
  SectionHeading,
  Segmented,
  StatusPill,
  ToggleRow,
  type Tone,
} from "../../components/SettingsKit.tsx";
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

const HEALTH: Record<Integration["health"], { label: string; tone: Tone }> = {
  healthy: { label: "Healthy", tone: "good" },
  failing: { label: "Last request failed", tone: "danger" },
  quiet: { label: "Nothing received yet", tone: "muted" },
  off: { label: "Turned off", tone: "muted" },
};
const OUTCOME: Record<AppDelivery["outcome"], { label: string; tone: Tone }> = {
  accepted: { label: "Accepted", tone: "good" },
  duplicate: { label: "Already had it", tone: "muted" },
  late: { label: "Arrived late", tone: "warn" },
  ignored: { label: "Ignored", tone: "muted" },
  suppressed: { label: "Silenced", tone: "muted" },
  rejected: { label: "Rejected", tone: "danger" },
  test: { label: "Test", tone: "plain" },
};
const list = (text: string) => text.split(/[\s,]+/).map((word) => word.trim()).filter(Boolean);
const code = "rounded-md bg-stage px-1.5 py-0.5 font-mono text-[12px] text-ink";

function HealthPill({ health }: { health: Integration["health"] }) {
  return (
    <StatusPill tone={HEALTH[health].tone} dot>
      {HEALTH[health].label}
    </StatusPill>
  );
}

function CopyLine({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div>
      <p className={FIELD_LABEL}>{label}</p>
      <div className="mt-2 flex items-center gap-2">
        <code className="min-w-0 flex-1 break-all rounded-xl bg-stage px-3.5 py-2.5 font-mono text-[13px]">{value}</code>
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

  const connectButton = (
    <button type="button" className={primaryPill} onClick={() => setView({ page: "connect" })}>
      <Plus size={15} aria-hidden="true" />
      Connect an app
    </button>
  );

  return (
    <>
      <PageHeading trail={`${me.workspace.name} / Settings`} title="Apps and alerts">
        Let Grafana, or an application of your own, post into your channels and raise alerts. Each app has its own name and picture, posts only where
        you allow, and is marked as an app wherever it speaks.
      </PageHeading>
      {apps === null && <Loading />}
      {apps !== null && apps.length === 0 && (
        <EmptyState icon={Plug} tone="primary" title="No apps are connected yet" action={connectButton}>
          Nothing posts into your channels but your team. Connect Grafana or an application of your own to have it raise alerts here.
        </EmptyState>
      )}
      {apps !== null && apps.length > 0 && (
        <>
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
            <p className="text-[13px] text-muted">
              {apps.length} {apps.length === 1 ? "app" : "apps"} connected
            </p>
            {connectButton}
          </div>
          <ul className="space-y-4">
            {apps.map((app) => (
              <li key={app.id}>
                <button type="button" onClick={() => setView({ page: "app", id: app.id })} className={`${SETTINGS_CARD} block w-full text-left transition-colors hover:border-line-strong`}>
                  <span className={`flex flex-wrap items-center gap-4 ${CARD_BAND}`}>
                    <AppAvatar app={app} size="lg" />
                    <span className="min-w-0 flex-1 basis-56">
                      <span className="block text-lg font-semibold tracking-tight">{app.name}</span>
                      <span className="mt-0.5 block text-[14px] text-muted">{app.kind === "monitoring" ? "Monitoring alerts" : "Its own events"}</span>
                    </span>
                    <span className="flex flex-wrap items-center gap-2">
                      {app.firing > 0 && <StatusPill tone="danger">{app.firing} firing</StatusPill>}
                      <HealthPill health={app.health} />
                    </span>
                  </span>
                  <span className="flex flex-wrap items-center gap-x-5 gap-y-1.5 border-t border-line px-6 py-4 text-[13px] text-muted sm:px-7">
                    <span className="inline-flex items-center gap-1.5">
                      <Hash size={13} aria-hidden="true" />
                      {app.channels.length === 0 ? "Posts nowhere yet" : `Posts to ${app.channels.map((channel) => `#${channel.name}`).join(", ")}`}
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <History size={13} aria-hidden="true" />
                      {app.last_success_at ? `Last accepted ${timeAgo(app.last_success_at)}` : "Nothing accepted yet"}
                    </span>
                    {app.health === "failing" && app.last_failure && <span className="basis-full text-danger">{app.last_failure}</span>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

function ChannelPicker(props: { channels: Channel[]; chosen: string[]; onChange: (next: string[]) => void }) {
  if (props.channels.length === 0) {
    return (
      <EmptyState icon={Hash} title="There are no channels yet">
        Make one under Team, Channels, then come back.
      </EmptyState>
    );
  }
  return (
    <div className="flex flex-wrap gap-2">
      {props.channels.map((channel) => {
        const on = props.chosen.includes(channel.id);
        return (
          <button
            key={channel.id}
            type="button"
            role="checkbox"
            aria-checked={on}
            onClick={() => props.onChange(on ? props.chosen.filter((id) => id !== channel.id) : [...props.chosen, channel.id])}
            className={`h-9 rounded-full border px-4 text-[13px] font-semibold transition-colors ${on ? "border-ink bg-ink text-white" : "border-line bg-surface text-ink hover:border-line-strong"}`}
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
    <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Picture">
      {props.icons.map((icon) => {
        const Icon = appIcon(icon);
        return (
          <button
            key={icon}
            type="button"
            role="radio"
            aria-checked={props.value === icon}
            aria-label={icon}
            title={icon}
            onClick={() => props.onChange(icon)}
            className={`grid size-11 place-items-center rounded-2xl border transition-colors ${props.value === icon ? "border-ink bg-ink text-white" : "border-line bg-surface hover:border-line-strong"}`}
          >
            <Icon size={18} aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );
}

/** A choice drawn as a card: a title and one line about it. */
function ChoiceCard(props: { on: boolean; title: string; detail: string; onClick: () => void; role?: "radio" }) {
  return (
    <button
      type="button"
      {...(props.role ? { role: props.role, "aria-checked": props.on } : { "aria-pressed": props.on })}
      onClick={props.onClick}
      className={`rounded-2xl border px-4 py-3.5 text-left transition-colors ${props.on ? "border-ink bg-stage" : "border-line bg-surface hover:border-line-strong"}`}
    >
      <span className="block font-semibold">{props.title}</span>
      <span className="mt-0.5 block text-[13px] leading-relaxed text-muted">{props.detail}</span>
    </button>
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
    <FormPage
      back={{ label: "Apps and alerts", onClick: props.onBack }}
      icon={Plug}
      title="Connect an app"
      description="Start from an example or from nothing. An example fills in names and rules you can change afterwards; none of it is fixed."
      onSubmit={connect}
      wide
      note="The first channel chosen is where its alerts go unless a rule says otherwise. It can post nowhere else."
      actions={
        <>
          <button type="button" className={pillButton} onClick={props.onBack}>
            Cancel
          </button>
          <button type="submit" disabled={busy || !name.trim()} className={primaryPill}>
            Connect
          </button>
        </>
      }
    >
      <fieldset>
        <legend className={`${FIELD_LABEL} flex items-center gap-2`}>
          <LayoutTemplate size={13} aria-hidden="true" />
          Start from
        </legend>
        <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
          {[null, ...props.templates].map((entry) => (
            <ChoiceCard key={entry?.id ?? "blank"} on={template === entry} title={entry?.label ?? "Start from nothing"} detail={entry?.summary ?? "Name it and choose what it sends yourself."} onClick={() => start(entry)} />
          ))}
        </div>
      </fieldset>
      {!template && (
        <fieldset>
          <legend className={FIELD_LABEL}>What it sends</legend>
          <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
            {(
              [
                ["monitoring", "Monitoring alerts", "Grafana, Alertmanager, or anything that says what is firing and what has recovered."],
                ["events", "Its own events", "Your application reports what happens. You decide how many of what is an alert."],
              ] as const
            ).map(([value, label, detail]) => (
              <ChoiceCard key={value} role="radio" on={kind === value} title={label} detail={detail} onClick={() => setKind(value)} />
            ))}
          </div>
        </fieldset>
      )}
      <Field label="Name its messages are sent under">
        <input className={`${fieldClass} h-11 text-[15px]`} value={name} onChange={(event) => setName(event.target.value)} placeholder="Hoist Operator Alerts" maxLength={60} required />
      </Field>
      <div>
        <p className={FIELD_LABEL}>Picture</p>
        <div className="mt-2">
          <IconPicker icons={props.icons} value={icon} onChange={setIcon} />
        </div>
      </div>
      <div>
        <p className={FIELD_LABEL}>Channels it may post to</p>
        <div className="mt-2">
          <ChannelPicker channels={props.channels} chosen={chosen} onChange={setChosen} />
        </div>
      </div>
    </FormPage>
  );
}

/** Whether the app is getting through: the last success, and the latest failure with its reason. */
function AppHealth({ app }: { app: IntegrationDetail }) {
  return (
    <div className="space-y-2">
      {app.last_success_at ? (
        <div className={`flex items-center gap-4 rounded-2xl border px-5 py-4 ${app.enabled ? "border-verified/20 bg-verified-soft text-verified" : "border-line bg-stage text-muted"}`}>
          <span className="relative grid size-10 shrink-0 place-items-center rounded-full bg-surface" aria-hidden="true">
            {app.enabled && <span className="absolute size-2.5 animate-ping rounded-full bg-verified/40" />}
            <span className={`size-2.5 rounded-full ${app.enabled ? "bg-verified" : "bg-line-strong"}`} />
          </span>
          <p className="text-[13px] leading-relaxed">
            <span className="block text-[15px] font-semibold">{app.enabled ? "Receiving" : "Turned off"}</span>
            Last accepted {timeAgo(app.last_success_at)}.
          </p>
        </div>
      ) : (
        <div className="flex items-center gap-4 rounded-2xl border border-dashed border-line-strong px-5 py-4">
          <span className="grid size-10 shrink-0 place-items-center rounded-full bg-stage text-muted" aria-hidden="true">
            <CircleDashed size={18} />
          </span>
          <p className="text-[13px] leading-relaxed text-muted">
            <span className="block text-[15px] font-semibold text-ink">Nothing accepted yet</span>
            Send a request to the address below, or post a test message. It shows here as soon as it arrives.
          </p>
        </div>
      )}
      {app.last_failure_at && app.last_failure && (
        <p className={`flex items-start gap-2.5 rounded-2xl px-4 py-3 text-[13px] ${app.health === "failing" ? "bg-danger-soft text-danger" : "bg-stage text-muted"}`}>
          <CircleAlert size={16} className="mt-px shrink-0" aria-hidden="true" />
          <span>
            <span className="font-semibold">Last failure</span> {timeAgo(app.last_failure_at)}: {app.last_failure}
          </span>
        </p>
      )}
    </div>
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
  // Renaming the app and choosing what it may send each open on their own page.
  const [editing, setEditing] = useState<"name" | "accepted" | null>(null);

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

  const closeEditing = () => {
    setName(app.name);
    setEvents(app.allowed_events.join(", "));
    setFields(app.allowed_fields.join(", "));
    setEditing(null);
  };
  const saveAndClose = (work: Promise<IntegrationDetail>) =>
    work.then((next) => {
      took(next);
      toast.success("Saved");
      setEditing(null);
    }, onError);

  if (editing === "name") {
    return (
      <FormPage
        back={{ label: app.name, onClick: closeEditing }}
        icon={Palette}
        title="Rename the app"
        description="The name its messages are sent under, wherever it posts."
        onSubmit={(event) => {
          event.preventDefault();
          void saveAndClose(api.updateIntegration(id, { name: name.trim() }));
        }}
        note="Messages it already posted keep showing the app as it is now."
        actions={
          <>
            <button type="button" className={pillButton} onClick={closeEditing}>
              Cancel
            </button>
            <button type="submit" className={primaryPill} disabled={!name.trim() || name.trim() === app.name}>
              Save name
            </button>
          </>
        }
      >
        <Field label="Name">
          <input className={`${fieldClass} h-11 text-[15px]`} value={name} onChange={(event) => setName(event.target.value)} maxLength={60} required autoFocus />
        </Field>
      </FormPage>
    );
  }
  if (editing === "accepted") {
    return (
      <FormPage
        back={{ label: app.name, onClick: closeEditing }}
        icon={Filter}
        title="What is accepted and kept"
        description={`Which events ${app.name} may send, and which of their fields are stored.`}
        onSubmit={(event) => {
          event.preventDefault();
          void saveAndClose(api.updateIntegration(id, { allowed_events: list(events), allowed_fields: list(fields) }));
        }}
        note="Anything not listed is dropped when the event arrives and is never stored."
        actions={
          <>
            <button type="button" className={pillButton} onClick={closeEditing}>
              Cancel
            </button>
            <button type="submit" className={primaryPill}>
              Save
            </button>
          </>
        }
      >
        <Field label="Events it may send" hint="Leave empty for any.">
          <input className={`${fieldClass} h-11 font-mono text-[13px]`} value={events} onChange={(event) => setEvents(event.target.value)} placeholder="shipment.sync_failed, shipment.sync_recovered" autoFocus />
        </Field>
        <Field label="Fields kept from each event" hint="Leave empty to keep every simple field.">
          <input className={`${fieldClass} h-11 font-mono text-[13px]`} value={fields} onChange={(event) => setFields(event.target.value)} placeholder="warehouse, order_id" />
        </Field>
      </FormPage>
    );
  }

  const sample =
    app.kind === "monitoring"
      ? `curl -X POST ${props.eventsUrl} \\\n  -H "Authorization: Bearer YOUR_SECRET" -H "Content-Type: application/json" \\\n  -d '{"status":"firing","key":"hoist-7-overload","title":"Hoist 7 load above safe limit","severity":"critical","service":"hoist-7","environment":"production"}'`
      : `curl -X POST ${props.eventsUrl} \\\n  -H "Authorization: Bearer YOUR_SECRET" -H "Content-Type: application/json" \\\n  -d '{"event":"${app.rules[0]?.event ?? "shipment.sync_failed"}","id":"evt-1001","fields":{"warehouse":"Lagos"}}'`;

  return (
    <>
      <BackLink label="Apps and alerts" onClick={props.onBack} />

      <div className="space-y-6">
        <section className={SETTINGS_CARD}>
          <header className={`flex flex-wrap items-center gap-4 ${CARD_BAND}`}>
            <AppAvatar app={app} size="lg" />
            <div className="min-w-0 flex-1 basis-60">
              <h1 className="truncate text-[1.6rem] font-semibold leading-tight tracking-[-0.02em]">{app.name}</h1>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <HealthPill health={app.health} />
                {app.firing > 0 && <StatusPill tone="danger">{app.firing} firing</StatusPill>}
                <StatusPill tone="plain">{app.kind === "monitoring" ? "Monitoring alerts" : "Its own events"}</StatusPill>
              </div>
            </div>
            <Switch checked={app.enabled} label={`Accept what ${app.name} sends`} onChange={(enabled) => void save(api.updateIntegration(id, { enabled }), enabled ? "Turned on" : "Turned off")} />
          </header>
          <CardSection>
            <AppHealth app={app} />
          </CardSection>
        </section>

        {secret && (
          <section className="overflow-hidden rounded-3xl border border-note-line bg-note text-note-ink shadow-card">
            <div className={`flex items-start gap-4 ${CARD_BAND}`}>
              <IconTile icon={KeyRound} tone="warn" />
              <div className="min-w-0 flex-1">
                <h2 className="text-lg font-semibold tracking-tight">Copy this secret now</h2>
                <p className="mt-1 text-[14px] leading-relaxed">It is shown this once. Only a fingerprint of it is kept, so it cannot be shown again. If you lose it, make a new one.</p>
                <div className="mt-4">
                  <CopyLine label="Secret" value={secret} />
                </div>
                <button type="button" className={`${pillButton} mt-4`} onClick={() => setSecret(null)}>
                  I have copied it
                </button>
              </div>
            </div>
          </section>
        )}

        <section className={SETTINGS_CARD}>
          <CardHeader
            icon={Plug}
            title="How to send to it"
            description={
              app.kind === "monitoring"
                ? 'In Grafana, add a contact point of type Webhook with this address, and put the secret in its Authorization header as a Bearer credential. Recoveries are sent by the same contact point: leave "Disable resolved message" off.'
                : "Send a POST with a JSON body to this address, with the secret as a Bearer token. Give each event an id, so one sent twice is counted once."
            }
          />
          <CardSection className="space-y-5">
            <CopyLine label="Address" value={props.eventsUrl} />
            <div>
              <p className={FIELD_LABEL}>Try it</p>
              <pre className="mt-2 overflow-x-auto rounded-xl bg-stage px-3.5 py-3 font-mono text-[12px] leading-relaxed">{sample}</pre>
            </div>
          </CardSection>
          <CardSection>
            <SectionHeading icon={KeyRound} title="Secret" />
            <p className="mt-3 flex flex-wrap items-center gap-2 text-[13px] text-muted">
              <code className={code}>{app.token_hint}</code>
              {app.old_secret_still_works && app.previous_token_expires_at && <span>The one before it still works until {clockTime(app.previous_token_expires_at)}.</span>}
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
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
            </div>
          </CardSection>
        </section>

        <section className={SETTINGS_CARD}>
          <CardHeader
            icon={Palette}
            title="How it appears"
            description="The name and picture its messages carry, and the channels it may post in."
          />
          <CardSection>
            <div className="flex flex-wrap items-center gap-4">
              <AppAvatar app={app} size="lg" />
              <div className="min-w-0 flex-1">
                <p className={FIELD_LABEL}>Name</p>
                <p className="mt-1 truncate font-semibold">{app.name}</p>
              </div>
              <button type="button" className={pillButton} onClick={() => setEditing("name")}>
                <Pencil size={14} aria-hidden="true" />
                Rename
              </button>
            </div>
            <p className={`${FIELD_LABEL} mt-6`}>Picture</p>
            <div className="mt-2">
              <IconPicker icons={props.icons} value={app.icon} onChange={(icon) => void save(api.updateIntegration(id, { icon }))} />
            </div>
          </CardSection>
          <CardSection className="space-y-6">
            <div>
              <SectionHeading icon={Hash} title="Where it may post" />
              <div className="mt-3">
                <ChannelPicker channels={props.channels} chosen={app.channels.map((channel) => channel.id)} onChange={(next) => void save(api.updateIntegration(id, { channel_ids: next, ...(app.default_channel_id ? {} : { default_channel_id: next[0] ?? null }) }))} />
              </div>
            </div>
            <div className="max-w-sm">
              <Field label="Its alerts go to">
                <select className={`${fieldClass} h-11`} value={app.default_channel_id ?? ""} onChange={(event) => void save(api.updateIntegration(id, { default_channel_id: event.target.value || null }))}>
                  <option value="">No channel: alerts appear under Alerts only</option>
                  {app.channels.map((channel) => (
                    <option key={channel.id} value={channel.id}>
                      #{channel.name}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
          </CardSection>
        </section>

        <section className={SETTINGS_CARD}>
          <CardHeader icon={Siren} tone="warn" title="When nobody acknowledges an alert" description="They are told in their Activity, and it is said in the alert's conversation. An alert is escalated once each time it fires." />
          <CardSection>
            <div className="grid gap-5 sm:grid-cols-[11rem_1fr]">
              <Field label="Escalate after">
                <select className={`${fieldClass} h-11`} value={app.escalate_after_minutes ?? ""} onChange={(event) => void save(api.updateIntegration(id, { escalate_after_minutes: event.target.value ? Number(event.target.value) : null }))}>
                  <option value="">Never</option>
                  {[5, 10, 15, 30, 60, 120].map((minutes) => (
                    <option key={minutes} value={minutes}>
                      {minutes < 60 ? `${minutes} minutes` : `${minutes / 60} hour${minutes === 60 ? "" : "s"}`}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="To">
                <select className={`${fieldClass} h-11`} value={app.escalate_to ?? ""} onChange={(event) => void save(api.updateIntegration(id, { escalate_to: event.target.value || null }))}>
                  <option value="">The escalation contact of the channel's queue</option>
                  {props.people.map((person) => (
                    <option key={person.id} value={person.id}>
                      {person.display_name}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
          </CardSection>
          <CardSection>
            <div className="max-w-sm">
              <Field
                label="Or follow a chain"
                hint={`A chain pages whoever is on call at once, then the next person if nobody acknowledges, and so on. While a chain is chosen, the two settings above are not used.${chains.length === 0 ? " Make one under On call." : ""}`}
              >
                <select className={`${fieldClass} h-11`} value={app.escalation_policy_id ?? ""} onChange={(event) => void save(api.updateIntegration(id, { escalation_policy_id: event.target.value || null }), event.target.value ? "This app now follows the chain" : "Back to a single escalation")}>
                  <option value="">No chain</option>
                  {chains.map((chain) => (
                    <option key={chain.id} value={chain.id}>
                      {chain.name}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
          </CardSection>
        </section>

        {app.kind === "events" && (
          <section className={SETTINGS_CARD}>
            <CardHeader
              icon={ListChecks}
              title="Rules: when events become an alert"
              description="A rule counts one kind of event. When enough arrive close together, they become one alert."
              aside={
                <button type="button" className={pillButton} onClick={() => props.onEditRule(null)}>
                  <Plus size={14} aria-hidden="true" />
                  Add a rule
                </button>
              }
            />
            <CardSection>
              {app.rules.length === 0 ? (
                <EmptyState icon={ListChecks} title="No rules yet">
                  Until there is one, this app's events are not counted and raise nothing. Add a rule to say how many of which event make an alert.
                </EmptyState>
              ) : (
                <ul className="space-y-2.5">
                  {app.rules.map((rule) => (
                    <li key={rule.id} className={`${LIST_ROW} ${rule.enabled ? "" : "bg-stage"}`}>
                      <IconTile icon={ListChecks} tone={rule.enabled ? "primary" : "muted"} size="sm" />
                      <div className="min-w-0 flex-1 basis-64">
                        <p className="flex flex-wrap items-center gap-2 font-semibold">
                          {rule.name}
                          <SeverityTag severity={rule.severity} />
                          {!rule.enabled && <StatusPill tone="muted">Off</StatusPill>}
                        </p>
                        <p className="mt-1 text-[13px] leading-relaxed text-muted">
                          {rule.threshold} or more <code className={code}>{rule.event}</code> within {rule.window_minutes} minutes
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
              )}
            </CardSection>
            <CardSection>
              <SectionHeading
                icon={Filter}
                title="What is accepted and kept"
                aside={
                  <button type="button" className={pillButton} onClick={() => setEditing("accepted")}>
                    <Pencil size={14} aria-hidden="true" />
                    Change
                  </button>
                }
              />
              <dl className="mt-4 grid gap-4 text-[13px] sm:grid-cols-2">
                <div>
                  <dt className="text-muted">Events it may send</dt>
                  <dd className="mt-1.5 flex flex-wrap gap-1.5">
                    {app.allowed_events.length === 0 ? <span className="font-medium">Any</span> : app.allowed_events.map((entry) => <code key={entry} className={code}>{entry}</code>)}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted">Fields kept from each event</dt>
                  <dd className="mt-1.5 flex flex-wrap gap-1.5">
                    {app.allowed_fields.length === 0 ? <span className="font-medium">Every simple field</span> : app.allowed_fields.map((entry) => <code key={entry} className={code}>{entry}</code>)}
                  </dd>
                </div>
              </dl>
            </CardSection>
          </section>
        )}

        <section className={SETTINGS_CARD}>
          <CardHeader
            icon={Wrench}
            tone="plain"
            title="Planned work"
            description="An alert that fires during planned work is kept and nobody is told. If it is still firing when the work ends, it is announced then."
            aside={
              <button type="button" className={pillButton} onClick={props.onPlanWork}>
                <BellOff size={14} aria-hidden="true" />
                Silence alerts for planned work
              </button>
            }
          />
          <CardSection>
            {app.maintenance.length === 0 ? (
              <EmptyState icon={Wrench} title="No planned work">
                Before an upgrade or a restart, silence this app's alerts for the time it takes.
              </EmptyState>
            ) : (
              <ul className="space-y-2.5">
                {app.maintenance.map((window) => (
                  <li key={window.id} className={LIST_ROW}>
                    <IconTile icon={Wrench} tone={window.active ? "warn" : "plain"} size="sm" />
                    <div className="min-w-0 flex-1 basis-56">
                      <p className="flex flex-wrap items-center gap-2 font-semibold">
                        {clockTime(window.starts_at)} to {clockTime(window.ends_at)}
                        {window.active && (
                          <StatusPill tone="warn" dot>
                            Now
                          </StatusPill>
                        )}
                      </p>
                      <p className="mt-0.5 text-[13px] text-muted">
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
            )}
          </CardSection>
        </section>

        <section className={SETTINGS_CARD}>
          <CardHeader
            icon={History}
            tone="plain"
            title="What it has sent"
            description="Every request, and what became of it. What was sent is kept for 30 days so it can be looked at and sent again. Sending again never repeats what was already done."
            aside={
              <button type="button" className={quietButton} onClick={() => void loadDeliveries()}>
                <RefreshCw size={13} aria-hidden="true" />
                Refresh
              </button>
            }
          />
          <CardSection>
            {deliveries.length === 0 ? (
              <EmptyState icon={Send} title="Nothing has arrived yet">
                Post a test message, or send a request from the app. Each one shows here with what became of it.
              </EmptyState>
            ) : (
              <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line">
                {deliveries.map((delivery) => (
                  <li key={delivery.id} className="bg-surface px-4 py-3.5">
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                      <span className="w-28 shrink-0">
                        <StatusPill tone={OUTCOME[delivery.outcome].tone} dot>
                          {OUTCOME[delivery.outcome].label}
                        </StatusPill>
                      </span>
                      <div className="min-w-0 flex-1 basis-48">
                        <p className="text-[13px] text-muted">
                          <time dateTime={delivery.received_at} title={clockTime(delivery.received_at)}>
                            {timeAgo(delivery.received_at)}
                          </time>
                          {delivery.replay_of && ` · sent again${delivery.replayed_by ? ` by ${delivery.replayed_by}` : ""}`}
                        </p>
                        {delivery.detail && <p className="mt-0.5 text-[14px]">{delivery.detail}</p>}
                      </div>
                      {delivery.can_replay && (
                        <span className="flex gap-1">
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
                        </span>
                      )}
                    </div>
                    {delivery.results.length > 0 && (
                      <p className="mt-1.5 truncate text-[13px] text-muted sm:pl-32">
                        {delivery.results
                          .slice(0, 4)
                          .map((result) => `${result.what} (${result.outcome})`)
                          .join(" · ")}
                        {delivery.results.length > 4 ? ` · and ${delivery.results.length - 4} more` : ""}
                      </p>
                    )}
                    {sent?.id === delivery.id && <pre className="mt-3 max-h-72 overflow-auto rounded-xl bg-stage px-3.5 py-3 font-mono text-[12px] leading-relaxed">{JSON.stringify(sent.payload, null, 2)}</pre>}
                  </li>
                ))}
              </ul>
            )}
          </CardSection>
        </section>

        <section className="flex justify-end px-2">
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

const SEVERITIES = [
  ["critical", "Critical"],
  ["high", "High"],
  ["warning", "Warning"],
  ["info", "Info"],
] as const;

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
    <FormPage
      back={{ label: "Back to the app", onClick: props.onBack }}
      icon={ListChecks}
      title={rule ? "Change a rule" : "Add a rule"}
      description="A rule counts one kind of event. When enough arrive close together, they become one alert, and more of the same join it."
      onSubmit={save}
      note="A rule only counts events the app is allowed to send."
      actions={
        <>
          <button type="button" className={pillButton} onClick={props.onBack}>
            Cancel
          </button>
          <button type="submit" disabled={busy} className={primaryPill}>
            Save rule
          </button>
        </>
      }
    >
      <Field label="Name of the rule">
        <input className={`${fieldClass} h-11 text-[15px]`} value={name} onChange={(entry) => setName(entry.target.value)} placeholder="Shipments failing to synchronise" maxLength={100} required autoFocus />
      </Field>
      <Field label="Event to count">
        <input className={`${fieldClass} h-11 font-mono text-[13px]`} value={event} onChange={(entry) => setEvent(entry.target.value)} placeholder="shipment.sync_failed" maxLength={100} required />
      </Field>
      <div className="grid grid-cols-2 gap-4 sm:max-w-sm">
        <Field label="How many">
          <input type="number" min={1} max={10000} className={`${fieldClass} h-11`} value={threshold} onChange={(entry) => setThreshold(entry.target.value)} required />
        </Field>
        <Field label="Within (minutes)">
          <input type="number" min={1} max={1440} className={`${fieldClass} h-11`} value={windowMinutes} onChange={(entry) => setWindowMinutes(entry.target.value)} required />
        </Field>
      </div>
      <fieldset>
        <legend className={FIELD_LABEL}>How serious</legend>
        <div className="mt-2">
          <Segmented label="How serious" options={SEVERITIES} value={severity} onChange={setSeverity} />
        </div>
      </fieldset>
      <Field label="Count separately for each" optional hint="Fields of the event.">
        <input className={`${fieldClass} h-11 font-mono text-[13px]`} value={groupBy} onChange={(entry) => setGroupBy(entry.target.value)} placeholder="warehouse" />
      </Field>
      <Field label="What the alert is called" hint={`{count} is filled in with how many${groups.length > 0 ? `, and ${groups.map((field) => `{${field}}`).join(", ")} with the event's own value` : ""}.`}>
        <input className={`${fieldClass} h-11 text-[15px]`} value={title} onChange={(entry) => setTitle(entry.target.value)} placeholder="{count} shipments failed to synchronise at {warehouse}" maxLength={200} required />
      </Field>
      <div className="grid gap-4 sm:grid-cols-[1fr_12rem]">
        <Field label="Event that says it is over" optional>
          <input className={`${fieldClass} h-11 font-mono text-[13px]`} value={resolveEvent} onChange={(entry) => setResolveEvent(entry.target.value)} placeholder="shipment.sync_recovered" maxLength={100} />
        </Field>
        <Field label="Or after quiet minutes">
          <input type="number" min={1} max={10080} className={`${fieldClass} h-11`} value={quiet} onChange={(entry) => setQuiet(entry.target.value)} placeholder="Never" />
        </Field>
      </div>
      <div className="sm:max-w-sm">
        <Field label="Post it to">
          <select className={`${fieldClass} h-11`} value={channelId} onChange={(entry) => setChannelId(entry.target.value)}>
            <option value="">The app's usual channel</option>
            {allowed.map((channel) => (
              <option key={channel.id} value={channel.id}>
                #{channel.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <ToggleRow title="This rule is on" control={<Switch checked={enabled} label="This rule is on" onChange={setEnabled} />}>
        When off, its events are not counted and it raises nothing.
      </ToggleRow>
    </FormPage>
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
    <FormPage
      back={{ label: "Back to the app", onClick: props.onBack }}
      icon={BellOff}
      tone="warn"
      title="Silence alerts for planned work"
      description="Between these times, alerts from this app are kept and nobody is told."
      onSubmit={save}
      note="Anything still firing when the work ends is announced then."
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
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="From">
          <input type="datetime-local" className={`${fieldClass} h-11`} value={starts} onChange={(event) => setStarts(event.target.value)} required />
        </Field>
        <Field label="Until">
          <input type="datetime-local" className={`${fieldClass} h-11`} value={ends} min={starts} onChange={(event) => setEnds(event.target.value)} required />
        </Field>
      </div>
      <Field label="Only this service" optional>
        <input className={`${fieldClass} h-11 text-[15px]`} value={service} onChange={(event) => setService(event.target.value)} placeholder="hoist-7" maxLength={100} />
      </Field>
      <Field label="What the work is" optional>
        <input className={`${fieldClass} h-11 text-[15px]`} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Database upgrade" maxLength={200} />
      </Field>
    </FormPage>
  );
}
