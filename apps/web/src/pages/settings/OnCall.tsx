import { ArrowDown, ArrowLeft, ArrowUp, CalendarClock, PhoneCall, Plus, Trash2, UserPlus, X } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Loading } from "../../components/Loading.tsx";
import { PageHeading } from "../../components/Rail.tsx";
import { api, type DirectoryPerson, type EscalationPolicy, type Me, type OncallSchedule } from "../../lib/api.ts";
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
          <section className={`${CARD} px-6 py-5 sm:px-7`}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-lg font-medium tracking-tight">Rotas</h2>
              <button type="button" className={pillButton} onClick={() => setPage({ rota: null })}>
                <Plus size={14} aria-hidden="true" />
                New rota
              </button>
            </div>
            {rotas.length === 0 && <p className="mt-3 text-muted">No rotas yet. A chain can also page named people, so a rota is only needed when people take turns.</p>}
            <ul className="mt-3 space-y-3">
              {rotas.map((rota) => (
                <li key={rota.id} className="rounded-2xl border border-line px-4 py-3.5">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary-soft text-primary-ink" aria-hidden="true">
                      <CalendarClock size={17} />
                    </span>
                    <div className="min-w-0 flex-1 basis-56">
                      <p className="font-semibold">{rota.name}</p>
                      <p className="text-muted">
                        {rota.on_call ? (
                          <>
                            <span className="font-medium text-ink">{rota.on_call.name}</span> is on call until {clockTime(rota.until)}
                            {rota.next && rota.next.id !== rota.on_call.id ? `, then ${rota.next.name}` : ""}.
                          </>
                        ) : (
                          <span className="font-medium text-danger">Nobody is on call. Add people to this rota.</span>
                        )}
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
                  <p className="mt-2 text-[13px] text-muted">
                    {rota.members.length === 0 ? "Nobody in it yet." : `${rota.members.map((member) => member.name).join(" → ")}, ${rota.shift_days === 1 ? "a day" : rota.shift_days === 7 ? "a week" : `${rota.shift_days} days`} each.`}
                  </p>
                  {rota.overrides.length > 0 && (
                    <ul className="mt-2 space-y-1">
                      {rota.overrides.map((cover) => (
                        <li key={cover.id} className="flex flex-wrap items-center gap-2 rounded-xl bg-sunken px-3 py-1.5 text-[13px]">
                          <span className="min-w-0 flex-1">
                            <span className="font-medium">{cover.name}</span> covers {clockTime(cover.starts_at)} to {clockTime(cover.ends_at)}
                            {cover.reason ? ` · ${cover.reason}` : ""}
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
          </section>

          <section className={`${CARD} px-6 py-5 sm:px-7`}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-lg font-medium tracking-tight">Chains</h2>
              <button type="button" className={pillButton} onClick={() => setPage({ chain: null })}>
                <Plus size={14} aria-hidden="true" />
                New chain
              </button>
            </div>
            {chains.length === 0 && <p className="mt-3 text-muted">No chains yet. Without one, an app's alerts escalate once, to one person, as set on the app.</p>}
            <ul className="mt-3 space-y-3">
              {chains.map((chain) => (
                <li key={chain.id} className="rounded-2xl border border-line px-4 py-3.5">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary-soft text-primary-ink" aria-hidden="true">
                      <PhoneCall size={17} />
                    </span>
                    <div className="min-w-0 flex-1 basis-56">
                      <p className="font-semibold">{chain.name}</p>
                      <p className="text-muted">{chain.used_by.length === 0 ? "No app follows it yet." : `Followed by ${chain.used_by.map((app) => app.name).join(", ")}.`}</p>
                    </div>
                    <button type="button" className={pillButton} onClick={() => setPage({ chain })}>
                      Edit
                    </button>
                    <ConfirmButton label="Remove" question={`Remove the chain "${chain.name}"?`} onConfirm={() => act(api.removeEscalationPolicy(chain.id), "Chain removed")} />
                  </div>
                  <ol className="mt-2 space-y-1 text-[13px]">
                    {chain.steps.map((step) => (
                      <li key={step.position} className="flex gap-2">
                        <span className="w-24 shrink-0 text-muted">{wait(step.after_minutes)}</span>
                        <span>{step.schedule_name ? `whoever is on call for ${step.schedule_name}` : step.member_name}</span>
                      </li>
                    ))}
                  </ol>
                </li>
              ))}
            </ul>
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
      On call
    </button>
  );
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
  const [busy, setBusy] = useState(false);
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
      const body = { name: name.trim(), shift_days: days, member_ids: order };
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
          </aside>
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-4 border-t border-line px-7 py-4">
          <p className="max-w-md text-xs leading-relaxed text-muted">Turns change at the time of day the rota began. Changing the order or the length changes whose turn it is now.</p>
          <div className="flex gap-2">
            <button type="button" className={pillButton} onClick={props.onBack}>
              Cancel
            </button>
            <button type="submit" className={primaryPill} disabled={busy || !name.trim()}>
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
    <>
      <Back onClick={props.onBack} />
      <form onSubmit={save} className={`${CARD} max-w-2xl space-y-5 px-6 py-6 sm:px-7`}>
        <h2 className="text-xl font-medium tracking-tight">Cover for {props.rota.name}</h2>
        <p className="text-muted">Someone takes the pages for a while, whoever's turn it is. Afterwards the rota carries on as it was.</p>
        <label className="block font-medium">
          Who
          <select className={`${fieldClass} mt-2 w-64`} value={who} onChange={(event) => setWho(event.target.value)} required>
            <option value="">Choose…</option>
            {props.people.map((person) => (
              <option key={person.id} value={person.id}>
                {person.display_name}
              </option>
            ))}
          </select>
        </label>
        <div className="flex flex-wrap gap-4">
          <label className="font-medium">
            From
            <input type="datetime-local" className={`${fieldClass} mt-2`} value={from} onChange={(event) => setFrom(event.target.value)} required />
          </label>
          <label className="font-medium">
            Until
            <input type="datetime-local" className={`${fieldClass} mt-2`} value={to} onChange={(event) => setTo(event.target.value)} required />
          </label>
        </div>
        <label className="block font-medium">
          Why <span className="font-normal text-muted">(optional)</span>
          <input className={`${fieldClass} mt-2`} value={reason} onChange={(event) => setReason(event.target.value)} maxLength={200} />
        </label>
        <div className="flex gap-3">
          <button type="submit" className={primaryPill} disabled={busy || !who}>
            Add cover
          </button>
          <button type="button" className={pillButton} onClick={props.onBack}>
            Cancel
          </button>
        </div>
      </form>
    </>
  );
}

interface StepDraft {
  after_minutes: number;
  /** "rota:<id>" or "person:<id>". */
  target: string;
}

function ChainForm(props: { chain: EscalationPolicy | null; rotas: OncallSchedule[]; people: DirectoryPerson[]; onBack: () => void; onError: (caught: unknown) => void }) {
  const [name, setName] = useState(props.chain?.name ?? "");
  const [steps, setSteps] = useState<StepDraft[]>(
    props.chain?.steps.map((step) => ({ after_minutes: step.after_minutes, target: step.schedule_id ? `rota:${step.schedule_id}` : `person:${step.membership_id}` })) ?? [{ after_minutes: 0, target: "" }],
  );
  const [busy, setBusy] = useState(false);
  const change = (index: number, next: Partial<StepDraft>) => setSteps(steps.map((step, at) => (at === index ? { ...step, ...next } : step)));
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const body = {
        name: name.trim(),
        steps: steps.map((step) => ({ after_minutes: step.after_minutes, ...(step.target.startsWith("rota:") ? { schedule_id: step.target.slice(5) } : { membership_id: step.target.slice(7) }) })),
      };
      await (props.chain ? api.saveEscalationPolicy(props.chain.id, body) : api.createEscalationPolicy(body));
      toast.success(props.chain ? "Chain saved" : "Chain made");
      props.onBack();
    } catch (error) {
      props.onError(error);
      setBusy(false);
    }
  }
  const ready = name.trim() && steps.every((step) => step.target);
  return (
    <>
      <Back onClick={props.onBack} />
      <form onSubmit={save} className={`${CARD} max-w-2xl space-y-5 px-6 py-6 sm:px-7`}>
        <h2 className="text-xl font-medium tracking-tight">{props.chain ? `Edit ${props.chain.name}` : "New chain"}</h2>
        <label className="block font-medium">
          Name
          <input className={`${fieldClass} mt-2`} value={name} onChange={(event) => setName(event.target.value)} maxLength={60} required placeholder="Production" />
        </label>
        <div>
          <p className="font-medium">When an alert fires and nobody acknowledges it</p>
          <ol className="mt-2 space-y-2">
            {steps.map((step, index) => (
              <li key={index} className="flex flex-wrap items-center gap-2 rounded-xl border border-line px-3 py-2.5">
                <select className={`${fieldClass} w-40 py-1.5`} value={step.after_minutes} aria-label={`Step ${index + 1}: when`} onChange={(event) => change(index, { after_minutes: Number(event.target.value) })}>
                  {[0, 5, 10, 15, 20, 30, 45, 60, 120, 240].map((minutes) => (
                    <option key={minutes} value={minutes}>
                      {wait(minutes)}
                    </option>
                  ))}
                </select>
                <span className="text-muted">page</span>
                <select className={`${fieldClass} min-w-0 flex-1 basis-52 py-1.5`} value={step.target} aria-label={`Step ${index + 1}: who`} onChange={(event) => change(index, { target: event.target.value })} required>
                  <option value="">Choose…</option>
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
              </li>
            ))}
          </ol>
          {steps.length < 10 && (
            <button type="button" className={`${pillButton} mt-3`} onClick={() => setSteps([...steps, { after_minutes: Math.min((steps.at(-1)?.after_minutes ?? 0) + 15, 240), target: "" }])}>
              <Plus size={14} aria-hidden="true" />
              Then
            </button>
          )}
        </div>
        <p className="text-[13px] text-muted">
          Each step has to come later than the one before. Acknowledging the alert stops the chain. A page reaches a person by every way they have set up: their
          browser and phone, and a text message if they have asked for one.
        </p>
        <div className="flex gap-3">
          <button type="submit" className={primaryPill} disabled={busy || !ready}>
            {props.chain ? "Save" : "Make the chain"}
          </button>
          <button type="button" className={pillButton} onClick={props.onBack}>
            Cancel
          </button>
        </div>
      </form>
    </>
  );
}
