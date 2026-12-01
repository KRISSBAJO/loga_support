import { useLive } from "../lib/live.ts";
import { Activity, ArrowLeft, BellOff, CheckCircle2, Eye, Hash, History, MessageSquare, Siren, TriangleAlert, UserRound } from "lucide-react";
import { Loading } from "../components/Loading.tsx";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { AckTag, AlertCard, AppAvatar, AppBadge, SeverityTag, SeverityTile, StatusTag } from "../components/AlertCard.tsx";
import { DESK_PAGE, DESK_ROW, DeskHeader, FilterChips, LIST_CARD, Meta, Toolbar } from "../components/DeskKit.tsx";
import { NavItem, PANEL, RAIL, RailBrand } from "../components/Rail.tsx";
import { BackLink, EmptyState, Field, FormPage, SectionHeading, SETTINGS_CARD } from "../components/SettingsKit.tsx";
import { api, ApiError, can, type AlertCardData, type AlertDetail, type AlertState, type DirectoryPerson, type Me } from "../lib/api.ts";
import { clockTime, timeAgo } from "../lib/time.ts";
import { toast } from "../lib/toast.tsx";
import { fieldClass, pillButton, primaryPill, quietButton } from "../lib/ui.tsx";
import { PhoneBar, usePhoneNav } from "../components/PhoneNav.tsx";

// Alerts: what the company's own systems say is wrong. Kept apart from
// Activity on purpose. Activity is what needs one person; this is what needs
// the team, until someone says "I am on it".

const STATES: { id: AlertState; label: string; icon: typeof Siren }[] = [
  { id: "open", label: "Firing", icon: Siren },
  { id: "unacknowledged", label: "Nobody on it", icon: TriangleAlert },
  { id: "mine", label: "Mine", icon: UserRound },
  { id: "resolved", label: "Resolved", icon: CheckCircle2 },
  { id: "suppressed", label: "Silenced", icon: BellOff },
];

/** What a line of an alert's history says, in words. */
function told(entry: AlertDetail["history"][number]): string {
  const by = entry.actor ? ` by ${entry.actor}` : "";
  const data = entry.data as { to?: string | null; status?: string; after_minutes?: number; title?: string; via?: string; suppressed?: boolean; step?: number; on_call_for?: string | null };
  switch (entry.kind) {
    case "fired":
      return data.suppressed ? "Fired during planned work. Nobody was told." : "Fired";
    case "refired":
      return "Still firing: the app sent it again";
    case "resolved":
      return "Resolved by the app";
    case "reopened":
      return data.suppressed ? "Fired again, during planned work" : "Fired again";
    case "late":
      return `An older "${data.status}" event arrived late and changed nothing`;
    case "acknowledged":
      return `Acknowledged${by}${data.via === "slack" ? ", from Slack" : ""}`;
    case "unacknowledged":
      return `Acknowledgement taken back${by}`;
    case "assigned":
      return data.to ? `Given to ${data.to}${by}` : `Owner removed${by}`;
    case "escalated":
      // A step of a chain: someone was paged, or there was nobody to page.
      if (data.step) {
        const whom = data.to ? `Paged ${data.to}${data.on_call_for ? `, on call for ${data.on_call_for}` : ""}` : `Nobody is on call${data.on_call_for ? ` for ${data.on_call_for}` : ""}, so nobody was paged`;
        return Number(data.after_minutes) > 0 ? `${whom}: nobody acknowledged it in ${data.after_minutes} minutes` : whom;
      }
      return `Escalated${data.to ? ` to ${data.to}` : ""}: nobody acknowledged it in ${data.after_minutes} minutes`;
    case "incident":
      return `Made part of the incident "${data.title}"${by}`;
    case "announced":
      return "Planned work ended with this still firing. The team was told.";
    case "closed":
      return `Closed by hand${by}`;
    default:
      return entry.kind;
  }
}

