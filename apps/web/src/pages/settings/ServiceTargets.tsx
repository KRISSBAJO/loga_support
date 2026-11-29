import { CalendarOff, Clock, Plus, Timer, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { Eyebrow, PageHeading } from "../../components/Rail.tsx";
import { api, ApiError, type Me, type SlaSettings, type Weekday } from "../../lib/api.ts";
import { toast } from "../../lib/toast.tsx";
import { fieldClass, pillButton, primaryPill, quietButton, Switch } from "../../lib/ui.tsx";

// When the team works and how quickly it means to answer. Targets count only
// working time, so a request sent on Friday night is not "late" on Monday morning.

const CARD = "rounded-3xl border border-line bg-surface shadow-card";
const DAYS: { id: Weekday; label: string }[] = [
  { id: "mon", label: "Monday" },
  { id: "tue", label: "Tuesday" },
  { id: "wed", label: "Wednesday" },
  { id: "thu", label: "Thursday" },
  { id: "fri", label: "Friday" },
  { id: "sat", label: "Saturday" },
  { id: "sun", label: "Sunday" },
];
const OFFICE: SlaSettings["hours"] = Object.fromEntries((["mon", "tue", "wed", "thu", "fri"] as const).map((day) => [day, [["09:00", "17:00"]]]));

function zones(current: string): string[] {
  const supported = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  return [...new Set(["UTC", current, ...supported])];
}

/** A moment as the team's own clock shows it, whatever zone the person reading is in. */
const inZone = (iso: string, timeZone: string) =>
  new Date(iso).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone });

/** A target as the number and unit an administrator would say: "4 hours", "30 minutes". */
function split(minutes: number): { amount: number; unit: "minutes" | "hours" } {
  return minutes % 60 === 0 ? { amount: minutes / 60, unit: "hours" } : { amount: minutes, unit: "minutes" };
}

