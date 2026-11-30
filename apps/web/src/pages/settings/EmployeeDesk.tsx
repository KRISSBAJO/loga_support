import { ArrowUpRight, BriefcaseBusiness, ClipboardList, FileUp, IdCard, Lock, Plus, Stamp, Trash2, TriangleAlert, Wrench } from "lucide-react";
import { Loading } from "../../components/Loading.tsx";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Dialog } from "../../components/Dialog.tsx";
import { Eyebrow, PageHeading } from "../../components/Rail.tsx";
import {
  api,
  ApiError,
  type AdminEmployee,
  type AdminService,
  type EmployeeDeskOverview,
  type Me,
  type ServiceField,
} from "../../lib/api.ts";
import { toast } from "../../lib/toast.tsx";
import { Avatar, fieldClass, pillButton, primaryPill, quietButton, Switch } from "../../lib/ui.tsx";
import { ConfirmButton } from "../Settings.tsx";
import { EmployeeImport } from "./EmployeeImport.tsx";

// Employee Support, as an administrator sets it up: what employees can ask for,
// who handles each thing, who the employees are and who approves for them.

const CARD = "rounded-3xl border border-line bg-surface shadow-card";
const FIELD_TYPES: { type: ServiceField["type"]; label: string }[] = [
  { type: "text", label: "Short answer" },
  { type: "textarea", label: "Long answer" },
  { type: "select", label: "Choice from a list" },
  { type: "date", label: "Date" },
  { type: "checkbox", label: "Yes / no" },
];

interface SectionProps {
  me: Me;
  onError: (caught: unknown) => void;
  /** The desk was turned on, so the signed-in person's own details have changed. */
  onChanged: () => void;
}

function useOverview(onError: (caught: unknown) => void) {
  const [overview, setOverview] = useState<EmployeeDeskOverview | null>(null);
  const load = useCallback(() => api.employeeDesk().then(setOverview, onError), [onError]);
  useEffect(() => {
    void load();
  }, [load]);
  return { overview, load };
}

const saveError = (caught: unknown) =>
  caught instanceof ApiError && [409, 422].includes(caught.status) ? caught.message : "That could not be saved. Please try again.";

