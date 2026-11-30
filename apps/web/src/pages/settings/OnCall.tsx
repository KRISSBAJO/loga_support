import { ArrowDown, ArrowUp, CalendarClock, Moon, PhoneCall, Plus, Sun, Trash2, UserPlus, X } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Loading } from "../../components/Loading.tsx";
import { PageHeading } from "../../components/Rail.tsx";
import { BackLink, CardHeader, CardSection, EmptyState, FIELD_LABEL, Field, FormPage, IconTile, SETTINGS_CARD, StatusPill } from "../../components/SettingsKit.tsx";
import { atMinute, browserZone, dayOf } from "../../components/calendar/zone.tsx";
import { api, type DirectoryPerson, type EscalationPolicy, type Me, type OncallSchedule, type RotaHours } from "../../lib/api.ts";
import { clockTime } from "../../lib/time.ts";
import { toast } from "../../lib/toast.tsx";
import { Avatar, fieldClass, pillButton, primaryPill, quietButton } from "../../lib/ui.tsx";
import { ConfirmButton } from "../Settings.tsx";

// On call: rotas (who is on, in turn) and chains (who is paged about an
// alert, and who next if nobody acknowledges). A connected app is given a
// chain under Apps and alerts.

const CARD = "rounded-3xl border border-line bg-surface shadow-card";
type Page = "main" | { rota: OncallSchedule | null } | { cover: OncallSchedule } | { chain: EscalationPolicy | null };

