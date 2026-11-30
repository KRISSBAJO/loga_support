import { DESK_LABEL, type Desk } from "../../lib/desk.ts";
import { Loading } from "../../components/Loading.tsx";
import { toast } from "../../lib/toast.tsx";
import { Mail, MailPlus, Search, UserPlus, UserX, UsersRound } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { PageHeading } from "../../components/Rail.tsx";
import { CardHeader, CardSection, Field, FIELD_LABEL, FormPage, IconTile, SETTINGS_CARD, StatusPill } from "../../components/SettingsKit.tsx";
import { api, ApiError, type Me, type PendingInvitation, type PeopleOverview, type StaffRole, type TeamMember, type RoleSummary } from "../../lib/api.ts";
import { timeAgo } from "../../lib/time.ts";
import { Avatar, fieldClass, pillButton, primaryPill, quietButton } from "../../lib/ui.tsx";
import { ConfirmButton } from "../Settings.tsx";
import { BulkInvite } from "./BulkInvite.tsx";

const ROLES: { role: StaffRole; label: string; detail: string }[] = [
  { role: "agent", label: "Agent", detail: "Answers requests, writes notes and works the queues." },
  { role: "admin", label: "Administrator", detail: "Everything an agent does, plus settings, people, queues and credentials." },
];
const ROLE_LABEL: Record<StaffRole, string> = { agent: "Agent", admin: "Administrator" };

/** A list inside a card: rows ruled off from each other in one rounded frame. */
const DIVIDED_LIST = "divide-y divide-line overflow-hidden rounded-2xl border border-line";
const ROW = "flex flex-wrap items-center gap-x-4 gap-y-2 bg-surface px-4 py-4 sm:px-5";

