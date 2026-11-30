import { CalendarDays, Hash, ListFilter, Pencil, Plus, SlidersHorizontal, ToggleRight, Type, X, type LucideIcon } from "lucide-react";
import { Loading } from "../../components/Loading.tsx";
import { useCallback, useEffect, useState, type FormEvent, type KeyboardEvent } from "react";
import { Dialog } from "../../components/Dialog.tsx";
import { Eyebrow, PageHeading } from "../../components/Rail.tsx";
import { api, ApiError, type FieldDefinition, type FieldType, type Me } from "../../lib/api.ts";
import { toast } from "../../lib/toast.tsx";
import { fieldClass, pillButton, primaryPill } from "../../lib/ui.tsx";
import { ConfirmButton } from "../Settings.tsx";

const CARD = "rounded-3xl border border-line bg-surface shadow-card";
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

  const active = fields?.filter((field) => !field.archived) ?? [];
  const archived = fields?.filter((field) => field.archived) ?? [];

  return (
    <>
      <PageHeading trail={`${me.workspace.name} / Settings`} title="Fields">
        Facts your team records on each request, such as a priority or an order number. They appear on every request in the desk,
        and your application can set them too.
      </PageHeading>

      {editing && (
        <FieldDialog
          field={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(title, detail) => {
            setEditing(null);
            toast.success(title, { detail });
            void load();
          }}
        />
      )}

      {fields === null && <Loading />}
      {fields && (
        <div className="space-y-6">
          <section className={CARD}>
            <header className="flex flex-wrap items-center justify-between gap-3 px-6 py-5 sm:px-7">
              <div>
                <h2 className="text-xl font-medium tracking-tight">On every request</h2>
                <p className="mt-0.5 text-muted">
                  {active.length} {active.length === 1 ? "field" : "fields"}
                </p>
              </div>
              <button className={primaryPill} onClick={() => setEditing("new")}>
                <Plus size={15} aria-hidden="true" />
                Add field
              </button>
            </header>
            {active.length === 0 ? (
              <div className="border-t border-line px-6 py-14 text-center sm:px-7">
                <span className="mx-auto grid size-12 place-items-center rounded-2xl bg-sunken text-muted">
                  <SlidersHorizontal size={20} aria-hidden="true" />
                </span>
                <p className="mt-4 text-lg font-medium tracking-tight">No fields yet</p>
                <p className="mx-auto mt-1 max-w-sm leading-relaxed text-muted">
                  Add one for anything your team needs on a request that your application does not already send.
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-line border-t border-line">
                {active.map((field) => {
                  const type = typeOf(field.field_type);
                  return (
                    <li key={field.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-6 py-4 sm:px-7">
                      <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-sunken">
                        <type.icon size={16} aria-hidden="true" />
                      </span>
                      <div className="min-w-0 flex-1 basis-56">
                        <p className="flex flex-wrap items-center gap-2 font-medium">
                          {field.label}
                          <span className="rounded-md bg-sunken px-1.5 py-0.5 text-[11px] font-medium text-muted">{type.label}</span>
                        </p>
                        <p className="mt-0.5 font-mono text-xs text-muted">{field.key}</p>
                        {field.options.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {field.options.map((option) => (
                              <span key={option} className="rounded-full border border-line px-2 py-0.5 text-xs">
                                {option}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                      <button aria-label={`Edit ${field.label}`} title="Edit" onClick={() => setEditing(field)} className="grid size-9 place-items-center rounded-full text-muted transition-colors hover:bg-ink/5 hover:text-ink">
                        <Pencil size={15} aria-hidden="true" />
                      </button>
                      <ConfirmButton label="Archive" question={`Hide ${field.label} from requests?`} onConfirm={() => change(field, true)} />
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {archived.length > 0 && (
            <section className={CARD}>
              <div className="px-6 pt-6 sm:px-7">
                <Eyebrow>Archived</Eyebrow>
                <p className="mt-2 leading-relaxed text-muted">Hidden from requests. The values recorded before are kept.</p>
              </div>
              <ul className="mt-3 divide-y divide-line border-t border-line">
                {archived.map((field) => (
                  <li key={field.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-6 py-3.5 text-muted sm:px-7">
                    <div className="min-w-0 flex-1 basis-56">
                      <p className="font-medium">{field.label}</p>
                      <p className="font-mono text-xs">{field.key}</p>
                    </div>
                    <button className={pillButton} onClick={() => void change(field, false)}>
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

function FieldDialog(props: { field: FieldDefinition | null; onClose: () => void; onSaved: (title: string, detail: string) => void }) {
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
    <Dialog
      title={field ? `Edit ${field.label}` : "Add a field"}
      subtitle={field ? "Its kind and its name in the API stay as they are." : "It will appear on every request, for your team to fill in."}
      icon={<SlidersHorizontal size={20} aria-hidden="true" />}
      onClose={props.onClose}
      dismissable={!busy}
    >
      <form onSubmit={submit}>
        <label className="mt-6 block font-medium">
          Name
          <input
            autoFocus
            className={`${fieldClass} mt-2 h-12 font-normal`}
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            placeholder="For example: Order number"
            maxLength={60}
            required
          />
        </label>
        <p className="mt-2 text-xs text-muted">
          In the API: <span className="font-mono text-ink">{key ?? "start the name with a letter"}</span>
        </p>

        {!field && (
          <fieldset className="mt-5">
            <legend className="font-medium">Kind of answer</legend>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {TYPES.map((option) => (
                <label
                  key={option.type}
                  className={`flex cursor-pointer items-start gap-3 rounded-2xl border p-3.5 transition-colors ${
                    type === option.type ? "border-ink bg-canvas" : "border-line hover:border-line-strong"
                  }`}
                >
                  <input type="radio" name="field-type" className="sr-only" checked={type === option.type} onChange={() => setType(option.type)} />
                  <option.icon size={17} className="mt-0.5 shrink-0" aria-hidden="true" />
                  <span>
                    <span className="block font-medium">{option.label}</span>
                    <span className="mt-0.5 block text-xs leading-relaxed text-muted">{option.detail}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        )}

        {type === "select" && (
          <div className="mt-5">
            <label htmlFor="field-options" className="font-medium">
              Choices
            </label>
            <div className="mt-2 flex min-h-12 flex-wrap items-center gap-1.5 rounded-xl border border-line bg-surface px-2.5 py-2 transition-colors focus-within:border-ink">
              {options.map((option) => (
                <span key={option} className="inline-flex items-center gap-1 rounded-full bg-sunken py-1 pl-2.5 pr-1 text-xs">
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
          </div>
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
          <button type="submit" disabled={busy || !label.trim() || (!field && !key)} className={`${primaryPill} h-11 px-6`}>
            {busy ? "Saving…" : field ? "Save changes" : "Add field"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
