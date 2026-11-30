import { BellRing, CalendarClock, CalendarOff, CheckCircle2, Clock, Flag, Inbox, MessageSquareReply, Plus, SlidersHorizontal, Timer, X, type LucideIcon } from "lucide-react";
import { Loading } from "../../components/Loading.tsx";
import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { PageHeading } from "../../components/Rail.tsx";
import { CardHeader, CardSection, EmptyState, Field, FIELD_LABEL, IconTile, LIST_ROW, SETTINGS_CARD, StatusPill } from "../../components/SettingsKit.tsx";
import { api, ApiError, PRIORITIES, PRIORITY_LABEL, type Me, type Priority, type SlaRule, type SlaSettings, type Weekday } from "../../lib/api.ts";
import { toast } from "../../lib/toast.tsx";
import { fieldClass, pillButton, primaryPill, quietButton, Switch } from "../../lib/ui.tsx";

// When the team works and how quickly it means to answer. Targets count only
// working time, so a request sent on Friday night is not "late" on Monday morning.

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

/** One target in the Targets card: what it is on the left, its switch and amount on the right. */
function TargetRow(props: { icon: LucideIcon; title: string; children: ReactNode; control: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 py-5 first:pt-0 last:pb-0 [&+&]:border-t [&+&]:border-line">
      <div className="flex min-w-0 flex-1 basis-72 items-start gap-4">
        <IconTile icon={props.icon} tone="plain" size="sm" />
        <div className="min-w-0">
          <p className="font-semibold">{props.title}</p>
          <p className="mt-0.5 text-[13px] leading-relaxed text-muted">{props.children}</p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">{props.control}</div>
    </div>
  );
}

