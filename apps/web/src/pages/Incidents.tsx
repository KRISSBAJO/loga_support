import { ArrowLeft, Bell, Hash, Link2, ListOrdered, Plus, Siren, Sparkles, Unlink, Video, UserRound } from "lucide-react";
import { Loading } from "../components/Loading.tsx";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { SeverityTag, SeverityTile, StatusTag } from "../components/AlertCard.tsx";
import { DESK_PAGE, DESK_ROW, DeskHeader, LIST_CARD, Meta, RowTile, Toolbar } from "../components/DeskKit.tsx";
import { CatchUpPanel, RemindMe } from "../components/Handoff.tsx";
import { NavItem, PANEL, RAIL, RailBrand } from "../components/Rail.tsx";
import { BackLink, EmptyState, Field, FIELD_LABEL, FormPage, SectionHeading, SETTINGS_CARD, Stat } from "../components/SettingsKit.tsx";
import { api, ApiError, can, type DirectoryPerson, type Incident, type IncidentDetail, type IncidentStatus, type Me } from "../lib/api.ts";
import { discovery } from "../lib/discovery.ts";
import { clockTime, timeAgo } from "../lib/time.ts";
import { toast } from "../lib/toast.tsx";
import { fieldClass, pillButton, primaryPill, quietButton } from "../lib/ui.tsx";
import { deskLink } from "../lib/deskHome.ts";
import { PhoneBar, usePhoneNav } from "../components/PhoneNav.tsx";
import { startCallAndJoin, useCallsEnabled } from "../lib/calls.ts";

// Incidents: one fault, many requests. Link the requests about it, write an
// update once, and everyone affected is told in their own conversation.

export const INCIDENT_STATUS_LABEL: Record<IncidentStatus, string> = {
  investigating: "Investigating",
  identified: "Cause found",
  monitoring: "Fix in place, watching",
  resolved: "Resolved",
};

const STATUS_TONE: Record<IncidentStatus, { pill: string; tile: "danger" | "warn" | "primary" | "good"; dot: string }> = {
  investigating: { pill: "bg-danger-soft text-danger", tile: "danger", dot: "bg-danger ring-danger-soft" },
  identified: { pill: "bg-note text-note-ink", tile: "warn", dot: "bg-note-ink ring-note" },
  monitoring: { pill: "bg-primary-soft text-primary-ink", tile: "primary", dot: "bg-primary-ink ring-primary-soft" },
  resolved: { pill: "bg-verified-soft text-verified", tile: "good", dot: "bg-verified ring-verified-soft" },
};

