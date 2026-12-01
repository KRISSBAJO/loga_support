import { ArrowLeft, Building2, Inbox as InboxIcon, Pencil, Plus, Search, Trash2, UsersRound } from "lucide-react";
import { Loading } from "../components/Loading.tsx";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { DESK_PAGE, DESK_ROW, DeskHeader, LIST_CARD, Meta, Toolbar } from "../components/DeskKit.tsx";
import { NavItem, PANEL, RAIL, RailBrand } from "../components/Rail.tsx";
import { BackLink, CARD_BAND, EmptyState, FIELD_LABEL, Field, FormPage, SectionHeading, SETTINGS_CARD, Stat, StatusPill } from "../components/SettingsKit.tsx";
import { api, ApiError, can, type Me, type Organization, type OrganizationDetail } from "../lib/api.ts";
import { timeAgo } from "../lib/time.ts";
import { toast } from "../lib/toast.tsx";
import { Avatar, darkPill, fieldClass, initialsOf, pillButton, primaryPill, quietButton } from "../lib/ui.tsx";
import { deskLink } from "../lib/deskHome.ts";
import { PhoneBar, usePhoneNav } from "../components/PhoneNav.tsx";

// Customers, by company: who there has written in, what is open, and what
// the team wants to remember about them.

const area = "w-full resize-y rounded-xl border border-line bg-surface px-3 py-2.5 text-sm leading-relaxed placeholder:text-muted";

/** "acme.com, acme.co.uk" as a list. */
const splitDomains = (text: string) => text.split(/[\s,;]+/).filter(Boolean);

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** A company's initials in a rounded square: the organization's own mark in lists and on its page. */
function OrgMark({ name, size = "md" }: { name: string; size?: "md" | "lg" }) {
  const box = size === "lg" ? "size-14 rounded-2xl text-base" : "size-11 rounded-2xl text-[13px]";
  return (
    <span aria-hidden="true" className={`grid shrink-0 place-items-center bg-stage font-semibold tracking-tight text-ink ${box}`}>
      {initialsOf(name)}
    </span>
  );
}

interface Props {
  me: Me;
  onBack: () => void;
  onSessionExpired: () => void;
  /** An organization to open on arrival, from the global search box. */
  openOrganization?: string | null;
}

