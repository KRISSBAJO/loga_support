import { ArrowLeft, Building2, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { Loading } from "../components/Loading.tsx";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { NavItem, PageHeading, PANEL, RAIL, RailBrand } from "../components/Rail.tsx";
import { api, ApiError, can, type Me, type Organization, type OrganizationDetail } from "../lib/api.ts";
import { timeAgo } from "../lib/time.ts";
import { toast } from "../lib/toast.tsx";
import { darkPill, fieldClass, pillButton, primaryPill, quietButton } from "../lib/ui.tsx";

// Customers, by company: who there has written in, what is open, and what
// the team wants to remember about them.

const CARD = "rounded-3xl border border-line bg-surface shadow-card";
const area = "mt-2 w-full resize-y rounded-xl border border-line bg-surface px-3 py-2.5 leading-relaxed placeholder:text-muted";

/** "acme.com, acme.co.uk" as a list. */
const splitDomains = (text: string) => text.split(/[\s,;]+/).filter(Boolean);

interface Props {
  me: Me;
  onBack: () => void;
  onSessionExpired: () => void;
}

export function Customers({ me, onBack, onSessionExpired }: Props) {
  const [organizations, setOrganizations] = useState<Organization[] | null>(null);
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<OrganizationDetail | null>(null);
  const [creating, setCreating] = useState(false);

  const fail = useCallback(
    (error: unknown) => {
      if (error instanceof ApiError && error.status === 401) onSessionExpired();
      else toast.error(error instanceof Error && error.message ? error.message : "Something went wrong.");
    },
    [onSessionExpired],
  );
  const load = useCallback((query: string) => api.organizations(query).then((result) => setOrganizations(result.organizations), fail), [fail]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(search.trim()), search ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [search, load]);

  const close = () => {
    setOpen(null);
    setCreating(false);
    void load(search.trim());
  };

  return (
    <div className="flex h-full gap-3 overflow-hidden bg-surface p-3 text-sm">
      <nav aria-label="Customers" className={`${RAIL} hidden w-60 p-4 md:flex`}>
        <RailBrand title={me.workspace.name} subtitle="Customers" />
        <div className="mt-6 space-y-1">
          <NavItem icon={Building2} label="Organizations" count={organizations && !search ? organizations.length : null} active onClick={close} />
        </div>
        <div className="mt-auto">
          <NavItem icon={ArrowLeft} label="Back to inbox" count={null} active={false} onClick={onBack} />
        </div>
      </nav>

      <div className={`${PANEL} quiet-scroll min-w-0 flex-1 overflow-y-auto`}>
        <div className="mx-auto max-w-4xl px-6 py-8 sm:px-10 sm:py-12">
          {open || creating ? (
            <OrganizationPage me={me} organization={open} onSaved={setOpen} onClose={close} onFail={fail} />
          ) : (
            <>
              <button onClick={onBack} className={`${pillButton} mb-8 md:hidden`}>
                <ArrowLeft size={15} aria-hidden="true" />
                Inbox
              </button>
              <PageHeading trail="Customers" title="Organizations">
                The companies your customers belong to. A request is filed under its sender's organization when your application names
                the company, or when their email address is at one of the organization's domains.
              </PageHeading>

              <div className="mb-5 flex flex-wrap items-center gap-3">
                <label className="relative min-w-0 flex-1">
                  <span className="sr-only">Search organizations</span>
                  <Search size={15} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted" aria-hidden="true" />
                  <input className={`${fieldClass} pl-10`} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search by name or domain" />
                </label>
                <button onClick={() => setCreating(true)} disabled={!can(me, "customers.manage")} title={can(me, "customers.manage") ? undefined : "Your role does not allow this"} className={primaryPill}>
                  <Plus size={16} aria-hidden="true" />
                  New organization
                </button>
              </div>

              {organizations === null && <Loading />}
              {organizations?.length === 0 && (
                <p className="rounded-3xl border border-dashed border-line-strong px-6 py-12 text-center text-muted">
                  {search ? `No organization matches “${search}”.` : "No organizations yet. Add one with its email domain and its people's requests gather under it."}
                </p>
              )}
              {organizations && organizations.length > 0 && (
                <ul className="overflow-hidden rounded-3xl border border-line shadow-card">
                  {organizations.map((organization) => (
                    <li key={organization.id} className="border-t border-line first:border-t-0">
                      <button
                        onClick={() => api.organization(organization.id).then(setOpen, fail)}
                        className="flex w-full items-center gap-4 px-5 py-4 text-left transition-colors hover:bg-canvas"
                      >
                        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-stage">
                          <Building2 size={17} aria-hidden="true" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[15px] font-semibold tracking-tight">{organization.name}</span>
                          <span className="mt-0.5 block truncate text-xs text-muted">
                            {organization.people} {organization.people === 1 ? "person" : "people"}
                            {organization.domains.length > 0 && ` · ${organization.domains.join(", ")}`}
                            {organization.last_request_at && ` · last request ${timeAgo(organization.last_request_at)}`}
                          </span>
                        </span>
                        <span className="shrink-0 text-right text-xs text-muted">
                          <span className={`block text-base font-medium tabular-nums ${organization.open_requests > 0 ? "text-ink" : ""}`}>{organization.open_requests}</span>
                          open of {organization.requests}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function OrganizationPage(props: {
  me: Me;
  /** Null while a new one is being made. */
  organization: OrganizationDetail | null;
  onSaved: (organization: OrganizationDetail) => void;
  onClose: () => void;
  onFail: (error: unknown) => void;
}) {
  const { organization } = props;
  const [name, setName] = useState(organization?.name ?? "");
  const [domains, setDomains] = useState(organization?.domains.join(", ") ?? "");
  const [notes, setNotes] = useState(organization?.notes ?? "");
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // A new organization starts in its form; an existing one is read until someone edits it.
  const [editing, setEditing] = useState(!organization);

  const changed =
    !organization || name !== organization.name || splitDomains(domains).join(",") !== organization.domains.join(",") || notes !== (organization.notes ?? "");

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const fields = { name: name.trim(), domains: splitDomains(domains), notes: notes.trim() || null };
      const saved = organization ? await api.updateOrganization(organization.id, fields) : await api.createOrganization(fields);
      setDomains(saved.domains.join(", "));
      props.onSaved(saved);
      setEditing(false);
      toast.success(organization ? "Saved." : `${saved.name} added.`);
    } catch (error) {
      props.onFail(error);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!organization) return;
    setBusy(true);
    try {
      await api.deleteOrganization(organization.id);
      toast.success("Organization deleted. Its people and requests are kept.");
      props.onClose();
    } catch (error) {
      props.onFail(error);
      setBusy(false);
    }
  }

  async function takeOut(contactId: string) {
    if (!organization) return;
    try {
      await api.setContactOrganization(contactId, null);
      props.onSaved(await api.organization(organization.id));
    } catch (error) {
      props.onFail(error);
    }
  }

  return (
    <>
      <button onClick={props.onClose} className={`${pillButton} mb-6`}>
        <ArrowLeft size={15} aria-hidden="true" />
        All organizations
      </button>

      {organization && (
        <header className="mb-6">
          <h1 className="text-[2rem] font-medium leading-tight tracking-[-0.035em]">{organization.name}</h1>
          <p className="mt-2 text-muted">
            {organization.people} {organization.people === 1 ? "person" : "people"}, {organization.requests}{" "}
            {organization.requests === 1 ? "request" : "requests"}, {organization.open_requests} open.
            {organization.external_id && (
              <>
                {" "}
                Named by your application as <span className="font-mono text-ink">{organization.external_id}</span>.
              </>
            )}
          </p>
        </header>
      )}

      {organization && !editing && (
        <section className={`${CARD} flex flex-wrap items-start gap-x-8 gap-y-4 px-6 py-5`}>
          <div className="min-w-0">
            <p className="text-xs text-muted">Email domains</p>
            <p className="mt-1 font-medium">{organization.domains.length > 0 ? organization.domains.join(", ") : "None"}</p>
          </div>
          <div className="min-w-0 flex-1 basis-64">
            <p className="text-xs text-muted">Notes (team only)</p>
            <p className="mt-1 whitespace-pre-line leading-relaxed">{organization.notes ?? "None"}</p>
          </div>
          <button type="button" onClick={() => setEditing(true)} disabled={!can(props.me, "customers.manage")} className={pillButton}>
            <Pencil size={14} aria-hidden="true" />
            Edit
          </button>
        </section>
      )}

      {editing && (
      <form onSubmit={save} className={`${CARD} px-6 py-6`}>
        {!organization && <h1 className="mb-4 text-xl font-medium tracking-tight">New organization</h1>}
        <label className="block font-medium">
          Name
          <input className={`${fieldClass} mt-2`} value={name} onChange={(event) => setName(event.target.value)} placeholder="Acme Ltd" maxLength={200} required />
        </label>
        <label className="mt-4 block font-medium">
          Email domains <span className="font-normal text-muted">(optional)</span>
          <input className={`${fieldClass} mt-2`} value={domains} onChange={(event) => setDomains(event.target.value)} placeholder="acme.com, acme.co.uk" />
          <span className="mt-1.5 block text-xs font-normal text-muted">
            Anyone who writes in from an address at one of these is placed here, including people who already have.
          </span>
        </label>
        <label className="mt-4 block font-medium">
          Notes <span className="font-normal text-muted">(team only)</span>
          <textarea
            className={area}
            rows={3}
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            maxLength={5000}
            placeholder="Their plan, who to escalate to, anything an agent should know before replying."
          />
        </label>
        <div className="mt-5 flex flex-wrap items-center gap-2">
          <button type="submit" disabled={busy || !changed || !name.trim()} className={primaryPill}>
            {organization ? "Save changes" : "Add organization"}
          </button>
          <button type="button" onClick={() => (organization ? setEditing(false) : props.onClose())} className={pillButton}>
            Cancel
          </button>
          {organization && can(props.me, "data.manage") && (
            <span className="ml-auto flex items-center gap-2">
              {confirmDelete ? (
                <>
                  <span className="text-xs text-muted">Delete? Its people and requests are kept.</span>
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
      </form>
      )}

      {organization && (
        <>
          <section className="mt-8">
            <h2 className="text-lg font-medium tracking-tight">Requests</h2>
            {organization.recent.length === 0 ? (
              <p className="mt-3 text-muted">Nothing from this organization yet.</p>
            ) : (
              <ul className="mt-4 overflow-hidden rounded-3xl border border-line">
                {organization.recent.map((request) => (
                  <li key={request.id} className="border-t border-line first:border-t-0">
                    <a href={`/?ticket=${request.id}`} className="flex items-baseline gap-3 px-5 py-3 hover:bg-canvas">
                      <span className="shrink-0 font-mono text-xs text-muted">{request.reference}</span>
                      <span className="min-w-0 flex-1 truncate font-medium">{request.subject}</span>
                      <span className="hidden shrink-0 text-xs text-muted sm:block">{request.customer_name ?? ""}</span>
                      <span className={`shrink-0 text-xs capitalize ${request.status === "open" ? "font-semibold text-ink" : "text-muted"}`}>{request.status}</span>
                      <span className="shrink-0 text-xs tabular-nums text-muted">{timeAgo(request.created_at)}</span>
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="mt-8">
            <h2 className="text-lg font-medium tracking-tight">People</h2>
            {organization.members.length === 0 ? (
              <p className="mt-3 text-muted">
                Nobody yet. People are added when they write in from one of the domains, or from a request's Organization panel.
              </p>
            ) : (
              <ul className="mt-4 overflow-hidden rounded-3xl border border-line">
                {organization.members.map((person) => (
                  <li key={person.id} className="flex items-center gap-3 border-t border-line px-5 py-3 first:border-t-0">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{person.name ?? person.email ?? "Unnamed"}</span>
                      {person.name && person.email && <span className="block truncate text-xs text-muted">{person.email}</span>}
                    </span>
                    <span className="shrink-0 text-xs tabular-nums text-muted">
                      {person.requests} {person.requests === 1 ? "request" : "requests"}
                    </span>
                    <button onClick={() => void takeOut(person.id)} disabled={!can(props.me, "customers.manage")} className={quietButton}>
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </>
  );
}
