import { ArrowLeft, Contact, Hash, Pencil, Search, UsersRound } from "lucide-react";
import { Loading } from "../components/Loading.tsx";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { NavItem, PageHeading, PANEL, RAIL, RailBrand } from "../components/Rail.tsx";
import { api, ApiError, can, type DirectoryPerson, type DirectoryTeam, type Me } from "../lib/api.ts";
import { DESK_LABEL } from "../lib/desk.ts";
import { toast } from "../lib/toast.tsx";
import { Avatar, fieldClass, pillButton, primaryPill, quietButton } from "../lib/ui.tsx";

// The directory: who is on the team, what each person looks after, who works
// each queue and who to go to when its work is stuck.

const CARD = "rounded-3xl border border-line bg-surface shadow-card";
const longDay = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "long" });

interface Props {
  me: Me;
  onBack: () => void;
  onOpenChannel: (channelId: string) => void;
  onSessionExpired: () => void;
}

export function Directory({ me, onBack, onOpenChannel, onSessionExpired }: Props) {
  const [view, setView] = useState<"people" | "teams">("people");
  const [people, setPeople] = useState<DirectoryPerson[] | null>(null);
  const [teams, setTeams] = useState<DirectoryTeam[]>([]);
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState(false);

  const fail = useCallback(
    (error: unknown) => {
      if (error instanceof ApiError && error.status === 401) onSessionExpired();
      else toast.error(error instanceof Error && error.message ? error.message : "Something went wrong.");
    },
    [onSessionExpired],
  );
  const load = useCallback(
    () =>
      api.directory().then((result) => {
        setPeople(result.people);
        setTeams(result.teams);
      }, fail),
    [fail],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const word = search.trim().toLowerCase();
  const shownPeople = useMemo(
    () =>
      (people ?? []).filter(
        (person) =>
          !word ||
          [person.display_name, person.role_name, person.responsibilities ?? "", ...person.queues, ...person.services, ...person.administers].some((text) => text.toLowerCase().includes(word)),
      ),
    [people, word],
  );
  const shownTeams = useMemo(
    () => teams.filter((team) => !word || [team.name, team.description ?? "", team.lead_name ?? "", ...team.members.map((member) => member.name)].some((text) => text.toLowerCase().includes(word))),
    [teams, word],
  );
  const mine = people?.find((person) => person.id === me.membership_id) ?? null;

  return (
    <div className="flex h-full gap-3 overflow-hidden bg-surface p-3 text-sm">
      <nav aria-label="Directory" className={`${RAIL} hidden w-60 p-4 md:flex`}>
        <RailBrand title={me.workspace.name} subtitle="Directory" />
        <div className="mt-6 space-y-1">
          <NavItem icon={Contact} label="People" count={people?.length ?? null} active={view === "people"} onClick={() => setView("people")} />
          <NavItem icon={UsersRound} label="Teams" count={teams.length || null} active={view === "teams"} onClick={() => setView("teams")} />
        </div>
        <div className="mt-auto">
          <NavItem icon={ArrowLeft} label="Back to inbox" count={null} active={false} onClick={onBack} />
        </div>
      </nav>

      <div className={`${PANEL} quiet-scroll min-w-0 flex-1 overflow-y-auto`}>
        <div className="mx-auto max-w-4xl px-5 py-8 sm:px-10 sm:py-12">
          {editing && mine ? (
            <ProfileForm
              person={mine}
              onBack={() => setEditing(false)}
              onFail={fail}
              onSaved={() => {
                setEditing(false);
                toast.success("Saved");
                void load();
              }}
            />
          ) : (
            <>
              <button onClick={onBack} className={`${pillButton} mb-6 md:hidden`}>
                <ArrowLeft size={15} aria-hidden="true" />
                Inbox
              </button>
              <PageHeading trail="Directory" title="Who to ask">
                Who is on the team, what each person looks after, who works each queue, and who to go to when its work is stuck.
              </PageHeading>

              <div className="mb-5 flex flex-wrap items-center gap-2">
                <div role="tablist" aria-label="Show" className="flex gap-1.5 md:hidden">
                  {(["people", "teams"] as const).map((entry) => (
                    <button key={entry} role="tab" aria-selected={view === entry} onClick={() => setView(entry)} className={`h-9 rounded-full border px-3.5 font-medium capitalize ${view === entry ? "border-ink bg-ink text-white" : "border-line-strong"}`}>
                      {entry}
                    </button>
                  ))}
                </div>
                <label className="relative min-w-0 flex-1 basis-56">
                  <span className="sr-only">Search the directory</span>
                  <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" aria-hidden="true" />
                  <input className={`${fieldClass} pl-9`} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="A name, a queue, or what someone looks after" />
                </label>
                {mine && (
                  <button type="button" className={pillButton} onClick={() => setEditing(true)}>
                    <Pencil size={14} aria-hidden="true" />
                    My details
                  </button>
                )}
              </div>

              {people === null && <Loading />}

              {view === "people" && (
                <ul className="grid gap-3 sm:grid-cols-2">
                  {shownPeople.map((person) => (
                    <li key={person.id} className={`${CARD} flex items-start gap-3 px-5 py-4`}>
                      <Avatar name={person.display_name} tone={person.id === me.membership_id ? "primary" : "plain"} size="lg" />
                      <div className="min-w-0 flex-1">
                        <p className="flex flex-wrap items-center gap-x-2 font-semibold">
                          <span className="truncate">{person.display_name}</span>
                          {person.away_until && <span className="rounded-full bg-note px-2 py-0.5 text-[11px] font-semibold text-note-ink">Away until {longDay(person.away_until)}</span>}
                        </p>
                        <p className="text-xs text-muted">
                          {person.role_name} · {person.desks.map((desk) => DESK_LABEL[desk]).join(" and ")}
                        </p>
                        {person.responsibilities && <p className="mt-1.5 leading-snug">{person.responsibilities}</p>}
                        <dl className="mt-2 space-y-1 text-xs">
                          {person.queues.length > 0 && <Fact label="Queues" value={person.queues.join(", ")} />}
                          {person.services.length > 0 && <Fact label="Services" value={person.services.join(", ")} />}
                          {person.administers.length > 0 && <Fact label="Administers" value={person.administers.join(", ")} />}
                        </dl>
                      </div>
                    </li>
                  ))}
                  {people !== null && shownPeople.length === 0 && <li className="text-muted">Nobody matches.</li>}
                </ul>
              )}

              {view === "teams" && (
                <ul className="space-y-3">
                  {shownTeams.map((team) => (
                    <li key={team.id} className={`${CARD} px-5 py-4`}>
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="flex flex-wrap items-center gap-2 font-semibold">
                            {team.name}
                            <span className="rounded-md bg-sunken px-1.5 py-0.5 text-[11px] font-medium text-muted">{DESK_LABEL[team.desk]}</span>
                            {team.is_fallback && <span className="rounded-md bg-sunken px-1.5 py-0.5 text-[11px] font-medium text-muted">Catches everything else</span>}
                          </p>
                          {team.description && <p className="mt-0.5 text-muted">{team.description}</p>}
                        </div>
                        {team.channel && (
                          <button type="button" className={pillButton} onClick={() => onOpenChannel(team.channel!.id)}>
                            <Hash size={14} aria-hidden="true" />
                            {team.channel.name}
                          </button>
                        )}
                      </div>
                      <dl className="mt-3 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <dt className="text-xs text-muted">When its work is stuck, go to</dt>
                          <dd className="font-medium">
                            {can(me, "settings.manage") ? (
                              <select
                                aria-label={`Escalation contact for ${team.name}`}
                                className="h-8 rounded-lg border border-line bg-surface px-2 font-medium"
                                value={team.lead_id ?? ""}
                                onChange={(event) => void api.setQueueLead(team.id, event.target.value || null).then(load, fail)}
                              >
                                <option value="">Nobody named</option>
                                {(people ?? []).map((person) => (
                                  <option key={person.id} value={person.id}>
                                    {person.display_name}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              (team.lead_name ?? <span className="font-normal text-muted">Nobody named</span>)
                            )}
                          </dd>
                        </div>
                        <Fact label="Members" value={team.members.length > 0 ? team.members.map((member) => member.name).join(", ") : "Nobody yet"} />
                      </dl>
                    </li>
                  ))}
                  {people !== null && shownTeams.length === 0 && <li className="text-muted">No team matches.</li>}
                </ul>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-2">
      <dt className="shrink-0 text-muted">{label}</dt>
      <dd className="min-w-0">{value}</dd>
    </div>
  );
}

/** What this person looks after, and whether they are away. A page of its own, with a way back. */
function ProfileForm(props: { person: DirectoryPerson; onBack: () => void; onSaved: () => void; onFail: (error: unknown) => void }) {
  const [responsibilities, setResponsibilities] = useState(props.person.responsibilities ?? "");
  const [away, setAway] = useState(props.person.away_until ?? "");
  const [busy, setBusy] = useState(false);
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await api.saveProfile({ responsibilities: responsibilities.trim() || null, away_until: away || null });
      props.onSaved();
    } catch (error) {
      props.onFail(error);
      setBusy(false);
    }
  }
  return (
    <>
      <button type="button" onClick={props.onBack} className={`${quietButton} -ml-2 mb-3`}>
        <ArrowLeft size={14} aria-hidden="true" />
        Back to the directory
      </button>
      <PageHeading trail="Directory" title="My details">
        What your teammates see beside your name when they are working out who to ask.
      </PageHeading>
      <form onSubmit={save} className={`${CARD} max-w-xl px-6 py-6`}>
        <label className="block font-medium">
          What I look after <span className="font-normal text-muted">(optional)</span>
          <input className={`${fieldClass} mt-2`} value={responsibilities} onChange={(event) => setResponsibilities(event.target.value)} placeholder="Refunds and chargebacks" maxLength={200} autoFocus />
        </label>
        <label className="mt-5 block font-medium">
          Away until <span className="font-normal text-muted">(optional)</span>
          <input type="date" className={`${fieldClass} mt-2`} value={away} min={new Date().toISOString().slice(0, 10)} onChange={(event) => setAway(event.target.value)} />
          <span className="mt-1.5 block text-xs font-normal leading-relaxed text-muted">Shown beside your name until the end of that day. It does not move your requests or change who is told about them.</span>
        </label>
        <div className="mt-6 flex flex-wrap gap-2">
          <button type="submit" disabled={busy} className={primaryPill}>
            Save
          </button>
          <button type="button" onClick={props.onBack} className={pillButton}>
            Cancel
          </button>
        </div>
      </form>
    </>
  );
}
