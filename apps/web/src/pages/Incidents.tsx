import { ArrowLeft, Hash, Plus, Siren, Sparkles, Unlink } from "lucide-react";
import { Loading } from "../components/Loading.tsx";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { SeverityTag, StatusTag } from "../components/AlertCard.tsx";
import { CatchUpPanel, RemindMe } from "../components/Handoff.tsx";
import { NavItem, PageHeading, PANEL, RAIL, RailBrand } from "../components/Rail.tsx";
import { api, ApiError, can, type DirectoryPerson, type Incident, type IncidentDetail, type IncidentStatus, type Me } from "../lib/api.ts";
import { discovery } from "../lib/discovery.ts";
import { clockTime, timeAgo } from "../lib/time.ts";
import { toast } from "../lib/toast.tsx";
import { fieldClass, pillButton, primaryPill, quietButton } from "../lib/ui.tsx";

// Incidents: one fault, many requests. Link the requests about it, write an
// update once, and everyone affected is told in their own conversation.

const CARD = "rounded-3xl border border-line bg-surface shadow-card";

export const INCIDENT_STATUS_LABEL: Record<IncidentStatus, string> = {
  investigating: "Investigating",
  identified: "Cause found",
  monitoring: "Fix in place, watching",
  resolved: "Resolved",
};

