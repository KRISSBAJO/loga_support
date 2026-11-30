import { DESK_LABEL, type Desk } from "../../lib/desk.ts";
import { Loading } from "../../components/Loading.tsx";
import { toast } from "../../lib/toast.tsx";
import { Mail, UserPlus } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Dialog } from "../../components/Dialog.tsx";
import { Eyebrow, PageHeading } from "../../components/Rail.tsx";
import { api, ApiError, type Me, type PendingInvitation, type PeopleOverview, type StaffRole, type TeamMember, type RoleSummary } from "../../lib/api.ts";
import { timeAgo } from "../../lib/time.ts";
import { Avatar, fieldClass, pillButton, primaryPill, quietButton } from "../../lib/ui.tsx";
import { ConfirmButton } from "../Settings.tsx";

const CARD = "rounded-3xl border border-line bg-surface shadow-card";
const ROLES: { role: StaffRole; label: string; detail: string }[] = [
  { role: "agent", label: "Agent", detail: "Answers requests, writes notes and works the queues." },
  { role: "admin", label: "Administrator", detail: "Everything an agent does, plus settings, people, queues and credentials." },
];
const ROLE_LABEL: Record<StaffRole, string> = { agent: "Agent", admin: "Administrator" };

/** Who works in this workspace, and who has been invited to. */
export function PeopleSettings({ me, onError }: { me: Me; onError: (caught: unknown) => void }) {
  const [people, setPeople] = useState<PeopleOverview | null>(null);
  const [inviting, setInviting] = useState(false);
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

  return (
    <>
      <PageHeading trail={`${me.workspace.name} / Settings`} title="People">
        Everyone who can sign in to this workspace. Invite teammates by email; they choose their own name and password.
      </PageHeading>

      {inviting && (
        <InviteDialog
          onClose={() => setInviting(false)}
          onSent={(email) => {
            setInviting(false);
            setNotice(`Invitation sent to ${email}. The link works for 7 days.`);
            void load();
          }}
        />
      )}

      {people === null && <Loading />}

      {people && (
        <div className="space-y-6">
          <section className={CARD}>
            <header className="flex flex-wrap items-center justify-between gap-3 px-6 py-5 sm:px-7">
              <div>
                <h2 className="text-xl font-medium tracking-tight">Team</h2>
                <p className="mt-0.5 text-muted">
                  {active.length} {active.length === 1 ? "person" : "people"}
                </p>
              </div>
              <button className={primaryPill} onClick={() => setInviting(true)}>
                <UserPlus size={15} aria-hidden="true" />
                Invite teammate
              </button>
            </header>
            <ul className="divide-y divide-line border-t border-line">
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
          </section>

          {people.invitations.length > 0 && (
            <section className={CARD}>
              <div className="px-6 pt-6 sm:px-7">
                <Eyebrow>Waiting to join</Eyebrow>
              </div>
              <ul className="mt-3 divide-y divide-line border-t border-line">
                {people.invitations.map((invitation) => (
                  <InvitationRow
                    key={invitation.id}
                    invitation={invitation}
                    onResend={() => act(() => api.resendInvitation(invitation.id), `A new link was sent to ${invitation.email}.`)}
                    onRevoke={() => act(() => api.revokeInvitation(invitation.id))}
                  />
                ))}
              </ul>
            </section>
          )}

          {removed.length > 0 && (
            <section className={CARD}>
              <div className="px-6 pt-6 sm:px-7">
                <Eyebrow>Removed</Eyebrow>
                <p className="mt-2 leading-relaxed text-muted">They cannot sign in. Their past replies keep their name.</p>
              </div>
              <ul className="mt-3 divide-y divide-line border-t border-line">
                {removed.map((member) => (
                  <li key={member.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-6 py-4 text-muted sm:px-7">
                    <Avatar name={member.display_name} />
                    <div className="min-w-0 flex-1 basis-48">
                      <p className="truncate font-medium">{member.display_name}</p>
                      <p className="truncate text-xs">{member.email}</p>
                    </div>
                    <button
                      className={pillButton}
                      onClick={() => void act(() => api.updateMember(member.id, { active: true }), `${member.display_name} can sign in again.`)}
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
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-6 py-4 sm:px-7">
      <Avatar name={member.display_name} tone={member.is_you ? "ink" : "plain"} />
      <div className="min-w-0 flex-1 basis-48">
        <p className="flex items-center gap-2 font-medium">
          <span className="truncate">{member.display_name}</span>
          {member.is_you && <span className="rounded-md bg-sunken px-1.5 py-0.5 text-[11px] font-medium text-muted">You</span>}
        </p>
        <p className="truncate text-xs text-muted">
          {member.email}
          {tickets > 0 && ` · ${tickets} open ${tickets === 1 ? "ticket" : "tickets"}`}
        </p>
      </div>
      {props.showDesks && (
        <div role="group" aria-label={`Desks for ${member.display_name}`} className="flex gap-1">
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
                className={`h-8 rounded-full border px-3 text-xs font-medium transition-colors disabled:cursor-default ${
                  on ? "border-ink bg-ink text-white" : "border-line text-muted hover:border-line-strong hover:text-ink"
                }`}
              >
                {DESK_LABEL[desk]}
              </button>
            );
          })}
        </div>
      )}
      {member.is_you ? (
        <span className="text-xs text-muted">{props.roles.find((role) => role.id === member.custom_role_id)?.name ?? ROLE_LABEL[member.role]}</span>
      ) : (
        <>
          <select
            aria-label={`Role for ${member.display_name}`}
            value={member.role === "admin" ? "admin" : (member.custom_role_id ?? "agent")}
            onChange={(event) => props.onRole(event.target.value)}
            className="h-9 rounded-xl border border-line bg-surface px-2.5 text-sm font-medium"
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
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-6 py-4 sm:px-7">
      <span className="grid size-9 shrink-0 place-items-center rounded-full border border-dashed border-line-strong text-muted">
        <Mail size={15} aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1 basis-48">
        <p className="flex flex-wrap items-center gap-2 font-medium">
          <span className="truncate">{invitation.email}</span>
          <span className="rounded-md bg-sunken px-1.5 py-0.5 text-[11px] font-medium text-muted">{ROLE_LABEL[invitation.role]}</span>
        </p>
        <p className={`text-xs ${invitation.expired ? "font-medium text-danger" : "text-muted"}`}>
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

function InviteDialog({ onClose, onSent }: { onClose: () => void; onSent: (email: string) => void }) {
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
    <Dialog
      title="Invite a teammate"
      subtitle="We email them a link that works once, for 7 days."
      icon={<UserPlus size={20} aria-hidden="true" />}
      onClose={onClose}
      dismissable={!busy}
    >
      <form onSubmit={submit}>
        <label className="mt-6 block font-medium">
          Email address
          <input
            autoFocus
            type="email"
            autoComplete="off"
            className={`${fieldClass} mt-2 h-12 font-normal`}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="name@company.com"
            required
          />
        </label>

        <fieldset className="mt-5">
          <legend className="font-medium">What they can do</legend>
          <div className="mt-2 space-y-2">
            {ROLES.map((option) => (
              <label
                key={option.role}
                className={`flex cursor-pointer items-start gap-3 rounded-2xl border p-4 transition-colors ${
                  role === option.role ? "border-ink bg-canvas" : "border-line hover:border-line-strong"
                }`}
              >
                <input
                  type="radio"
                  name="role"
                  className="mt-0.5 h-4 w-4 accent-ink"
                  checked={role === option.role}
                  onChange={() => setRole(option.role)}
                />
                <span>
                  <span className="block font-medium">{option.label}</span>
                  <span className="mt-0.5 block leading-relaxed text-muted">{option.detail}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        {error && (
          <p role="alert" className="mt-4 rounded-xl bg-danger-soft px-4 py-2.5 text-danger">
            {error}
          </p>
        )}
        <div className="mt-7 flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy} className={`${pillButton} h-11 px-5`}>
            Cancel
          </button>
          <button type="submit" disabled={busy || !email.trim()} className={`${primaryPill} h-11 px-6`}>
            {busy ? "Sending…" : "Send invitation"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
