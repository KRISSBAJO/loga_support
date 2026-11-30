import {
  Archive,
  ArrowUpRight,
  BriefcaseBusiness,
  ClipboardList,
  FileUp,
  Globe,
  IdCard,
  Lock,
  Plus,
  Stamp,
  Trash2,
  TriangleAlert,
  UserMinus,
  Users,
  Wrench,
} from "lucide-react";
import { Loading } from "../../components/Loading.tsx";
import { useCallback, useEffect, useState, type FormEvent } from "react";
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
import {
  CardHeader,
  CardSection,
  EmptyState,
  FIELD_LABEL,
  Field,
  FormPage,
  IconTile,
  SETTINGS_CARD,
  StatusPill,
  ToggleRow,
} from "../../components/SettingsKit.tsx";
import { ConfirmButton } from "../Settings.tsx";
import { EmployeeImport } from "./EmployeeImport.tsx";

// Employee Support, as an administrator sets it up: what employees can ask for,
// who handles each thing, who the employees are and who approves for them.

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

/** An error inside a form, above its footer. */
function FormError({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <p role="alert" className="flex items-start gap-2.5 rounded-2xl bg-danger-soft px-4 py-3 text-[13px] font-medium text-danger">
      <TriangleAlert size={16} className="mt-px shrink-0" aria-hidden="true" />
      {error}
    </p>
  );
}

