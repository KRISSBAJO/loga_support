import { Activity, CheckCircle2, ChevronRight, Inbox, Plus, Reply, ShieldCheck, StickyNote, Trash2, UserRound, X, Zap, type LucideIcon } from "lucide-react";
import { Loading } from "../../components/Loading.tsx";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { PageHeading } from "../../components/Rail.tsx";
import {
  CardHeader,
  CardSection,
  EmptyState,
  Field,
  FIELD_LABEL,
  FormPage,
  IconTile,
  Segmented,
  SETTINGS_CARD,
  StatusPill,
  ToggleRow,
  type Tone,
} from "../../components/SettingsKit.tsx";
import { DryRun, RuleHistory } from "./RuleTrust.tsx";
import {
  api,
  type AutomationAction,
  type AutomationOptions,
  type AutomationRule,
  type AutomationRun,
  type AutomationTrigger,
  type Me,
} from "../../lib/api.ts";
import { clockTime } from "../../lib/time.ts";
import { toast } from "../../lib/toast.tsx";
import { darkPill, fieldClass, pillButton, primaryPill, quietButton, Switch } from "../../lib/ui.tsx";
import { deskLink } from "../../lib/deskHome.ts";

// Rules that act on requests by themselves: "when this happens, if these are
// true, do that". A new rule starts in test mode, where it only records what
// it would have done.

const select = "h-10 rounded-xl border border-line bg-surface px-3 text-sm font-medium";
const area = "w-full resize-y rounded-xl border border-line bg-surface px-3 py-2.5 leading-relaxed placeholder:text-muted";

const ACTION_LABEL: Record<AutomationAction["type"], string> = {
  set_queue: "Move to a queue",
  assign: "Assign to a person",
  add_note: "Add a team-only note",
  send_reply: "Send a reply",
  resolve: "Resolve the request",
};
const ACTION_ICON: Record<AutomationAction["type"], LucideIcon> = {
  set_queue: Inbox,
  assign: UserRound,
  add_note: StickyNote,
  send_reply: Reply,
  resolve: CheckCircle2,
};

const nameOf = (list: { id: string; name: string }[], id: string) => list.find((item) => item.id === id)?.name ?? "something that no longer exists";

/** A rule in three parts, as it would be said aloud: when this happens, if these hold, then do that. */
function phrases(rule: Pick<AutomationRule, "trigger" | "wait_hours" | "conditions" | "actions">, options: AutomationOptions, person: string) {
  const when =
    rule.trigger === "request_created"
      ? "a request arrives"
      : rule.trigger === "customer_replied"
        ? `the ${person} replies`
        : `the team has waited ${rule.wait_hours} ${rule.wait_hours === 1 ? "hour" : "hours"} for the ${person}`;
  const { conditions } = rule;
  const ifs = [
    conditions.topic && `the topic is ${conditions.topic.replace(/_/g, " ")}`,
    conditions.application_id && `it came from ${nameOf(options.applications, conditions.application_id)}`,
    conditions.organization_id && `it is from ${nameOf(options.organizations, conditions.organization_id)}`,
    conditions.team_id && `it is in ${nameOf(options.teams, conditions.team_id)}`,
    conditions.contains && `it mentions ${conditions.contains}`,
  ].filter(Boolean);
  const thens = rule.actions.map((action) => {
    switch (action.type) {
      case "set_queue":
        return `move it to ${nameOf(options.teams, action.team_id)}`;
      case "assign":
        return `assign it to ${nameOf(options.members, action.membership_id)}`;
      case "add_note":
        return "add a team-only note";
      case "send_reply":
        return `send the ${person} a reply`;
      case "resolve":
        return "resolve it";
    }
  });
  return { when, ifs: ifs.join(" and "), thens: thens.join(", then ") };
}

const toneOf = (rule: Pick<AutomationRule, "enabled" | "mode">): Tone => (!rule.enabled ? "muted" : rule.mode === "live" ? "good" : "warn");

function ModeTag({ rule }: { rule: Pick<AutomationRule, "enabled" | "mode"> }) {
  if (!rule.enabled) return <StatusPill tone="muted">Off</StatusPill>;
  return rule.mode === "live" ? (
    <StatusPill tone="good" dot>
      Live
    </StatusPill>
  ) : (
    <StatusPill tone="warn" dot>
      Testing
    </StatusPill>
  );
}

/** One line of a rule's sentence: a quiet label on the left, the words on the right. */
function Clause({ label, children }: { label: string; children: string }) {
  return (
    <span className="flex gap-3">
      <span className={`${FIELD_LABEL} w-11 shrink-0 pt-[3px]`}>{label}</span>
      <span className="min-w-0 text-[14px] leading-relaxed text-ink">{children}</span>
    </span>
  );
}