/** The colour of a history line's dot on the timeline: red when it fired, green when it ended, and so on. */
function dotFor(kind: string): string {
  switch (kind) {
    case "fired":
    case "refired":
    case "reopened":
      return "bg-danger ring-danger-soft";
    case "resolved":
    case "closed":
      return "bg-verified ring-verified-soft";
    case "acknowledged":
    case "assigned":
    case "incident":
      return "bg-ink ring-stage";
    case "escalated":
    case "announced":
      return "bg-note-ink ring-note";
    default:
      return "bg-line-strong ring-stage";
  }
}

/** One quiet line about an alert in the list: where it comes from, how long, and who has it. */
function alertMeta(alert: AlertCardData) {
  return [
    <span key="app" className="font-medium text-ink">{alert.app.name}</span>,
    alert.service,
    alert.environment,
    alert.status === "firing" ? `since ${timeAgo(alert.fired_at)}` : `resolved ${timeAgo(alert.resolved_at ?? alert.fired_at)}`,
    alert.acknowledged_by ? `acknowledged by ${alert.acknowledged_by}` : null,
    alert.owner_name ? `owner ${alert.owner_name}` : null,
    alert.channel_name ? `#${alert.channel_name}` : null,
  ];
}

interface Props {
  me: Me;
  /** An alert to open on. */
  openingId?: string | null | undefined;
  onBack: () => void;
  onOpenThread: (channelId: string, threadId: string | null) => void;
  onOpenIncident: (incidentId: string) => void;
  onSessionExpired: () => void;
  onChanged: () => void;
}

