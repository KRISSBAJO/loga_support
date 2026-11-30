import { useLive } from "../lib/live.ts";
import { ArrowLeft, BellOff, CheckCircle2, Eye, Hash, MessageSquare, Siren, TriangleAlert, UserRound } from "lucide-react";
import { Loading } from "../components/Loading.tsx";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { AlertCard, AppAvatar, AppBadge, SeverityTag, StatusTag } from "../components/AlertCard.tsx";
import { NavItem, PageHeading, PANEL, RAIL, RailBrand } from "../components/Rail.tsx";
import { api, ApiError, can, type AlertCardData, type AlertDetail, type AlertState, type DirectoryPerson, type Me } from "../lib/api.ts";
import { clockTime, timeAgo } from "../lib/time.ts";
import { toast } from "../lib/toast.tsx";
import { fieldClass, pillButton, primaryPill, quietButton } from "../lib/ui.tsx";

// Alerts: what the company's own systems say is wrong. Kept apart from
// Activity on purpose. Activity is what needs one person; this is what needs
// the team, until someone says "I am on it".

const CARD = "rounded-3xl border border-line bg-surface shadow-card";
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

  return (
    <div className="flex h-full gap-3 overflow-hidden bg-surface p-3 text-sm">
      <nav aria-label="Alerts" className={`${RAIL} hidden w-60 p-4 md:flex`}>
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
        <div className="mx-auto max-w-3xl px-5 py-8 sm:px-10 sm:py-12">
          {openId ? (
            <OneAlert id={openId} me={me} mayWork={mayWork} onBack={() => setOpenId(null)} onOpenThread={onOpenThread} onOpenIncident={onOpenIncident} onChanged={changed} onFail={fail} />
          ) : (
            <>
              <button onClick={onBack} className={`${pillButton} mb-6 md:hidden`}>
                <ArrowLeft size={15} aria-hidden="true" />
                Inbox
              </button>
              <PageHeading trail="Alerts" title="What your systems are reporting">
                Alerts raised by the apps your workspace has connected. Acknowledge one to say you are on it. Mentions and requests handed to you are in
                Activity.
              </PageHeading>

              <div role="tablist" aria-label="Show" className="mb-4 flex flex-wrap gap-1.5 md:hidden">
                {STATES.map((entry) => (
                  <button key={entry.id} role="tab" aria-selected={state === entry.id} onClick={() => setState(entry.id)} className={`h-9 rounded-full border px-3.5 font-medium ${state === entry.id ? "border-ink bg-ink text-white" : "border-line-strong"}`}>
                    {entry.label}
                  </button>
                ))}
              </div>

              {alerts === null && <Loading />}
              {alerts !== null && alerts.length === 0 && (
                <div className="rounded-3xl border border-line px-6 py-14 text-center">
                  <span className="mx-auto grid size-12 place-items-center rounded-2xl bg-stage">
                    <CheckCircle2 size={20} aria-hidden="true" />
                  </span>
                  <p className="mt-4 text-lg font-medium tracking-tight">{state === "open" || state === "unacknowledged" ? "Nothing is firing" : "Nothing here"}</p>
                  <p className="mt-1 text-muted">
                    {state === "open" ? "When a connected app reports trouble, it shows here and in the channel it posts to." : "No alert matches this view."}
                  </p>
                </div>
              )}
              <ul className="space-y-2.5">
                {alerts?.map((alert) => (
                  <li key={alert.id}>
                    <button type="button" onClick={() => setOpenId(alert.id)} className={`${CARD} flex w-full items-start gap-3 px-4 py-3.5 text-left transition-colors hover:border-line-strong`}>
                      <AppAvatar app={alert.app} />
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-1.5">
                          <StatusTag alert={alert} />
                          <SeverityTag severity={alert.severity} />
                          <span className="text-xs text-muted">{alert.app.name}</span>
                        </span>
                        <span className="mt-1 block font-semibold leading-snug">{alert.title}</span>
                        <span className="mt-1 flex flex-wrap gap-x-3 text-xs text-muted">
                          {alert.service && <span>{alert.service}</span>}
                          {alert.environment && <span>{alert.environment}</span>}
                          <span>{alert.status === "firing" ? `since ${timeAgo(alert.fired_at)}` : `resolved ${timeAgo(alert.resolved_at ?? alert.fired_at)}`}</span>
                          {alert.acknowledged_by ? <span>acknowledged by {alert.acknowledged_by}</span> : alert.status === "firing" && !alert.suppressed ? <span className="font-medium text-danger">nobody on it</span> : null}
                          {alert.owner_name && <span>owner {alert.owner_name}</span>}
                          {alert.channel_name && <span>#{alert.channel_name}</span>}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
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

  const back = (
    <button type="button" onClick={props.onBack} className={`${quietButton} -ml-2 mb-3`}>
      <ArrowLeft size={14} aria-hidden="true" />
      All alerts
    </button>
  );
  if (gone) {
    return (
      <>
        {back}
        <p className="rounded-2xl border border-dashed border-line-strong px-4 py-6 text-muted">This alert does not exist, or it is in a private channel you are not a member of.</p>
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
      <div className="mb-2 flex items-center gap-2 text-muted">
        <AppAvatar app={alert.app} />
        <span className="font-semibold text-ink">{alert.app.name}</span>
        <AppBadge />
        {alert.rule_name && <span className="text-xs">rule: {alert.rule_name}</span>}
      </div>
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
        <label className="mt-5 flex flex-wrap items-center gap-2 font-medium">
          Owner
          <select className="h-9 rounded-xl border border-line bg-surface px-2.5 font-normal" value={alert.owner_id ?? ""} onChange={(event) => void act(api.assignAlert(id, event.target.value || null), event.target.value ? "Owner set" : "Owner removed")}>
            <option value="">Nobody</option>
            {people.map((person) => (
              <option key={person.id} value={person.id}>
                {person.display_name}
                {person.id === me.membership_id ? " (me)" : ""}
              </option>
            ))}
          </select>
          <span className="text-xs font-normal text-muted">The owner is told in their Activity.</span>
        </label>
      )}

      {alert.triggers.length > 0 && (
        <section className="mt-8">
          <h2 className="text-base font-semibold tracking-tight">What triggered it</h2>
          <p className="mt-0.5 text-muted">
            The {alert.triggers.length === 100 ? "latest 100" : alert.triggers.length} event{alert.triggers.length === 1 ? "" : "s"} the app sent that this alert was made from.
          </p>
          <div className="mt-3 overflow-x-auto rounded-2xl border border-line">
            <table className="w-full text-left text-xs">
              <tbody>
                {alert.triggers.map((trigger) => (
                  <tr key={trigger.id} className="border-b border-line last:border-0">
                    <td className="whitespace-nowrap px-3 py-2 text-muted" title={clockTime(trigger.occurred_at)}>
                      {timeAgo(trigger.occurred_at)}
                    </td>
                    <td className="px-3 py-2 font-mono">{trigger.event}</td>
                    <td className="px-3 py-2 font-mono text-muted">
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

      <section className="mt-8">
        <h2 className="text-base font-semibold tracking-tight">History</h2>
        <p className="mt-0.5 text-muted">Everything that has happened to this alert, newest first. Nothing here is rewritten.</p>
        <ol className="mt-3 space-y-0">
          {alert.history.map((entry) => (
            <li key={entry.id} className="flex gap-3 border-l-2 border-line py-2 pl-4">
              <div className="min-w-0 flex-1">
                <p className={entry.kind === "late" ? "text-muted" : ""}>{told(entry)}</p>
                <p className="text-xs text-muted">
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
    <>
      <button type="button" onClick={props.onBack} className={`${quietButton} -ml-2 mb-3`}>
        <ArrowLeft size={14} aria-hidden="true" />
        Back to the alert
      </button>
      <PageHeading trail="Alerts" title="Make an incident">
        An incident gets a lead and a channel of its own. Requests about it can be linked to it, and the lead publishes what customers are told. Nothing is
        sent to any customer by opening it.
      </PageHeading>
      <form onSubmit={make} className={`${CARD} max-w-xl px-6 py-6`}>
        <label className="block font-medium">
          What is wrong
          <input className={`${fieldClass} mt-2`} value={title} onChange={(event) => setTitle(event.target.value)} maxLength={200} required autoFocus />
        </label>
        <label className="mt-5 block font-medium">
          Who leads
          <select className={`${fieldClass} mt-2`} value={lead} onChange={(event) => setLead(event.target.value)}>
            {props.people.map((person) => (
              <option key={person.id} value={person.id}>
                {person.display_name}
                {person.id === props.me.membership_id ? " (me)" : ""}
              </option>
            ))}
          </select>
        </label>
        <div className="mt-6 flex flex-wrap gap-2">
          <button type="submit" disabled={busy || !title.trim()} className={primaryPill}>
            Open the incident
          </button>
          <button type="button" onClick={props.onBack} className={pillButton}>
            Cancel
          </button>
        </div>
      </form>
    </>
  );
}