export function ServiceTargetsSettings({ me, onError }: { me: Me; onError: (caught: unknown) => void }) {
  const [saved, setSaved] = useState<SlaSettings | null>(null);
  const [draft, setDraft] = useState<SlaSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [holidayDay, setHolidayDay] = useState("");
  const [holidayName, setHolidayName] = useState("");

  const load = useCallback(
    () =>
      api.sla().then((settings) => {
        setSaved(settings);
        setDraft(settings);
      }, onError),
    [onError],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const zoneList = useMemo(() => zones(draft?.timezone ?? "UTC"), [draft?.timezone]);
  if (!draft || !saved) {
    return (
      <>
        <PageHeading trail={`${me.workspace.name} / Settings`} title="Service targets" />
        <p className="text-muted">Loading…</p>
      </>
    );
  }

  const change = (next: Partial<SlaSettings>) => setDraft({ ...draft, ...next });
  const setHours = (day: Weekday, slot: [string, string] | null) => {
    const hours = { ...draft.hours };
    if (slot) hours[day] = [slot];
    else delete hours[day];
    change({ hours });
  };
  const alwaysOpen = DAYS.every((day) => (draft.hours[day.id] ?? []).length === 0);
  const dirty = JSON.stringify({ ...draft, example: null }) !== JSON.stringify({ ...saved, example: null });
  const response = split(draft.response_target_minutes);
  const resolution = draft.resolution_target_minutes === null ? null : split(draft.resolution_target_minutes);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft) return;
    setBusy(true);
    setProblem(null);
    try {
      const next = await api.saveSla({
        timezone: draft.timezone,
        hours: draft.hours,
        response_target_minutes: draft.response_target_minutes,
        resolution_target_minutes: draft.resolution_target_minutes,
        holidays: draft.holidays,
      });
      setSaved(next);
      setDraft(next);
      toast.success("Service targets saved", { detail: "They apply to requests from now on." });
    } catch (caught) {
      if (caught instanceof ApiError && [400, 422].includes(caught.status)) setProblem(caught.message || "Check the hours and targets, then try again.");
      else onError(caught);
    } finally {
      setBusy(false);
    }
  }

  function addHoliday() {
    if (!draft || !holidayDay || !holidayName.trim()) return;
    const holidays = [...draft.holidays.filter((holiday) => holiday.day !== holidayDay), { day: holidayDay, name: holidayName.trim() }].sort((x, y) =>
      x.day.localeCompare(y.day),
    );
    change({ holidays });
    setHolidayDay("");
    setHolidayName("");
  }

  const target = (
    label: string,
    value: { amount: number; unit: "minutes" | "hours" },
    onChange: (minutes: number) => void,
  ) => (
    <div className="flex items-center gap-2">
      <input
        type="number"
        min={1}
        aria-label={`${label}: amount`}
        className={`${fieldClass} w-24! text-right tabular-nums`}
        value={value.amount}
        onChange={(event) => onChange(Math.max(1, Math.round(Number(event.target.value) || 1)) * (value.unit === "hours" ? 60 : 1))}
      />
      <select
        aria-label={`${label}: unit`}
        className={`${fieldClass} w-auto!`}
        value={value.unit}
        onChange={(event) => onChange(value.amount * (event.target.value === "hours" ? 60 : 1))}
      >
        <option value="minutes">minutes</option>
        <option value="hours">{alwaysOpen ? "hours" : "working hours"}</option>
      </select>
    </div>
  );

  return (
    <form onSubmit={save}>
      <PageHeading trail={`${me.workspace.name} / Settings`} title="Service targets">
        When your team works, and how quickly it means to answer. Targets count only working time, so a request sent on Friday night is not
        late on Monday morning.
      </PageHeading>

      <div className="space-y-6">
        <section className={CARD}>
          <header className="flex flex-wrap items-start justify-between gap-4 px-6 py-5 sm:px-7">
            <div className="flex items-start gap-3">
              <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-sunken">
                <Clock size={18} aria-hidden="true" />
              </span>
              <div>
                <h2 className="text-xl font-medium tracking-tight">Working hours</h2>
                <p className="mt-0.5 text-muted">{alwaysOpen ? "No hours set: every hour of every day counts." : "Time outside these hours does not count against a target."}</p>
              </div>
            </div>
            <div className="flex gap-2">
              <button type="button" className={pillButton} onClick={() => change({ hours: OFFICE })}>
                Monday to Friday, 9 to 5
              </button>
              {!alwaysOpen && (
                <button type="button" className={pillButton} onClick={() => change({ hours: {} })}>
                  Count every hour
                </button>
              )}
            </div>
          </header>
          <div className="border-t border-line px-6 py-5 sm:px-7">
            <label className="block max-w-sm text-xs text-muted">
              Time zone
              <select className={`${fieldClass} mt-1.5 font-medium text-ink`} value={draft.timezone} onChange={(event) => change({ timezone: event.target.value })}>
                {zoneList.map((zone) => (
                  <option key={zone} value={zone}>
                    {zone.replaceAll("_", " ")}
                  </option>
                ))}
              </select>
            </label>
            <ul className="mt-5 divide-y divide-line">
              {DAYS.map((day) => {
                const slot = draft.hours[day.id]?.[0] ?? null;
                return (
                  <li key={day.id} className="flex min-h-14 flex-wrap items-center gap-x-4 gap-y-2 py-2.5">
                    <Switch checked={slot !== null} label={`Open on ${day.label}`} onChange={(open) => setHours(day.id, open ? ["09:00", "17:00"] : null)} />
                    <span className={`w-28 font-medium ${slot ? "" : "text-muted"}`}>{day.label}</span>
                    {slot ? (
                      <span className="flex items-center gap-2">
                        <input
                          type="time"
                          aria-label={`${day.label} opens`}
                          className={`${fieldClass} w-32! tabular-nums`}
                          value={slot[0]}
                          onChange={(event) => event.target.value && setHours(day.id, [event.target.value, slot[1]])}
                        />
                        <span className="text-muted">to</span>
                        <input
                          type="time"
                          aria-label={`${day.label} closes`}
                          className={`${fieldClass} w-32! tabular-nums`}
                          value={slot[1] === "24:00" ? "23:59" : slot[1]}
                          onChange={(event) => event.target.value && setHours(day.id, [slot[0], event.target.value])}
                        />
                      </span>
                    ) : (
                      <span className="text-muted">{alwaysOpen ? "Counts all day" : "Closed"}</span>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        </section>

        <section className={CARD}>
          <header className="flex items-start gap-3 px-6 py-5 sm:px-7">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-sunken">
              <Timer size={18} aria-hidden="true" />
            </span>
            <div>
              <h2 className="text-xl font-medium tracking-tight">Targets</h2>
              <p className="mt-0.5 text-muted">What your team holds itself to. A request past its target is marked on the desk and kept for reports.</p>
            </div>
          </header>
          <ul className="divide-y divide-line border-t border-line">
            <li className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-6 py-5 sm:px-7">
              <div className="min-w-0 flex-1 basis-64">
                <p className="font-medium">Reply within</p>
                <p className="mt-0.5 leading-relaxed text-muted">From when the customer writes to when the team answers. Starts again each time they write.</p>
              </div>
              {target("Reply within", response, (minutes) => change({ response_target_minutes: minutes }))}
            </li>
            <li className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-6 py-5 sm:px-7">
              <div className="min-w-0 flex-1 basis-64">
                <p className="flex items-center gap-3 font-medium">
                  Resolve within
                  <Switch
                    checked={resolution !== null}
                    label="Set a resolution target"
                    onChange={(on) => change({ resolution_target_minutes: on ? 8 * 60 : null })}
                  />
                </p>
                <p className="mt-0.5 leading-relaxed text-muted">
                  From arrival to resolved. The clock stops while you are waiting for the customer, and carries on when they answer.
                </p>
              </div>
              {resolution ? target("Resolve within", resolution, (minutes) => change({ resolution_target_minutes: minutes })) : <span className="text-muted">No target</span>}
            </li>
          </ul>
          {!dirty && (
            <p className="border-t border-line bg-canvas px-6 py-4 leading-relaxed text-muted sm:px-7">
              A request arriving now would need a reply by <span className="font-medium text-ink">{inZone(saved.example.response_due_at, saved.timezone)}</span>
              {saved.example.resolution_due_at && (
                <>
                  {" "}
                  and be resolved by <span className="font-medium text-ink">{inZone(saved.example.resolution_due_at, saved.timezone)}</span>
                </>
              )}
               ({saved.timezone.replaceAll("_", " ")} time).
            </p>
          )}
        </section>

        <section className={CARD}>
          <header className="flex items-start gap-3 px-6 py-5 sm:px-7">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-sunken">
              <CalendarOff size={18} aria-hidden="true" />
            </span>
            <div>
              <h2 className="text-xl font-medium tracking-tight">Holidays</h2>
              <p className="mt-0.5 text-muted">Days your team does not work, whatever the weekday.</p>
            </div>
          </header>
          <div className="border-t border-line px-6 py-5 sm:px-7">
            {draft.holidays.length === 0 && <p className="text-muted">None added.</p>}
            <ul className="flex flex-wrap gap-2 empty:hidden">
              {draft.holidays.map((holiday) => (
                <li key={holiday.day} className="inline-flex items-center gap-2 rounded-full border border-line py-1 pl-3 pr-1">
                  <span className="font-mono text-xs text-muted">{holiday.day}</span>
                  <span className="font-medium">{holiday.name}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${holiday.name}`}
                    onClick={() => change({ holidays: draft.holidays.filter((other) => other.day !== holiday.day) })}
                    className="grid size-6 place-items-center rounded-full text-muted hover:bg-ink/5 hover:text-danger"
                  >
                    <X size={13} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <input type="date" aria-label="Holiday date" className={`${fieldClass} w-44!`} value={holidayDay} onChange={(event) => setHolidayDay(event.target.value)} />
              <input
                aria-label="Holiday name"
                className={`${fieldClass} w-56!`}
                value={holidayName}
                onChange={(event) => setHolidayName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    addHoliday();
                  }
                }}
                placeholder="For example: Independence Day"
                maxLength={80}
              />
              <button type="button" className={quietButton} disabled={!holidayDay || !holidayName.trim()} onClick={addHoliday}>
                <Plus size={14} aria-hidden="true" />
                Add
              </button>
            </div>
          </div>
        </section>
      </div>

      {problem && (
        <p role="alert" className="mt-5 rounded-xl bg-danger-soft px-4 py-2.5 text-danger">
          {problem}
        </p>
      )}
      <div className="sticky bottom-0 -mx-2 mt-6 flex items-center justify-between gap-3 rounded-2xl border border-line bg-surface/95 px-5 py-3 shadow-card backdrop-blur">
        <div className="min-w-0">
          <Eyebrow>{dirty ? "Unsaved changes" : "Saved"}</Eyebrow>
        </div>
        <div className="flex gap-2">
          {dirty && (
            <button type="button" className={pillButton} disabled={busy} onClick={() => setDraft(saved)}>
              Discard
            </button>
          )}
          <button type="submit" className={`${primaryPill} h-10 px-6`} disabled={busy || !dirty || me.billing.paused}>
            {busy ? "Saving…" : "Save targets"}
          </button>
        </div>
      </div>
    </form>
  );
}
