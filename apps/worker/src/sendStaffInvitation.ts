import { hashToken, randomToken, withWorkspace, type Pool, type SendStaffInvitationPayload } from "@logaxp/db";
import { BRAND_NAME } from "./brand.ts";
import type { EmailTransport } from "./email.ts";
import { actionEmail } from "./emailLayout.ts";

const ROLE_LINE: Record<string, string> = {
  admin: "As an administrator you can answer requests and look after the workspace's settings and team.",
  agent: "As an agent you can answer requests and work alongside the rest of the team.",
};
const ROLE_NAME: Record<string, string> = { admin: "Administrator", agent: "Agent" };

/**
 * Emails an invitation to join a workspace. The link's token is made here, so
 * it never sits in the job queue, and it replaces any earlier link for the
 * same invitation. Nothing is sent for an invitation that is no longer open.
 */
export async function sendStaffInvitation(
  pool: Pool,
  transport: EmailTransport,
  webOrigin: string,
  payload: SendStaffInvitationPayload,
): Promise<void> {
  const token = randomToken();
  const invitation = await withWorkspace(pool, payload.workspaceId, async (tx) => {
    const { rows } = await tx.query<{
      email: string; role: string; workspace_name: string; brand_color: string | null; invited_by: string; days_left: number; queues: string[];
    }>(
      `UPDATE invitations i SET token_hash = $2
         FROM workspaces w, staff_memberships m
        WHERE i.id = $1 AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
          AND w.id = i.workspace_id
          AND m.workspace_id = i.workspace_id AND m.id = i.invited_by_membership_id
      RETURNING i.email::text AS email, i.role, w.name AS workspace_name, w.brand_color, m.display_name AS invited_by,
                COALESCE((SELECT array_agg(t.name ORDER BY lower(t.name)) FROM teams t WHERE t.id = ANY (i.team_ids)), '{}') AS queues,
                GREATEST(1, ceil(extract(epoch FROM i.expires_at - now()) / 86400))::int AS days_left`,
      [payload.invitationId, hashToken(token)],
    );
    return rows[0];
  });
  if (!invitation) return;

  const days = `${invitation.days_left} ${invitation.days_left === 1 ? "day" : "days"}`;
  const laidOut = actionEmail({
    brand: { name: invitation.workspace_name, color: invitation.brand_color },
    preview: `Join ${invitation.workspace_name} on ${BRAND_NAME}. The invitation is open for ${days}.`,
    heading: `Join ${invitation.workspace_name}`,
    body: [`${invitation.invited_by} invited you to join ${invitation.workspace_name}'s team on ${BRAND_NAME}.`, ROLE_LINE[invitation.role] ?? ""].filter(Boolean),
    facts: [
      { label: "Workspace", value: invitation.workspace_name },
      { label: "Your role", value: ROLE_NAME[invitation.role] ?? invitation.role },
      ...(invitation.queues.length ? [{ label: invitation.queues.length === 1 ? "Queue" : "Queues", value: invitation.queues.join(", ") }] : []),
      { label: "Invited by", value: invitation.invited_by },
    ],
    // The token rides in the fragment, which browsers never send to a server or log.
    action: { label: "Accept invitation", url: `${webOrigin}/invite#token=${token}` },
    note: `This invitation works once and is open for ${days}. You'll choose your own password. If you weren't expecting it, you can ignore this email.`,
  });
  await transport.send({
    to: invitation.email,
    fromName: `${invitation.workspace_name} on ${BRAND_NAME}`,
    subject: `${invitation.invited_by} invited you to ${invitation.workspace_name} on ${BRAND_NAME}`,
    ...laidOut,
  });
}
