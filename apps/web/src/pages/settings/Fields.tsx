import { Archive, CalendarDays, Hash, ListFilter, Pencil, Plus, SlidersHorizontal, ToggleRight, Type, X, type LucideIcon } from "lucide-react";
import { Loading } from "../../components/Loading.tsx";
import { useCallback, useEffect, useState, type FormEvent, type KeyboardEvent } from "react";
import { PageHeading } from "../../components/Rail.tsx";
import { CardHeader, CardSection, EmptyState, Field, FIELD_LABEL, FormPage, IconTile, LIST_ROW, SETTINGS_CARD, StatusPill } from "../../components/SettingsKit.tsx";
import { api, ApiError, type FieldDefinition, type FieldType, type Me } from "../../lib/api.ts";
import { toast } from "../../lib/toast.tsx";
import { fieldClass, pillButton, primaryPill } from "../../lib/ui.tsx";
import { ConfirmButton } from "../Settings.tsx";

const TYPES: { type: FieldType; label: string; detail: string; icon: LucideIcon }[] = [
  { type: "text", label: "Text", detail: "A short answer, such as an order number.", icon: Type },
  { type: "select", label: "Choice", detail: "One of a list you write, such as a priority.", icon: ListFilter },
  { type: "number", label: "Number", detail: "An amount or a count.", icon: Hash },
  { type: "checkbox", label: "Yes or no", detail: "A switch, such as “needs a callback”.", icon: ToggleRight },
  { type: "date", label: "Date", detail: "A day, such as when to follow up.", icon: CalendarDays },
];
const typeOf = (type: FieldType) => TYPES.find((entry) => entry.type === type)!;

/** The same rule the server applies: "Order number" is order_number in the API. */
function keyFor(label: string): string | null {
  const key = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return /^[a-z][a-z0-9_]{0,62}$/.test(key) ? key : null;
}