/** Who works in this workspace, and who has been invited to. */
export function PeopleSettings({ me, onError }: { me: Me; onError: (caught: unknown) => void }) {
  const [people, setPeople] = useState<PeopleOverview | null>(null);
  const [inviting, setInviting] = useState<false | "one" | "list">(false);
  const [find, setFind] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [roles, setRoles] = useState<RoleSummary[]>([]);
  useEffect(() => {
    api.roles().then((overview) => setRoles(overview.roles), () => setRoles([]));
  }, []);
  const setNotice = (message: string | null) => {
    if (message) toast.say(message);
  };

  const load = useCallback(() => api.adminPeople().then(setPeople, onError), [onError]);
  useEffect(() => {
    void load();
  }, [load]);

  const act = (action: () => Promise<unknown>, done?: string) =>
    action().then(() => {
      setNotice(done ?? null);
      return load();
    }, onError);

  const active = people?.members.filter((member) => !member.deactivated_at) ?? [];
  const removed = people?.members.filter((member) => member.deactivated_at) ?? [];
  const needle = find.trim().toLowerCase();
  const waiting = (people?.invitations ?? []).filter((invitation) => !needle || invitation.email.includes(needle) || invitation.name?.toLowerCase().includes(needle));

  // Inviting opens its own page, with a way back to the team.
  if (inviting === "list") {
    return (
      <BulkInvite
        onBack={() => setInviting(false)}
        onError={onError}
        onDone={(message) => {
          setInviting(false);
          setNotice(message);
          void load();
        }}
      />
    );
  }
  if (inviting) {
    return (
      <InvitePage
        onClose={() => setInviting(false)}
        onSent={(email) => {
          setInviting(false);
          setNotice(`Invitation sent to ${email}. The link works for 7 days.`);
          void load();
        }}
      />
    );
  }

  return (
    <>
      <PageHeading trail={`${me.workspace.name} / Settings`} title="People">
        Everyone who can sign in to this workspace. Invite teammates by email; they choose their own name and password.
      </PageHeading>

      {people === null && <Loading />}

      {people && (
        <div className="space-y-6">
          <section className={SETTINGS_CARD}>
            <CardHeader
              icon={UsersRound}
              tone="ink"
              title="Team"
              description={`${active.length} ${active.length === 1 ? "person" : "people"} can sign in. Choose what each may do, and which desks they work.`}
              aside={
                <div className="flex flex-wrap gap-2">
                  <button className={pillButton} onClick={() => setInviting("list")}>
                    <MailPlus size={15} aria-hidden="true" />
                    Invite a list
                  </button>
                  <button className={primaryPill} onClick={() => setInviting("one")}>
                    <UserPlus size={15} aria-hidden="true" />
                    Invite teammate
                  </button>
                </div>
              }
            />
            <CardSection>
              <ul className={DIVIDED_LIST}>
                {active.map((member) => (
                  <MemberRow
                    key={member.id}
                    member={member}
                    showDesks={me.employee_portal_url !== null}
                    onDesks={(desks) => act(() => api.updateMember(member.id, { desks }), `${member.display_name}'s desks were updated.`)}
                    roles={roles}
                    onRole={(choice) =>
                      act(() =>
                        api.updateMember(member.id, choice === "admin" ? { role: "admin" } : { role: "agent", custom_role_id: choice === "agent" ? null : choice }),
                      )
                    }
                    onRemove={() => act(() => api.updateMember(member.id, { active: false }), `${member.display_name} has been removed and signed out.`)}
                  />
                ))}
              </ul>
            </CardSection>
          </section>

          {people.invitations.length > 0 && (
            <section className={SETTINGS_CARD}>
              <CardHeader
                icon={Mail}
                tone="primary"
                title="Waiting to join"
                description={`${people.invitations.length.toLocaleString()} invited, not signed in yet. Send the link again if it was missed, or withdraw it.`}
                aside={
                  people.invitations.length > 1 ? (
                    <ConfirmButton
                      label="Send again to everyone"
                      question={`Send a fresh link to all ${people.invitations.length.toLocaleString()} people still waiting? Each link works for 7 more days.`}
                      onConfirm={() =>
                        act(
                          () => api.resendWaitingInvitations(),
                          `Fresh links are going out to ${people.invitations.length.toLocaleString()} people${people.invitations.length > 20 ? ", a couple a second" : ""}.`,
                        )
                      }
                    />
                  ) : undefined
                }
              />
              <CardSection>
                {people.invitations.length > 8 && (
                  <label className="mb-3 flex items-center gap-2 rounded-xl border border-line bg-surface px-3">
                    <Search size={14} className="text-muted" aria-hidden="true" />
                    <input
                      className="h-10 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted"
                      placeholder="Find someone waiting by name or email"
                      value={find}
                      onChange={(event) => setFind(event.target.value)}
                      aria-label="Find an invitation"
                    />
                  </label>
                )}
                <ul className={DIVIDED_LIST}>
                  {waiting.slice(0, showAll ? waiting.length : 25).map((invitation) => (
                    <InvitationRow
                      key={invitation.id}
                      invitation={invitation}
                      onResend={() => act(() => api.resendInvitation(invitation.id), `A new link was sent to ${invitation.email}.`)}
                      onRevoke={() => act(() => api.revokeInvitation(invitation.id))}
                    />
                  ))}
                  {waiting.length === 0 && <li className={`${ROW} text-[13px] text-muted`}>Nobody waiting matches "{find}".</li>}
                </ul>
                {!showAll && waiting.length > 25 && (
                  <button type="button" className={`${quietButton} mt-3`} onClick={() => setShowAll(true)}>
                    Show all {waiting.length.toLocaleString()}
                  </button>
                )}
              </CardSection>
            </section>
          )}

          {removed.length > 0 && (
            <section className={SETTINGS_CARD}>
              <CardHeader icon={UserX} tone="muted" title="Removed" description="They cannot sign in. Their past replies keep their name." />
              <CardSection>
                <ul className={DIVIDED_LIST}>
                  {removed.map((member) => (
                    <li key={member.id} className={`${ROW} text-muted`}>
                      <Avatar name={member.display_name} />
                      <div className="min-w-0 flex-1 basis-48">
                        <p className="truncate font-semibold">{member.display_name}</p>
                        <p className="mt-0.5 truncate text-[13px]">{member.email}</p>
                      </div>
                      <StatusPill tone="muted">Removed</StatusPill>
                      <button
                        className={pillButton}
                        onClick={() => void act(() => api.updateMember(member.id, { active: true }), `${member.display_name} can sign in again.`)}
                      >
                        Restore
                      </button>
                    </li>
                  ))}
                </ul>
              </CardSection>
            </section>
          )}
        </div>
      )}
    </>
  );
}