export function Alerts({ me, openingId, onBack, onOpenThread, onOpenIncident, onSessionExpired, onChanged }: Props) {
  const [state, setState] = useState<AlertState>("open");
  const [alerts, setAlerts] = useState<AlertCardData[] | null>(null);
  const [waiting, setWaiting] = useState(0);
  const [openId, setOpenId] = useState<string | null>(openingId ?? null);
  const mayWork = can(me, "incidents.manage");

  const fail = useCallback(
    (error: unknown) => {
      if (error instanceof ApiError && error.status === 401) onSessionExpired();
      else toast.error(error instanceof Error && error.message ? error.message : "Something went wrong.");
    },
    [onSessionExpired],
  );
  const load = useCallback(
    () =>
      api.alerts(state).then((result) => {
        setAlerts(result.alerts);
        setWaiting(result.unacknowledged);
      }, fail),
    [state, fail],
  );
  useEffect(() => {
    setAlerts(null);
    void load();
    const timer = window.setInterval(() => !document.hidden && void load(), 45_000);
    return () => window.clearInterval(timer);
  }, [load]);
  useLive(["alerts"], () => !document.hidden && void load());
  const changed = () => {
    void load();
    onChanged();
  };

  const current = STATES.find((entry) => entry.id === state);

  const phone = usePhoneNav();
  return (
    <div className={`flex h-full gap-3 overflow-hidden bg-surface p-3 text-sm ${phone.page}`}>
      <PhoneBar nav={phone} title="Alerts" subtitle={me.workspace.name} />
      <nav onClick={phone.onRailClick} aria-label="Alerts" className={`${RAIL} ${phone.rail} w-60 p-4`}>
        <RailBrand title={me.workspace.name} subtitle="Alerts" />
        <div className="mt-6 space-y-1">
          {STATES.map((entry) => (
            <NavItem
              key={entry.id}
              icon={entry.icon}
              label={entry.label}
              count={entry.id === "unacknowledged" && waiting > 0 ? waiting : null}
              active={state === entry.id && !openId}
              onClick={() => {
                setOpenId(null);
                setState(entry.id);
              }}
            />
          ))}
        </div>
        <div className="mt-auto">
          <NavItem icon={ArrowLeft} label="Back to inbox" count={null} active={false} onClick={onBack} />
        </div>
      </nav>

      <div className={`${PANEL} quiet-scroll min-w-0 flex-1 overflow-y-auto`}>
        <div className={DESK_PAGE}>
          {openId ? (
            <OneAlert id={openId} me={me} mayWork={mayWork} onBack={() => setOpenId(null)} onOpenThread={onOpenThread} onOpenIncident={onOpenIncident} onChanged={changed} onFail={fail} />
          ) : (
            <>
              <button onClick={onBack} className={`${pillButton} mb-6 md:hidden`}>
                <ArrowLeft size={15} aria-hidden="true" />
                Inbox
              </button>
              <DeskHeader
                icon={Siren}
                eyebrow="Alerts"
                title="What your systems are reporting"
                description="Alerts raised by the apps your workspace has connected. Acknowledge one to say you are on it. Mentions and requests handed to you are in Activity."
              />

              <FilterChips label="Show" className="mb-5 md:hidden" items={STATES.map((entry) => ({ id: entry.id, label: entry.label }))} value={state} onChange={setState} />

              <Toolbar>
                <span className="font-semibold text-ink">{current?.label ?? "Alerts"}</span>
                {alerts !== null && (
                  <span className="tabular-nums">
                    · {alerts.length} {alerts.length === 1 ? "alert" : "alerts"}
                  </span>
                )}
                {waiting > 0 && (
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-danger-soft px-2.5 py-0.5 text-[11px] font-semibold text-danger">
                    <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
                    {waiting} with nobody on it
                  </span>
                )}
              </Toolbar>

              {alerts === null && <Loading />}
              {alerts !== null && alerts.length === 0 && (
                <EmptyState icon={CheckCircle2} tone="good" title={state === "open" || state === "unacknowledged" ? "Nothing is firing" : "Nothing here"}>
                  {state === "open" ? "When a connected app reports trouble, it shows here and in the channel it posts to." : "No alert matches this view."}
                </EmptyState>
              )}
              {alerts !== null && alerts.length > 0 && (
                <ul className={LIST_CARD}>
                  {alerts.map((alert) => {
                    const unwatched = alert.status === "firing" && !alert.suppressed && !alert.acknowledged_by;
                    return (
                      <li key={alert.id}>
                        <button type="button" onClick={() => setOpenId(alert.id)} className={`${DESK_ROW} w-full text-left ${unwatched ? "bg-danger-soft/35" : ""}`}>
                          <SeverityTile severity={alert.severity} resolved={alert.status === "resolved"} />
                          <span className="min-w-0 flex-1">
                            <span className="block text-[15px] font-semibold leading-snug tracking-[-0.01em]">{alert.title}</span>
                            <Meta>{alertMeta(alert)}</Meta>
                          </span>
                          <span className="hidden shrink-0 flex-col items-end gap-1.5 sm:flex">
                            <StatusTag alert={alert} />
                            <span className="flex gap-1.5">
                              <SeverityTag severity={alert.severity} />
                              <AckTag alert={alert} />
                            </span>
                          </span>
                          <span className="flex shrink-0 flex-col items-end gap-1.5 sm:hidden">
                            <SeverityTag severity={alert.severity} />
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function OneAlert(props: {
  id: string;
  me: Me;
  mayWork: boolean;
  onBack: () => void;
  onOpenThread: Props["onOpenThread"];
  onOpenIncident: Props["onOpenIncident"];
  onChanged: () => void;
  onFail: (error: unknown) => void;
}) {
  const { id, me, onFail } = props;
  const [alert, setAlert] = useState<AlertDetail | null>(null);
  const [gone, setGone] = useState(false);
  const [people, setPeople] = useState<DirectoryPerson[]>([]);
  const [making, setMaking] = useState(false);

  const load = useCallback(
    () =>
      api.alert(id).then(setAlert, (error: unknown) => {
        if (error instanceof ApiError && error.status === 404) setGone(true);
        else onFail(error);
      }),
    [id, onFail],
  );
  useEffect(() => {
    void load();
    void api.directory().then((result) => setPeople(result.people), () => undefined);
    const timer = window.setInterval(() => !document.hidden && void load(), 45_000);
    return () => window.clearInterval(timer);
  }, [load]);
  useLive(["alerts"], () => !document.hidden && void load());

  const act = (work: Promise<AlertDetail>, said: string) =>
    work.then((next) => {
      setAlert(next);
      toast.success(said);
      props.onChanged();
    }, onFail);

  const back = <BackLink label="All alerts" onClick={props.onBack} />;
  if (gone) {
    return (
      <>
        {back}
        <EmptyState icon={TriangleAlert} title="This alert cannot be shown">
          It does not exist, or it is in a private channel you are not a member of.
        </EmptyState>
      </>
    );
  }
  if (!alert) return <Loading />;
  if (making) {
    return (
      <MakeIncident
        alert={alert}
        people={people}
        me={me}
        onBack={() => setMaking(false)}
        onFail={onFail}
        onMade={(incidentId) => {
          toast.success("Incident opened");
          props.onChanged();
          props.onOpenIncident(incidentId);
        }}
      />
    );
  }

  const firing = alert.status === "firing";
  return (
    <>
      {back}
      <header className="mb-5 flex items-center gap-3.5">
        <AppAvatar app={alert.app} size="lg" />
        <div className="min-w-0">
          <p className="flex items-center gap-2 text-[15px] font-semibold leading-tight tracking-tight">
            <span className="truncate">{alert.app.name}</span>
            <AppBadge />
          </p>
          <p className="mt-1 text-[13px] text-muted">{alert.rule_name ? `Raised by the rule ${alert.rule_name}` : "Reported by the app"}</p>
        </div>
      </header>

      <AlertCard alert={alert} onAcknowledge={props.mayWork ? () => void act(api.acknowledgeAlert(id), "Acknowledged") : undefined} />

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {alert.channel_id && alert.post_id && (
          <button type="button" className={pillButton} onClick={() => props.onOpenThread(alert.channel_id!, alert.post_id)}>
            <MessageSquare size={14} aria-hidden="true" />
            Discuss in #{alert.channel_name}
            {alert.replies > 0 && <span className="text-muted">· {alert.replies}</span>}
          </button>
        )}
        {alert.incident ? (
          <button type="button" className={pillButton} onClick={() => props.onOpenIncident(alert.incident!.id)}>
            <Hash size={14} aria-hidden="true" />
            Incident: {alert.incident.title}
          </button>
        ) : (
          props.mayWork && (
            <button type="button" className={pillButton} onClick={() => setMaking(true)}>
              <Siren size={14} aria-hidden="true" />
              Make an incident
            </button>
          )
        )}
        {props.mayWork && firing && alert.acknowledged_by && (
          <button type="button" className={quietButton} onClick={() => void act(api.acknowledgeAlert(id, false), "Acknowledgement taken back")}>
            <Eye size={14} aria-hidden="true" />
            Take back acknowledgement
          </button>
        )}
        {props.mayWork && firing && (
          <button
            type="button"
            className={quietButton}
            onClick={() => {
              if (window.confirm("Close this alert by hand? Use this when the app will not say it is over. If the app reports it again, it reopens.")) void act(api.closeAlert(id), "Closed");
            }}
          >
            <CheckCircle2 size={14} aria-hidden="true" />
            Close by hand
          </button>
        )}
      </div>

      {props.mayWork && (
        <section className={`${SETTINGS_CARD} mt-8 px-6 py-5`}>
          <SectionHeading icon={UserRound} title="Owner" />
          <label className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
            <span className="sr-only">Owner</span>
            <select className={`${fieldClass} w-auto min-w-56`} value={alert.owner_id ?? ""} onChange={(event) => void act(api.assignAlert(id, event.target.value || null), event.target.value ? "Owner set" : "Owner removed")}>
              <option value="">Nobody</option>
              {people.map((person) => (
                <option key={person.id} value={person.id}>
                  {person.display_name}
                  {person.id === me.membership_id ? " (me)" : ""}
                </option>
              ))}
            </select>
            <span className="text-[13px] text-muted">The owner is told in their Activity.</span>
          </label>
        </section>
      )}

      {alert.triggers.length > 0 && (
        <section className="mt-10">
          <SectionHeading icon={Activity} title="What triggered it" />
          <p className="mt-1.5 text-[13px] text-muted">
            The {alert.triggers.length === 100 ? "latest 100" : alert.triggers.length} event{alert.triggers.length === 1 ? "" : "s"} the app sent that this alert was made from.
          </p>
          <div className={`${SETTINGS_CARD} mt-3 overflow-x-auto`}>
            <table className="w-full text-left text-xs">
              <tbody>
                {alert.triggers.map((trigger) => (
                  <tr key={trigger.id} className="border-b border-line last:border-0">
                    <td className="whitespace-nowrap px-4 py-2.5 text-muted" title={clockTime(trigger.occurred_at)}>
                      {timeAgo(trigger.occurred_at)}
                    </td>
                    <td className="px-4 py-2.5 font-mono font-medium">{trigger.event}</td>
                    <td className="px-4 py-2.5 font-mono text-muted">
                      {Object.entries(trigger.fields)
                        .map(([name, value]) => `${name}=${String(value)}`)
                        .join("  ")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="mt-10">
        <SectionHeading icon={History} title="History" />
        <p className="mt-1.5 text-[13px] text-muted">Everything that has happened to this alert, newest first. Nothing here is rewritten.</p>
        <ol className="relative mt-5 space-y-5 before:absolute before:bottom-2 before:left-[5px] before:top-2 before:w-px before:bg-line">
          {alert.history.map((entry) => (
            <li key={entry.id} className="relative flex gap-4">
              <span className={`relative mt-1.5 size-[11px] shrink-0 rounded-full ring-4 ${dotFor(entry.kind)}`} aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className={`text-[14px] leading-snug ${entry.kind === "late" ? "text-muted" : "font-medium"}`}>{told(entry)}</p>
                <p className="mt-0.5 text-xs text-muted">
                  <time dateTime={entry.occurred_at}>{clockTime(entry.occurred_at)}</time>
                  {Math.abs(new Date(entry.created_at).getTime() - new Date(entry.occurred_at).getTime()) > 60_000 && <> · received {clockTime(entry.created_at)}</>}
                </p>
              </div>
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}

/** Making an incident of an alert: a page of its own, with a way back. */
function MakeIncident(props: { alert: AlertDetail; people: DirectoryPerson[]; me: Me; onBack: () => void; onMade: (incidentId: string) => void; onFail: (error: unknown) => void }) {
  const [title, setTitle] = useState(props.alert.title.slice(0, 200));
  const [lead, setLead] = useState(props.me.membership_id);
  const [busy, setBusy] = useState(false);
  async function make(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const incident = await api.alertToIncident(props.alert.id, { title: title.trim(), lead_id: lead });
      props.onMade(incident.id);
    } catch (error) {
      props.onFail(error);
      setBusy(false);
    }
  }
  return (
    <FormPage
      back={{ label: "Back to the alert", onClick: props.onBack }}
      icon={Siren}
      tone="danger"
      title="Make an incident"
      description="An incident gets a lead and a channel of its own. Requests about it can be linked to it, and the lead publishes what customers are told."
      onSubmit={make}
      note="Nothing is sent to any customer by opening it."
      actions={
        <>
          <button type="button" onClick={props.onBack} className={pillButton}>
            Cancel
          </button>
          <button type="submit" disabled={busy || !title.trim()} className={primaryPill}>
            Open the incident
          </button>
        </>
      }
    >
      <div className="flex items-center gap-3 rounded-2xl bg-stage px-4 py-3">
        <SeverityTile severity={props.alert.severity} resolved={props.alert.status === "resolved"} />
        <div className="min-w-0">
          <p className="truncate text-[14px] font-semibold">{props.alert.title}</p>
          <p className="mt-0.5 text-xs text-muted">
            From {props.alert.app.name} · fired {timeAgo(props.alert.fired_at)}
          </p>
        </div>
      </div>
      <Field label="What is wrong">
        <input className={fieldClass} value={title} onChange={(event) => setTitle(event.target.value)} maxLength={200} required autoFocus />
      </Field>
      <Field label="Who leads" hint="The lead publishes what customers are told.">
        <select className={fieldClass} value={lead} onChange={(event) => setLead(event.target.value)}>
          {props.people.map((person) => (
            <option key={person.id} value={person.id}>
              {person.display_name}
              {person.id === props.me.membership_id ? " (me)" : ""}
            </option>
          ))}
        </select>
      </Field>
    </FormPage>
  );
}
