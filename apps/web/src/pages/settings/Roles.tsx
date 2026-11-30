import { ChevronRight, Info, Layers, Plus, ShieldCheck, Trash2 } from "lucide-react";
import { Loading } from "../../components/Loading.tsx";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { PageHeading } from "../../components/Rail.tsx";
import { CardHeader, CardSection, Field, FIELD_LABEL, FormPage, IconTile, LIST_ROW, SectionHeading, SETTINGS_CARD, StatusPill, ToggleRow } from "../../components/SettingsKit.tsx";
import { api, type RoleCatalogEntry, type RoleSummary, type RolesOverview } from "../../lib/api.ts";
import { toast } from "../../lib/toast.tsx";
import { darkPill, fieldClass, pillButton, primaryPill, quietButton, Switch } from "../../lib/ui.tsx";

// Roles: named sets of permissions. Two are built in. An administrator can
// add others, with less than an agent (read-only) or more (an agent who also
// manages settings), and gives them to people on the People page.

function summary(role: RoleSummary, catalog: readonly RoleCatalogEntry[]): string {
  if (role.permissions.length === catalog.length) return "Everything.";
  if (role.permissions.length === 0) return "Can read requests, articles, incidents and organizations. Cannot change anything.";
  return `${catalog
    .filter((entry) => role.permissions.includes(entry.id))
    .map((entry) => entry.label)
    .join(", ")}.`;
}