function MemberRow(props: {
  member: TeamMember;
  /** True once the workspace has an employee desk: before that there is only one desk to be on. */
  showDesks: boolean;
  onDesks: (desks: Desk[]) => void;
  /** The workspace's custom roles, to choose from beside the two built-in ones. */
  roles: RoleSummary[];
  /** "admin", "agent", or a custom role's id. */
  onRole: (choice: string) => void;
  onRemove: () => Promise<void>;
}) {
  const { member } = props;
  const toggle = (desk: Desk) => {
    const next = member.desks.includes(desk) ? member.desks.filter((entry) => entry !== desk) : [...member.desks, desk];
    // Everyone works at least one desk.
    if (next.length > 0) props.onDesks(next);
  };
  const tickets = member.open_tickets;
  return (
    <li className={ROW}>
      <Avatar name={member.display_name} tone={member.is_you ? "ink" : "plain"} />
      <div className="min-w-0 flex-1 basis-48">
        <p className="flex items-center gap-2 font-semibold">
          <span className="truncate">{member.display_name}</span>
          {member.is_you && <StatusPill tone="muted">You</StatusPill>}
        </p>
        <p className="mt-0.5 truncate text-[13px] text-muted">
          {member.email}
          {tickets > 0 && ` · ${tickets} open ${tickets === 1 ? "ticket" : "tickets"}`}
        </p>
      </div>
      {props.showDesks && (
        <div role="group" aria-label={`Desks for ${member.display_name}`} className="inline-flex gap-1 rounded-full bg-stage p-1">
          {(["customer", "employee"] as const).map((desk) => {
            const on = member.desks.includes(desk);
            return (
              <button
                key={desk}
                type="button"
                aria-pressed={on}
                disabled={member.is_you || (on && member.desks.length === 1)}
                title={member.is_you ? "Another administrator changes your own access" : on && member.desks.length === 1 ? "Everyone works at least one desk" : undefined}
                onClick={() => toggle(desk)}
                className={`h-7 whitespace-nowrap rounded-full px-3 text-xs font-semibold transition-colors disabled:cursor-default ${
                  on ? "bg-ink text-white shadow-sm" : "text-muted hover:bg-surface hover:text-ink"
                }`}
              >
                {DESK_LABEL[desk]}
              </button>
            );
          })}
        </div>
      )}
      {member.is_you ? (
        <StatusPill tone="plain">{props.roles.find((role) => role.id === member.custom_role_id)?.name ?? ROLE_LABEL[member.role]}</StatusPill>
      ) : (
        <>
          <select
            aria-label={`Role for ${member.display_name}`}
            value={member.role === "admin" ? "admin" : (member.custom_role_id ?? "agent")}
            onChange={(event) => props.onRole(event.target.value)}
            className="h-9 rounded-full border border-line bg-surface pl-3.5 pr-2 text-[13px] font-semibold transition-colors hover:border-line-strong"
          >
            {ROLES.map((option) => (
              <option key={option.role} value={option.role}>
                {option.label}
              </option>
            ))}
            {props.roles.map((role) => (
              <option key={role.id} value={role.id}>
                {role.name}
              </option>
            ))}
          </select>
          <ConfirmButton
            label="Remove"
            question={
              tickets > 0
                ? `Remove ${member.display_name}? They are signed out at once. Their ${tickets} open ${tickets === 1 ? "ticket stays" : "tickets stay"} assigned until you reassign.`
                : `Remove ${member.display_name}? They are signed out at once.`
            }
            onConfirm={props.onRemove}
          />
        </>
      )}
    </li>
  );
}