export function IncidentTag({ status }: { status: IncidentStatus }) {
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${STATUS_TONE[status].pill}`}>
      <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
      {INCIDENT_STATUS_LABEL[status]}
    </span>
  );
}

/** The textarea look, matching fieldClass. */
const AREA = "w-full resize-y rounded-xl border border-line bg-surface px-3 py-2.5 text-sm leading-relaxed transition-colors placeholder:text-muted";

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

  const phone = usePhoneNav();
  return (
    <div className={`flex h-full gap-3 overflow-hidden bg-surface p-3 text-sm ${phone.page}`}>
      <PhoneBar nav={phone} title="Incidents" subtitle={me.workspace.name} />
      <nav onClick={phone.onRailClick} aria-label="Incidents" className={`${RAIL} ${phone.rail} w-60 p-4`}>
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
        <div className={DESK_PAGE}>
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
          ) : creating ? (
            <FormPage
              back={{ label: "All incidents", onClick: () => setCreating(false) }}
              icon={Siren}
              tone="danger"
              title="Open an incident"
              description={`For something that is broken for several ${people} at once. Link each request about it, then post one update to all of them.`}
              onSubmit={create}
              note={`Nothing is sent to any of the ${people} by opening it.`}
              actions={
                <>
                  <button type="button" onClick={() => setCreating(false)} className={pillButton}>
                    Cancel
                  </button>
                  <button type="submit" disabled={busy || !title.trim()} className={primaryPill}>
                    Open incident
                  </button>
                </>
              }
            >
              <Field label="What is wrong?">
                <input className={fieldClass} value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Card payments are failing" maxLength={200} required autoFocus />
              </Field>
              <Field label="What the team knows" optional hint="Team only. Never shown outside the team.">
                <textarea
                  className={AREA}
                  rows={4}
                  value={summary}
                  onChange={(event) => setSummary(event.target.value)}
                  maxLength={5000}
                  placeholder="When it started, who is looking at it, where to follow along."
                />
              </Field>
            </FormPage>
          ) : (
            <>
              <button onClick={onBack} className={`${pillButton} mb-6 md:hidden`}>
                <ArrowLeft size={15} aria-hidden="true" />
                Inbox
              </button>
              <DeskHeader
                icon={Siren}
                eyebrow="Incidents"
                title="One problem, many requests"
                description={`When something breaks for several ${people} at once, open an incident and link each request about it. One update is then posted to all of them, in their own conversations.`}
                actions={
                  <button onClick={() => setCreating(true)} disabled={!canManage} title={canManage ? undefined : "Your role does not allow this"} className={primaryPill}>
                    <Plus size={16} aria-hidden="true" />
                    Open an incident
                  </button>
                }
              />

              {incidents !== null && incidents.length > 0 && (
                <Toolbar>
                  <span className="font-semibold text-ink">
                    {going} ongoing
                  </span>
                  <span className="tabular-nums">· {incidents.length} in all</span>
                </Toolbar>
              )}

              {incidents === null && <Loading />}
              {incidents?.length === 0 && (
                <EmptyState icon={Siren} tone="good" title="No incidents">
                  That is the good kind of empty.
                </EmptyState>
              )}
              {incidents && incidents.length > 0 && (
                <ul className={LIST_CARD}>
                  {incidents.map((incident) => (
                    <li key={incident.id}>
                      <button onClick={() => api.incident(incident.id).then(setOpen, fail)} className={`${DESK_ROW} w-full items-center text-left`}>
                        <RowTile icon={Siren} tone={STATUS_TONE[incident.status].tile} />
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-center gap-2">
                            <span className="min-w-0 truncate text-[15px] font-semibold tracking-tight">{incident.title}</span>
                            <IncidentTag status={incident.status} />
                          </span>
                          <Meta>
                            {[
                              `Opened ${timeAgo(incident.created_at)}${incident.created_by ? ` by ${incident.created_by}` : ""}`,
                              incident.lead_name ? (
                                <span key="lead">
                                  Led by <span className="font-medium text-ink">{incident.lead_name}</span>
                                </span>
                              ) : (
                                "No lead"
                              ),
                              incident.alerts > 0 ? `${incident.alerts} ${incident.alerts === 1 ? "alert" : "alerts"}` : null,
                              incident.channel ? `#${incident.channel.name}` : null,
                            ]}
                          </Meta>
                        </span>
                        <span className="shrink-0 text-right text-xs text-muted">
                          <span className="block text-lg font-semibold leading-tight tabular-nums text-ink">{incident.requests}</span>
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
  const callsOn = useCallsEnabled();
  const [calling, setCalling] = useState(false);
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

  // Writing an update opens on a page of its own, with a way back to the incident.
  if (writing) {
    return (
      <FormPage
        back={{ label: "Back to the incident", onClick: () => setWriting(false) }}
        icon={Plus}
        tone="primary"
        title="Post an update"
        description={incident.title}
        onSubmit={post}
        note={
          audience === "customers"
            ? reaches === 0
              ? "No open request is linked, so nobody will be written to. Link requests from the inbox first."
              : `Each of the ${people} gets it as a reply in their own conversation, with the usual email.`
            : "Kept on this incident only."
        }
        actions={
          <>
            <button type="button" onClick={() => setWriting(false)} className={pillButton}>
              Cancel
            </button>
            <button type="submit" disabled={busy || !body.trim()} className={primaryPill}>
              {audience === "customers" ? `Publish to ${reaches} open ${reaches === 1 ? "request" : "requests"}` : audience === "decision" ? "Record decision" : "Save note"}
            </button>
          </>
        }
      >
        <div className="flex flex-wrap items-end gap-x-6 gap-y-4">
          <div>
            <p className={FIELD_LABEL}>Who it is for</p>
            <div role="radiogroup" aria-label="Who the update is for" className="mt-2 inline-grid auto-cols-fr grid-flow-col gap-1 rounded-full bg-stage p-1">
              {(["customers", "team", "decision"] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  role="radio"
                  aria-checked={audience === option}
                  disabled={option === "customers" && !mayPublish}
                  title={option === "customers" && !mayPublish ? `Only the lead, ${incident.lead_name ?? "the lead"}, publishes to ${people}` : undefined}
                  onClick={() => setAudience(option)}
                  className={`h-8 whitespace-nowrap rounded-full px-3.5 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                    audience === option ? "bg-ink text-white shadow-sm" : "text-muted hover:bg-surface hover:text-ink"
                  }`}
                >
                  {option === "customers" ? `To ${people}` : option === "team" ? "Team only" : "A decision"}
                </button>
              ))}
            </div>
          </div>
          <label className="block">
            <span className={FIELD_LABEL}>Status</span>
            <select value={status} onChange={(event) => setStatus(event.target.value as IncidentStatus)} className={`${fieldClass} mt-2 w-auto min-w-52`}>
              {(Object.keys(INCIDENT_STATUS_LABEL) as IncidentStatus[]).map((option) => (
                <option key={option} value={option}>
                  {INCIDENT_STATUS_LABEL[option]}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div>
          <textarea
            className={`w-full resize-y rounded-2xl border px-4 py-3 text-[15px] leading-relaxed transition-colors placeholder:text-muted ${
              audience !== "customers" ? "border-note-line bg-note" : "border-line bg-surface"
            }`}
            rows={6}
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
            autoFocus
          />
          {resolving && reaches > 0 && (
            <label className="mt-3 flex items-center gap-2.5 rounded-xl bg-verified-soft px-3.5 py-2.5 text-[13px] font-medium text-verified">
              <input type="checkbox" checked={resolveRequests} onChange={(event) => setResolveRequests(event.target.checked)} className="size-4" />
              Also resolve the {reaches} open {reaches === 1 ? "request" : "requests"}
            </label>
          )}
        </div>
      </FormPage>
    );
  }

  return (
    <>
      <BackLink label="All incidents" onClick={props.onClose} />

      <header className="mb-6">
        <div className="flex items-start gap-4">
          <span className="mt-1 hidden sm:block">
            <RowTile icon={Siren} tone={STATUS_TONE[incident.status].tile} />
          </span>
          <div className="min-w-0 flex-1">
            <IncidentTag status={incident.status} />
            <h1 className="mt-2.5 text-[1.75rem] font-semibold leading-tight tracking-[-0.03em]">{incident.title}</h1>
            <p className="mt-1.5 text-[14px] leading-relaxed text-muted">
              Opened {clockTime(incident.created_at)}
              {incident.created_by ? ` by ${incident.created_by}` : ""}
              {incident.resolved_at ? `, resolved ${clockTime(incident.resolved_at)}` : ""}. {incident.requests}{" "}
              {incident.requests === 1 ? "request" : "requests"} linked, {incident.open_requests} still open.
            </p>
          </div>
        </div>
        {incident.summary && <p className="mt-5 whitespace-pre-line rounded-2xl bg-note px-5 py-4 text-[14px] leading-relaxed text-note-ink">{incident.summary}</p>}
      </header>

      <div className="mb-6 grid grid-cols-3 gap-3">
        <Stat label="Linked" value={incident.requests} />
        <Stat label="Still open" value={incident.open_requests} tone={incident.open_requests > 0 && incident.status !== "resolved" ? "warn" : undefined} />
        <Stat label="Updates" value={incident.updates.filter((update) => update.kind !== "system").length} />
      </div>

      <section className={`${SETTINGS_CARD} mb-8`}>
        <div className="flex flex-wrap items-center justify-between gap-4 px-6 py-5">
          <label className="flex min-w-0 items-center gap-3">
            <span className={FIELD_LABEL}>Lead</span>
            {props.canManage ? (
              <select
                className={`${fieldClass} w-auto min-w-52`}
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
              <span className="inline-flex items-center gap-1.5 font-semibold">
                <UserRound size={14} className="text-muted" aria-hidden="true" />
                {incident.lead_name ?? "Nobody"}
              </span>
            )}
          </label>
          <div className="flex flex-wrap items-center gap-2">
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
                <button
                  type="button"
                  className={pillButton}
                  onClick={() =>
                    void api
                      .openIncidentChannel(incident.id)
                      .then(() => api.incident(incident.id))
                      .then((next) => {
                        props.onChanged(next);
                        toast.success("Channel opened");
                      }, props.onFail)
                  }
                >
                  <Hash size={14} aria-hidden="true" />
                  Open a channel for this
                </button>
              )
            )}
          </div>
        </div>
      </section>

      {catchingUp && <CatchUpPanel load={() => discovery.catchUpIncident(incident.id)} onClose={() => setCatchingUp(false)} />}

      {incident.linked_alerts.length > 0 && (
        <section className="mb-10">
          <SectionHeading icon={Bell} title="Alerts" />
          <ul className={`${LIST_CARD} mt-3`}>
            {incident.linked_alerts.map((alert) => (
              <li key={alert.id}>
                <button type="button" onClick={() => props.onOpenAlert(alert.id)} className={`${DESK_ROW} w-full items-center text-left`}>
                  <SeverityTile severity={alert.severity} resolved={alert.status === "resolved"} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{alert.title}</span>
                    <Meta>{[alert.app, alert.status === "firing" ? `since ${timeAgo(alert.fired_at)}` : `resolved ${timeAgo(alert.resolved_at ?? alert.fired_at)}`]}</Meta>
                  </span>
                  <span className="flex shrink-0 flex-wrap justify-end gap-1.5">
                    <StatusTag alert={{ status: alert.status, suppressed: false }} />
                    <SeverityTag severity={alert.severity} />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <SectionHeading
          icon={ListOrdered}
          title="Timeline"
          aside={
            <span className="flex flex-wrap gap-2">
              {callsOn && incident.status !== "resolved" && (
                <button
                  type="button"
                  className={pillButton}
                  disabled={calling}
                  title="Start a call on Patvero with the lead and everyone in the incident's channel"
                  onClick={() => {
                    setCalling(true);
                    void startCallAndJoin({ incident_id: incident.id }, (caught) => toast.error(caught instanceof Error && caught.message ? caught.message : "The call could not be started.")).then(() => setCalling(false));
                  }}
                >
                  <Video size={15} aria-hidden="true" />
                  {calling ? "Starting…" : "Start a call"}
                </button>
              )}
              <button onClick={() => setWriting(true)} disabled={!props.canManage} title={props.canManage ? undefined : "Your role does not allow this"} className={primaryPill}>
                <Plus size={16} aria-hidden="true" />
                Post an update
              </button>
            </span>
          }
        />
        {incident.updates.length === 0 ? (
          <div className="mt-4">
            <EmptyState icon={ListOrdered} title="Nothing posted yet">
              Updates, team notes and decisions appear here, newest first.
            </EmptyState>
          </div>
        ) : (
          <ol className="relative mt-5 space-y-4 before:absolute before:bottom-3 before:left-[5px] before:top-3 before:w-px before:bg-line">
            {incident.updates.map((update) =>
              update.kind === "system" ? (
                <li key={update.id} className="relative flex gap-4">
                  <span className="relative mt-1.5 size-[11px] shrink-0 rounded-full bg-line-strong ring-4 ring-surface" aria-hidden="true" />
                  <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-[13px] text-muted">
                    <span>{update.body}</span>
                    <span className="text-xs">
                      {update.author ? `${update.author} · ` : ""}
                      {clockTime(update.created_at)}
                    </span>
                  </p>
                </li>
              ) : (
                <li key={update.id} className="relative flex gap-4">
                  <span className={`relative mt-5 size-[11px] shrink-0 rounded-full ring-4 ${STATUS_TONE[update.status].dot}`} aria-hidden="true" />
                  <div className={`min-w-0 flex-1 rounded-2xl border px-5 py-4 ${update.audience === "team" ? "border-note-line bg-note" : "border-line bg-surface shadow-card"}`}>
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
                    <p className="mt-2 whitespace-pre-line text-[14px] leading-relaxed">{update.body}</p>
                  </div>
                </li>
              ),
            )}
          </ol>
        )}
      </section>

      <section className="mt-10">
        <SectionHeading icon={Link2} title="Linked requests" />
        {incident.linked.length === 0 ? (
          <div className="mt-4">
            <EmptyState icon={Link2} title="None yet">
              Open a request in the inbox and choose this incident in its Incident panel.
            </EmptyState>
          </div>
        ) : (
          <ul className={`${LIST_CARD} mt-3`}>
            {incident.linked.map((request) => (
              <li key={request.id} className="flex items-center gap-3 px-5 py-3.5 transition-colors hover:bg-canvas">
                <a href={deskLink(`?ticket=${request.id}`)} className="flex min-w-0 flex-1 items-baseline gap-3 hover:underline">
                  <span className="shrink-0 font-mono text-xs text-muted">{request.reference}</span>
                  <span className="min-w-0 truncate font-medium">{request.subject}</span>
                  <span className="hidden shrink-0 text-xs text-muted sm:block">{request.customer_name ?? ""}</span>
                </a>
                <span className="shrink-0 rounded-full bg-stage px-2.5 py-0.5 text-[11px] font-semibold capitalize text-muted">{request.status}</span>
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