/** Shown in place of either page until the desk exists. */
function TurnOn({ me, onDone, onError }: { me: Me; onDone: () => void; onError: (caught: unknown) => void }) {
  const [busy, setBusy] = useState(false);
  const points = [
    { icon: ClipboardList, title: "A service catalog", detail: "Employees pick what they need and answer the questions you set, so nothing arrives half-described." },
    { icon: Stamp, title: "Approvals", detail: "A request that needs a yes goes to the person's manager first. Work starts only once it is approved." },
    { icon: Lock, title: "A wall between the desks", detail: "Customer agents never see employee requests. A confidential case is seen only by the staff you name on it." },
  ];
  return (
    <section className={SETTINGS_CARD}>
      <div className="bg-stage px-7 py-10 sm:px-10 sm:py-12">
        <Eyebrow>Not turned on yet</Eyebrow>
        <h2 className="mt-3 max-w-xl text-3xl font-semibold leading-[1.1] tracking-[-0.035em]">Support your own team from the same workspace</h2>
        <p className="mt-3 max-w-xl text-[15px] leading-relaxed text-muted">
          IT, HR and workplace requests from {me.workspace.name}'s own employees, on a desk of their own with its own portal.
        </p>
        <button
          className={`${primaryPill} mt-7 h-11 px-6`}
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
      <ul className="grid gap-px border-t border-line bg-line sm:grid-cols-3">
        {points.map((point) => (
          <li key={point.title} className="bg-surface px-7 py-7">
            <IconTile icon={point.icon} size="sm" />
            <p className="mt-4 font-semibold tracking-tight">{point.title}</p>
            <p className="mt-1 text-[14px] leading-relaxed text-muted">{point.detail}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

function PortalCard({ url }: { url: string }) {
  return (
    <section className={SETTINGS_CARD}>
      <CardHeader
        icon={Globe}
        tone="ink"
        title="Employee portal"
        description={<span className="block truncate font-mono text-[13px] text-ink">{url.replace(/^https?:\/\//, "")}</span>}
        aside={
          <a href={url} target="_blank" rel="noreferrer" className={pillButton}>
            Open portal
            <ArrowUpRight size={15} aria-hidden="true" />
          </a>
        }
      />
    </section>
  );
}

// --- Services ---------------------------------------------------------------------------

export function ServicesSettings({ me, onError, onChanged }: SectionProps) {
  const { overview, load } = useOverview(onError);
  const [editing, setEditing] = useState<AdminService | "new" | null>(null);

  const live = overview?.services.filter((service) => !service.archived) ?? [];
  const archived = overview?.services.filter((service) => service.archived) ?? [];
  const nameOf = (id: string) => overview?.staff.find((member) => member.id === id)?.display_name ?? "Someone";

  // Making or changing a service opens on its own page, with a way back.
  if (editing && overview) {
    return (
      <ServiceForm
        service={editing === "new" ? null : editing}
        overview={overview}
        onClose={() => setEditing(null)}
        onSaved={(message) => {
          setEditing(null);
          toast.success(message);
          void load();
        }}
      />
    );
  }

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

      {overview?.enabled && (
        <div className="space-y-6">
          <PortalCard url={overview.portal_url} />
          <section className={SETTINGS_CARD}>
            <CardHeader
              icon={ClipboardList}
              title="Catalog"
              description={`${live.length} ${live.length === 1 ? "service" : "services"} offered in the employee portal.`}
              aside={
                <button className={primaryPill} onClick={() => setEditing("new")}>
                  <Plus size={15} aria-hidden="true" />
                  New service
                </button>
              }
            />
            {live.length === 0 ? (
              <CardSection>
                <EmptyState icon={ClipboardList} title="Nothing offered yet">
                  Add a service for each thing employees ask for, such as a new laptop or access to a system.
                </EmptyState>
              </CardSection>
            ) : (
              <ul className="divide-y divide-line border-t border-line">
                {live.map((service) => (
                  <li key={service.id} className="flex flex-wrap items-start gap-x-4 gap-y-3 px-6 py-6 sm:px-7">
                    <IconTile icon={service.kind === "problem" ? Wrench : BriefcaseBusiness} tone={service.kind === "problem" ? "warn" : "primary"} />
                    <div className="min-w-0 flex-1 basis-64">
                      <p className="flex flex-wrap items-center gap-2 text-[15px] font-semibold tracking-tight">
                        {service.name}
                        {service.requires_approval && <StatusPill tone="warn">Needs approval</StatusPill>}
                        {service.confidential && (
                          <StatusPill tone="ink">
                            <Lock size={10} aria-hidden="true" />
                            Confidential
                          </StatusPill>
                        )}
                      </p>
                      <p className="mt-0.5 text-[13px] text-muted">
                        {service.kind === "problem" ? "Report a problem" : "Request a service"} · {service.fields.length}{" "}
                        {service.fields.length === 1 ? "question" : "questions"}
                        {service.task_templates.length > 0 && ` · ${service.task_templates.length} steps`}
                      </p>
                      {service.description && <p className="mt-2 text-[14px] leading-relaxed text-muted">{service.description}</p>}
                      {service.staff_ids.length > 0 ? (
                        <p className="mt-3 flex flex-wrap items-center gap-1.5">
                          {service.staff_ids.map((id) => (
                            <span key={id} className="inline-flex items-center gap-1.5 rounded-full border border-line py-0.5 pl-0.5 pr-2.5 text-xs font-medium">
                              <Avatar name={nameOf(id)} size="sm" />
                              {nameOf(id)}
                            </span>
                          ))}
                        </p>
                      ) : (
                        <p className="mt-3 inline-flex items-center gap-2 rounded-xl bg-danger-soft px-3 py-1.5 text-[13px] font-medium text-danger">
                          <TriangleAlert size={14} aria-hidden="true" />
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
            )}
          </section>

          {archived.length > 0 && (
            <section className={SETTINGS_CARD}>
              <CardHeader icon={Archive} tone="muted" title="Archived" description="No longer offered. Requests already made stay as they are." />
              <ul className="divide-y divide-line border-t border-line">
                {archived.map((service) => (
                  <li key={service.id} className="flex items-center gap-4 px-6 py-4 sm:px-7">
                    <IconTile icon={service.kind === "problem" ? Wrench : BriefcaseBusiness} tone="muted" size="sm" />
                    <p className="min-w-0 flex-1 truncate font-semibold text-muted">{service.name}</p>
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

function ServiceForm(props: {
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
    <FormPage
      back={{ label: "Services", onClick: () => !busy && props.onClose() }}
      icon={ClipboardList}
      title={service ? `Edit ${service.name}` : "New service"}
      description="What it asks, who handles it, and whether a manager must say yes first."
      onSubmit={submit}
      wide
      note={
        service ? (
          <ConfirmButton
            label="Archive this service"
            question="Stop offering this service? Requests already made stay as they are."
            onConfirm={() => save({ archived: true }, `${service.name} is no longer offered.`)}
          />
        ) : (
          "It appears in the employee portal as soon as it is created."
        )
      }
      actions={
        <>
          <button type="button" onClick={props.onClose} disabled={busy} className={pillButton}>
            Cancel
          </button>
          <button type="submit" disabled={busy || !name.trim()} className={primaryPill}>
            {busy ? "Saving…" : service ? "Save changes" : "Create service"}
          </button>
        </>
      }
    >
      <div className="grid gap-6 sm:grid-cols-2">
        <Field label="Name">
          <input
            autoFocus
            className={`${fieldClass} h-11 text-[15px]`}
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="For example: Access to a system"
            maxLength={80}
            required
          />
        </Field>
        <Field label="What employees see under it" optional>
          <input
            className={`${fieldClass} h-11 text-[15px]`}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="One line that says when to pick this"
            maxLength={300}
          />
        </Field>
      </div>

      <fieldset>
        <legend className={FIELD_LABEL}>Where it appears in the portal</legend>
        <div className="mt-2.5 grid gap-2.5 sm:grid-cols-2">
          {(
            [
              { id: "service", label: "Request a service", detail: "Something they need", icon: BriefcaseBusiness },
              { id: "problem", label: "Report a problem", detail: "Something that is broken", icon: Wrench },
            ] as const
          ).map((option) => (
            <label
              key={option.id}
              className={`flex cursor-pointer items-center gap-3.5 rounded-2xl border px-4 py-3.5 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ink/30 ${kind === option.id ? "border-ink bg-stage" : "border-line hover:bg-stage"}`}
            >
              <input type="radio" name="service-kind" className="sr-only" checked={kind === option.id} onChange={() => setKind(option.id)} />
              <IconTile icon={option.icon} tone={kind === option.id ? "ink" : "plain"} size="sm" />
              <span className="min-w-0">
                <span className="block font-semibold">{option.label}</span>
                <span className="block text-[13px] text-muted">{option.detail}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset>
        <legend className={FIELD_LABEL}>Questions on its form</legend>
        <ol className="mt-2.5 space-y-2.5">
          {fields.map((field, index) => (
            <li key={index} className="rounded-2xl border border-line bg-surface px-4 py-3.5">
              <div className="flex items-center gap-3">
                <span className="w-5 text-center text-xs font-semibold text-muted" aria-hidden="true">
                  {index + 1}
                </span>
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
                  className="grid size-9 shrink-0 place-items-center rounded-full text-muted transition-colors hover:bg-ink/5 hover:text-danger"
                >
                  <Trash2 size={15} aria-hidden="true" />
                </button>
              </div>
              <div className="mt-2.5 flex flex-wrap items-center gap-x-5 gap-y-2 pl-8">
                <select
                  aria-label={`Answer type for question ${index + 1}`}
                  className="h-9 rounded-full border border-line bg-surface px-3 text-[13px] font-medium"
                  value={field.type}
                  onChange={(event) => setField(index, { type: event.target.value as ServiceField["type"] })}
                >
                  {FIELD_TYPES.map((option) => (
                    <option key={option.type} value={option.type}>
                      {option.label}
                    </option>
                  ))}
                </select>
                <label className="flex cursor-pointer items-center gap-2 text-[13px] text-muted">
                  <input type="checkbox" className="h-4 w-4 accent-ink" checked={field.required} onChange={(event) => setField(index, { required: event.target.checked })} />
                  Must be answered
                </label>
              </div>
              {field.type === "select" && (
                <div className="mt-2.5 pl-8">
                  <input
                    aria-label={`Choices for question ${index + 1}`}
                    className={fieldClass}
                    value={field.options}
                    onChange={(event) => setField(index, { options: event.target.value })}
                    placeholder="The choices, separated by commas"
                  />
                </div>
              )}
            </li>
          ))}
        </ol>
        {fields.length < 20 && (
          <button type="button" className={`${quietButton} mt-2`} onClick={() => setFields((current) => [...current, { label: "", type: "text", required: false, options: "" }])}>
            <Plus size={14} aria-hidden="true" />
            Add a question
          </button>
        )}
      </fieldset>

      <fieldset>
        <legend className={FIELD_LABEL}>Who handles it</legend>
        <p className="mt-1.5 text-[13px] leading-relaxed text-muted">
          Only these people see its requests{confidential ? "." : ", along with administrators on the employee desk."}
        </p>
        {staff.length > 0 ? (
          <div className="quiet-scroll mt-2.5 max-h-60 divide-y divide-line overflow-y-auto rounded-2xl border border-line">
            {staff.map((member) => {
              const checked = staffIds.includes(member.id);
              return (
                <label key={member.id} className={`flex cursor-pointer items-center gap-3 px-4 py-2.5 transition-colors ${checked ? "bg-stage" : "hover:bg-stage"}`}>
                  <input
                    type="checkbox"
                    className="h-4 w-4 accent-ink"
                    checked={checked}
                    onChange={(event) => setStaffIds((current) => (event.target.checked ? [...current, member.id] : current.filter((id) => id !== member.id)))}
                  />
                  <Avatar name={member.display_name} size="sm" tone={checked ? "ink" : "plain"} />
                  <span className="min-w-0 flex-1 truncate font-medium">{member.display_name}</span>
                  <span className="text-xs text-muted">{member.role === "admin" ? "Administrator" : "Agent"}</span>
                </label>
              );
            })}
          </div>
        ) : (
          <div className="mt-2.5">
            <EmptyState icon={Users} title="Nobody has the employee desk yet">
              Give it to people under People, then come back to name who handles this.
            </EmptyState>
          </div>
        )}
        {others > 0 && (
          <p className="mt-2 text-xs leading-relaxed text-muted">
            {others} more {others === 1 ? "person is" : "people are"} on your team without the employee desk. Give it to them under People.
          </p>
        )}
      </fieldset>

      {overview.queues.length > 0 && (
        <Field label="Queue">
          <select className={`${fieldClass} h-11 text-[15px]`} value={queueId} onChange={(event) => setQueueId(event.target.value)}>
            <option value="">No queue</option>
            {overview.queues.map((queue) => (
              <option key={queue.id} value={queue.id}>
                {queue.name}
              </option>
            ))}
          </select>
        </Field>
      )}

      <div className="rounded-2xl border border-line px-5 py-5">
        <ToggleRow title="Confidential" control={<Switch checked={confidential} label="Confidential" onChange={setConfidential} />}>
          Its requests are seen only by the people named above. Not other staff, and not administrators.
        </ToggleRow>
        <ToggleRow
          title={<span className={confidential ? "text-muted" : ""}>Needs approval</span>}
          control={<Switch checked={approval && !confidential} label="Needs approval" onChange={(next) => !confidential && setApproval(next)} />}
        >
          {confidential
            ? "A confidential request is not sent to a manager: they would see it."
            : "The requester's manager decides before any work begins. They see the answers, not the conversation."}
          {approval && !confidential && (
            <label className="mt-3 block">
              <span className={FIELD_LABEL}>Who decides when the requester has no manager</span>
              <select className={`${fieldClass} mt-2 font-medium text-ink`} value={approverId} onChange={(event) => setApproverId(event.target.value)}>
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
        </ToggleRow>
      </div>

      <Field label="Steps to carry it out" optional hint={`Added to each request as a checklist${approval && !confidential ? " once it is approved" : ""}.`}>
        <textarea
          className={`${fieldClass} h-auto resize-y py-2.5 text-[15px] leading-relaxed`}
          rows={3}
          value={steps}
          onChange={(event) => setSteps(event.target.value)}
          placeholder={"One per line, for example:\nOrder it\nSet it up\nHand it over"}
        />
      </Field>

      <FormError error={error} />
    </FormPage>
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

  // Adding or changing an employee opens on its own page, with a way back.
  if (editing && overview) {
    return (
      <EmployeeForm
        employee={editing === "new" ? null : editing}
        employees={current}
        onClose={() => setEditing(null)}
        onSaved={(message) => {
          setEditing(null);
          toast.success(message);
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

      {overview?.enabled && (
        <div className="space-y-6">
          <PortalCard url={overview.portal_url} />
          <section className={SETTINGS_CARD}>
            <CardHeader
              icon={Users}
              title="Employees"
              description={`${current.length} ${current.length === 1 ? "person" : "people"} can sign in to the portal.`}
              aside={
                <>
                  <button className={pillButton} onClick={() => setImporting(true)}>
                    <FileUp size={15} aria-hidden="true" />
                    Import a list
                  </button>
                  <button className={primaryPill} onClick={() => setEditing("new")}>
                    <Plus size={15} aria-hidden="true" />
                    Add employee
                  </button>
                </>
              }
            />
            {current.length === 0 ? (
              <CardSection>
                <EmptyState icon={Users} title="Nobody yet">
                  Add the people who should be able to ask for help, starting with the managers who approve. A spreadsheet can be imported in one go.
                </EmptyState>
              </CardSection>
            ) : (
              <ul className="divide-y divide-line border-t border-line">
                {current.map((employee) => (
                  <li key={employee.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-6 py-4 sm:px-7">
                    <Avatar name={employee.name ?? employee.email} />
                    <div className="min-w-0 flex-1 basis-48">
                      <p className="flex flex-wrap items-center gap-2 font-semibold">
                        <span className="truncate">{employee.name ?? employee.email}</span>
                        {employee.department && <StatusPill tone="muted">{employee.department}</StatusPill>}
                      </p>
                      <p className="mt-0.5 truncate text-[13px] text-muted">
                        {employee.email} · {nameOf(employee.manager_id) ? `Approved by ${nameOf(employee.manager_id)}` : "No manager set"}
                      </p>
                      {employee.delegate_id && employee.delegate_until && (
                        <p className="mt-1.5 flex flex-wrap items-center gap-2 text-[13px] text-note-ink">
                          <StatusPill tone="warn" dot>
                            Away
                          </StatusPill>
                          <span className="min-w-0 truncate">
                            {nameOf(employee.delegate_id)} decides their approvals until {longDay(employee.delegate_until)}
                          </span>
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
            <section className={SETTINGS_CARD}>
              <CardHeader icon={UserMinus} tone="muted" title="Removed" description="They can no longer sign in. Their requests are kept." />
              <ul className="divide-y divide-line border-t border-line">
                {left.map((employee) => (
                  <li key={employee.id} className="flex items-center gap-4 px-6 py-4 sm:px-7">
                    <Avatar name={employee.name ?? employee.email} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold text-muted">{employee.name ?? employee.email}</p>
                      <p className="truncate text-[13px] text-muted">{employee.email}</p>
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

function EmployeeForm(props: { employee: AdminEmployee | null; employees: AdminEmployee[]; onClose: () => void; onSaved: (message: string) => void }) {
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
    <FormPage
      back={{ label: "Employees", onClick: () => !busy && props.onClose() }}
      icon={IdCard}
      title={employee ? `Edit ${employee.name ?? employee.email}` : "Add an employee"}
      description="They sign in with a link sent to this address."
      onSubmit={submit}
      note="There is no password to manage: they sign in with a link sent to their work email."
      actions={
        <>
          <button type="button" onClick={props.onClose} disabled={busy} className={pillButton}>
            Cancel
          </button>
          <button type="submit" disabled={busy || !name.trim() || !email.trim()} className={primaryPill}>
            {busy ? "Saving…" : employee ? "Save changes" : "Add employee"}
          </button>
        </>
      }
    >
      <Field label="Name">
        <input autoFocus className={`${fieldClass} h-11 text-[15px]`} value={name} onChange={(event) => setName(event.target.value)} maxLength={120} required />
      </Field>
      <Field label="Work email">
        <input
          type="email"
          className={`${fieldClass} h-11 text-[15px] disabled:bg-stage disabled:text-muted`}
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          placeholder="name@yourcompany.com"
          disabled={employee !== null}
          required
        />
      </Field>
      <Field label="Department" optional>
        <input
          className={`${fieldClass} h-11 text-[15px]`}
          value={department}
          onChange={(event) => setDepartment(event.target.value)}
          placeholder="For example: Operations"
          maxLength={80}
        />
      </Field>
      <Field label="Manager" hint="Approves this person's requests when a service needs approval.">
        <select className={`${fieldClass} h-11 text-[15px]`} value={managerId} onChange={(event) => setManagerId(event.target.value)}>
          <option value="">No manager</option>
          {props.employees
            .filter((other) => other.id !== employee?.id)
            .map((other) => (
              <option key={other.id} value={other.id}>
                {other.name ?? other.email}
              </option>
            ))}
        </select>
      </Field>
      {employee && (
        <div className="rounded-2xl border border-line px-5 py-5">
        <fieldset>
          <legend className={FIELD_LABEL}>
            While they are away
            <span className="ml-1.5 font-medium normal-case tracking-normal">(optional)</span>
          </legend>
          <div className="mt-2.5 flex flex-wrap gap-2">
            <select
              aria-label="Who decides their approvals"
              className={`${fieldClass} h-11 min-w-0 flex-1 basis-48`}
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
                className={`${fieldClass} h-11 w-auto!`}
                value={delegateUntil}
                min={today()}
                onChange={(event) => setDelegateUntil(event.target.value)}
                required
              />
            )}
          </div>
          <p className="mt-2 text-xs leading-relaxed text-muted">
            Requests waiting for their approval, and new ones, go to the colleague until the end of that day. They can also set this
            themselves in the employee portal.
          </p>
        </fieldset>
        </div>
      )}

      <FormError error={error} />
    </FormPage>
  );
}