function InvitationRow(props: { invitation: PendingInvitation; onResend: () => Promise<void>; onRevoke: () => Promise<void> }) {
  const { invitation } = props;
  const [sending, setSending] = useState(false);
  const days = Math.max(1, Math.ceil((Date.parse(invitation.expires_at) - Date.now()) / 86_400_000));
  return (
    <li className={ROW}>
      <IconTile icon={Mail} tone={invitation.expired ? "danger" : "muted"} size="sm" />
      <div className="min-w-0 flex-1 basis-48">
        <p className="flex flex-wrap items-center gap-2 font-semibold">
          <span className="truncate">{invitation.name ?? invitation.email}</span>
          {invitation.name && <span className="truncate text-[13px] font-normal text-muted">{invitation.email}</span>}
          <StatusPill tone="muted">{ROLE_LABEL[invitation.role]}</StatusPill>
          {invitation.queues.map((queue) => (
            <StatusPill key={queue} tone="plain">
              {queue}
            </StatusPill>
          ))}
          {invitation.expired && <StatusPill tone="danger">Expired</StatusPill>}
        </p>
        <p className={`mt-0.5 text-[13px] ${invitation.expired ? "font-medium text-danger" : "text-muted"}`}>
          Invited by {invitation.invited_by} {timeAgo(invitation.created_at)} ·{" "}
          {invitation.expired ? "The link has expired" : `expires in ${days} ${days === 1 ? "day" : "days"}`}
        </p>
      </div>
      <button
        className={quietButton}
        disabled={sending}
        onClick={() => {
          setSending(true);
          void props.onResend().finally(() => setSending(false));
        }}
      >
        {sending ? "Sending…" : "Send again"}
      </button>
      <ConfirmButton label="Withdraw" question="Stop this invitation working?" onConfirm={props.onRevoke} />
    </li>
  );
}

/** Inviting a teammate: its own page, with a way back to the team. */
function InvitePage({ onClose, onSent }: { onClose: () => void; onSent: (email: string) => void }) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<StaffRole>("agent");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.inviteTeammate(email.trim(), role);
      onSent(email.trim());
    } catch (caught) {
      setError(
        caught instanceof ApiError && caught.status === 409
          ? caught.message
          : caught instanceof ApiError && caught.status === 400
            ? "That does not look like an email address."
            : "The invitation could not be sent. Please try again.",
      );
      setBusy(false);
    }
  }

  return (
    <FormPage
      back={{ label: "People", onClick: () => !busy && onClose() }}
      icon={UserPlus}
      title="Invite a teammate"
      description="We email them a link that works once, for 7 days."
      onSubmit={submit}
      note="They choose their own name and password when they accept."
      actions={
        <>
          <button type="button" onClick={onClose} disabled={busy} className={pillButton}>
            Cancel
          </button>
          <button type="submit" disabled={busy || !email.trim()} className={primaryPill}>
            {busy ? "Sending…" : "Send invitation"}
          </button>
        </>
      }
    >
      <Field label="Email address">
        <input
          autoFocus
          type="email"
          autoComplete="off"
          className={`${fieldClass} h-11 text-[15px]`}
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          placeholder="name@company.com"
          required
        />
      </Field>

      <fieldset>
        <legend className={FIELD_LABEL}>What they can do</legend>
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          {ROLES.map((option) => (
            <label
              key={option.role}
              className={`flex cursor-pointer items-start gap-3 rounded-2xl border p-4 transition-colors ${
                role === option.role ? "border-ink bg-canvas" : "border-line hover:border-line-strong"
              }`}
            >
              <input type="radio" name="role" className="mt-0.5 h-4 w-4 accent-ink" checked={role === option.role} onChange={() => setRole(option.role)} />
              <span>
                <span className="block font-semibold">{option.label}</span>
                <span className="mt-0.5 block text-[13px] leading-relaxed text-muted">{option.detail}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      {error && (
        <p role="alert" className="rounded-xl bg-danger-soft px-4 py-2.5 text-[14px] text-danger">
          {error}
        </p>
      )}
    </FormPage>
  );
}