const wait = (minutes: number) => (minutes === 0 ? "At once" : minutes < 60 ? `After ${minutes} min` : `After ${minutes / 60 === Math.floor(minutes / 60) ? `${minutes / 60} h` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`}`);
/** Africa/Lagos as "Lagos". */
const place = (zone: string) => (zone.split("/").at(-1) ?? zone).replace(/_/g, " ");
/** A rota's hours as people say them: "08:00–20:00 Lagos". */
const hoursLabel = (hours: RotaHours) => `${hours.from}–${hours.to} ${place(hours.timezone)}`;
const minutesOf = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
/** A rota's hours today on this browser's clock, when that is a different clock. */
function hoursHere(hours: RotaHours): string | null {
  const here = browserZone();
  if (here === hours.timezone) return null;
  const today = dayOf(Date.now(), hours.timezone);
  const show = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return `${show(atMinute(today, minutesOf(hours.from), hours.timezone))}–${show(atMinute(today, minutesOf(hours.to), hours.timezone))} your time`;
}
/** Every time zone this browser knows, with the ones in use first in the list's order. */
function zoneList(...keep: (string | null | undefined)[]): string[] {
  const all = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  return [...new Set([...keep.filter((zone): zone is string => Boolean(zone)), "UTC", ...all])].sort();
}
/** A moment as a datetime-local field wants it, in this browser's own time. */
const localField = (date: Date) => new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

export function OnCallSettings({ me, onError }: { me: Me; onError: (caught: unknown) => void }) {
  const [rotas, setRotas] = useState<OncallSchedule[] | null>(null);
  const [chains, setChains] = useState<EscalationPolicy[]>([]);
  const [people, setPeople] = useState<DirectoryPerson[]>([]);
  const [page, setPage] = useState<Page>("main");

  const load = useCallback(
    () =>
      Promise.all([api.oncall(), api.escalationPolicies()]).then(([on, policies]) => {
        setRotas(on.schedules);
        setChains(policies.policies);
      }, onError),
    [onError],
  );
  useEffect(() => {
    void load();
    void api.directory().then((result) => setPeople(result.people), () => undefined);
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

  if (typeof page === "object" && "rota" in page) return <RotaForm rota={page.rota} people={people} onBack={back} onError={onError} />;
  if (typeof page === "object" && "cover" in page) return <CoverForm rota={page.cover} people={people} onBack={back} onError={onError} />;
  if (typeof page === "object" && "chain" in page) return <ChainForm chain={page.chain} rotas={rotas ?? []} people={people} onBack={back} onError={onError} />;

  return (
    <>
      <PageHeading trail={`${me.workspace.name} / Settings`} title="On call">
        Who is paged when an alert fires and nobody is looking. A rota says whose turn it is. A chain says who is tried first, and who next if the alert is still
        unacknowledged. Give a connected app its chain under Apps and alerts.
      </PageHeading>
      {rotas === null && <Loading />}
      {rotas && (
        <div className="space-y-6">
          <section className={SETTINGS_CARD}>
            <CardHeader
              icon={CalendarClock}
              title="Rotas"
              description="People take turns being on call. Whoever's turn it is gets paged first."
              aside={
                <button type="button" className={pillButton} onClick={() => setPage({ rota: null })}>
                  <Plus size={14} aria-hidden="true" />
                  New rota
                </button>
              }
            />
            <CardSection>
              {rotas.length === 0 ? (
                <EmptyState icon={CalendarClock} title="No rotas yet">
                  A chain can also page named people, so a rota is only needed when people take turns. Make one with New rota.
                </EmptyState>
              ) : (
                <ul className="space-y-3">
                  {rotas.map((rota) => (
                    <li key={rota.id} className="rounded-2xl border border-line bg-surface px-4 py-4">
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                        <IconTile icon={rota.hours ? (rota.in_hours ? Sun : Moon) : CalendarClock} tone={rota.on_call ? "primary" : rota.in_hours ? "danger" : "muted"} size="sm" />
                        <div className="min-w-0 flex-1 basis-56">
                          <p className="flex flex-wrap items-center gap-2 font-semibold">
                            {rota.name}
                            {rota.on_call ? (
                              <StatusPill tone="good" dot>
                                Covered
                              </StatusPill>
                            ) : !rota.in_hours ? (
                              <StatusPill tone="muted" dot>
                                Off hours
                              </StatusPill>
                            ) : (
                              <StatusPill tone="danger" dot>
                                Nobody on call
                              </StatusPill>
                            )}
                            {rota.hours && (
                              <span className="inline-flex items-center gap-1 rounded-full border border-line px-2 py-0.5 text-[11px] font-semibold text-muted" title={hoursHere(rota.hours) ?? undefined}>
                                <Sun size={11} aria-hidden="true" />
                                {hoursLabel(rota.hours)}
                              </span>
                            )}
                          </p>
                          <p className="mt-0.5 text-[13px] text-muted">
                            {rota.members.length === 0 ? "Nobody in it yet." : `${rota.members.map((member) => member.name).join(" → ")}, ${rota.shift_days === 1 ? "a day" : rota.shift_days === 7 ? "a week" : `${rota.shift_days} days`} each.`}
                            {rota.hours && hoursHere(rota.hours) ? ` Covers ${hoursHere(rota.hours)}.` : ""}
                          </p>
                        </div>
                        <button type="button" className={pillButton} onClick={() => setPage({ cover: rota })} disabled={rota.members.length === 0 && people.length === 0}>
                          Add cover
                        </button>
                        <button type="button" className={pillButton} onClick={() => setPage({ rota })}>
                          Edit
                        </button>
                        <ConfirmButton label="Remove" question={`Remove the rota "${rota.name}"?`} onConfirm={() => act(api.removeOncallSchedule(rota.id), "Rota removed")} />
                      </div>
                      <div className="mt-3 flex items-center gap-3 rounded-xl bg-stage px-3.5 py-2.5 text-[13px]">
                        {rota.on_call ? (
                          <>
                            <Avatar name={rota.on_call.name} size="sm" tone="ink" />
                            <span className="min-w-0">
                              <span className="font-semibold">{rota.on_call.name}</span> <span className="text-muted">is on call until {clockTime(rota.until)}</span>
                              {/* With hours, the next person may not be who comes after: the rota may just be going off for the night. */}
                              {!rota.hours && rota.next && rota.next.id !== rota.on_call.id && <span className="text-muted">, then {rota.next.name}</span>}
                              <span className="text-muted">.</span>
                            </span>
                          </>
                        ) : !rota.in_hours ? (
                          <span className="text-muted">
                            Outside its hours, so nobody here is paged.{rota.opens_at ? ` Back on at ${clockTime(rota.opens_at)}` : ""}
                            {rota.opens_at && rota.back_on ? `, with ${rota.back_on.name}` : ""}
                            {rota.opens_at ? "." : ""}
                          </span>
                        ) : (
                          <span className="font-medium text-danger">Nobody is on call. Add people to this rota.</span>
                        )}
                      </div>
                      {rota.overrides.length > 0 && (
                        <ul className="mt-2 space-y-1.5">
                          {rota.overrides.map((cover) => (
                            <li key={cover.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-line px-3.5 py-2 text-[13px]">
                              <StatusPill tone="warn">Cover</StatusPill>
                              <span className="min-w-0 flex-1">
                                <span className="font-semibold">{cover.name}</span>
                                <span className="text-muted">
                                  {" "}
                                  covers {clockTime(cover.starts_at)} to {clockTime(cover.ends_at)}
                                  {cover.reason ? ` · ${cover.reason}` : ""}
                                </span>
                              </span>
                              <button type="button" className={quietButton} aria-label={`Remove ${cover.name}'s cover`} onClick={() => void act(api.removeOncallCover(rota.id, cover.id), "Cover removed")}>
                                <X size={14} aria-hidden="true" />
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </CardSection>
          </section>

          <section className={SETTINGS_CARD}>
            <CardHeader
              icon={PhoneCall}
              title="Chains"
              description="Who is tried first when an alert fires, and who next if it is still unacknowledged."
              aside={
                <button type="button" className={pillButton} onClick={() => setPage({ chain: null })}>
                  <Plus size={14} aria-hidden="true" />
                  New chain
                </button>
              }
            />
            <CardSection>
              {chains.length === 0 ? (
                <EmptyState icon={PhoneCall} title="No chains yet">
                  Without one, an app's alerts escalate once, to one person, as set on the app. Make one with New chain.
                </EmptyState>
              ) : (
                <ul className="space-y-3">
                  {chains.map((chain) => (
                    <li key={chain.id} className="rounded-2xl border border-line bg-surface px-4 py-4">
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                        <IconTile icon={PhoneCall} size="sm" />
                        <div className="min-w-0 flex-1 basis-56">
                          <p className="flex flex-wrap items-center gap-2 font-semibold">
                            {chain.name}
                            <StatusPill tone={chain.used_by.length === 0 ? "muted" : "primary"}>
                              {chain.steps.length} {chain.steps.length === 1 ? "step" : "steps"}
                            </StatusPill>
                          </p>
                          <p className="mt-0.5 text-[13px] text-muted">{chain.used_by.length === 0 ? "No app follows it yet." : `Followed by ${chain.used_by.map((app) => app.name).join(", ")}.`}</p>
                        </div>
                        <button type="button" className={pillButton} onClick={() => setPage({ chain })}>
                          Edit
                        </button>
                        <ConfirmButton label="Remove" question={`Remove the chain "${chain.name}"?`} onConfirm={() => act(api.removeEscalationPolicy(chain.id), "Chain removed")} />
                      </div>
                      <ol className="mt-3 space-y-1.5 rounded-xl bg-stage px-3.5 py-2.5 text-[13px]">
                        {chain.steps.map((step, index) => (
                          <li key={step.position} className="flex items-center gap-3">
                            <span className="grid size-5 shrink-0 place-items-center rounded-full bg-surface text-[10px] font-semibold text-muted" aria-hidden="true">
                              {index + 1}
                            </span>
                            <span className="w-28 shrink-0 text-muted">{wait(step.after_minutes)}</span>
                            <span className="min-w-0 font-medium">
                              {step.schedule_names ? (
                                <>
                                  <Sun size={12} className="mr-1 inline align-[-1px] text-muted" aria-hidden="true" />
                                  whoever is on call now in {step.schedule_names.join(" or ")}
                                </>
                              ) : step.schedule_name ? (
                                `whoever is on call for ${step.schedule_name}`
                              ) : (
                                step.member_name
                              )}
                            </span>
                          </li>
                        ))}
                      </ol>
                    </li>
                  ))}
                </ul>
              )}
            </CardSection>
          </section>
        </div>
      )}
    </>
  );
}