export function ServiceTargetsSettings({ me, onError }: { me: Me; onError: (caught: unknown) => void }) {
  const [saved, setSaved] = useState<SlaSettings | null>(null);
  const [draft, setDraft] = useState<SlaSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [holidayDay, setHolidayDay] = useState("");
  const [holidayName, setHolidayName] = useState("");
  const [queues, setQueues] = useState<{ id: string; name: string }[]>([]);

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
    // The queues a target of its own can be for. Without them the page still works, for priorities.
    api.adminQueues().then((overview) => setQueues(overview.queues.map((queue) => ({ id: queue.id, name: queue.name }))), () => undefined);
  }, [load]);

  const zoneList = useMemo(() => zones(draft?.timezone ?? "UTC"), [draft?.timezone]);
  if (!draft || !saved) {
    return (
      <>
        <PageHeading trail={`${me.workspace.name} / Settings`} title="Service targets" />
        <Loading />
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
        warning_minutes: draft.warning_minutes,
        rules: draft.rules.map(({ team_id, priority, response_target_minutes, resolution_target_minutes }) => ({ team_id, priority, response_target_minutes, resolution_target_minutes })),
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

  // What a target of its own is for: "p:urgent" or "q:<queue id>".
  const keyOf = (rule: SlaRule) => (rule.priority ? `p:${rule.priority}` : `q:${rule.team_id}`);
  const subjects = [
    ...PRIORITIES.map((priority) => ({ key: `p:${priority}`, label: `${PRIORITY_LABEL[priority]} priority` })),
    ...queues.map((queue) => ({ key: `q:${queue.id}`, label: `${queue.name} queue` })),
  ];
  const free = subjects.filter((subject) => !draft.rules.some((rule) => keyOf(rule) === subject.key));
  const ruleFor = (key: string, from: SlaRule): SlaRule =>
    key.startsWith("p:") ? { ...from, priority: key.slice(2) as Priority, team_id: null } : { ...from, priority: null, team_id: key.slice(2) };
  const setRule = (index: number, next: SlaRule | null) =>
    change({ rules: next ? draft.rules.map((rule, at) => (at === index ? next : rule)) : draft.rules.filter((_, at) => at !== index) });
  const addRule = () => {
    if (!free[0]) return;
    change({ rules: [...draft.rules, ruleFor(free[0].key, { team_id: null, priority: null, response_target_minutes: 60, resolution_target_minutes: null })] });
  };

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
  const none = (text: string) => <span className="text-[13px] text-muted">{text}</span>;

  return (
    <form onSubmit={save}>
      <PageHeading trail={`${me.workspace.name} / Settings`} title="Service targets">
        When your team works, and how quickly it means to answer. Targets count only working time, so a request sent on Friday night is not
        late on Monday morning.
      </PageHeading>

      <div className="space-y-6">
        <section className={SETTINGS_CARD}>
          <CardHeader
            icon={Clock}
            title="Working hours"
            description={alwaysOpen ? "No hours set: every hour of every day counts." : "Time outside these hours does not count against a target."}
            aside={
              <>
                <button type="button" className={pillButton} onClick={() => change({ hours: OFFICE })}>
                  Monday to Friday, 9 to 5
                </button>
                {!alwaysOpen && (
                  <button type="button" className={pillButton} onClick={() => change({ hours: {} })}>
                    Count every hour
                  </button>
                )}
              </>
            }
          />
          <CardSection>
            <div className="max-w-sm">
              <Field label="Time zone">
                <select className={`${fieldClass} font-medium text-ink`} value={draft.timezone} onChange={(event) => change({ timezone: event.target.value })}>
                  {zoneList.map((zone) => (
                    <option key={zone} value={zone}>
                      {zone.replaceAll("_", " ")}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
          </CardSection>
          <CardSection>
            <ul className="divide-y divide-line">
              {DAYS.map((day) => {
                const slot = draft.hours[day.id]?.[0] ?? null;
                return (
                  <li key={day.id} className="flex min-h-16 flex-wrap items-center gap-x-5 gap-y-2 py-3 first:pt-0 last:pb-0">
                    <Switch checked={slot !== null} label={`Open on ${day.label}`} onChange={(open) => setHours(day.id, open ? ["09:00", "17:00"] : null)} />
                    <span className={`w-28 font-semibold ${slot ? "" : "text-muted"}`}>{day.label}</span>
                    {slot ? (
                      <span className="flex items-center gap-2">
                        <input
                          type="time"
                          aria-label={`${day.label} opens`}
                          className={`${fieldClass} w-32! tabular-nums`}
                          value={slot[0]}
                          onChange={(event) => event.target.value && setHours(day.id, [event.target.value, slot[1]])}
                        />
                        <span className="text-[13px] text-muted">to</span>
                        <input
                          type="time"
                          aria-label={`${day.label} closes`}
                          className={`${fieldClass} w-32! tabular-nums`}
                          value={slot[1] === "24:00" ? "23:59" : slot[1]}
                          onChange={(event) => event.target.value && setHours(day.id, [slot[0], event.target.value])}
                        />
                      </span>
                    ) : (
                      <StatusPill tone={alwaysOpen ? "plain" : "muted"}>{alwaysOpen ? "Counts all day" : "Closed"}</StatusPill>
                    )}
                  </li>
                );
              })}
            </ul>
          </CardSection>
        </section>

        <section className={SETTINGS_CARD}>
          <CardHeader icon={Timer} title="Targets" description="What your team holds itself to. A request past its target is marked on the desk and kept for reports." />
          <CardSection>
            <TargetRow icon={MessageSquareReply} title="Reply within" control={target("Reply within", response, (minutes) => change({ response_target_minutes: minutes }))}>
              From when the customer writes to when the team answers. Starts again each time they write.
            </TargetRow>
            <TargetRow
              icon={CheckCircle2}
              title="Resolve within"
              control={
                <>
                  <Switch checked={resolution !== null} label="Set a resolution target" onChange={(on) => change({ resolution_target_minutes: on ? 8 * 60 : null })} />
                  {resolution ? target("Resolve within", resolution, (minutes) => change({ resolution_target_minutes: minutes })) : none("No target")}
                </>
              }
            >
              From arrival to resolved. The clock stops while you are waiting for the customer, and carries on when they answer.
            </TargetRow>
            <TargetRow
              icon={BellRing}
              title="Warn before a reply is due"
              control={
                <>
                  <Switch checked={draft.warning_minutes !== null} label="Warn before a reply is due" onChange={(on) => change({ warning_minutes: on ? 30 : null })} />
                  {draft.warning_minutes !== null ? (
                    <select
                      aria-label="How long before"
                      className={`${fieldClass} w-auto!`}
                      value={draft.warning_minutes}
                      onChange={(event) => change({ warning_minutes: Number(event.target.value) })}
                    >
                      {[...new Set([15, 30, 60, 120, draft.warning_minutes])].sort((x, y) => x - y).map((minutes) => (
                        <option key={minutes} value={minutes}>
                          {minutes < 60 ? `${minutes} minutes before` : `${minutes / 60} ${minutes === 60 ? "hour" : "hours"} before`}
                        </option>
                      ))}
                    </select>
                  ) : (
                    none("No warning")
                  )}
                </>
              }
            >
              Noted in the request's history, and emailed to its owner unless they have turned that off. A request nobody owns is only noted.
            </TargetRow>
          </CardSection>
          {!dirty && (
            <CardSection className="bg-stage">
              <p className="flex items-start gap-3 text-[14px] leading-relaxed text-muted">
                <CalendarClock size={16} className="mt-1 shrink-0 text-ink" aria-hidden="true" />
                <span>
                  A request arriving now would need a reply by <span className="font-semibold text-ink">{inZone(saved.example.response_due_at, saved.timezone)}</span>
                  {saved.example.resolution_due_at && (
                    <>
                      {" "}
                      and be resolved by <span className="font-semibold text-ink">{inZone(saved.example.resolution_due_at, saved.timezone)}</span>
                    </>
                  )}
                   ({saved.timezone.replaceAll("_", " ")} time).
                </span>
              </p>
            </CardSection>
          )}
        </section>

        <section className={SETTINGS_CARD}>
          <CardHeader
            icon={SlidersHorizontal}
            title="Targets of their own"
            description="A quicker or slower target for one priority, or for one queue. A request follows its priority's target if there is one, then its queue's, then the targets above."
            aside={
              <button type="button" onClick={addRule} disabled={free.length === 0} className={pillButton}>
                <Plus size={14} aria-hidden="true" />
                Add a target
              </button>
            }
          />
          <CardSection>
            {draft.rules.length === 0 ? (
              <EmptyState icon={SlidersHorizontal} title="None yet">
                Every request is on the targets above. Use Add a target to hold urgent requests, or one queue, to a quicker answer.
              </EmptyState>
            ) : (
              <ul className="space-y-2">
                {draft.rules.map((rule, index) => {
                  const own = keyOf(rule);
                  const options = subjects.filter((subject) => subject.key === own || free.some((entry) => entry.key === subject.key));
                  // A queue from the other desk, or one since removed, still shows by the name it was saved with.
                  if (!options.some((option) => option.key === own)) options.unshift({ key: own, label: `${rule.team_name ?? "A queue"} queue` });
                  return (
                    <li key={own} className={`${LIST_ROW} gap-x-5 gap-y-3 py-4`}>
                      <IconTile icon={rule.priority ? Flag : Inbox} tone="primary" size="sm" />
                      <select
                        aria-label="What this target is for"
                        className={`${fieldClass} w-auto! min-w-44 font-semibold`}
                        value={own}
                        onChange={(event) => setRule(index, ruleFor(event.target.value, rule))}
                      >
                        {options.map((option) => (
                          <option key={option.key} value={option.key}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                      <div className="flex items-center gap-2">
                        <span className="text-[13px] text-muted">Reply within</span>
                        {target(`${own} reply within`, split(rule.response_target_minutes), (minutes) => setRule(index, { ...rule, response_target_minutes: minutes }))}
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-[13px] text-muted">Resolve within</span>
                        <Switch
                          checked={rule.resolution_target_minutes !== null}
                          label="Set a resolution target for this"
                          onChange={(on) => setRule(index, { ...rule, resolution_target_minutes: on ? 8 * 60 : null })}
                        />
                        {rule.resolution_target_minutes !== null &&
                          target(`${own} resolve within`, split(rule.resolution_target_minutes), (minutes) => setRule(index, { ...rule, resolution_target_minutes: minutes }))}
                      </div>
                      <button type="button" onClick={() => setRule(index, null)} className={`${quietButton} ml-auto`} aria-label="Remove this target">
                        <X size={14} aria-hidden="true" />
                        Remove
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </CardSection>
          <CardSection className="bg-stage">
            <p className="max-w-2xl text-[13px] leading-relaxed text-muted">
              Raising a request's priority, or moving it to a quicker queue, brings its due times forward from that moment. Nothing pushes a due
              time back.
            </p>
          </CardSection>
        </section>

        <section className={SETTINGS_CARD}>
          <CardHeader icon={CalendarOff} title="Holidays" description="Days your team does not work, whatever the weekday." />
          <CardSection>
            {draft.holidays.length === 0 ? (
              <EmptyState icon={CalendarOff} title="No holidays added">
                Add a date and its name below. Those days will not count against a target.
              </EmptyState>
            ) : (
              <ul className="grid gap-2 sm:grid-cols-2">
                {draft.holidays.map((holiday) => (
                  <li key={holiday.day} className={LIST_ROW}>
                    <IconTile icon={CalendarOff} tone="warn" size="sm" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold">{holiday.name}</p>
                      <p className="mt-0.5 font-mono text-xs text-muted">{holiday.day}</p>
                    </div>
                    <button
                      type="button"
                      aria-label={`Remove ${holiday.name}`}
                      onClick={() => change({ holidays: draft.holidays.filter((other) => other.day !== holiday.day) })}
                      className="grid size-8 place-items-center rounded-full text-muted transition-colors hover:bg-ink/5 hover:text-danger"
                    >
                      <X size={14} aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </CardSection>
          <CardSection>
            <p className={FIELD_LABEL}>Add a holiday</p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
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
              <button type="button" className={pillButton} disabled={!holidayDay || !holidayName.trim()} onClick={addHoliday}>
                <Plus size={14} aria-hidden="true" />
                Add
              </button>
            </div>
          </CardSection>
        </section>
      </div>

      {problem && (
        <p role="alert" className="mt-5 rounded-xl bg-danger-soft px-4 py-2.5 text-[14px] text-danger">
          {problem}
        </p>
      )}
      <div className="sticky bottom-0 -mx-2 mt-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-surface/95 px-5 py-3 shadow-card backdrop-blur">
        <div className="flex min-w-0 items-center gap-3">
          <StatusPill tone={dirty ? "warn" : "good"} dot>
            {dirty ? "Unsaved changes" : "Saved"}
          </StatusPill>
          <span className="hidden text-[13px] text-muted sm:inline">{dirty ? "Save to apply them to requests from now on." : "Everything on this page is saved."}</span>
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
