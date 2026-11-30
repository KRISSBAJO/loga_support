import { ArrowDown, ArrowLeft, ArrowUp, CalendarClock, PhoneCall, Plus, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Loading } from "../../components/Loading.tsx";
import { PageHeading } from "../../components/Rail.tsx";
import { api, type DirectoryPerson, type EscalationPolicy, type Me, type OncallSchedule } from "../../lib/api.ts";
import { clockTime } from "../../lib/time.ts";
import { toast } from "../../lib/toast.tsx";
import { fieldClass, pillButton, primaryPill, quietButton } from "../../lib/ui.tsx";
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
  return (
    <>
      <Back onClick={props.onBack} />
      <form onSubmit={save} className={`${CARD} max-w-2xl space-y-5 px-6 py-6 sm:px-7`}>
        <h2 className="text-xl font-medium tracking-tight">{props.rota ? `Edit ${props.rota.name}` : "New rota"}</h2>
        <label className="block font-medium">
          Name
          <input className={`${fieldClass} mt-2`} value={name} onChange={(event) => setName(event.target.value)} maxLength={60} required placeholder="Production, primary" />
        </label>
        <label className="block font-medium">
          Each person is on for
          <select className={`${fieldClass} mt-2 w-48`} value={days} onChange={(event) => setDays(Number(event.target.value))}>
            {[1, 2, 3, 7, 14, 28].map((count) => (
              <option key={count} value={count}>
                {count === 1 ? "One day" : count === 7 ? "One week" : count === 14 ? "Two weeks" : count === 28 ? "Four weeks" : `${count} days`}
              </option>
            ))}
          </select>
        </label>
        <div>
          <p className="font-medium">In this order</p>
          {order.length === 0 && <p className="mt-2 text-muted">Nobody yet. Add the first person below.</p>}
          <ol className="mt-2 space-y-1.5">
            {order.map((id, index) => (
              <li key={id} className="flex items-center gap-2 rounded-xl border border-line px-3 py-2">
                <span className="w-5 text-muted">{index + 1}</span>
                <span className="min-w-0 flex-1 truncate font-medium">{nameOf(id)}</span>
                <button type="button" className={quietButton} disabled={index === 0} aria-label={`Move ${nameOf(id)} earlier`} onClick={() => move(index, -1)}>
                  <ArrowUp size={14} aria-hidden="true" />
                </button>
                <button type="button" className={quietButton} disabled={index === order.length - 1} aria-label={`Move ${nameOf(id)} later`} onClick={() => move(index, 1)}>
                  <ArrowDown size={14} aria-hidden="true" />
                </button>
                <button type="button" className={quietButton} aria-label={`Take ${nameOf(id)} out`} onClick={() => setOrder(order.filter((entry) => entry !== id))}>
                  <Trash2 size={14} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ol>
          {spare.length > 0 && (
            <select className={`${fieldClass} mt-3 w-64`} value="" aria-label="Add a person to the rota" onChange={(event) => event.target.value && setOrder([...order, event.target.value])}>
              <option value="">Add a person…</option>
              {spare.map((person) => (
                <option key={person.id} value={person.id}>
                  {person.display_name}
                </option>
              ))}
            </select>
          )}
        </div>
        <p className="text-[13px] text-muted">Turns change at the same time of day the rota began. Changing the order or the length changes whose turn it is now, so check who is on call after saving.</p>
        <div className="flex gap-3">
          <button type="submit" className={primaryPill} disabled={busy || !name.trim()}>
            {props.rota ? "Save" : "Make the rota"}
          </button>
          <button type="button" className={pillButton} onClick={props.onBack}>
            Cancel
          </button>
        </div>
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
