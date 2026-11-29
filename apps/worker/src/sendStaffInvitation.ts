import { hashToken, randomToken, withWorkspace, type Pool, type SendStaffInvitationPayload } from "@logaxp/db";
import { BRAND_NAME } from "./brand.ts";
import type { EmailTransport } from "./email.ts";

const ROLE_LINE: Record<string, string> = {
  admin: "You will be an administrator: you can answer requests and manage the workspace's settings and team.",
  agent: "You will be an agent: you can answer requests and work with the rest of the team.",
};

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
    const { rows } = await tx.query<{ email: string; role: string; workspace_name: string; invited_by: string; days_left: number }>(
      `UPDATE invitations i SET token_hash = $2
         FROM workspaces w, staff_memberships m
        WHERE i.id = $1 AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
          AND w.id = i.workspace_id
          AND m.workspace_id = i.workspace_id AND m.id = i.invited_by_membership_id
      RETURNING i.email::text AS email, i.role, w.name AS workspace_name, m.display_name AS invited_by,
                GREATEST(1, ceil(extract(epoch FROM i.expires_at - now()) / 86400))::int AS days_left`,
      [payload.invitationId, hashToken(token)],
    );
    return rows[0];
  });
  if (!invitation) return;

  await transport.send({
    to: invitation.email,
    fromName: BRAND_NAME,
    subject: `${invitation.invited_by} invited you to ${invitation.workspace_name} on ${BRAND_NAME}`,
    text: [
      `${invitation.invited_by} invited you to join ${invitation.workspace_name}'s support team on ${BRAND_NAME}.`,
      ROLE_LINE[invitation.role] ?? "",
      "",
      "Accept the invitation:",
      // The token rides in the fragment, which browsers never send to a server or log.
      `${webOrigin}/invite#token=${token}`,
      "",
      `The link works once and expires in ${invitation.days_left} ${invitation.days_left === 1 ? "day" : "days"}. If you were not expecting this, you can ignore this email.`,
    ].join("\n"),
  });
}
