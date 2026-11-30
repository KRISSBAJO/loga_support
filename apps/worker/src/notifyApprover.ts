import { mintPortalLoginToken, withWorkspace, type NotifyApproverPayload, type Pool } from "@logaxp/db";
import type { EmailTransport, OutboundEmail } from "./email.ts";
import { portalSignInUrl, type PortalAddress } from "./portalUrl.ts";

/** A decision can wait a few days in an inbox. The link still works once. */
const APPROVAL_LINK_MINUTES = 7 * 24 * 60;

/**
 * Tells a manager that a request is waiting for their decision. The email says
 * who is asking and for which service, and links to the employee portal. The
 * answers given on the form stay in the portal, behind the sign-in.
 */
export async function notifyApprover(
  pool: Pool,
  transport: EmailTransport,
  portal: PortalAddress,
  payload: NotifyApproverPayload,
): Promise<void> {
  const email = await withWorkspace(pool, payload.workspaceId, async (tx): Promise<OutboundEmail | null> => {
    const { rows } = await tx.query<{
      status: string;
      approver_contact_id: string;
      email: string | null;
      requester: string | null;
      service: string;
      workspace_name: string;
      workspace_slug: string;
      on_behalf_of: string | null;
    }>(
      `SELECT a.status, ac.id AS approver_contact_id, ac.email::text AS email, rc.display_name AS requester,
              s.name AS service, w.name AS workspace_name, w.slug::text AS workspace_slug,
              (SELECT fc.display_name FROM employees f JOIN contacts fc ON fc.id = f.contact_id WHERE f.id = a.delegated_from_employee_id) AS on_behalf_of
         FROM approvals a
         JOIN employees ae ON ae.id = a.approver_employee_id AND ae.deactivated_at IS NULL
         JOIN contacts ac ON ac.id = ae.contact_id AND ac.erased_at IS NULL
         JOIN tickets t ON t.id = a.ticket_id
         JOIN contacts rc ON rc.id = t.contact_id
         JOIN services s ON s.id = t.service_id
         JOIN workspaces w ON w.id = a.workspace_id
        WHERE a.id = $1`,
      [payload.approvalId],
    );
    const approval = rows[0];
    // Decided already, or nobody to write to.
    if (!approval?.email || approval.status !== "pending") return null;

    const token = await mintPortalLoginToken(tx, payload.workspaceId, approval.approver_contact_id, APPROVAL_LINK_MINUTES);
    const link = portalSignInUrl(portal, approval.workspace_slug, token, "/approvals", "employee");
    const who = approval.requester ?? "Someone on your team";
    return {
      to: approval.email,
      workspaceId: payload.workspaceId,
      fromName: approval.workspace_name,
      subject: `${payload.reminder ? "Still waiting" : "Waiting"} for your decision: ${approval.service}`,
      text: [
        `${who} has asked for “${approval.service}” and it ${payload.reminder ? "is still waiting for" : "needs"} your approval before work begins.`,
        ...(approval.on_behalf_of ? ["", `You are deciding this for ${approval.on_behalf_of}, who is away.`] : []),
        "",
        `See the request and decide: ${link}`,
        "",
        "The link signs you in and works once.",
      ].join("\n"),
    };
  });

  if (email) await transport.send(email);
}