export function IncidentTag({ status }: { status: IncidentStatus }) {
  const tone = status === "resolved" ? "bg-verified-soft text-verified" : status === "monitoring" ? "bg-primary-soft text-primary-ink" : "bg-danger-soft text-danger";
  return <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${tone}`}>{INCIDENT_STATUS_LABEL[status]}</span>;
}

interface Props {
  me: Me;
  /** An incident to open on. */
  openingId?: string | null | undefined;
  onBack: () => void;
  onOpenChannel: (channelId: string) => void;
  onOpenAlert: (alertId: string) => void;
  onSessionExpired: () => void;
}

export function Incidents({ me, openingId, onBack, onOpenChannel, onOpenAlert, onSessionExpired }: Props) {
  const [incidents, setIncidents] = useState<Incident[] | null>(null);
  const [open, setOpen] = useState<IncidentDetail | null>(null);
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [busy, setBusy] = useState(false);

  const people = me.desk === "employee" ? "employees" : "customers";
  const canManage = can(me, "incidents.manage");

  const fail = useCallback(
    (error: unknown) => {
      if (error instanceof ApiError && error.status === 401) onSessionExpired();
      else toast.error(error instanceof Error && error.message ? error.message : "Something went wrong.");
    },
    [onSessionExpired],
  );
  const load = useCallback(() => api.incidents().then((result) => setIncidents(result.incidents), fail), [fail]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (openingId) void api.incident(openingId).then(setOpen, fail);
  }, [openingId, fail]);

  async function create(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const made = await api.createIncident({ title: title.trim(), summary: summary.trim() || null });
      setTitle("");
      setSummary("");
      setCreating(false);
      setOpen(made);
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
    }
  }

  const going = incidents?.filter((incident) => incident.status !== "resolved").length ?? null;

  return (
    <div className="flex h-full gap-3 overflow-hidden bg-surface p-3 text-sm">
      <nav aria-label="Incidents" className={`${RAIL} hidden w-60 p-4 md:flex`}>
        <RailBrand title={me.workspace.name} subtitle={me.desk === "employee" ? "Employee support" : "Incidents"} />
        <div className="mt-6 space-y-1">
          <NavItem
            icon={Siren}
            label="Incidents"
            count={going}
            active
            onClick={() => {
              setOpen(null);
              void load();
            }}
          />
        </div>
        <div className="mt-auto">
          <NavItem icon={ArrowLeft} label="Back to inbox" count={null} active={false} onClick={onBack} />
        </div>
      </nav>

      <div className={`${PANEL} quiet-scroll min-w-0 flex-1 overflow-y-auto`}>
        <div className="mx-auto max-w-4xl px-6 py-8 sm:px-10 sm:py-12">
          {open ? (
            <IncidentPage
              incident={open}
              people={people}
              me={me}
              onOpenChannel={onOpenChannel}
              onOpenAlert={onOpenAlert}
              canManage={canManage}
              onChanged={setOpen}
              onClose={() => {
                setOpen(null);
                void load();
              }}
              onFail={fail}
            />
          ) : (
            <>
              <button onClick={onBack} className={`${pillButton} mb-8 md:hidden`}>
                <ArrowLeft size={15} aria-hidden="true" />
                Inbox
              </button>
              <PageHeading trail="Incidents" title="One problem, many requests">
                When something breaks for several {people} at once, open an incident and link each request about it. One update is then posted
                to all of them, in their own conversations.
              </PageHeading>

              {creating ? (
                <form onSubmit={create} className={`${CARD} mb-6 px-6 py-6`}>
                  <label className="block font-medium">
                    What is wrong?
                    <input
                      className={`${fieldClass} mt-2`}
                      value={title}
                      onChange={(event) => setTitle(event.target.value)}
                      placeholder="Card payments are failing"
                      maxLength={200}
                      required
                      autoFocus
                    />
                  </label>
                  <label className="mt-4 block font-medium">
                    What the team knows <span className="font-normal text-muted">(optional, team only)</span>
                    <textarea
                      className="mt-2 w-full resize-y rounded-xl border border-line bg-surface px-3 py-2.5 leading-relaxed placeholder:text-muted"
                      rows={3}
                      value={summary}
                      onChange={(event) => setSummary(event.target.value)}
                      maxLength={5000}
                      placeholder="When it started, who is looking at it, where to follow along."
                    />
                  </label>
                  <div className="mt-5 flex gap-2">
                    <button type="submit" disabled={busy || !title.trim()} className={primaryPill}>
                      Open incident
                    </button>
                    <button type="button" onClick={() => setCreating(false)} className={pillButton}>
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <button onClick={() => setCreating(true)} disabled={!canManage} title={canManage ? undefined : "Your role does not allow this"} className={`${primaryPill} mb-6`}>
                  <Plus size={16} aria-hidden="true" />
                  Open an incident
                </button>
              )}

              {incidents === null && <Loading />}
              {incidents?.length === 0 && !creating && (
                <p className="rounded-3xl border border-dashed border-line-strong px-6 py-12 text-center text-muted">
                  No incidents. That is the good kind of empty.
                </p>
              )}
              {incidents && incidents.length > 0 && (
                <ul className="overflow-hidden rounded-3xl border border-line shadow-card">
                  {incidents.map((incident) => (
                    <li key={incident.id} className="border-t border-line first:border-t-0">
                      <button
                        onClick={() => api.incident(incident.id).then(setOpen, fail)}
                        className="flex w-full items-center gap-4 px-5 py-4 text-left transition-colors hover:bg-canvas"
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[15px] font-semibold tracking-tight">{incident.title}</span>
                          <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                            <IncidentTag status={incident.status} />
                            <span>
                              Opened {timeAgo(incident.created_at)}
                              {incident.created_by ? ` by ${incident.created_by}` : ""}
                            </span>
                          </span>
                        </span>
                        <span className="shrink-0 text-right text-xs text-muted">
                          <span className="block text-base font-medium tabular-nums text-ink">{incident.requests}</span>
                          {incident.requests === 1 ? "request" : "requests"}
                          {incident.open_requests > 0 && incident.open_requests < incident.requests ? `, ${incident.open_requests} open` : ""}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function IncidentPage(props: {
  incident: IncidentDetail;
  people: string;
  me: Me;
  canManage: boolean;
  onOpenChannel: (channelId: string) => void;
  onOpenAlert: (alertId: string) => void;
  onChanged: (incident: IncidentDetail) => void;
  onClose: () => void;
  onFail: (error: unknown) => void;
}) {
  const { incident, people, me } = props;
  // Where there is a lead, what customers are told goes out under the lead's hand.
  const mayPublish = !incident.lead_id || incident.lead_id === me.membership_id || me.role === "admin";
  const [audience, setAudience] = useState<"customers" | "team" | "decision">(mayPublish ? "customers" : "team");
  const [staff, setStaff] = useState<DirectoryPerson[]>([]);
  const [catchingUp, setCatchingUp] = useState(false);
  useEffect(() => {
    void api.directory().then((result) => setStaff(result.people.filter((person) => person.desks.includes(me.desk))), () => undefined);
  }, [me.desk]);
  const change = (work: Promise<IncidentDetail>, said: string) =>
    work.then((next) => {
      props.onChanged(next);
      toast.success(said);
    }, props.onFail);
  const [status, setStatus] = useState<IncidentStatus>(incident.status);
  const [body, setBody] = useState("");
  const [resolveRequests, setResolveRequests] = useState(true);
  const [busy, setBusy] = useState(false);
  const [writing, setWriting] = useState(false);

  const resolving = status === "resolved" && incident.status !== "resolved";
  const reaches = incident.open_requests;

  async function post(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const updated = await api.postIncidentUpdate(incident.id, {
        body: body.trim(),
        audience: audience === "decision" ? "team" : audience,
        ...(audience === "decision" ? { kind: "decision" as const } : {}),
        status,
        ...(resolving && resolveRequests && reaches > 0 ? { resolve_requests: true } : {}),
      });
      setBody("");
      setWriting(false);
      props.onChanged(updated);
      const latest = updated.updates[0];
      toast.success(
        audience === "customers" ? `Posted to ${latest?.sent_to ?? 0} ${latest?.sent_to === 1 ? "request" : "requests"}.` : "Saved for the team.",
      );
    } catch (error) {
      props.onFail(error);
    } finally {
      setBusy(false);
    }
  }

  async function unlink(ticketId: string) {
    try {
      await api.unlinkIncident(incident.id, ticketId);
      props.onChanged(await api.incident(incident.id));
    } catch (error) {
      props.onFail(error);
    }
  }

  return (
    <>
      <button onClick={props.onClose} className={`${pillButton} mb-6`}>
        <ArrowLeft size={15} aria-hidden="true" />
        All incidents
      </button>

      <header className="mb-8">
        <IncidentTag status={incident.status} />
        <h1 className="mt-3 text-[2rem] font-medium leading-tight tracking-[-0.035em]">{incident.title}</h1>
        <p className="mt-2 text-muted">
          Opened {clockTime(incident.created_at)}
          {incident.created_by ? ` by ${incident.created_by}` : ""}
          {incident.resolved_at ? `, resolved ${clockTime(incident.resolved_at)}` : ""}. {incident.requests}{" "}
          {incident.requests === 1 ? "request" : "requests"} linked, {incident.open_requests} still open.
        </p>
        {incident.summary && <p className="mt-4 whitespace-pre-line rounded-2xl bg-note px-4 py-3 leading-relaxed text-note-ink">{incident.summary}</p>}
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
          <label className="flex items-center gap-2 font-medium">
            Lead
            {props.canManage ? (
              <select
                className="h-9 rounded-xl border border-line bg-surface px-2.5 font-normal"
                value={incident.lead_id ?? ""}
                onChange={(event) => void change(api.setIncidentLead(incident.id, event.target.value || null), event.target.value ? "Lead set" : "Lead removed")}
              >
                <option value="">Nobody</option>
                {staff.map((person) => (
                  <option key={person.id} value={person.id}>
                    {person.display_name}
                    {person.id === me.membership_id ? " (me)" : ""}
                  </option>
                ))}
              </select>
            ) : (
              <span className="font-normal">{incident.lead_name ?? "Nobody"}</span>
            )}
          </label>
          {incident.updates.length > 1 && (
            <button type="button" className={pillButton} onClick={() => setCatchingUp(true)} disabled={catchingUp}>
              <Sparkles size={14} className="text-primary-ink" aria-hidden="true" />
              Catch me up
            </button>
          )}
          <RemindMe target={{ incident_id: incident.id }} className={pillButton} />
          {incident.channel ? (
            <button type="button" className={pillButton} onClick={() => props.onOpenChannel(incident.channel!.id)}>
              <Hash size={14} aria-hidden="true" />
              {incident.channel.name}
            </button>
          ) : (
            props.canManage && (
              <button type="button" className={pillButton} onClick={() => void api.openIncidentChannel(incident.id).then(() => api.incident(incident.id)).then((next) => { props.onChanged(next); toast.success("Channel opened"); }, props.onFail)}>
                <Hash size={14} aria-hidden="true" />
                Open a channel for this
              </button>
            )
          )}
        </div>
      </header>

      {catchingUp && <CatchUpPanel load={() => discovery.catchUpIncident(incident.id)} onClose={() => setCatchingUp(false)} />}

      {incident.linked_alerts.length > 0 && (
        <section className="mb-8">
          <h2 className="text-lg font-medium tracking-tight">Alerts</h2>
          <ul className="mt-3 space-y-2">
            {incident.linked_alerts.map((alert) => (
              <li key={alert.id}>
                <button type="button" onClick={() => props.onOpenAlert(alert.id)} className="flex w-full flex-wrap items-center gap-2 rounded-2xl border border-line px-4 py-3 text-left hover:border-line-strong">
                  <StatusTag alert={{ status: alert.status, suppressed: false }} />
                  <SeverityTag severity={alert.severity} />
                  <span className="min-w-0 flex-1 truncate font-medium">{alert.title}</span>
                  <span className="text-xs text-muted">{alert.app}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {!writing && (
        <button onClick={() => setWriting(true)} disabled={!props.canManage} title={props.canManage ? undefined : "Your role does not allow this"} className={primaryPill}>
          <Plus size={16} aria-hidden="true" />
          Post an update
        </button>
      )}
      {writing && (
      <form onSubmit={post} className={`${CARD} px-6 py-6`}>
        <h2 className="text-lg font-medium tracking-tight">Post an update</h2>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <div role="radiogroup" aria-label="Who the update is for" className="inline-flex rounded-xl bg-sunken p-1">
            {(["customers", "team", "decision"] as const).map((option) => (
              <button
                key={option}
                type="button"
                role="radio"
                aria-checked={audience === option}
                disabled={option === "customers" && !mayPublish}
                title={option === "customers" && !mayPublish ? `Only the lead, ${incident.lead_name ?? "the lead"}, publishes to ${people}` : undefined}
                onClick={() => setAudience(option)}
                className={`rounded-lg px-3.5 py-1.5 font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${audience === option ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink"}`}
              >
                {option === "customers" ? `To ${people}` : option === "team" ? "Team only" : "A decision"}
              </button>
            ))}
          </div>
          <label className="flex items-center gap-2 text-muted">
            Status
            <select
              value={status}
              onChange={(event) => setStatus(event.target.value as IncidentStatus)}
              className="h-9 rounded-lg border border-line bg-surface px-2 font-medium text-ink"
            >
              {(Object.keys(INCIDENT_STATUS_LABEL) as IncidentStatus[]).map((option) => (
                <option key={option} value={option}>
                  {INCIDENT_STATUS_LABEL[option]}
                </option>
              ))}
            </select>
          </label>
        </div>
        <textarea
          className={`mt-4 w-full resize-y rounded-2xl border px-4 py-3 text-[15px] leading-relaxed placeholder:text-muted ${
            audience !== "customers" ? "border-note-line bg-note" : "border-line bg-surface"
          }`}
          rows={4}
          value={body}
          onChange={(event) => setBody(event.target.value)}
          maxLength={5000}
          aria-label="Update"
          placeholder={
            audience === "customers"
              ? "What is happening, what they should do (often nothing), and when you will write again."
              : audience === "decision"
                ? "What was decided, and why. Kept in the timeline for whoever picks this up later."
                : "A note for the team. Nobody outside the team sees it."
          }
          required
        />
        {resolving && reaches > 0 && (
          <label className="mt-3 flex items-center gap-2">
            <input type="checkbox" checked={resolveRequests} onChange={(event) => setResolveRequests(event.target.checked)} className="size-4" />
            Also resolve the {reaches} open {reaches === 1 ? "request" : "requests"}
          </label>
        )}
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button type="submit" disabled={busy || !body.trim()} className={primaryPill}>
            {audience === "customers" ? `Publish to ${reaches} open ${reaches === 1 ? "request" : "requests"}` : audience === "decision" ? "Record decision" : "Save note"}
          </button>
          <button type="button" onClick={() => setWriting(false)} className={pillButton}>
            Cancel
          </button>
          <p className="text-xs text-muted">
            {audience === "customers"
              ? reaches === 0
                ? "No open request is linked, so nobody will be written to. Link requests from the inbox first."
                : `Each of the ${people} gets it as a reply in their own conversation, with the usual email.`
              : "Kept on this incident only."}
          </p>
        </div>
      </form>
      )}

      <section className="mt-8">
        <h2 className="text-lg font-medium tracking-tight">Timeline</h2>
        {incident.updates.length === 0 ? (
          <p className="mt-3 text-muted">Nothing posted yet.</p>
        ) : (
          <ol className="mt-4 space-y-3">
            {incident.updates.map((update) =>
              update.kind === "system" ? (
                <li key={update.id} className="flex flex-wrap items-baseline gap-x-2 px-5 text-muted">
                  <span>{update.body}</span>
                  <span className="text-xs">
                    {update.author ? `${update.author} · ` : ""}
                    {clockTime(update.created_at)}
                  </span>
                </li>
              ) : (
              <li key={update.id} className={`rounded-2xl border px-5 py-4 ${update.audience === "team" ? "border-note-line bg-note" : "border-line bg-surface"}`}>
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                  <span className="font-semibold text-ink">{update.author ?? "Someone"}</span>
                  <span>{clockTime(update.created_at)}</span>
                  <IncidentTag status={update.status} />
                  <span>
                    {update.kind === "decision"
                      ? "Decision · team only"
                      : update.audience === "team"
                      ? "Team only"
                      : `Posted to ${update.sent_to} ${update.sent_to === 1 ? "request" : "requests"}${update.resolved > 0 ? `, ${update.resolved} resolved` : ""}`}
                  </span>
                </p>
                <p className="mt-2 whitespace-pre-line leading-relaxed">{update.body}</p>
              </li>
              ),
            )}
          </ol>
        )}
      </section>

      <section className="mt-8">
        <h2 className="text-lg font-medium tracking-tight">Linked requests</h2>
        {incident.linked.length === 0 ? (
          <p className="mt-3 text-muted">None yet. Open a request in the inbox and choose this incident in its Incident panel.</p>
        ) : (
          <ul className="mt-4 overflow-hidden rounded-3xl border border-line">
            {incident.linked.map((request) => (
              <li key={request.id} className="flex items-center gap-3 border-t border-line px-5 py-3 first:border-t-0">
                <a href={`/?ticket=${request.id}`} className="flex min-w-0 flex-1 items-baseline gap-3 hover:underline">
                  <span className="shrink-0 font-mono text-xs text-muted">{request.reference}</span>
                  <span className="min-w-0 truncate font-medium">{request.subject}</span>
                  <span className="hidden shrink-0 text-xs text-muted sm:block">{request.customer_name ?? ""}</span>
                </a>
                <span className="shrink-0 text-xs capitalize text-muted">{request.status}</span>
                <button onClick={() => void unlink(request.id)} disabled={!props.canManage} className={quietButton} title="Unlink from this incident">
                  <Unlink size={13} aria-hidden="true" />
                  Unlink
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