export function Customers({ me, onBack, onSessionExpired, openOrganization }: Props) {
  const [organizations, setOrganizations] = useState<Organization[] | null>(null);
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<OrganizationDetail | null>(null);
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    if (openOrganization) void api.organization(openOrganization).then(setOpen, () => undefined);
  }, [openOrganization]);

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

  const canManage = can(me, "customers.manage");
  const openCount = organizations?.reduce((sum, organization) => sum + organization.open_requests, 0) ?? 0;

  const phone = usePhoneNav();
  return (
    <div className={`flex h-full gap-3 overflow-hidden bg-surface p-3 text-sm ${phone.page}`}>
      <PhoneBar nav={phone} title="Customers" subtitle={me.workspace.name} />
      <nav onClick={phone.onRailClick} aria-label="Customers" className={`${RAIL} ${phone.rail} w-60 p-4`}>
        <RailBrand title={me.workspace.name} subtitle="Customers" />
        <div className="mt-6 space-y-1">
          <NavItem icon={Building2} label="Organizations" count={organizations && !search ? organizations.length : null} active onClick={close} />
        </div>
        <div className="mt-auto">
          <NavItem icon={ArrowLeft} label="Back to inbox" count={null} active={false} onClick={onBack} />
        </div>
      </nav>

      <div className={`${PANEL} quiet-scroll min-w-0 flex-1 overflow-y-auto`}>
        <div className={DESK_PAGE}>
          {open || creating ? (
            <OrganizationPage me={me} organization={open} onSaved={setOpen} onClose={close} onFail={fail} />
          ) : (
            <>
              <button onClick={onBack} className={`${pillButton} mb-6 md:hidden`}>
                <ArrowLeft size={15} aria-hidden="true" />
                Inbox
              </button>
              <DeskHeader
                icon={Building2}
                eyebrow="Customers"
                title="Organizations"
                description="The companies your customers belong to. A request is filed under its sender's organization when your application names the company, or when their email address is at one of the organization's domains."
                actions={
                  <button onClick={() => setCreating(true)} disabled={!canManage} title={canManage ? undefined : "Your role does not allow this"} className={primaryPill}>
                    <Plus size={16} aria-hidden="true" />
                    New organization
                  </button>
                }
              />

              <label className="relative mb-5 block">
                <span className="sr-only">Search organizations</span>
                <Search size={15} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted" aria-hidden="true" />
                <input className={`${fieldClass} h-11 rounded-2xl pl-10`} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search by name or domain" />
              </label>

              {organizations === null && <Loading />}
              {organizations?.length === 0 &&
                (search ? (
                  <EmptyState icon={Search} title={`No organization matches “${search}”.`}>
                    Try part of the name, or one of its email domains.
                  </EmptyState>
                ) : (
                  <EmptyState icon={Building2} title="No organizations yet">
                    Add one with its email domain and its people's requests gather under it.
                  </EmptyState>
                ))}
              {organizations && organizations.length > 0 && (
                <>
                  <Toolbar>
                    <span className="font-semibold text-ink">{plural(organizations.length, "organization", "organizations")}</span>
                    {openCount > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{plural(openCount, "open request", "open requests")}</span>
                      </>
                    )}
                  </Toolbar>
                  <ul className={LIST_CARD}>
                    {organizations.map((organization) => (
                      <li key={organization.id}>
                        <button onClick={() => api.organization(organization.id).then(setOpen, fail)} className={`${DESK_ROW} w-full items-center text-left`}>
                          <OrgMark name={organization.name} />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[15px] font-semibold tracking-tight">{organization.name}</span>
                            <Meta>
                              {[
                                plural(organization.people, "person", "people"),
                                organization.domains.length > 0 && <span key="domains" className="truncate">{organization.domains.join(", ")}</span>,
                                organization.last_request_at && `last request ${timeAgo(organization.last_request_at)}`,
                              ]}
                            </Meta>
                          </span>
                          <span className="flex shrink-0 flex-col items-end gap-1">
                            {organization.open_requests > 0 ? (
                              <StatusPill tone="primary" dot>
                                {organization.open_requests} open
                              </StatusPill>
                            ) : (
                              <StatusPill tone="muted">None open</StatusPill>
                            )}
                            <span className="text-[11px] tabular-nums text-muted">{plural(organization.requests, "request", "requests")}</span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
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

  // The form, on its own page: a new organization, or an existing one being edited.
  if (editing) {
    return (
      <FormPage
        back={organization ? { label: organization.name, onClick: () => setEditing(false) } : { label: "All organizations", onClick: props.onClose }}
        icon={organization ? Pencil : Building2}
        title={organization ? `Edit ${organization.name}` : "New organization"}
        description="Who they are, which email domains are theirs, and what the team should know before replying."
        onSubmit={save}
        note={
          organization && can(props.me, "data.manage") ? (
            confirmDelete ? (
              <span className="flex flex-wrap items-center gap-2">
                <span>Delete? Its people and requests are kept.</span>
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
            "Anyone already on the desk from one of these domains is placed here too."
          )
        }
        actions={
          <>
            <button type="button" onClick={() => (organization ? setEditing(false) : props.onClose())} className={pillButton}>
              Cancel
            </button>
            <button type="submit" disabled={busy || !changed || !name.trim()} className={primaryPill}>
              {organization ? "Save changes" : "Add organization"}
            </button>
          </>
        }
      >
        <Field label="Name">
          <input className={fieldClass} value={name} onChange={(event) => setName(event.target.value)} placeholder="Acme Ltd" maxLength={200} required autoFocus={!organization} />
        </Field>
        <Field label="Email domains" optional hint="Anyone who writes in from an address at one of these is placed here, including people who already have.">
          <input className={fieldClass} value={domains} onChange={(event) => setDomains(event.target.value)} placeholder="acme.com, acme.co.uk" />
        </Field>
        <Field label="Notes" hint="Seen by the team only.">
          <textarea
            className={area}
            rows={4}
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            maxLength={5000}
            placeholder="Their plan, who to escalate to, anything an agent should know before replying."
          />
        </Field>
      </FormPage>
    );
  }

  if (!organization) return null;

  return (
    <>
      <BackLink label="All organizations" onClick={props.onClose} />

      {/* Who they are, at a glance. */}
      <section className={SETTINGS_CARD}>
        <header className={`flex flex-wrap items-start justify-between gap-4 ${CARD_BAND}`}>
          <div className="flex min-w-0 flex-1 basis-72 items-center gap-4">
            <OrgMark name={organization.name} size="lg" />
            <div className="min-w-0">
              <p className={FIELD_LABEL}>Organization</p>
              <h1 className="mt-0.5 truncate text-[1.75rem] font-semibold leading-tight tracking-[-0.03em]">{organization.name}</h1>
              {organization.external_id && (
                <p className="mt-1 text-[13px] text-muted">
                  Named by your application as <span className="font-mono text-ink">{organization.external_id}</span>
                </p>
              )}
            </div>
          </div>
          <button type="button" onClick={() => setEditing(true)} disabled={!can(props.me, "customers.manage")} className={pillButton}>
            <Pencil size={14} aria-hidden="true" />
            Edit
          </button>
        </header>
        <div className={`grid gap-3 border-t border-line sm:grid-cols-3 ${CARD_BAND}`}>
          <Stat label="People" value={organization.people} />
          <Stat label="Requests" value={organization.requests} />
          <Stat label="Open" value={organization.open_requests} tone={organization.open_requests > 0 ? "warn" : undefined} />
        </div>
        <dl className={`grid gap-6 border-t border-line sm:grid-cols-[14rem_1fr] ${CARD_BAND}`}>
          <div className="min-w-0">
            <dt className={FIELD_LABEL}>Email domains</dt>
            <dd className="mt-2 flex flex-wrap gap-1.5">
              {organization.domains.length > 0 ? (
                organization.domains.map((domain) => (
                  <StatusPill key={domain} tone="plain">
                    {domain}
                  </StatusPill>
                ))
              ) : (
                <span className="text-[13px] text-muted">None</span>
              )}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className={FIELD_LABEL}>Notes · team only</dt>
            <dd className={`mt-2 whitespace-pre-line text-[14px] leading-relaxed ${organization.notes ? "" : "text-muted"}`}>{organization.notes ?? "None"}</dd>
          </div>
        </dl>
      </section>

      <section className="mt-10">
        <SectionHeading icon={InboxIcon} title="Requests" aside={<span className="text-xs tabular-nums text-muted">{organization.recent.length || ""}</span>} />
        {organization.recent.length === 0 ? (
          <div className="mt-3">
            <EmptyState icon={InboxIcon} title="Nothing from this organization yet" />
          </div>
        ) : (
          <ul className={`${LIST_CARD} mt-3`}>
            {organization.recent.map((request) => (
              <li key={request.id}>
                <a href={deskLink(`?ticket=${request.id}`)} className={`${DESK_ROW} items-center`}>
                  <Avatar name={request.customer_name ?? request.subject} size="md" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-semibold tracking-tight">{request.subject}</span>
                    <Meta>{[<span key="reference" className="font-mono">{request.reference}</span>, request.customer_name, timeAgo(request.created_at)]}</Meta>
                  </span>
                  <StatusPill tone={request.status === "open" ? "primary" : "muted"} dot={request.status === "open"}>
                    <span className="capitalize">{request.status}</span>
                  </StatusPill>
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="mt-10">
        <SectionHeading icon={UsersRound} title="People" aside={<span className="text-xs tabular-nums text-muted">{organization.members.length || ""}</span>} />
        {organization.members.length === 0 ? (
          <div className="mt-3">
            <EmptyState icon={UsersRound} title="Nobody yet">
              People are added when they write in from one of the domains, or from a request's Organization panel.
            </EmptyState>
          </div>
        ) : (
          <ul className={`${LIST_CARD} mt-3`}>
            {organization.members.map((person) => (
              <li key={person.id} className={`${DESK_ROW} items-center`}>
                <Avatar name={person.name ?? person.email} size="md" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14px] font-semibold tracking-tight">{person.name ?? person.email ?? "Unnamed"}</span>
                  <Meta>{[person.name && person.email, plural(person.requests, "request", "requests")]}</Meta>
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
  );
}
