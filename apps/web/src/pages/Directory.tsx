import { ArrowLeft, Contact, Hash, LifeBuoy, Pencil, Search, UserRoundPen, UsersRound } from "lucide-react";
import { Loading } from "../components/Loading.tsx";
import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { DESK_PAGE, DeskHeader, FilterChips, Meta, Toolbar } from "../components/DeskKit.tsx";
import { NavItem, PANEL, RAIL, RailBrand } from "../components/Rail.tsx";
import { CARD_BAND, EmptyState, FIELD_LABEL, Field, FormPage, IconTile, SETTINGS_CARD, StatusPill } from "../components/SettingsKit.tsx";
import { api, ApiError, can, type DirectoryPerson, type DirectoryTeam, type Me } from "../lib/api.ts";
import { DESK_LABEL } from "../lib/desk.ts";
import { toast } from "../lib/toast.tsx";
import { Avatar, fieldClass, pillButton, primaryPill, QUEUE_COLORS, QueueTag, type QueueColor } from "../lib/ui.tsx";
import { PhoneBar, usePhoneNav } from "../components/PhoneNav.tsx";

// The directory: who is on the team, what each person looks after, who works
// each queue and who to go to when its work is stuck.

const longDay = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "long" });

/** A quiet chip for something a person looks after that is not a queue: a service, or what they administer. */
function Tag({ children }: { children: string }) {
  return <span className="inline-flex max-w-full items-center truncate rounded-full border border-line bg-surface px-2 py-0.5 text-[11px] font-semibold text-ink">{children}</span>;
}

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
  const awayCount = (people ?? []).filter((person) => person.away_until).length;

  const phone = usePhoneNav();
  return (
    <div className={`flex h-full gap-3 overflow-hidden bg-surface p-3 text-sm ${phone.page}`}>
      <PhoneBar nav={phone} title="Directory" subtitle={me.workspace.name} />
      <nav onClick={phone.onRailClick} aria-label="Directory" className={`${RAIL} ${phone.rail} w-60 p-4`}>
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
        <div className={DESK_PAGE}>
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
              <DeskHeader
                icon={Contact}
                eyebrow="Directory"
                title="Who to ask"
                description="Who is on the team, what each person looks after, who works each queue, and who to go to when its work is stuck."
                actions={
                  mine && (
                    <button type="button" className={pillButton} onClick={() => setEditing(true)}>
                      <Pencil size={14} aria-hidden="true" />
                      My details
                    </button>
                  )
                }
              />

              <FilterChips
                className="mb-4 md:hidden"
                label="Show"
                value={view}
                onChange={setView}
                items={[
                  { id: "people", label: "People", count: people?.length ?? null },
                  { id: "teams", label: "Teams", count: teams.length || null },
                ]}
              />

              <label className="relative mb-5 block">
                <span className="sr-only">Search the directory</span>
                <Search size={15} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted" aria-hidden="true" />
                <input className={`${fieldClass} h-11 rounded-2xl pl-10`} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="A name, a queue, or what someone looks after" />
              </label>

              {people === null && <Loading />}

              {view === "people" && people !== null && (
                <>
                  <Toolbar>
                    <span className="font-semibold text-ink">
                      {shownPeople.length} {shownPeople.length === 1 ? "person" : "people"}
                    </span>
                    {awayCount > 0 && !word && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{awayCount} away</span>
                      </>
                    )}
                  </Toolbar>
                  <ul className="grid gap-3 sm:grid-cols-2">
                    {shownPeople.map((person) => {
                      const isMe = person.id === me.membership_id;
                      return (
                        <li key={person.id} className={`${SETTINGS_CARD} flex flex-col px-5 py-5`}>
                          <div className="flex items-start gap-3.5">
                            <Avatar name={person.display_name} tone={isMe ? "primary" : "plain"} size="lg" />
                            <div className="min-w-0 flex-1">
                              <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                <span className="truncate text-[15px] font-semibold tracking-tight">{person.display_name}</span>
                                {isMe && <StatusPill tone="muted">You</StatusPill>}
                              </p>
                              <Meta>{[person.role_name, person.desks.map((desk) => DESK_LABEL[desk]).join(" and ")]}</Meta>
                            </div>
                          </div>
                          {person.away_until && (
                            <div className="mt-3">
                              <StatusPill tone="warn" dot>
                                Away until {longDay(person.away_until)}
                              </StatusPill>
                            </div>
                          )}
                          {person.responsibilities && <p className="mt-3 text-[14px] leading-relaxed">{person.responsibilities}</p>}
                          {(person.queues.length > 0 || person.services.length > 0 || person.administers.length > 0) && (
                            <dl className="mt-4 space-y-3 border-t border-line pt-4">
                              {person.queues.length > 0 && (
                                <TagGroup label="Queues">
                                  {(person.queue_tags ?? person.queues.map((name) => ({ name, color: null as string | null }))).map((queue) => (
                                    <QueueTag key={queue.name} name={queue.name} color={queue.color} />
                                  ))}
                                </TagGroup>
                              )}
                              {person.services.length > 0 && (
                                <TagGroup label="Services">
                                  {person.services.map((service) => (
                                    <Tag key={service}>{service}</Tag>
                                  ))}
                                </TagGroup>
                              )}
                              {person.administers.length > 0 && (
                                <TagGroup label="Administers">
                                  {person.administers.map((entry) => (
                                    <Tag key={entry}>{entry}</Tag>
                                  ))}
                                </TagGroup>
                              )}
                            </dl>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                  {shownPeople.length === 0 && (
                    <EmptyState icon={Search} title="Nobody matches.">
                      Try a first name, a queue, or something someone looks after.
                    </EmptyState>
                  )}
                </>
              )}

              {view === "teams" && people !== null && (
                <>
                  <Toolbar>
                    <span className="font-semibold text-ink">
                      {shownTeams.length} {shownTeams.length === 1 ? "team" : "teams"}
                    </span>
                  </Toolbar>
                  <ul className="space-y-3">
                    {shownTeams.map((team) => (
                      <li key={team.id} className={SETTINGS_CARD}>
                        <div className={`flex flex-wrap items-start justify-between gap-4 ${CARD_BAND}`}>
                          <div className="flex min-w-0 flex-1 basis-72 items-start gap-4">
                            <span
                              className="grid size-11 shrink-0 place-items-center rounded-2xl"
                              style={{ backgroundColor: QUEUE_COLORS[(team.color ?? "slate") as QueueColor]?.soft, color: QUEUE_COLORS[(team.color ?? "slate") as QueueColor]?.ink }}
                              aria-hidden="true"
                            >
                              <UsersRound size={19} />
                            </span>
                            <div className="min-w-0">
                              <p className="flex flex-wrap items-center gap-2">
                                <span className="text-[15px] font-semibold tracking-tight">{team.name}</span>
                                <StatusPill tone="muted">{DESK_LABEL[team.desk]}</StatusPill>
                                {team.is_fallback && <StatusPill tone="primary">Catches everything else</StatusPill>}
                              </p>
                              {team.description && <p className="mt-1 text-[14px] leading-relaxed text-muted">{team.description}</p>}
                            </div>
                          </div>
                          {team.channel && (
                            <button type="button" className={pillButton} onClick={() => onOpenChannel(team.channel!.id)}>
                              <Hash size={14} aria-hidden="true" />
                              {team.channel.name}
                            </button>
                          )}
                        </div>
                        <dl className={`grid gap-6 border-t border-line sm:grid-cols-2 ${CARD_BAND}`}>
                          <div className="min-w-0">
                            <dt className={`${FIELD_LABEL} flex items-center gap-1.5`}>
                              <LifeBuoy size={12} aria-hidden="true" />
                              When its work is stuck, go to
                            </dt>
                            <dd className="mt-2.5">
                              {can(me, "settings.manage") ? (
                                <select
                                  aria-label={`Escalation contact for ${team.name}`}
                                  className={`${fieldClass} font-medium`}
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
                              ) : team.lead_name ? (
                                <span className="flex items-center gap-2.5">
                                  <Avatar name={team.lead_name} size="sm" />
                                  <span className="font-semibold">{team.lead_name}</span>
                                </span>
                              ) : (
                                <span className="text-[13px] text-muted">Nobody named</span>
                              )}
                            </dd>
                          </div>
                          <div className="min-w-0">
                            <dt className={FIELD_LABEL}>Members · {team.members.length}</dt>
                            <dd className="mt-2.5">
                              {team.members.length > 0 ? (
                                <ul className="flex flex-wrap gap-1.5">
                                  {team.members.map((member) => (
                                    <li key={member.id} className="inline-flex items-center gap-1.5 rounded-full bg-stage py-0.5 pl-0.5 pr-2.5 text-xs font-medium">
                                      <Avatar name={member.name} size="sm" />
                                      {member.name}
                                    </li>
                                  ))}
                                </ul>
                              ) : (
                                <span className="text-[13px] text-muted">Nobody yet</span>
                              )}
                            </dd>
                          </div>
                        </dl>
                      </li>
                    ))}
                  </ul>
                  {shownTeams.length === 0 && (
                    <EmptyState icon={Search} title="No team matches.">
                      Try a team's name, its lead, or one of its members.
                    </EmptyState>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function TagGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1.5">
      <dt className={`${FIELD_LABEL} w-24 shrink-0`}>{label}</dt>
      <dd className="flex min-w-0 flex-1 flex-wrap gap-1.5">{children}</dd>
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
    <FormPage
      back={{ label: "Back to the directory", onClick: props.onBack }}
      icon={UserRoundPen}
      title="My details"
      description="What your teammates see beside your name when they are working out who to ask."
      onSubmit={save}
      note="Seen by everyone on the team, in the directory."
      actions={
        <>
          <button type="button" onClick={props.onBack} className={pillButton}>
            Cancel
          </button>
          <button type="submit" disabled={busy} className={primaryPill}>
            Save
          </button>
        </>
      }
    >
      <Field label="What I look after" optional>
        <input className={fieldClass} value={responsibilities} onChange={(event) => setResponsibilities(event.target.value)} placeholder="Refunds and chargebacks" maxLength={200} autoFocus />
      </Field>
      <Field label="Away until" optional hint="Shown beside your name until the end of that day. It does not move your requests or change who is told about them.">
        <input type="date" className={fieldClass} value={away} min={new Date().toISOString().slice(0, 10)} onChange={(event) => setAway(event.target.value)} />
      </Field>
    </FormPage>
  );
}
