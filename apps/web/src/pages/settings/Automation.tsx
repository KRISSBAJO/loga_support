import { ArrowLeft, Plus, Trash2, X, Zap } from "lucide-react";
import { Loading } from "../../components/Loading.tsx";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { PageHeading } from "../../components/Rail.tsx";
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

// Rules that act on requests by themselves: "when this happens, if these are
// true, do that". A new rule starts in test mode, where it only records what
// it would have done.

const CARD = "rounded-3xl border border-line bg-surface shadow-card";
const select = "h-10 rounded-xl border border-line bg-surface px-3 text-sm font-medium";
const area = "w-full resize-y rounded-xl border border-line bg-surface px-3 py-2.5 leading-relaxed placeholder:text-muted";

const ACTION_LABEL: Record<AutomationAction["type"], string> = {
  set_queue: "Move to a queue",
  assign: "Assign to a person",
  add_note: "Add a team-only note",
  send_reply: "Send a reply",
  resolve: "Resolve the request",
};

const nameOf = (list: { id: string; name: string }[], id: string) => list.find((item) => item.id === id)?.name ?? "something that no longer exists";

/** A rule in a sentence, as it would be said aloud. */
function sentence(rule: Pick<AutomationRule, "trigger" | "wait_hours" | "conditions" | "actions">, options: AutomationOptions, person: string): string {
  const when =
    rule.trigger === "request_created"
      ? "When a request arrives"
      : rule.trigger === "customer_replied"
        ? `When the ${person} replies`
        : `When the team has waited ${rule.wait_hours} ${rule.wait_hours === 1 ? "hour" : "hours"} for the ${person}`;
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
  return `${when}${ifs.length ? `, if ${ifs.join(" and ")}` : ""}: ${thens.join(", then ")}.`;
}