function Back({ onClick }: { onClick: () => void }) {
  return <BackLink label="On call" onClick={onClick} />;
}

const TURNS: [number, string][] = [
  [1, "1 day"],
  [2, "2 days"],
  [3, "3 days"],
  [7, "1 week"],
  [14, "2 weeks"],
  [28, "4 weeks"],
];
const shortDay = (date: Date) => date.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });

function RotaForm(props: { rota: OncallSchedule | null; people: DirectoryPerson[]; onBack: () => void; onError: (caught: unknown) => void }) {
  const [name, setName] = useState(props.rota?.name ?? "");
  const [days, setDays] = useState(props.rota?.shift_days ?? 7);
  const [order, setOrder] = useState<string[]>(props.rota?.members.filter((member) => member.active).map((member) => member.id) ?? []);
  // Follow the sun: the hours of each day it covers, on a clock of its own.
  const [hours, setHours] = useState<RotaHours | null>(props.rota?.hours ?? null);
  const [busy, setBusy] = useState(false);
  const zones = zoneList(browserZone(), props.rota?.hours?.timezone);
  const nameOf = (id: string) => props.people.find((person) => person.id === id)?.display_name ?? props.rota?.members.find((member) => member.id === id)?.name ?? "Someone";
  const move = (index: number, by: number) => {
    const next = [...order];
    const [taken] = next.splice(index, 1);
    next.splice(index + by, 0, taken!);
    setOrder(next);
  };
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const body = { name: name.trim(), shift_days: days, member_ids: order, hours };
      await (props.rota ? api.saveOncallSchedule(props.rota.id, body) : api.createOncallSchedule(body));
      toast.success(props.rota ? "Rota saved" : "Rota made");
      props.onBack();
    } catch (error) {
      props.onError(error);
      setBusy(false);
    }
  }
  const spare = props.people.filter((person) => !order.includes(person.id));

  // Who is on when, as the server will work it out: turns of `days` days from when the rota began, in this order.
  const turnMs = days * 86_400_000;
  const began = props.rota ? Date.parse(props.rota.starts_at) : new Date().setHours(0, 0, 0, 0);
  const current = Math.max(0, Math.floor((Date.now() - began) / turnMs));
  const coming = order.length
    ? Array.from({ length: Math.min(5, Math.max(order.length, 3)) }, (_, step) => {
        const turn = current + step;
        return { id: order[turn % order.length]!, from: new Date(began + turn * turnMs), to: new Date(began + (turn + 1) * turnMs), now: step === 0 };
      })
    : [];

  return (
    <>
      <Back onClick={props.onBack} />
      <form onSubmit={save} className={`${CARD} max-w-4xl overflow-hidden`}>
        <header className="flex items-start gap-4 border-b border-line px-7 py-6">
          <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-primary-soft text-primary-ink" aria-hidden="true">
            <CalendarClock size={19} />
          </span>
          <div>
            <h2 className="text-xl font-semibold tracking-tight">{props.rota ? `Edit ${props.rota.name}` : "New rota"}</h2>
            <p className="mt-1 text-muted">People take turns being on call. Whoever's turn it is gets paged first.</p>
          </div>
        </header>

        <div className="grid md:grid-cols-[1fr_18rem]">
          <div className="space-y-7 px-7 py-6">
            <label className="block">
              <span className="text-[11px] font-semibold uppercase tracking-[0.09em] text-muted">Name</span>
              <input className={`${fieldClass} mt-2 h-11 text-[15px]`} value={name} onChange={(event) => setName(event.target.value)} maxLength={60} required placeholder="Production, primary" />
            </label>

            <fieldset>
              <legend className="text-[11px] font-semibold uppercase tracking-[0.09em] text-muted">Each turn lasts</legend>
              {/* One segmented control: six equal parts that always fit on one line. */}
              <div className="mt-2 grid grid-cols-6 gap-1 rounded-full bg-stage p-1">
                {TURNS.map(([count, label]) => (
                  <button
                    key={count}
                    type="button"
                    aria-pressed={days === count}
                    onClick={() => setDays(count)}
                    className={`h-8 whitespace-nowrap rounded-full px-1 text-xs font-semibold transition-colors ${
                      days === count ? "bg-ink text-white shadow-sm" : "text-muted hover:bg-surface hover:text-ink"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </fieldset>

            <fieldset>
              <legend className="text-[11px] font-semibold uppercase tracking-[0.09em] text-muted">Covers</legend>
              <div className="mt-2 grid max-w-sm grid-cols-2 gap-1 rounded-full bg-stage p-1">
                {[
                  { on: false, label: "All day" },
                  { on: true, label: "Set hours" },
                ].map((choice) => (
                  <button
                    key={choice.label}
                    type="button"
                    aria-pressed={Boolean(hours) === choice.on}
                    onClick={() => setHours(choice.on ? (hours ?? { from: "08:00", to: "20:00", timezone: browserZone() }) : null)}
                    className={`h-8 rounded-full px-2 text-xs font-semibold transition-colors ${Boolean(hours) === choice.on ? "bg-ink text-white shadow-sm" : "text-muted hover:bg-surface hover:text-ink"}`}
                  >
                    {choice.label}
                  </button>
                ))}
              </div>
              {hours ? (
                <div className="mt-3 rounded-2xl border border-line bg-surface p-4">
                  <div className="grid gap-3 sm:grid-cols-[9rem_9rem_minmax(0,1fr)]">
                    <label className="block">
                      <span className="text-xs text-muted">From</span>
                      <input type="time" className={`${fieldClass} mt-1 h-10`} value={hours.from} onChange={(event) => event.target.value && setHours({ ...hours, from: event.target.value })} required />
                    </label>
                    <label className="block">
                      <span className="text-xs text-muted">To</span>
                      <input type="time" className={`${fieldClass} mt-1 h-10`} value={hours.to} onChange={(event) => event.target.value && setHours({ ...hours, to: event.target.value })} required />
                    </label>
                    <label className="block min-w-0">
                      <span className="text-xs text-muted">On the clock of</span>
                      <select className={`${fieldClass} mt-1 h-10 w-full`} value={hours.timezone} onChange={(event) => setHours({ ...hours, timezone: event.target.value })}>
                        {zones.map((zone) => (
                          <option key={zone} value={zone}>
                            {zone.replace(/_/g, " ")}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <p className={`mt-3 text-xs leading-relaxed ${hours.from === hours.to ? "font-medium text-danger" : "text-muted"}`}>
                    {hours.from === hours.to
                      ? "The hours have to start and end at different times."
                      : `Each day ${hoursLabel(hours)}${minutesOf(hours.to) < minutesOf(hours.from) ? ", through midnight" : ""}${hoursHere(hours) ? ` (${hoursHere(hours)})` : ""}. Outside them nobody here is paged, so a chain can page another rota instead. Cover counts whenever it is.`}
                  </p>
                </div>
              ) : (
                <p className="mt-2 text-xs leading-relaxed text-muted">Someone is on call around the clock. For a team across time zones, set hours here and on a rota for each place, then page them in one chain step.</p>
              )}
            </fieldset>

            <div>
              <div className="flex items-baseline justify-between gap-3">
                <p className="text-[11px] font-semibold uppercase tracking-[0.09em] text-muted">Who takes turns</p>
                {order.length > 0 && <p className="text-xs text-muted">{order.length} {order.length === 1 ? "person" : "people"}, in this order</p>}
              </div>
              <ol className="mt-2 space-y-1.5">
                {order.map((id, index) => (
                  <li key={id} className="flex items-center gap-3 rounded-2xl border border-line bg-surface px-3 py-2.5">
                    <span className="w-5 text-center text-xs font-semibold text-muted">{index + 1}</span>
                    <Avatar name={nameOf(id)} size="sm" tone={index === 0 ? "ink" : "plain"} />
                    <span className="min-w-0 flex-1 truncate font-medium">{nameOf(id)}</span>
                    <span className="flex items-center">
                      <button type="button" className={quietButton} disabled={index === 0} aria-label={`Move ${nameOf(id)} earlier`} onClick={() => move(index, -1)}>
                        <ArrowUp size={14} aria-hidden="true" />
                      </button>
                      <button type="button" className={quietButton} disabled={index === order.length - 1} aria-label={`Move ${nameOf(id)} later`} onClick={() => move(index, 1)}>
                        <ArrowDown size={14} aria-hidden="true" />
                      </button>
                      <button type="button" className={quietButton} aria-label={`Take ${nameOf(id)} out`} onClick={() => setOrder(order.filter((entry) => entry !== id))}>
                        <Trash2 size={14} aria-hidden="true" />
                      </button>
                    </span>
                  </li>
                ))}
              </ol>
              {spare.length > 0 && (
                <label className="mt-2 flex cursor-pointer items-center gap-3 rounded-2xl border border-dashed border-line-strong px-3 py-2.5 text-muted transition-colors hover:border-ink hover:text-ink">
                  <span className="grid size-7 place-items-center rounded-full bg-stage" aria-hidden="true">
                    <UserPlus size={14} />
                  </span>
                  <select className="h-7 min-w-0 flex-1 cursor-pointer bg-transparent font-medium outline-none" value="" aria-label="Add a person to the rota" onChange={(event) => event.target.value && setOrder([...order, event.target.value])}>
                    <option value="">{order.length === 0 ? "Add the first person…" : "Add another person…"}</option>
                    {spare.map((person) => (
                      <option key={person.id} value={person.id}>
                        {person.display_name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          </div>

          <aside className="border-t border-line bg-stage px-6 py-6 md:border-l md:border-t-0" aria-label="Coming up">
            <p className="text-[11px] font-semibold uppercase tracking-[0.09em] text-muted">Coming up</p>
            {coming.length === 0 ? (
              <p className="mt-3 text-[13px] leading-relaxed text-muted">Add people and you'll see here who is on call, and when.</p>
            ) : (
              <ol className="mt-3 space-y-3">
                {coming.map((turn) => (
                  <li key={turn.from.getTime()} className="flex items-start gap-3">
                    <Avatar name={nameOf(turn.id)} size="sm" tone={turn.now ? "ink" : "plain"} />
                    <div className="min-w-0">
                      <p className="flex items-center gap-2 truncate text-[13px] font-semibold">
                        {nameOf(turn.id)}
                        {turn.now && <span className="rounded-full bg-verified-soft px-1.5 py-0.5 text-[10px] font-semibold text-verified">On now</span>}
                      </p>
                      <p className="text-xs text-muted">
                        {shortDay(turn.from)} → {shortDay(turn.to)}
                      </p>
                    </div>
                  </li>
                ))}
              </ol>
            )}
            {hours && coming.length > 0 && (
              <p className="mt-4 flex items-start gap-2 border-t border-line pt-3 text-xs leading-relaxed text-muted">
                <Sun size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
                On call {hoursLabel(hours)} each day of their turn.
              </p>
            )}
          </aside>
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-4 border-t border-line px-7 py-4">
          <p className="max-w-md text-xs leading-relaxed text-muted">Turns change at the time of day the rota began. Changing the order or the length changes whose turn it is now.</p>
          <div className="flex gap-2">
            <button type="button" className={pillButton} onClick={props.onBack}>
              Cancel
            </button>
            <button type="submit" className={primaryPill} disabled={busy || !name.trim() || (hours !== null && hours.from === hours.to)}>
              {props.rota ? "Save rota" : "Make the rota"}
            </button>
          </div>
        </footer>
      </form>
    </>
  );
}

function CoverForm(props: { rota: OncallSchedule; people: DirectoryPerson[]; onBack: () => void; onError: (caught: unknown) => void }) {
  const [who, setWho] = useState("");
  const [from, setFrom] = useState(localField(new Date()));
  const [to, setTo] = useState(localField(new Date(Date.now() + 8 * 3_600_000)));
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await api.addOncallCover(props.rota.id, { membership_id: who, starts_at: new Date(from).toISOString(), ends_at: new Date(to).toISOString(), ...(reason.trim() ? { reason: reason.trim() } : {}) });
      toast.success("Cover added");
      props.onBack();
    } catch (error) {
      props.onError(error);
      setBusy(false);
    }
  }
  return (
    <FormPage
      back={{ label: "On call", onClick: props.onBack }}
      icon={UserPlus}
      title={`Cover for ${props.rota.name}`}
      description="Someone takes the pages for a while, whoever's turn it is."
      onSubmit={save}
      note="Afterwards the rota carries on as it was."
      actions={
        <>
          <button type="button" className={pillButton} onClick={props.onBack}>
            Cancel
          </button>
          <button type="submit" className={primaryPill} disabled={busy || !who}>
            Add cover
          </button>
        </>
      }
    >
      <div className="sm:max-w-sm">
        <Field label="Who">
          <select className={`${fieldClass} h-11`} value={who} onChange={(event) => setWho(event.target.value)} required>
            <option value="">Choose…</option>
            {props.people.map((person) => (
              <option key={person.id} value={person.id}>
                {person.display_name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="From">
          <input type="datetime-local" className={`${fieldClass} h-11`} value={from} onChange={(event) => setFrom(event.target.value)} required />
        </Field>
        <Field label="Until">
          <input type="datetime-local" className={`${fieldClass} h-11`} value={to} onChange={(event) => setTo(event.target.value)} required />
        </Field>
      </div>
      <Field label="Why" optional>
        <input className={`${fieldClass} h-11 text-[15px]`} value={reason} onChange={(event) => setReason(event.target.value)} maxLength={200} />
      </Field>
    </FormPage>
  );
}

interface StepDraft {
  after_minutes: number;
  /** "rota:<id>", "person:<id>", or "sun:" for several rotas. */
  target: string;
  /** For "sun:": the rotas, in the order they are tried. */
  rotas?: string[];
}
const draftOf = (step: EscalationPolicy["steps"][number]): StepDraft =>
  step.schedule_ids ? { after_minutes: step.after_minutes, target: "sun:", rotas: step.schedule_ids } : { after_minutes: step.after_minutes, target: step.schedule_id ? `rota:${step.schedule_id}` : `person:${step.membership_id}` };

function ChainForm(props: { chain: EscalationPolicy | null; rotas: OncallSchedule[]; people: DirectoryPerson[]; onBack: () => void; onError: (caught: unknown) => void }) {
  const [name, setName] = useState(props.chain?.name ?? "");
  const [steps, setSteps] = useState<StepDraft[]>(
    props.chain?.steps.map(draftOf) ?? [{ after_minutes: 0, target: "" }],
  );
  const [busy, setBusy] = useState(false);
  const change = (index: number, next: Partial<StepDraft>) => setSteps(steps.map((step, at) => (at === index ? { ...step, ...next } : step)));
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const body = {
        name: name.trim(),
        steps: steps.map((step) => ({
          after_minutes: step.after_minutes,
          ...(step.target === "sun:" ? { schedule_ids: step.rotas ?? [] } : step.target.startsWith("rota:") ? { schedule_id: step.target.slice(5) } : { membership_id: step.target.slice(7) }),
        })),
      };
      await (props.chain ? api.saveEscalationPolicy(props.chain.id, body) : api.createEscalationPolicy(body));
      toast.success(props.chain ? "Chain saved" : "Chain made");
      props.onBack();
    } catch (error) {
      props.onError(error);
      setBusy(false);
    }
  }
  const ready = name.trim() && steps.every((step) => step.target && (step.target !== "sun:" || (step.rotas?.length ?? 0) >= 2));
  const rotaName = (id: string) => props.rotas.find((rota) => rota.id === id)?.name ?? "A rota";
  const rotaOf = (id: string) => props.rotas.find((rota) => rota.id === id);
  return (
    <FormPage
      back={{ label: "On call", onClick: props.onBack }}
      icon={PhoneCall}
      title={props.chain ? `Edit ${props.chain.name}` : "New chain"}
      description="Who is paged about an alert, and who next if nobody acknowledges it."
      onSubmit={save}
      wide
      note="Each step has to come later than the one before. Acknowledging the alert stops the chain. A page reaches a person by every way they have set up: their browser and phone, and a text message if they have asked for one."
      actions={
        <>
          <button type="button" className={pillButton} onClick={props.onBack}>
            Cancel
          </button>
          <button type="submit" className={primaryPill} disabled={busy || !ready}>
            {props.chain ? "Save" : "Make the chain"}
          </button>
        </>
      }
    >
      <Field label="Name">
        <input className={`${fieldClass} h-11 text-[15px]`} value={name} onChange={(event) => setName(event.target.value)} maxLength={60} required placeholder="Production" />
      </Field>
      <div>
        <p className={FIELD_LABEL}>When an alert fires and nobody acknowledges it</p>
        <ol className="mt-2 space-y-1.5">
          {steps.map((step, index) => (
            <li key={index} className="flex flex-wrap items-center gap-3 rounded-2xl border border-line bg-surface px-3 py-2.5">
              <span className="w-5 text-center text-xs font-semibold text-muted">{index + 1}</span>
              <select className={`${fieldClass} w-40!`} value={step.after_minutes} aria-label={`Step ${index + 1}: when`} onChange={(event) => change(index, { after_minutes: Number(event.target.value) })}>
                {[0, 5, 10, 15, 20, 30, 45, 60, 120, 240].map((minutes) => (
                  <option key={minutes} value={minutes}>
                    {wait(minutes)}
                  </option>
                ))}
              </select>
              <span className="text-[13px] text-muted">page</span>
              <select
                className={`${fieldClass} min-w-0 flex-1 basis-52`}
                value={step.target}
                aria-label={`Step ${index + 1}: who`}
                onChange={(event) => change(index, { target: event.target.value, rotas: event.target.value === "sun:" ? (step.rotas ?? []) : undefined })}
                required
              >
                <option value="">Choose…</option>
                {props.rotas.length > 1 && <option value="sun:">Whoever is on call now, across several rotas…</option>}
                {props.rotas.length > 0 && (
                  <optgroup label="Whoever is on call for">
                    {props.rotas.map((rota) => (
                      <option key={rota.id} value={`rota:${rota.id}`}>
                        {rota.name}
                      </option>
                    ))}
                  </optgroup>
                )}
                <optgroup label="A person">
                  {props.people.map((person) => (
                    <option key={person.id} value={`person:${person.id}`}>
                      {person.display_name}
                    </option>
                  ))}
                </optgroup>
              </select>
              <button type="button" className={quietButton} disabled={steps.length === 1} aria-label={`Remove step ${index + 1}`} onClick={() => setSteps(steps.filter((_, at) => at !== index))}>
                <Trash2 size={14} aria-hidden="true" />
              </button>
              {step.target === "sun:" && (
                <div className="basis-full rounded-xl bg-stage px-3 py-3 sm:ml-8">
                  <p className="flex items-center gap-1.5 text-xs font-medium text-muted">
                    <Sun size={13} aria-hidden="true" />
                    Tried in this order. The first with someone on call now is paged.
                  </p>
                  <ol className="mt-2 space-y-1.5">
                    {(step.rotas ?? []).map((rotaId, place) => {
                      const rota = rotaOf(rotaId);
                      const list = step.rotas ?? [];
                      const swap = (by: number) => {
                        const next = [...list];
                        const [taken] = next.splice(place, 1);
                        next.splice(place + by, 0, taken!);
                        change(index, { rotas: next });
                      };
                      return (
                        <li key={rotaId} className="flex items-center gap-2 rounded-xl border border-line bg-surface px-3 py-2 text-[13px]">
                          <span className="w-4 text-center text-[11px] font-semibold text-muted">{place + 1}</span>
                          <span className="min-w-0 flex-1 truncate font-medium">{rotaName(rotaId)}</span>
                          <span className="hidden text-xs text-muted sm:inline">{rota?.hours ? hoursLabel(rota.hours) : "All day"}</span>
                          <button type="button" className={quietButton} disabled={place === 0} aria-label={`Try ${rotaName(rotaId)} earlier`} onClick={() => swap(-1)}>
                            <ArrowUp size={13} aria-hidden="true" />
                          </button>
                          <button type="button" className={quietButton} disabled={place === list.length - 1} aria-label={`Try ${rotaName(rotaId)} later`} onClick={() => swap(1)}>
                            <ArrowDown size={13} aria-hidden="true" />
                          </button>
                          <button type="button" className={quietButton} aria-label={`Take ${rotaName(rotaId)} out`} onClick={() => change(index, { rotas: list.filter((entry) => entry !== rotaId) })}>
                            <X size={13} aria-hidden="true" />
                          </button>
                        </li>
                      );
                    })}
                  </ol>
                  {(step.rotas?.length ?? 0) < 6 && props.rotas.some((rota) => !(step.rotas ?? []).includes(rota.id)) && (
                    <select
                      className={`${fieldClass} mt-2 h-9 w-full text-[13px]`}
                      value=""
                      aria-label={`Step ${index + 1}: add a rota`}
                      onChange={(event) => event.target.value && change(index, { rotas: [...(step.rotas ?? []), event.target.value] })}
                    >
                      <option value="">{(step.rotas?.length ?? 0) < 2 ? "Add a rota (at least two)…" : "Add another rota…"}</option>
                      {props.rotas
                        .filter((rota) => !(step.rotas ?? []).includes(rota.id))
                        .map((rota) => (
                          <option key={rota.id} value={rota.id}>
                            {rota.name}
                            {rota.hours ? ` · ${hoursLabel(rota.hours)}` : ""}
                          </option>
                        ))}
                    </select>
                  )}
                </div>
              )}
            </li>
          ))}
        </ol>
        {steps.length < 10 && (
          <button
            type="button"
            className="mt-2 flex w-full items-center gap-3 rounded-2xl border border-dashed border-line-strong px-3 py-2.5 text-left font-medium text-muted transition-colors hover:border-ink hover:text-ink"
            onClick={() => setSteps([...steps, { after_minutes: Math.min((steps.at(-1)?.after_minutes ?? 0) + 15, 240), target: "" }])}
          >
            <span className="grid size-7 place-items-center rounded-full bg-stage" aria-hidden="true">
              <Plus size={14} />
            </span>
            Then
          </button>
        )}
      </div>
    </FormPage>
  );
}