/** The facts a team records on each request, beyond what the application sends. */
export function FieldsSettings({ me, onError }: { me: Me; onError: (caught: unknown) => void }) {
  const [fields, setFields] = useState<FieldDefinition[] | null>(null);
  // Adding or editing a field opens its own page, with a way back to the list.
  const [editing, setEditing] = useState<FieldDefinition | "new" | null>(null);

  const load = useCallback(() => api.adminFields().then((result) => setFields(result.fields), onError), [onError]);
  useEffect(() => {
    void load();
  }, [load]);

  const change = (field: FieldDefinition, archived: boolean) =>
    api.updateField(field.id, { archived }).then(() => {
      toast.success(archived ? "Field archived" : "Field restored", {
        detail: archived ? `${field.label} is hidden. Requests keep the values they had.` : `${field.label} is back on every request.`,
      });
      return load();
    }, onError);

  if (editing) {
    return (
      <FieldPage
        field={editing === "new" ? null : editing}
        onClose={() => setEditing(null)}
        onSaved={(title, detail) => {
          setEditing(null);
          toast.success(title, { detail });
          void load();
        }}
      />
    );
  }

  const active = fields?.filter((field) => !field.archived) ?? [];
  const archived = fields?.filter((field) => field.archived) ?? [];

  return (
    <>
      <PageHeading trail={`${me.workspace.name} / Settings`} title="Fields">
        Facts your team records on each request, such as a priority or an order number. They appear on every request in the desk,
        and your application can set them too.
      </PageHeading>

      {fields === null && <Loading />}
      {fields && (
        <div className="space-y-6">
          <section className={SETTINGS_CARD}>
            <CardHeader
              icon={SlidersHorizontal}
              title="On every request"
              description={`${active.length} ${active.length === 1 ? "field" : "fields"} your team fills in, shown on every request in the desk.`}
              aside={
                <button className={primaryPill} onClick={() => setEditing("new")}>
                  <Plus size={15} aria-hidden="true" />
                  Add field
                </button>
              }
            />
            <CardSection>
              {active.length === 0 ? (
                <EmptyState icon={SlidersHorizontal} tone="primary" title="No fields yet">
                  Use Add field for anything your team needs on a request that your application does not already send.
                </EmptyState>
              ) : (
                <ul className="space-y-2">
                  {active.map((field) => {
                    const type = typeOf(field.field_type);
                    return (
                      <li key={field.id} className={LIST_ROW}>
                        <IconTile icon={type.icon} tone="primary" size="sm" />
                        <div className="min-w-0 flex-1 basis-56">
                          <p className="flex flex-wrap items-center gap-2 font-semibold">
                            {field.label}
                            <StatusPill tone="plain">{type.label}</StatusPill>
                          </p>
                          <p className="mt-1 text-[13px] text-muted">
                            In the API <span className="ml-1 rounded-md bg-stage px-1.5 py-0.5 font-mono text-[11px] text-ink">{field.key}</span>
                          </p>
                          {field.options.length > 0 && (
                            <div className="mt-2.5 flex flex-wrap gap-1.5">
                              {field.options.map((option) => (
                                <span key={option} className="rounded-full border border-line bg-surface px-2.5 py-0.5 text-xs font-medium">
                                  {option}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                        <button
                          aria-label={`Edit ${field.label}`}
                          title="Edit"
                          onClick={() => setEditing(field)}
                          className="grid size-9 place-items-center rounded-full text-muted transition-colors hover:bg-ink/5 hover:text-ink"
                        >
                          <Pencil size={15} aria-hidden="true" />
                        </button>
                        <ConfirmButton label="Archive" question={`Hide ${field.label} from requests?`} onConfirm={() => change(field, true)} />
                      </li>
                    );
                  })}
                </ul>
              )}
            </CardSection>
          </section>

          {archived.length > 0 && (
            <section className={SETTINGS_CARD}>
              <CardHeader icon={Archive} tone="muted" title="Archived" description="Hidden from requests. The values recorded before are kept." />
              <CardSection>
                <ul className="space-y-2">
                  {archived.map((field) => {
                    const type = typeOf(field.field_type);
                    return (
                      <li key={field.id} className={`${LIST_ROW} bg-stage/60`}>
                        <IconTile icon={type.icon} tone="muted" size="sm" />
                        <div className="min-w-0 flex-1 basis-56">
                          <p className="flex flex-wrap items-center gap-2 font-semibold text-muted">
                            {field.label}
                            <StatusPill tone="muted">Archived</StatusPill>
                          </p>
                          <p className="mt-1 font-mono text-xs text-muted">{field.key}</p>
                        </div>
                        <button className={pillButton} onClick={() => void change(field, false)}>
                          Restore
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </CardSection>
            </section>
          )}
        </div>
      )}
    </>
  );
}

/** Adding or editing a field: its own page, with a way back to the list. */
function FieldPage(props: { field: FieldDefinition | null; onClose: () => void; onSaved: (title: string, detail: string) => void }) {
  const { field } = props;
  const [label, setLabel] = useState(field?.label ?? "");
  const [type, setType] = useState<FieldType>(field?.field_type ?? "text");
  const [options, setOptions] = useState<string[]>(field?.options ?? []);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = field?.key ?? keyFor(label);

  function addOption() {
    const value = draft.trim();
    if (!value) return;
    setOptions((current) => (current.includes(value) ? current : [...current, value]));
    setDraft("");
  }

  function onOptionKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter" || event.key === ",") {
      event.preventDefault();
      addOption();
    } else if (event.key === "Backspace" && !draft && options.length > 0) {
      setOptions((current) => current.slice(0, -1));
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const choices = draft.trim() && !options.includes(draft.trim()) ? [...options, draft.trim()] : options;
    if (type === "select" && choices.length === 0) return setError("Add at least one choice.");
    setBusy(true);
    setError(null);
    try {
      if (field) {
        await api.updateField(field.id, { label: label.trim(), ...(type === "select" ? { options: choices } : {}) });
        props.onSaved("Field updated", label.trim());
      } else {
        await api.createField({ label: label.trim(), type, ...(type === "select" ? { options: choices } : {}) });
        props.onSaved("Field added", `${label.trim()} now appears on every request`);
      }
    } catch (caught) {
      setError(caught instanceof ApiError && [409, 422].includes(caught.status) ? caught.message : "That could not be saved. Please try again.");
      setBusy(false);
    }
  }

  return (
    <FormPage
      back={{ label: "Fields", onClick: props.onClose }}
      icon={field ? typeOf(field.field_type).icon : SlidersHorizontal}
      title={field ? `Edit ${field.label}` : "Add a field"}
      description={field ? "Its kind and its name in the API stay as they are." : "It will appear on every request, for your team to fill in."}
      onSubmit={submit}
      note={field ? "Requests keep the values they already have." : "Your application can set it too, by its name in the API."}
      actions={
        <>
          <button type="button" onClick={props.onClose} disabled={busy} className={pillButton}>
            Cancel
          </button>
          <button type="submit" disabled={busy || !label.trim() || (!field && !key)} className={primaryPill}>
            {busy ? "Saving…" : field ? "Save changes" : "Add field"}
          </button>
        </>
      }
    >
      <Field
        label="Name"
        hint={
          <>
            In the API: <span className="font-mono text-ink">{key ?? "start the name with a letter"}</span>
          </>
        }
      >
        <input
          autoFocus
          className={`${fieldClass} h-11 text-[15px]`}
          value={label}
          onChange={(event) => setLabel(event.target.value)}
          placeholder="For example: Order number"
          maxLength={60}
          required
        />
      </Field>

      {!field && (
        <fieldset>
          <legend className={FIELD_LABEL}>Kind of answer</legend>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {TYPES.map((option) => {
              const chosen = type === option.type;
              return (
                <label
                  key={option.type}
                  className={`flex cursor-pointer items-start gap-3 rounded-2xl border px-4 py-3.5 transition-colors has-[:focus-visible]:border-ink ${
                    chosen ? "border-ink bg-canvas" : "border-line bg-surface hover:border-line-strong"
                  }`}
                >
                  <input type="radio" name="field-type" className="sr-only" checked={chosen} onChange={() => setType(option.type)} />
                  <IconTile icon={option.icon} tone={chosen ? "ink" : "plain"} size="sm" />
                  <span className="min-w-0">
                    <span className="block font-semibold">{option.label}</span>
                    <span className="mt-0.5 block text-[13px] leading-relaxed text-muted">{option.detail}</span>
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>
      )}

      {type === "select" && (
        <div>
          <label htmlFor="field-options" className={FIELD_LABEL}>
            Choices
          </label>
          <div className="mt-2 flex min-h-11 flex-wrap items-center gap-1.5 rounded-xl border border-line bg-surface px-2.5 py-2 transition-colors focus-within:border-ink">
            {options.map((option) => (
              <span key={option} className="inline-flex items-center gap-1 rounded-full bg-stage py-1 pl-2.5 pr-1 text-xs font-medium">
                {option}
                <button
                  type="button"
                  aria-label={`Remove ${option}`}
                  onClick={() => setOptions((current) => current.filter((entry) => entry !== option))}
                  className="grid size-4 place-items-center rounded-full text-muted hover:bg-ink/10 hover:text-ink"
                >
                  <X size={11} aria-hidden="true" />
                </button>
              </span>
            ))}
            <input
              id="field-options"
              className="bare min-w-32 flex-1 bg-transparent px-1 py-1 outline-none placeholder:text-muted"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={onOptionKey}
              onBlur={addOption}
              placeholder={options.length === 0 ? "Type a choice and press Enter, for example High" : ""}
            />
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-muted">Press Enter or a comma after each one.</p>
        </div>
      )}

      {error && (
        <p role="alert" className="rounded-xl bg-danger-soft px-4 py-2.5 text-[14px] text-danger">
          {error}
        </p>
      )}
    </FormPage>
  );
}