function ModeTag({ rule }: { rule: Pick<AutomationRule, "enabled" | "mode"> }) {
  if (!rule.enabled) return <span className="rounded-full bg-sunken px-2 py-0.5 text-[11px] font-semibold text-muted">Off</span>;
  return rule.mode === "live" ? (
    <span className="rounded-full bg-verified-soft px-2 py-0.5 text-[11px] font-semibold text-verified">Live</span>
  ) : (
    <span className="rounded-full bg-note px-2 py-0.5 text-[11px] font-semibold text-note-ink">Testing</span>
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

  return (
    <>
      <PageHeading trail="Settings" title="Automation">
        Rules that act on requests by themselves. A new rule starts in testing: it records what it would have done and changes nothing, so
        you can watch it before you trust it.
      </PageHeading>

      <button onClick={() => setOpen("new")} className={`${primaryPill} mb-6`}>
        <Plus size={16} aria-hidden="true" />
        New rule
      </button>

      {rules === null && <Loading />}
      {rules?.length === 0 && (
        <p className="rounded-3xl border border-dashed border-line-strong px-6 py-12 text-center leading-relaxed text-muted">
          No rules yet. A common first one: when a request arrives about payment, move it to the payments queue.
        </p>
      )}
      {rules && rules.length > 0 && (
        <ul className="space-y-3">
          {rules.map((rule) => (
            <li key={rule.id}>
              <button onClick={() => setOpen(rule)} className={`${CARD} flex w-full items-start gap-4 px-5 py-4 text-left transition-colors hover:border-line-strong`}>
                <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-stage">
                  <Zap size={17} aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="text-[15px] font-semibold tracking-tight">{rule.name}</span>
                    <ModeTag rule={rule} />
                  </span>
                  <span className="mt-1 block leading-relaxed text-muted">{sentence(rule, options, person)}</span>
                  <span className="mt-2 block text-xs text-muted">
                    Last 7 days: {rule.mode === "test" ? `would have acted on ${rule.would_apply_7d}` : `acted on ${rule.applied_7d}`}
                    {rule.stopped_7d > 0 && `, stopped ${rule.stopped_7d} times by loop protection`}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      <p className="mt-6 max-w-2xl text-xs leading-relaxed text-muted">
        Loop protection is always on. A rule acts on the same request at most once an hour, and a request is acted on by rules at most ten
        times a day. An automatic reply is not counted as your team's reply: the request still waits on the team.
      </p>
    </>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="text-xs font-medium text-muted">{label}</span>
      <span className="mt-1.5 block">{children}</span>
    </label>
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

  return (
    <form onSubmit={save}>
      <button type="button" onClick={props.onClose} className={`${pillButton} mb-6`}>
        <ArrowLeft size={15} aria-hidden="true" />
        All rules
      </button>
      <h1 className="mb-6 text-[2rem] font-medium leading-tight tracking-[-0.035em]">{rule ? rule.name : "New rule"}</h1>

      <section className={`${CARD} space-y-6 px-6 py-6`}>
        <Field label="Name">
          <input className={fieldClass} value={name} onChange={(event) => setName(event.target.value)} placeholder="Payment problems go to Payments" maxLength={120} required />
        </Field>

        <div>
          <h2 className="font-semibold">When</h2>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <select aria-label="When" className={select} value={trigger} onChange={(event) => setTrigger(event.target.value as AutomationTrigger)}>
              <option value="request_created">A request arrives</option>
              <option value="customer_replied">The {person} replies</option>
              <option value="waiting_on_customer">The team has waited for the {person}</option>
            </select>
            {trigger === "waiting_on_customer" && (
              <label className="flex items-center gap-2 text-muted">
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
        </div>

        <div>
          <h2 className="font-semibold">
            Only if <span className="font-normal text-muted">(leave all empty to act on every request)</span>
          </h2>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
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
        </div>

        <div>
          <h2 className="font-semibold">Then</h2>
          {actions.length === 0 && <p className="mt-2 text-muted">Add at least one thing for the rule to do.</p>}
          <ol className="mt-2 space-y-3">
            {actions.map((action, index) => (
              <li key={index} className="rounded-2xl border border-line p-4">
                <div className="flex items-center justify-between gap-3">
                  <p className="font-medium">
                    {index + 1}. {ACTION_LABEL[action.type]}
                  </p>
                  <button type="button" onClick={() => setActions((current) => current.filter((_, at) => at !== index))} className={quietButton} aria-label={`Remove step ${index + 1}`}>
                    <X size={14} aria-hidden="true" />
                    Remove
                  </button>
                </div>
                <div className="mt-3">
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
            <select
              aria-label="Add a step"
              className={`${select} mt-3`}
              value=""
              onChange={(event) => event.target.value && addAction(event.target.value as AutomationAction["type"])}
            >
              <option value="">Add a step…</option>
              {(Object.keys(ACTION_LABEL) as AutomationAction["type"][]).map((type) => (
                <option key={type} value={type}>
                  {ACTION_LABEL[type]}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="rounded-2xl bg-canvas p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div role="radiogroup" aria-label="Mode" className="inline-flex rounded-xl bg-sunken p-1">
              {(["test", "live"] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  role="radio"
                  aria-checked={mode === option}
                  onClick={() => setMode(option)}
                  className={`rounded-lg px-3.5 py-1.5 font-medium transition-colors ${mode === option ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink"}`}
                >
                  {option === "test" ? "Testing" : "Live"}
                </button>
              ))}
            </div>
            <label className="flex items-center gap-3 font-medium">
              Switched on
              <Switch checked={enabled} label="Switched on" onChange={setEnabled} />
            </label>
          </div>
          <p className="mt-3 text-xs leading-relaxed text-muted">
            {mode === "test"
              ? "Testing: the rule changes nothing. Each request it would have acted on is listed below, so you can check it picks the right ones."
              : "Live: the rule acts on requests. What it did to each one is listed below and written in the request's history."}
          </p>
        </div>

        <DryRun conditions={conditions} actions={actions} onError={props.onError} />

        <div className="flex flex-wrap items-center gap-2">
          <button type="submit" disabled={busy || !complete} className={primaryPill}>
            {rule ? "Save rule" : "Add rule"}
          </button>
          <button type="button" onClick={props.onClose} className={pillButton}>
            Cancel
          </button>
          {rule && (
            <span className="ml-auto flex items-center gap-2">
              {confirmDelete ? (
                <>
                  <span className="text-xs text-muted">Delete this rule and its record?</span>
                  <button type="button" disabled={busy} onClick={() => void remove()} className={darkPill}>
                    Delete
                  </button>
                  <button type="button" onClick={() => setConfirmDelete(false)} className={pillButton}>
                    Keep
                  </button>
                </>
              ) : (
                <button type="button" onClick={() => setConfirmDelete(true)} className={quietButton}>
                  <Trash2 size={13} aria-hidden="true" />
                  Delete
                </button>
              )}
            </span>
          )}
        </div>
      </section>

      {rule && (
        <section className="mt-8">
          <h2 className="text-lg font-medium tracking-tight">What it has done</h2>
          {runs === null && <Loading />}
          {runs?.length === 0 && <p className="mt-3 text-muted">Nothing yet. It has not matched a request since it was made.</p>}
          {runs && runs.length > 0 && (
            <ul className="mt-4 overflow-hidden rounded-3xl border border-line">
              {runs.map((run) => {
                const failed = run.actions.filter((action) => action.done === false);
                return (
                  <li key={run.id} className="border-t border-line px-5 py-3 first:border-t-0">
                    <a href={`/?ticket=${run.ticket_id}`} className="flex items-baseline gap-3 hover:underline">
                      <span className="shrink-0 font-mono text-xs text-muted">{run.reference}</span>
                      <span className="min-w-0 flex-1 truncate font-medium">{run.subject}</span>
                      <span
                        className={`shrink-0 text-xs font-semibold ${
                          run.outcome === "applied" ? "text-verified" : run.outcome === "would_apply" ? "text-note-ink" : "text-danger"
                        }`}
                      >
                        {run.outcome === "applied" ? "Acted" : run.outcome === "would_apply" ? "Would have acted" : "Stopped by loop protection"}
                      </span>
                      <span className="shrink-0 text-xs tabular-nums text-muted">{clockTime(run.created_at)}</span>
                    </a>
                    {failed.map((action, index) => (
                      <p key={index} className="mt-1 text-xs text-danger">
                        Skipped “{ACTION_LABEL[action.type]}”: {action.why}
                      </p>
                    ))}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
      {rule && <RuleHistory ruleId={rule.id} onRolledBack={props.onClose} onError={props.onError} />}
    </form>
  );
}