export function AutomationSettings({ me, onError }: { me: Me; onError: (caught: unknown) => void }) {
  const [rules, setRules] = useState<AutomationRule[] | null>(null);
  const [options, setOptions] = useState<AutomationOptions>({ teams: [], members: [], applications: [], organizations: [] });
  // null: the list. "new": a blank rule. Otherwise the rule being edited.
  const [open, setOpen] = useState<AutomationRule | "new" | null>(null);
  const person = me.desk === "employee" ? "employee" : "customer";

  const load = useCallback(
    () =>
      api.automations().then((result) => {
        setRules(result.rules);
        setOptions(result.options);
      }, onError),
    [onError],
  );
  useEffect(() => {
    void load();
  }, [load]);

  if (open) {
    return (
      <RuleEditor
        rule={open === "new" ? null : open}
        options={options}
        person={person}
        onClose={() => {
          setOpen(null);
          void load();
        }}
        onError={onError}
      />
    );
  }

  const live = rules?.filter((rule) => rule.enabled && rule.mode === "live").length ?? 0;
  const testing = rules?.filter((rule) => rule.enabled && rule.mode === "test").length ?? 0;

  return (
    <>
      <PageHeading trail="Settings" title="Automation">
        Rules that act on requests by themselves. A new rule starts in testing: it records what it would have done and changes nothing, so
        you can watch it before you trust it.
      </PageHeading>

      {rules === null && <Loading />}
      {rules && (
        <section className={SETTINGS_CARD}>
          <CardHeader
            icon={Zap}
            tone="ink"
            title="Rules"
            description={
              rules.length === 0
                ? "None yet. Each rule says when it acts, on which requests, and what it does."
                : `${rules.length} ${rules.length === 1 ? "rule" : "rules"}: ${live} live, ${testing} testing.`
            }
            aside={
              <button onClick={() => setOpen("new")} className={primaryPill}>
                <Plus size={16} aria-hidden="true" />
                New rule
              </button>
            }
          />
          <CardSection>
            {rules.length === 0 ? (
              <EmptyState icon={Zap} tone="primary" title="No rules yet">
                Start with New rule. A common first one: when a request arrives about payment, move it to the payments queue.
              </EmptyState>
            ) : (
              <ul className="space-y-3">
                {rules.map((rule) => {
                  const said = phrases(rule, options, person);
                  return (
                    <li key={rule.id}>
                      <button
                        onClick={() => setOpen(rule)}
                        className="group flex w-full items-start gap-4 rounded-2xl border border-line bg-surface px-5 py-5 text-left transition-colors hover:border-line-strong hover:bg-canvas"
                      >
                        <IconTile icon={Zap} tone={toneOf(rule)} />
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-center gap-2">
                            <span className="text-[15px] font-semibold tracking-tight">{rule.name}</span>
                            <ModeTag rule={rule} />
                          </span>
                          <span className="mt-3 block space-y-1.5">
                            <Clause label="When">{said.when}</Clause>
                            {said.ifs && <Clause label="If">{said.ifs}</Clause>}
                            <Clause label="Then">{said.thens || "nothing yet"}</Clause>
                          </span>
                          <span className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-muted">
                            <span>
                              Last 7 days: {rule.mode === "test" ? `would have acted on ${rule.would_apply_7d}` : `acted on ${rule.applied_7d}`}
                              {rule.stopped_7d > 0 && `, stopped ${rule.stopped_7d} times by loop protection`}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>Saved {clockTime(rule.updated_at)}</span>
                          </span>
                        </span>
                        <ChevronRight size={18} className="mt-3 shrink-0 text-muted transition-colors group-hover:text-ink" aria-hidden="true" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </CardSection>
          <CardSection className="bg-stage">
            <p className="flex items-start gap-3 text-[13px] leading-relaxed text-muted">
              <ShieldCheck size={16} className="mt-0.5 shrink-0 text-ink" aria-hidden="true" />
              <span className="max-w-2xl">
                Loop protection is always on. A rule acts on the same request at most once an hour, and a request is acted on by rules at most ten
                times a day. An automatic reply is not counted as your team's reply: the request still waits on the team.
              </span>
            </p>
          </CardSection>
        </section>
      )}
    </>
  );
}

function RuleEditor(props: {
  rule: AutomationRule | null;
  options: AutomationOptions;
  person: string;
  onClose: () => void;
  onError: (caught: unknown) => void;
}) {
  const { rule, options, person } = props;
  const [name, setName] = useState(rule?.name ?? "");
  const [trigger, setTrigger] = useState<AutomationTrigger>(rule?.trigger ?? "request_created");
  const [waitHours, setWaitHours] = useState(rule?.wait_hours ?? 48);
  const [conditions, setConditions] = useState(rule?.conditions ?? {});
  const [actions, setActions] = useState<AutomationAction[]>(rule?.actions ?? []);
  const [mode, setMode] = useState<"test" | "live">(rule?.mode ?? "test");
  const [enabled, setEnabled] = useState(rule?.enabled ?? true);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [runs, setRuns] = useState<AutomationRun[] | null>(null);

  useEffect(() => {
    if (rule) api.automationRuns(rule.id).then((result) => setRuns(result.runs), () => setRuns([]));
  }, [rule]);

  const setCondition = (key: keyof AutomationRule["conditions"], value: string) =>
    setConditions((current) => {
      const next = { ...current };
      if (value) next[key] = value;
      else delete next[key];
      return next;
    });

  function addAction(type: AutomationAction["type"]) {
    const blank: Record<AutomationAction["type"], AutomationAction | null> = {
      set_queue: options.teams[0] ? { type: "set_queue", team_id: options.teams[0].id } : null,
      assign: options.members[0] ? { type: "assign", membership_id: options.members[0].id } : null,
      add_note: { type: "add_note", body: "" },
      send_reply: { type: "send_reply", body: "" },
      resolve: { type: "resolve", reason: "" },
    };
    const made = blank[type];
    if (!made) return toast.error(type === "set_queue" ? "Add a queue under Settings, Queues first." : "There is nobody to assign to.");
    setActions((current) => [...current, made]);
  }
  const changeAction = (index: number, next: AutomationAction) => setActions((current) => current.map((action, at) => (at === index ? next : action)));

  const complete =
    name.trim() &&
    actions.length > 0 &&
    actions.every((action) => (action.type === "add_note" || action.type === "send_reply" ? action.body.trim() : action.type === "resolve" ? action.reason.trim() : true));

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const body = {
        name: name.trim(),
        enabled,
        mode,
        trigger,
        wait_hours: trigger === "waiting_on_customer" ? waitHours : null,
        conditions: { ...conditions, ...(conditions.topic ? { topic: conditions.topic.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_") } : {}) },
        actions,
      };
      if (rule) await api.updateAutomation(rule.id, body);
      else await api.createAutomation(body);
      toast.success(mode === "live" && enabled ? "Saved. The rule is live." : enabled ? "Saved. The rule is testing: it changes nothing yet." : "Saved, switched off.");
      props.onClose();
    } catch (error) {
      props.onError(error);
      setBusy(false);
    }
  }

  async function remove() {
    if (!rule) return;
    setBusy(true);
    try {
      await api.deleteAutomation(rule.id);
      toast.success("Rule deleted.");
      props.onClose();
    } catch (error) {
      props.onError(error);
      setBusy(false);
    }
  }

  const deleting = rule ? (
    confirmDelete ? (
      <span className="flex flex-wrap items-center gap-2">
        <span className="text-[13px] text-ink">Delete this rule and its record?</span>
        <button type="button" disabled={busy} onClick={() => void remove()} className={darkPill}>
          Delete
        </button>
        <button type="button" onClick={() => setConfirmDelete(false)} className={pillButton}>
          Keep
        </button>
      </span>
    ) : (
      <button type="button" onClick={() => setConfirmDelete(true)} className={`${quietButton} -ml-2.5`}>
        <Trash2 size={13} aria-hidden="true" />
        Delete
      </button>
    )
  ) : (
    "A new rule starts in testing unless you choose Live, so you can watch what it would do first."
  );

  return (
    <>
      <FormPage
        back={{ label: "All rules", onClick: props.onClose }}
        icon={Zap}
        tone={rule ? toneOf({ enabled, mode }) : "primary"}
        title={rule ? rule.name : "New rule"}
        description="When something happens, and these are true, do that. Leave the conditions empty to act on every request."
        onSubmit={save}
        wide
        note={deleting}
        actions={
          <>
            <button type="button" onClick={props.onClose} className={pillButton}>
              Cancel
            </button>
            <button type="submit" disabled={busy || !complete} className={primaryPill}>
              {rule ? "Save rule" : "Add rule"}
            </button>
          </>
        }
      >
        <Field label="Name">
          <input
            className={`${fieldClass} h-11 text-[15px]`}
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Payment problems go to Payments"
            maxLength={120}
            required
          />
        </Field>

        <fieldset>
          <legend className={FIELD_LABEL}>When</legend>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <select aria-label="When" className={select} value={trigger} onChange={(event) => setTrigger(event.target.value as AutomationTrigger)}>
              <option value="request_created">A request arrives</option>
              <option value="customer_replied">The {person} replies</option>
              <option value="waiting_on_customer">The team has waited for the {person}</option>
            </select>
            {trigger === "waiting_on_customer" && (
              <label className="flex items-center gap-2 text-[14px] text-muted">
                for
                <input
                  type="number"
                  min={1}
                  max={2160}
                  aria-label="Hours"
                  className={`${fieldClass} w-24!`}
                  value={waitHours}
                  onChange={(event) => setWaitHours(Math.max(1, Math.min(2160, Number(event.target.value) || 1)))}
                />
                hours
              </label>
            )}
          </div>
        </fieldset>

        <fieldset>
          <legend className={FIELD_LABEL}>
            Only if <span className="ml-1 font-medium normal-case tracking-normal">(leave all empty to act on every request)</span>
          </legend>
          <div className="mt-3 grid gap-x-4 gap-y-5 sm:grid-cols-2">
            <Field label="Topic is">
              <input className={fieldClass} value={conditions.topic ?? ""} onChange={(event) => setCondition("topic", event.target.value)} placeholder="payment" />
            </Field>
            <Field label="Mentions any of">
              <input className={fieldClass} value={conditions.contains ?? ""} onChange={(event) => setCondition("contains", event.target.value)} placeholder="refund, charged twice" />
            </Field>
            {options.applications.length > 1 && (
              <Field label="Came from">
                <select className={`${select} w-full`} value={conditions.application_id ?? ""} onChange={(event) => setCondition("application_id", event.target.value)}>
                  <option value="">Any application</option>
                  {options.applications.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {options.organizations.length > 0 && (
              <Field label="Organization is">
                <select className={`${select} w-full`} value={conditions.organization_id ?? ""} onChange={(event) => setCondition("organization_id", event.target.value)}>
                  <option value="">Any or none</option>
                  {options.organizations.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {options.teams.length > 0 && (
              <Field label="Is in queue">
                <select className={`${select} w-full`} value={conditions.team_id ?? ""} onChange={(event) => setCondition("team_id", event.target.value)}>
                  <option value="">Any queue</option>
                  {options.teams.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </Field>
            )}
          </div>
        </fieldset>

        <div>
          <div className="flex items-baseline justify-between gap-3">
            <p className={FIELD_LABEL}>Then</p>
            {actions.length > 0 && <p className="text-xs text-muted">{actions.length} {actions.length === 1 ? "step" : "steps"}, in this order</p>}
          </div>
          {actions.length === 0 && <p className="mt-2 text-[13px] text-muted">Add at least one thing for the rule to do.</p>}
          <ol className="mt-2 space-y-2 empty:hidden">
            {actions.map((action, index) => (
              <li key={index} className="rounded-2xl border border-line bg-surface px-4 py-4">
                <div className="flex items-center gap-3">
                  <span className="w-5 text-center text-xs font-semibold tabular-nums text-muted">{index + 1}</span>
                  <IconTile icon={ACTION_ICON[action.type]} tone={action.type === "add_note" ? "warn" : "primary"} size="sm" />
                  <p className="min-w-0 flex-1 font-semibold">{ACTION_LABEL[action.type]}</p>
                  <button type="button" onClick={() => setActions((current) => current.filter((_, at) => at !== index))} className={quietButton} aria-label={`Remove step ${index + 1}`}>
                    <X size={14} aria-hidden="true" />
                    Remove
                  </button>
                </div>
                <div className="mt-3 sm:pl-20">
                    {action.type === "set_queue" && (
                      <select aria-label="Queue" className={`${select} w-full`} value={action.team_id} onChange={(event) => changeAction(index, { ...action, team_id: event.target.value })}>
                        {options.teams.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.name}
                          </option>
                        ))}
                      </select>
                    )}
                    {action.type === "assign" && (
                      <select aria-label="Person" className={`${select} w-full`} value={action.membership_id} onChange={(event) => changeAction(index, { ...action, membership_id: event.target.value })}>
                        {options.members.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.name}
                          </option>
                        ))}
                      </select>
                    )}
                    {(action.type === "add_note" || action.type === "send_reply") && (
                      <textarea
                        className={`${area} ${action.type === "add_note" ? "border-note-line bg-note" : ""}`}
                        rows={3}
                        maxLength={5000}
                        aria-label={action.type === "add_note" ? "Note" : "Reply"}
                        value={action.body}
                        onChange={(event) => changeAction(index, { ...action, body: event.target.value })}
                        placeholder={action.type === "add_note" ? "Only your team sees this." : `The ${person} gets this in their conversation and by email.`}
                      />
                    )}
                    {action.type === "resolve" && (
                      <input
                        className={fieldClass}
                        maxLength={500}
                        aria-label="Resolution reason"
                        value={action.reason}
                        onChange={(event) => changeAction(index, { ...action, reason: event.target.value })}
                        placeholder="The reason recorded, such as: No reply from customer"
                      />
                    )}
                  </div>
              </li>
            ))}
          </ol>
          {actions.length < 5 && (
            <label className="mt-2 flex cursor-pointer items-center gap-3 rounded-2xl border border-dashed border-line-strong px-3 py-2.5 text-muted transition-colors hover:border-ink hover:text-ink">
              <span className="grid size-7 place-items-center rounded-full bg-stage" aria-hidden="true">
                <Plus size={14} />
              </span>
              <select
                aria-label="Add a step"
                className="h-7 min-w-0 flex-1 cursor-pointer bg-transparent font-medium outline-none"
                value=""
                onChange={(event) => event.target.value && addAction(event.target.value as AutomationAction["type"])}
              >
                <option value="">{actions.length === 0 ? "Add the first step…" : "Add a step…"}</option>
                {(Object.keys(ACTION_LABEL) as AutomationAction["type"][]).map((type) => (
                  <option key={type} value={type}>
                    {ACTION_LABEL[type]}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        <div className="rounded-2xl border border-line px-5 py-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className={FIELD_LABEL}>Mode</p>
            <Segmented
              label="Mode"
              options={[
                ["test", "Testing"],
                ["live", "Live"],
              ]}
              value={mode}
              onChange={setMode}
            />
          </div>
          <p className="mt-3 text-[13px] leading-relaxed text-muted">
            {mode === "test"
              ? "Testing: the rule changes nothing. Each request it would have acted on is listed below, so you can check it picks the right ones."
              : "Live: the rule acts on requests. What it did to each one is listed below and written in the request's history."}
          </p>
          <div className="mt-4 border-t border-line pt-4">
            <ToggleRow title="Switched on" control={<Switch checked={enabled} label="Switched on" onChange={setEnabled} />} />
          </div>
        </div>

        <DryRun conditions={conditions} actions={actions} onError={props.onError} />
      </FormPage>

      {rule && (
        <section className={`${SETTINGS_CARD} mt-6 max-w-4xl`}>
          <CardHeader icon={Activity} tone="plain" title="What it has done" description="Each request it has matched, and what came of it." />
          <CardSection>
            {runs === null && <Loading />}
            {runs?.length === 0 && (
              <EmptyState icon={Activity} title="Nothing yet">
                It has not matched a request since it was made. Use Try it first above to see which requests it would pick up.
              </EmptyState>
            )}
            {runs && runs.length > 0 && (
              <ul className="space-y-2">
                {runs.map((run) => {
                  const failed = run.actions.filter((action) => action.done === false);
                  return (
                    <li key={run.id} className="overflow-hidden rounded-2xl border border-line bg-surface">
                      <a href={deskLink(`?ticket=${run.ticket_id}`)} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-3.5 transition-colors hover:bg-canvas">
                        <span className="shrink-0 rounded-md bg-stage px-1.5 py-0.5 font-mono text-[11px] text-muted">{run.reference}</span>
                        <span className="min-w-0 flex-1 basis-48 truncate font-semibold">{run.subject}</span>
                        <StatusPill tone={run.outcome === "applied" ? "good" : run.outcome === "would_apply" ? "warn" : "danger"} dot>
                          {run.outcome === "applied" ? "Acted" : run.outcome === "would_apply" ? "Would have acted" : "Stopped by loop protection"}
                        </StatusPill>
                        <span className="shrink-0 text-xs tabular-nums text-muted">{clockTime(run.created_at)}</span>
                      </a>
                      {failed.length > 0 && (
                        <div className="space-y-1 border-t border-line bg-danger-soft/40 px-4 py-2.5">
                          {failed.map((action, index) => (
                            <p key={index} className="text-[13px] text-danger">
                              Skipped “{ACTION_LABEL[action.type]}”: {action.why}
                            </p>
                          ))}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </CardSection>
        </section>
      )}
      {rule && <RuleHistory ruleId={rule.id} onRolledBack={props.onClose} onError={props.onError} />}
    </>
  );
}