export function RolesSettings({ onError }: { onError: (caught: unknown) => void }) {
  const [overview, setOverview] = useState<RolesOverview | null>(null);
  // null: the list. "new": a blank role. Otherwise the role being edited.
  const [open, setOpen] = useState<RoleSummary | "new" | null>(null);

  const load = useCallback(() => api.roles().then(setOverview, onError), [onError]);
  useEffect(() => {
    void load();
  }, [load]);

  if (open && overview) {
    return (
      <RoleEditor
        role={open === "new" ? null : open}
        overview={overview}
        onClose={() => {
          setOpen(null);
          void load();
        }}
        onError={onError}
      />
    );
  }

  const all = overview ? [...overview.built_in, ...overview.roles] : [];

  return (
    <>
      <PageHeading trail="Settings" title="Roles">
        What each person may do. Administrators can do everything; agents do the everyday work. Add a role of your own for anyone who needs
        less than an agent, or more, and give it to them under People.
      </PageHeading>

      {overview === null && <Loading />}
      {overview && (
        <section className={SETTINGS_CARD}>
          <CardHeader
            icon={Layers}
            tone="ink"
            title="Roles in this workspace"
            description={`${all.length} ${all.length === 1 ? "role" : "roles"}: two built in, the rest your own. Open one of yours to change it.`}
            aside={
              <button onClick={() => setOpen("new")} className={primaryPill}>
                <Plus size={16} aria-hidden="true" />
                New role
              </button>
            }
          />
          <CardSection>
            <ul className="space-y-2">
              {all.map((role) => {
                const builtIn = role.id === "admin" || role.id === "agent";
                const body = (
                  <>
                    <IconTile icon={ShieldCheck} tone={role.id === "admin" ? "ink" : builtIn ? "plain" : "primary"} size="sm" />
                    <span className="min-w-0 flex-1 basis-56">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="text-[15px] font-semibold tracking-tight">{role.name}</span>
                        {builtIn && <StatusPill tone="muted">Built in</StatusPill>}
                      </span>
                      {role.description && <span className="mt-0.5 block text-[14px] text-muted">{role.description}</span>}
                      {role.id !== "admin" && <span className="mt-1 block text-[13px] leading-relaxed text-muted">{summary(role, overview.catalog)}</span>}
                    </span>
                    <span className="shrink-0 text-right text-xs text-muted">
                      <span className="block text-lg font-semibold tabular-nums tracking-tight text-ink">{role.members}</span>
                      {role.members === 1 ? "person" : "people"}
                    </span>
                    {!builtIn && <ChevronRight size={16} className="shrink-0 text-muted" aria-hidden="true" />}
                  </>
                );
                return (
                  <li key={role.id}>
                    {builtIn ? (
                      <div className={`${LIST_ROW}`}>{body}</div>
                    ) : (
                      <button onClick={() => setOpen(role)} className={`${LIST_ROW} w-full text-left transition-colors hover:border-line-strong hover:bg-canvas`}>
                        {body}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </CardSection>
          <CardSection className="bg-stage">
            <SectionHeading icon={Info} title="Good to know" />
            <p className="mt-3 max-w-2xl text-[13px] leading-relaxed text-muted">
              Managing people and roles is for administrators only and cannot be put in a role, so nobody can give themselves more than they were
              given. Which desks a person works is set separately, under People. A changed role applies to everyone who holds it straight away.
            </p>
          </CardSection>
        </section>
      )}
    </>
  );
}

function RoleEditor(props: { role: RoleSummary | null; overview: RolesOverview; onClose: () => void; onError: (caught: unknown) => void }) {
  const { role, overview } = props;
  const agent = overview.built_in.find((item) => item.id === "agent")!.permissions;
  const [name, setName] = useState(role?.name ?? "");
  const [description, setDescription] = useState(role?.description ?? "");
  const [permissions, setPermissions] = useState<string[]>(role?.permissions ?? agent);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const groups = [...new Set(overview.catalog.map((entry) => entry.group))];
  const toggle = (id: string) => setPermissions((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      // Kept in the catalog's order, so a role reads the same however it was ticked.
      const body = { name: name.trim(), description: description.trim() || null, permissions: overview.catalog.map((entry) => entry.id).filter((id) => permissions.includes(id)) };
      if (role) await api.updateRole(role.id, body);
      else await api.createRole(body);
      toast.success(role ? (role.members > 0 ? `Saved. It applies to ${role.members} ${role.members === 1 ? "person" : "people"} now.` : "Saved.") : "Role added. Give it to people under People.");
      props.onClose();
    } catch (error) {
      props.onError(error);
      setBusy(false);
    }
  }

  async function remove() {
    if (!role) return;
    setBusy(true);
    try {
      await api.deleteRole(role.id);
      toast.success("Role deleted.");
      props.onClose();
    } catch (error) {
      props.onError(error);
      setBusy(false);
      setConfirmDelete(false);
    }
  }

  return (
    <FormPage
      back={{ label: "All roles", onClick: props.onClose }}
      icon={ShieldCheck}
      title={role ? role.name : "New role"}
      description={role ? "Change what this role may do. Everyone who holds it gets the change at once." : "A named set of permissions you can give to people under People."}
      onSubmit={save}
      wide
      note={
        role && (
          <span className="flex flex-wrap items-center gap-2">
            {confirmDelete ? (
              <>
                <span className="text-[13px] text-ink">Delete this role?</span>
                <button type="button" disabled={busy} onClick={() => void remove()} className={darkPill}>
                  Delete
                </button>
                <button type="button" onClick={() => setConfirmDelete(false)} className={pillButton}>
                  Keep
                </button>
              </>
            ) : (
              <button type="button" onClick={() => setConfirmDelete(true)} className={`${quietButton} -ml-2.5`}>
                <Trash2 size={13} aria-hidden="true" />
                Delete
              </button>
            )}
          </span>
        )
      }
      actions={
        <>
          <button type="button" onClick={props.onClose} className={pillButton}>
            Cancel
          </button>
          <button type="submit" disabled={busy || !name.trim()} className={primaryPill}>
            {role ? "Save role" : "Add role"}
          </button>
        </>
      }
    >
      <div className="grid gap-5 sm:grid-cols-2">
        <Field label="Name">
          <input className={`${fieldClass} h-11 text-[15px]`} value={name} onChange={(event) => setName(event.target.value)} placeholder="Read only" maxLength={60} required />
        </Field>
        <Field label="Who it is for" optional>
          <input className={`${fieldClass} h-11 text-[15px]`} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="Auditors and trainees" maxLength={300} />
        </Field>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className={`${FIELD_LABEL} mr-1`}>Start from</span>
        <button type="button" onClick={() => setPermissions([])} className={pillButton}>
          Read only
        </button>
        <button type="button" onClick={() => setPermissions(agent)} className={pillButton}>
          An agent
        </button>
      </div>

      {groups.map((group) => (
        <fieldset key={group}>
          <legend className="w-full">
            <SectionHeading icon={ShieldCheck} title={group} />
          </legend>
          <div className="mt-3 rounded-2xl border border-line px-5 py-4">
            {overview.catalog
              .filter((entry) => entry.group === group)
              .map((entry) => (
                <ToggleRow key={entry.id} title={entry.label} control={<Switch checked={permissions.includes(entry.id)} label={entry.label} onChange={() => toggle(entry.id)} />}>
                  {entry.detail}
                </ToggleRow>
              ))}
          </div>
        </fieldset>
      ))}

      <p className="flex items-start gap-2.5 rounded-2xl bg-stage px-4 py-3.5 text-[13px] leading-relaxed text-muted">
        <Info size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
        <span>
          Everyone can read the requests, articles, incidents and organizations of the desks they work, whatever their role. A role holds
          exactly what is ticked here: it does not add to what an agent has.
        </span>
      </p>
    </FormPage>
  );
}
