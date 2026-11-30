import { ArrowLeft, Plus, ShieldCheck, Trash2 } from "lucide-react";
import { Loading } from "../../components/Loading.tsx";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { PageHeading } from "../../components/Rail.tsx";
import { api, type RoleCatalogEntry, type RoleSummary, type RolesOverview } from "../../lib/api.ts";
import { toast } from "../../lib/toast.tsx";
import { darkPill, fieldClass, pillButton, primaryPill, quietButton } from "../../lib/ui.tsx";

// Roles: named sets of permissions. Two are built in. An administrator can
// add others, with less than an agent (read-only) or more (an agent who also
// manages settings), and gives them to people on the People page.

const CARD = "rounded-3xl border border-line bg-surface shadow-card";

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

  return (
    <>
      <PageHeading trail="Settings" title="Roles">
        What each person may do. Administrators can do everything; agents do the everyday work. Add a role of your own for anyone who needs
        less than an agent, or more, and give it to them under People.
      </PageHeading>

      <button onClick={() => setOpen("new")} className={`${primaryPill} mb-6`}>
        <Plus size={16} aria-hidden="true" />
        New role
      </button>

      {overview === null && <Loading />}
      {overview && (
        <ul className="space-y-3">
          {[...overview.built_in, ...overview.roles].map((role) => {
            const builtIn = role.id === "admin" || role.id === "agent";
            const body = (
              <>
                <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-stage">
                  <ShieldCheck size={17} aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="text-[15px] font-semibold tracking-tight">{role.name}</span>
                    {builtIn && <span className="rounded-full bg-sunken px-2 py-0.5 text-[11px] font-semibold text-muted">Built in</span>}
                  </span>
                  {role.description && <span className="mt-0.5 block text-muted">{role.description}</span>}
                  {role.id !== "admin" && <span className="mt-1 block leading-relaxed text-muted">{summary(role, overview.catalog)}</span>}
                </span>
                <span className="shrink-0 text-right text-xs text-muted">
                  <span className="block text-base font-medium tabular-nums text-ink">{role.members}</span>
                  {role.members === 1 ? "person" : "people"}
                </span>
              </>
            );
            return (
              <li key={role.id}>
                {builtIn ? (
                  <div className={`${CARD} flex items-start gap-4 px-5 py-4`}>{body}</div>
                ) : (
                  <button onClick={() => setOpen(role)} className={`${CARD} flex w-full items-start gap-4 px-5 py-4 text-left transition-colors hover:border-line-strong`}>
                    {body}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <p className="mt-6 max-w-2xl text-xs leading-relaxed text-muted">
        Managing people and roles is for administrators only and cannot be put in a role, so nobody can give themselves more than they were
        given. Which desks a person works is set separately, under People. A changed role applies to everyone who holds it straight away.
      </p>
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
    <form onSubmit={save}>
      <button type="button" onClick={props.onClose} className={`${pillButton} mb-6`}>
        <ArrowLeft size={15} aria-hidden="true" />
        All roles
      </button>
      <h1 className="mb-6 text-[2rem] font-medium leading-tight tracking-[-0.035em]">{role ? role.name : "New role"}</h1>

      <section className={`${CARD} space-y-6 px-6 py-6`}>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block font-medium">
            Name
            <input className={`${fieldClass} mt-2`} value={name} onChange={(event) => setName(event.target.value)} placeholder="Read only" maxLength={60} required />
          </label>
          <label className="block font-medium">
            Who it is for <span className="font-normal text-muted">(optional)</span>
            <input className={`${fieldClass} mt-2`} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="Auditors and trainees" maxLength={300} />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
          Start from
          <button type="button" onClick={() => setPermissions([])} className={quietButton}>
            Read only
          </button>
          <button type="button" onClick={() => setPermissions(agent)} className={quietButton}>
            An agent
          </button>
        </div>

        {groups.map((group) => (
          <fieldset key={group}>
            <legend className="font-semibold">{group}</legend>
            <div className="mt-2 divide-y divide-line rounded-2xl border border-line">
              {overview.catalog
                .filter((entry) => entry.group === group)
                .map((entry) => (
                  <label key={entry.id} className="flex cursor-pointer items-start gap-3 px-4 py-3">
                    <input type="checkbox" className="mt-1 size-4 shrink-0" checked={permissions.includes(entry.id)} onChange={() => toggle(entry.id)} />
                    <span className="min-w-0">
                      <span className="block font-medium">{entry.label}</span>
                      <span className="mt-0.5 block text-xs leading-relaxed text-muted">{entry.detail}</span>
                    </span>
                  </label>
                ))}
            </div>
          </fieldset>
        ))}

        <p className="rounded-2xl bg-canvas px-4 py-3 text-xs leading-relaxed text-muted">
          Everyone can read the requests, articles, incidents and organizations of the desks they work, whatever their role. A role holds
          exactly what is ticked here: it does not add to what an agent has.
        </p>

        <div className="flex flex-wrap items-center gap-2">
          <button type="submit" disabled={busy || !name.trim()} className={primaryPill}>
            {role ? "Save role" : "Add role"}
          </button>
          <button type="button" onClick={props.onClose} className={pillButton}>
            Cancel
          </button>
          {role && (
            <span className="ml-auto flex items-center gap-2">
              {confirmDelete ? (
                <>
                  <span className="text-xs text-muted">Delete this role?</span>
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
    </form>
  );
}