/** Shown in place of either page until the desk exists. */
function TurnOn({ me, onDone, onError }: { me: Me; onDone: () => void; onError: (caught: unknown) => void }) {
  const [busy, setBusy] = useState(false);
  const points = [
    { icon: ClipboardList, title: "A service catalog", detail: "Employees pick what they need and answer the questions you set, so nothing arrives half-described." },
    { icon: Stamp, title: "Approvals", detail: "A request that needs a yes goes to the person's manager first. Work starts only once it is approved." },
    { icon: Lock, title: "A wall between the desks", detail: "Customer agents never see employee requests. A confidential case is seen only by the staff you name on it." },
  ];
  return (
    <section className={`${CARD} overflow-hidden`}>
      <div className="bg-stage px-7 py-9 sm:px-10 sm:py-11">
        <Eyebrow>Not turned on yet</Eyebrow>
        <h2 className="mt-3 max-w-xl text-3xl font-medium leading-[1.1] tracking-[-0.035em]">Support your own team from the same workspace</h2>
        <p className="mt-3 max-w-xl text-[15px] leading-relaxed text-muted">
          IT, HR and workplace requests from {me.workspace.name}'s own employees, on a desk of their own with its own portal.
        </p>
        <button
          className={`${primaryPill} mt-6 h-11 px-6`}
          disabled={busy || me.billing.paused}
          onClick={() => {
            setBusy(true);
            api.enableEmployeeDesk().then(
              () => {
                toast.success("Employee desk turned on", { detail: "It starts with three services you can change." });
                onDone();
              },
              (caught: unknown) => {
                setBusy(false);
                onError(caught);
              },
            );
          }}
        >
          {busy ? "Turning on…" : "Turn on the employee desk"}
        </button>
      </div>
      <ul className="grid gap-px bg-line sm:grid-cols-3">
        {points.map((point) => (
          <li key={point.title} className="bg-surface px-7 py-6">
            <point.icon size={18} aria-hidden="true" />
            <p className="mt-3 font-semibold tracking-tight">{point.title}</p>
            <p className="mt-1 leading-relaxed text-muted">{point.detail}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

function PortalCard({ url }: { url: string }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl bg-stage px-5 py-4">
      <div className="min-w-0 flex-1 basis-64">
        <Eyebrow>Employee portal</Eyebrow>
        <p className="mt-1 truncate font-mono text-[13px]">{url.replace(/^https?:\/\//, "")}</p>
      </div>
      <a href={url} target="_blank" rel="noreferrer" className={pillButton}>
        Open portal
        <ArrowUpRight size={15} aria-hidden="true" />
      </a>
    </div>
  );
}

// --- Services ---------------------------------------------------------------------------

export function ServicesSettings({ me, onError, onChanged }: SectionProps) {
  const { overview, load } = useOverview(onError);
  const [editing, setEditing] = useState<AdminService | "new" | null>(null);

  const live = overview?.services.filter((service) => !service.archived) ?? [];
  const archived = overview?.services.filter((service) => service.archived) ?? [];
  const nameOf = (id: string) => overview?.staff.find((member) => member.id === id)?.display_name ?? "Someone";

  return (
    <>
      <PageHeading trail={`${me.workspace.name} / Settings`} title="Services">
        What your employees can ask for, the questions each one asks, and the staff who handle it. A request is seen only by the people on
        its service.
      </PageHeading>

      {overview === null && <Loading />}
      {overview && !overview.enabled && (
        <TurnOn
          me={me}
          onError={onError}
          onDone={() => {
            void load();
            onChanged();
          }}
        />
      )}

      {editing && overview && (
        <ServiceDialog
          service={editing === "new" ? null : editing}
          overview={overview}
          onClose={() => setEditing(null)}
          onSaved={(message) => {
            setEditing(null);
            toast.success(message);
            void load();
          }}
        />
      )}

      {overview?.enabled && (
        <div className="space-y-6">
          <PortalCard url={overview.portal_url} />
          <section className={CARD}>
            <header className="flex flex-wrap items-center justify-between gap-3 px-6 py-5 sm:px-7">
              <div>
                <h2 className="text-xl font-medium tracking-tight">Catalog</h2>
                <p className="mt-0.5 text-muted">
                  {live.length} {live.length === 1 ? "service" : "services"}
                </p>
              </div>
              <button className={primaryPill} onClick={() => setEditing("new")}>
                <Plus size={15} aria-hidden="true" />
                New service
              </button>
            </header>
            <ul className="divide-y divide-line border-t border-line">
              {live.map((service) => (
                <li key={service.id} className="flex flex-wrap items-start gap-x-4 gap-y-3 px-6 py-5 sm:px-7">
                  <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-sunken">
                    {service.kind === "problem" ? <Wrench size={17} aria-hidden="true" /> : <BriefcaseBusiness size={17} aria-hidden="true" />}
                  </span>
                  <div className="min-w-0 flex-1 basis-64">
                    <p className="flex flex-wrap items-center gap-2 text-[15px] font-semibold tracking-tight">
                      {service.name}
                      {service.requires_approval && (
                        <span className="rounded-full bg-note px-2 py-0.5 text-[11px] font-semibold text-note-ink">Needs approval</span>
                      )}
                      {service.confidential && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-ink px-2 py-0.5 text-[11px] font-semibold text-white">
                          <Lock size={10} aria-hidden="true" />
                          Confidential
                        </span>
                      )}
                    </p>
                    {service.description && <p className="mt-0.5 leading-relaxed text-muted">{service.description}</p>}
                    <p className="mt-2 text-xs text-muted">
                      {service.fields.length} {service.fields.length === 1 ? "question" : "questions"}
                      {service.task_templates.length > 0 && ` · ${service.task_templates.length} steps`}
                    </p>
                    {service.staff_ids.length > 0 ? (
                      <p className="mt-2 flex flex-wrap items-center gap-1.5">
                        {service.staff_ids.map((id) => (
                          <span key={id} className="inline-flex items-center gap-1.5 rounded-full border border-line py-0.5 pl-0.5 pr-2.5 text-xs font-medium">
                            <Avatar name={nameOf(id)} size="sm" />
                            {nameOf(id)}
                          </span>
                        ))}
                      </p>
                    ) : (
                      <p className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-danger-soft px-2.5 py-1 text-xs font-medium text-danger">
                        <TriangleAlert size={13} aria-hidden="true" />
                        {service.confidential ? "Nobody handles this: its requests would be seen by no one." : "Nobody is named: only administrators see its requests."}
                      </p>
                    )}
                  </div>
                  <button className={pillButton} onClick={() => setEditing(service)}>
                    Edit
                  </button>
                </li>
              ))}
            </ul>
          </section>

          {archived.length > 0 && (
            <section className={CARD}>
              <div className="px-6 pt-6 sm:px-7">
                <Eyebrow>Archived</Eyebrow>
                <p className="mt-2 leading-relaxed text-muted">No longer offered. Requests already made stay as they are.</p>
              </div>
              <ul className="mt-3 divide-y divide-line border-t border-line">
                {archived.map((service) => (
                  <li key={service.id} className="flex items-center gap-4 px-6 py-4 text-muted sm:px-7">
                    <p className="min-w-0 flex-1 truncate font-medium">{service.name}</p>
                    <button
                      className={pillButton}
                      onClick={() =>
                        api.updateService(service.id, { archived: false }).then(() => {
                          toast.success(`${service.name} is offered again`);
                          void load();
                        }, onError)
                      }
                    >
                      Restore
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </>
  );
}

type DraftField = { label: string; type: ServiceField["type"]; required: boolean; options: string };

function ServiceDialog(props: {
  service: AdminService | null;
  overview: EmployeeDeskOverview;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const { service, overview } = props;
  const [name, setName] = useState(service?.name ?? "");
  const [description, setDescription] = useState(service?.description ?? "");
  const [kind, setKind] = useState<AdminService["kind"]>(service?.kind ?? "service");
  const [fields, setFields] = useState<DraftField[]>(
    service?.fields.map((field) => ({ label: field.label, type: field.type, required: field.required, options: (field.options ?? []).join(", ") })) ?? [
      { label: "What do you need?", type: "textarea", required: true, options: "" },
    ],
  );
  const [staffIds, setStaffIds] = useState<string[]>(service?.staff_ids ?? []);
  const [queueId, setQueueId] = useState(service?.team_id ?? "");
  const [approval, setApproval] = useState(service?.requires_approval ?? false);
  const [approverId, setApproverId] = useState(service?.default_approver_id ?? "");
  const [confidential, setConfidential] = useState(service?.confidential ?? false);
  const [steps, setSteps] = useState((service?.task_templates ?? []).join("\n"));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const staff = overview.staff.filter((member) => member.desks.includes("employee"));
  const others = overview.staff.length - staff.length;
  const setField = (index: number, change: Partial<DraftField>) =>
    setFields((current) => current.map((field, at) => (at === index ? { ...field, ...change } : field)));

  async function save(draft: Parameters<typeof api.updateService>[1], message: string) {
    setBusy(true);
    setError(null);
    try {
      if (service) await api.updateService(service.id, draft);
      else await api.createService(draft);
      props.onSaved(message);
    } catch (caught) {
      setError(saveError(caught));
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void save(
      {
        name: name.trim(),
        description: description.trim() || null,
        kind,
        fields: fields
          .filter((field) => field.label.trim())
          .map((field) => ({
            label: field.label.trim(),
            type: field.type,
            required: field.required,
            ...(field.type === "select" ? { options: field.options.split(",").map((option) => option.trim()).filter(Boolean) } : {}),
          })),
        staff_ids: staffIds,
        queue_id: queueId || null,
        requires_approval: approval && !confidential,
        default_approver_id: approval && !confidential ? approverId || null : null,
        confidential,
        tasks: steps.split("\n").map((step) => step.trim()).filter(Boolean),
      },
      service ? `${name.trim()} was updated.` : `${name.trim()} is now in the employee portal.`,
    );
  }

  return (
    <Dialog
      title={service ? `Edit ${service.name}` : "New service"}
      subtitle="What it asks, who handles it, and whether a manager must say yes first."
      icon={<ClipboardList size={20} aria-hidden="true" />}
      onClose={props.onClose}
      dismissable={!busy}
    >
      <form onSubmit={submit}>
        <label className="mt-6 block font-medium">
          Name
          <input
            autoFocus
            className={`${fieldClass} mt-2 h-12 font-normal`}
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="For example: Access to a system"
            maxLength={80}
            required
          />
        </label>
        <label className="mt-5 block font-medium">
          What employees see under it <span className="font-normal text-muted">(optional)</span>
          <input
            className={`${fieldClass} mt-2 h-12 font-normal`}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="One line that says when to pick this"
            maxLength={300}
          />
        </label>

        <fieldset className="mt-5">
          <legend className="font-medium">Where it appears in the portal</legend>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {(
              [
                { id: "service", label: "Request a service", detail: "Something they need" },
                { id: "problem", label: "Report a problem", detail: "Something that is broken" },
              ] as const
            ).map((option) => (
              <label
                key={option.id}
                className={`flex cursor-pointer items-start gap-3 rounded-xl border px-3.5 py-3 ${kind === option.id ? "border-ink bg-canvas" : "border-line hover:bg-canvas"}`}
              >
                <input type="radio" name="service-kind" className="mt-1 accent-ink" checked={kind === option.id} onChange={() => setKind(option.id)} />
                <span>
                  <span className="block font-medium">{option.label}</span>
                  <span className="block text-xs text-muted">{option.detail}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset className="mt-5">
          <legend className="font-medium">Questions on its form</legend>
          <div className="mt-2 space-y-2">
            {fields.map((field, index) => (
              <div key={index} className="rounded-xl border border-line p-2.5">
                <div className="flex items-center gap-2">
                  <input
                    aria-label={`Question ${index + 1}`}
                    className={`${fieldClass} min-w-0 flex-1`}
                    value={field.label}
                    onChange={(event) => setField(index, { label: event.target.value })}
                    placeholder="The question"
                    maxLength={120}
                  />
                  <button
                    type="button"
                    aria-label={`Remove question ${index + 1}`}
                    onClick={() => setFields((current) => current.filter((_, at) => at !== index))}
                    className="grid size-9 shrink-0 place-items-center rounded-lg text-muted hover:bg-ink/5 hover:text-danger"
                  >
                    <Trash2 size={15} aria-hidden="true" />
                  </button>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
                  <select
                    aria-label={`Answer type for question ${index + 1}`}
                    className="h-9 rounded-lg border border-line bg-surface px-2 text-sm"
                    value={field.type}
                    onChange={(event) => setField(index, { type: event.target.value as ServiceField["type"] })}
                  >
                    {FIELD_TYPES.map((option) => (
                      <option key={option.type} value={option.type}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                  <label className="flex items-center gap-2 text-muted">
                    <input type="checkbox" className="h-4 w-4 accent-ink" checked={field.required} onChange={(event) => setField(index, { required: event.target.checked })} />
                    Must be answered
                  </label>
                </div>
                {field.type === "select" && (
                  <input
                    aria-label={`Choices for question ${index + 1}`}
                    className={`${fieldClass} mt-2`}
                    value={field.options}
                    onChange={(event) => setField(index, { options: event.target.value })}
                    placeholder="The choices, separated by commas"
                  />
                )}
              </div>
            ))}
          </div>
          {fields.length < 20 && (
            <button type="button" className={`${quietButton} mt-2`} onClick={() => setFields((current) => [...current, { label: "", type: "text", required: false, options: "" }])}>
              <Plus size={14} aria-hidden="true" />
              Add a question
            </button>
          )}
        </fieldset>

        <fieldset className="mt-5">
          <legend className="font-medium">Who handles it</legend>
          <p className="mt-1 text-xs leading-relaxed text-muted">
            Only these people see its requests{confidential ? "." : ", along with administrators on the employee desk."}
          </p>
          {staff.length > 0 ? (
            <div className="quiet-scroll mt-2 max-h-44 space-y-1 overflow-y-auto rounded-xl border border-line p-1.5">
              {staff.map((member) => {
                const checked = staffIds.includes(member.id);
                return (
                  <label key={member.id} className={`flex cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2 ${checked ? "bg-canvas" : "hover:bg-canvas"}`}>
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-ink"
                      checked={checked}
                      onChange={(event) => setStaffIds((current) => (event.target.checked ? [...current, member.id] : current.filter((id) => id !== member.id)))}
                    />
                    <Avatar name={member.display_name} size="sm" />
                    <span className="min-w-0 flex-1 truncate">{member.display_name}</span>
                    <span className="text-xs text-muted">{member.role === "admin" ? "Administrator" : "Agent"}</span>
                  </label>
                );
              })}
            </div>
          ) : (
            <p className="mt-2 rounded-xl bg-canvas px-3.5 py-3 leading-relaxed text-muted">Nobody has the employee desk yet.</p>
          )}
          {others > 0 && (
            <p className="mt-2 text-xs leading-relaxed text-muted">
              {others} more {others === 1 ? "person is" : "people are"} on your team without the employee desk. Give it to them under People.
            </p>
          )}
        </fieldset>

        {overview.queues.length > 0 && (
          <label className="mt-5 block font-medium">
            Queue
            <select className={`${fieldClass} mt-2 h-12 font-normal`} value={queueId} onChange={(event) => setQueueId(event.target.value)}>
              <option value="">No queue</option>
              {overview.queues.map((queue) => (
                <option key={queue.id} value={queue.id}>
                  {queue.name}
                </option>
              ))}
            </select>
          </label>
        )}

        <div className="mt-5 space-y-2">
          <div className="flex items-start justify-between gap-4 rounded-2xl bg-canvas p-4">
            <div className="min-w-0">
              <p className="font-medium">Confidential</p>
              <p className="mt-0.5 leading-relaxed text-muted">
                Its requests are seen only by the people named above. Not other staff, and not administrators.
              </p>
            </div>
            <Switch checked={confidential} label="Confidential" onChange={setConfidential} />
          </div>
          <div className={`rounded-2xl bg-canvas p-4 ${confidential ? "opacity-60" : ""}`}>
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <p className="font-medium">Needs approval</p>
                <p className="mt-0.5 leading-relaxed text-muted">
                  {confidential
                    ? "A confidential request is not sent to a manager: they would see it."
                    : "The requester's manager decides before any work begins. They see the answers, not the conversation."}
                </p>
              </div>
              <Switch checked={approval && !confidential} label="Needs approval" onChange={(next) => !confidential && setApproval(next)} />
            </div>
            {approval && !confidential && (
              <label className="mt-3 block border-t border-line pt-3 text-xs text-muted">
                Who decides when the requester has no manager
                <select className={`${fieldClass} mt-1.5 font-medium text-ink`} value={approverId} onChange={(event) => setApproverId(event.target.value)}>
                  <option value="">Nobody (the request is refused)</option>
                  {overview.employees
                    .filter((employee) => employee.active)
                    .map((employee) => (
                      <option key={employee.id} value={employee.id}>
                        {employee.name ?? employee.email}
                      </option>
                    ))}
                </select>
              </label>
            )}
          </div>
        </div>

        <label className="mt-5 block font-medium">
          Steps to carry it out <span className="font-normal text-muted">(optional)</span>
          <textarea
            className={`${fieldClass} mt-2 h-auto resize-y py-2.5 font-normal leading-relaxed`}
            rows={3}
            value={steps}
            onChange={(event) => setSteps(event.target.value)}
            placeholder={"One per line, for example:\nOrder it\nSet it up\nHand it over"}
          />
          <span className="mt-1.5 block text-xs font-normal leading-relaxed text-muted">
            Added to each request as a checklist{approval && !confidential ? " once it is approved" : ""}.
          </span>
        </label>

        {error && (
          <p role="alert" className="mt-4 rounded-xl bg-danger-soft px-4 py-2.5 text-danger">
            {error}
          </p>
        )}
        <div className="mt-7 flex flex-wrap items-center justify-between gap-2">
          <div>
            {service && (
              <ConfirmButton
                label="Archive this service"
                question="Stop offering this service? Requests already made stay as they are."
                onConfirm={() => save({ archived: true }, `${service.name} is no longer offered.`)}
              />
            )}
          </div>
          <div className="flex gap-2">
            <button type="button" onClick={props.onClose} disabled={busy} className={`${pillButton} h-11 px-5`}>
              Cancel
            </button>
            <button type="submit" disabled={busy || !name.trim()} className={`${primaryPill} h-11 px-6`}>
              {busy ? "Saving…" : service ? "Save changes" : "Create service"}
            </button>
          </div>
        </div>
      </form>
    </Dialog>
  );
}

// --- Employees --------------------------------------------------------------------------

export function EmployeesSettings({ me, onError, onChanged }: SectionProps) {
  const { overview, load } = useOverview(onError);
  const [editing, setEditing] = useState<AdminEmployee | "new" | null>(null);
  const [importing, setImporting] = useState(false);

  const current = overview?.employees.filter((employee) => employee.active) ?? [];
  const left = overview?.employees.filter((employee) => !employee.active) ?? [];
  const nameOf = (id: string | null) => {
    const found = overview?.employees.find((employee) => employee.id === id);
    return found ? (found.name ?? found.email) : null;
  };

  if (importing && overview?.enabled) {
    return (
      <EmployeeImport
        onBack={() => setImporting(false)}
        onError={onError}
        onDone={(message) => {
          setImporting(false);
          toast.say(message);
          void load();
        }}
      />
    );
  }

  return (
    <>
      <PageHeading trail={`${me.workspace.name} / Settings`} title="Employees">
        The people who can sign in to the employee portal, and who approves for each of them. They sign in with a link sent to their work
        email: there is no password to manage.
      </PageHeading>

      {overview === null && <Loading />}
      {overview && !overview.enabled && (
        <TurnOn
          me={me}
          onError={onError}
          onDone={() => {
            void load();
            onChanged();
          }}
        />
      )}

      {editing && overview && (
        <EmployeeDialog
          employee={editing === "new" ? null : editing}
          employees={current}
          onClose={() => setEditing(null)}
          onSaved={(message) => {
            setEditing(null);
            toast.success(message);
            void load();
          }}
        />
      )}

      {overview?.enabled && (
        <div className="space-y-6">
          <PortalCard url={overview.portal_url} />
          <section className={CARD}>
            <header className="flex flex-wrap items-center justify-between gap-3 px-6 py-5 sm:px-7">
              <div>
                <h2 className="text-xl font-medium tracking-tight">Employees</h2>
                <p className="mt-0.5 text-muted">
                  {current.length} {current.length === 1 ? "person" : "people"}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button className={pillButton} onClick={() => setImporting(true)}>
                  <FileUp size={15} aria-hidden="true" />
                  Import a list
                </button>
                <button className={primaryPill} onClick={() => setEditing("new")}>
                  <Plus size={15} aria-hidden="true" />
                  Add employee
                </button>
              </div>
            </header>
            {current.length === 0 ? (
              <p className="border-t border-line px-6 py-10 text-center leading-relaxed text-muted sm:px-7">
                Nobody yet. Add the people who should be able to ask for help, starting with the managers who approve.
              </p>
            ) : (
              <ul className="divide-y divide-line border-t border-line">
                {current.map((employee) => (
                  <li key={employee.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-6 py-4 sm:px-7">
                    <Avatar name={employee.name ?? employee.email} />
                    <div className="min-w-0 flex-1 basis-48">
                      <p className="flex flex-wrap items-center gap-2 font-medium">
                        <span className="truncate">{employee.name ?? employee.email}</span>
                        {employee.department && (
                          <span className="rounded-md bg-sunken px-1.5 py-0.5 text-[11px] font-medium text-muted">{employee.department}</span>
                        )}
                      </p>
                      <p className="truncate text-xs text-muted">
                        {employee.email} · {nameOf(employee.manager_id) ? `Approved by ${nameOf(employee.manager_id)}` : "No manager set"}
                      </p>
                      {employee.delegate_id && employee.delegate_until && (
                        <p className="mt-0.5 truncate text-xs font-medium text-note-ink">
                          Away: {nameOf(employee.delegate_id)} decides their approvals until {longDay(employee.delegate_until)}
                        </p>
                      )}
                    </div>
                    <button className={pillButton} onClick={() => setEditing(employee)}>
                      Edit
                    </button>
                    <ConfirmButton
                      label="Remove"
                      question={`Remove ${employee.name ?? employee.email}? They are signed out of the portal at once. Their requests are kept.`}
                      onConfirm={() =>
                        api.updateEmployee(employee.id, { active: false }).then(() => {
                          toast.say(`${employee.name ?? employee.email} can no longer sign in.`);
                          void load();
                        }, onError)
                      }
                    />
                  </li>
                ))}
              </ul>
            )}
          </section>

          {left.length > 0 && (
            <section className={CARD}>
              <div className="px-6 pt-6 sm:px-7">
                <Eyebrow>Removed</Eyebrow>
              </div>
              <ul className="mt-3 divide-y divide-line border-t border-line">
                {left.map((employee) => (
                  <li key={employee.id} className="flex items-center gap-4 px-6 py-4 text-muted sm:px-7">
                    <Avatar name={employee.name ?? employee.email} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium">{employee.name ?? employee.email}</p>
                      <p className="truncate text-xs">{employee.email}</p>
                    </div>
                    <button
                      className={pillButton}
                      onClick={() =>
                        api.updateEmployee(employee.id, { active: true }).then(() => {
                          toast.say(`${employee.name ?? employee.email} can sign in again.`);
                          void load();
                        }, onError)
                      }
                    >
                      Restore
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </>
  );
}

const longDay = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "long" });
const today = () => new Date().toISOString().slice(0, 10);

function EmployeeDialog(props: { employee: AdminEmployee | null; employees: AdminEmployee[]; onClose: () => void; onSaved: (message: string) => void }) {
  const { employee } = props;
  const [name, setName] = useState(employee?.name ?? "");
  const [email, setEmail] = useState(employee?.email ?? "");
  const [department, setDepartment] = useState(employee?.department ?? "");
  const [managerId, setManagerId] = useState(employee?.manager_id ?? "");
  const [delegateId, setDelegateId] = useState(employee?.delegate_id ?? "");
  const [delegateUntil, setDelegateUntil] = useState(employee?.delegate_until ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const details = { name: name.trim(), department: department.trim() || null, manager_id: managerId || null };
    try {
      if (employee) {
        await api.updateEmployee(employee.id, details);
        if (delegateId !== (employee.delegate_id ?? "") || (delegateId && delegateUntil !== (employee.delegate_until ?? ""))) {
          await api.setEmployeeDelegation(employee.id, delegateId || null, delegateId ? delegateUntil : null);
        }
      } else await api.addEmployee({ ...details, email: email.trim() });
      props.onSaved(employee ? `${details.name} was updated.` : `${details.name} can now sign in to the employee portal.`);
    } catch (caught) {
      setError(saveError(caught));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={employee ? `Edit ${employee.name ?? employee.email}` : "Add an employee"}
      subtitle="They sign in with a link sent to this address."
      icon={<IdCard size={20} aria-hidden="true" />}
      onClose={props.onClose}
      dismissable={!busy}
    >
      <form onSubmit={submit}>
        <label className="mt-6 block font-medium">
          Name
          <input autoFocus className={`${fieldClass} mt-2 h-12 font-normal`} value={name} onChange={(event) => setName(event.target.value)} maxLength={120} required />
        </label>
        <label className="mt-5 block font-medium">
          Work email
          <input
            type="email"
            className={`${fieldClass} mt-2 h-12 font-normal disabled:bg-canvas disabled:text-muted`}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="name@yourcompany.com"
            disabled={employee !== null}
            required
          />
        </label>
        <label className="mt-5 block font-medium">
          Department <span className="font-normal text-muted">(optional)</span>
          <input
            className={`${fieldClass} mt-2 h-12 font-normal`}
            value={department}
            onChange={(event) => setDepartment(event.target.value)}
            placeholder="For example: Operations"
            maxLength={80}
          />
        </label>
        <label className="mt-5 block font-medium">
          Manager
          <select className={`${fieldClass} mt-2 h-12 font-normal`} value={managerId} onChange={(event) => setManagerId(event.target.value)}>
            <option value="">No manager</option>
            {props.employees
              .filter((other) => other.id !== employee?.id)
              .map((other) => (
                <option key={other.id} value={other.id}>
                  {other.name ?? other.email}
                </option>
              ))}
          </select>
          <span className="mt-1.5 block text-xs font-normal leading-relaxed text-muted">Approves this person's requests when a service needs approval.</span>
        </label>
        {employee && (
          <fieldset className="mt-5">
            <legend className="font-medium">
              While they are away <span className="font-normal text-muted">(optional)</span>
            </legend>
            <div className="mt-2 flex flex-wrap gap-2">
              <select
                aria-label="Who decides their approvals"
                className={`${fieldClass} h-12 min-w-0 flex-1 basis-48 font-normal`}
                value={delegateId}
                onChange={(event) => {
                  setDelegateId(event.target.value);
                  if (event.target.value && !delegateUntil) setDelegateUntil(today());
                }}
              >
                <option value="">They decide their own approvals</option>
                {props.employees
                  .filter((other) => other.id !== employee.id)
                  .map((other) => (
                    <option key={other.id} value={other.id}>
                      {other.name ?? other.email} decides for them
                    </option>
                  ))}
              </select>
              {delegateId && (
                <input
                  type="date"
                  aria-label="Until"
                  className={`${fieldClass} h-12 w-auto! font-normal`}
                  value={delegateUntil}
                  min={today()}
                  onChange={(event) => setDelegateUntil(event.target.value)}
                  required
                />
              )}
            </div>
            <span className="mt-1.5 block text-xs font-normal leading-relaxed text-muted">
              Requests waiting for their approval, and new ones, go to the colleague until the end of that day. They can also set this
              themselves in the employee portal.
            </span>
          </fieldset>
        )}

        {error && (
          <p role="alert" className="mt-4 rounded-xl bg-danger-soft px-4 py-2.5 text-danger">
            {error}
          </p>
        )}
        <div className="mt-7 flex justify-end gap-2">
          <button type="button" onClick={props.onClose} disabled={busy} className={`${pillButton} h-11 px-5`}>
            Cancel
          </button>
          <button type="submit" disabled={busy || !name.trim() || !email.trim()} className={`${primaryPill} h-11 px-6`}>
            {busy ? "Saving…" : employee ? "Save changes" : "Add employee"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
