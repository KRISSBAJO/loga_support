import { withWorkspace, type NotifyStaffPayload, type Pool } from "@logaxp/db";
import { BRAND_NAME } from "./brand.ts";
import type { EmailTransport, OutboundEmail } from "./email.ts";
import { actionEmail } from "./emailLayout.ts";

/**
 * Emails an agent about their own work: a ticket was assigned to them, or the
 * customer on their ticket replied. Each agent chooses which of these they
 * get. The email names the ticket and links to it; it carries no customer text.
 */
export async function notifyStaff(
  pool: Pool,
  transport: EmailTransport,
  webOrigin: string,
  payload: NotifyStaffPayload,
): Promise<void> {
  const email = await withWorkspace(pool, payload.workspaceId, async (tx): Promise<OutboundEmail | null> => {
    const { rows } = await tx.query<{
      notify_assigned: boolean;
      notify_customer_reply: boolean;
      notify_due_soon: boolean;
      notify_mentions: boolean;
      waiting_on: string;
      email: string | null;
      reference: string;
      subject: string;
      status: string;
      assignee_id: string | null;
      workspace_name: string;
      brand_color: string | null;
      desk: string;
      can_see: boolean;
    }>(
      `SELECT m.notify_assigned, m.notify_customer_reply, m.notify_due_soon, m.notify_mentions, t.waiting_on, staff_email_for_membership(m.id) AS email,
              t.reference, t.subject, t.status, t.assignee_id, w.name AS workspace_name, w.brand_color, t.desk,
              staff_can_see(m.id, t.desk, t.service_id, t.confidential) AS can_see
         FROM staff_memberships m
         JOIN tickets t ON t.workspace_id = m.workspace_id AND t.id = $2
         JOIN workspaces w ON w.id = m.workspace_id
        WHERE m.id = $1 AND m.deactivated_at IS NULL`,
      [payload.membershipId, payload.ticketId],
    );
    const row = rows[0];
    if (!row?.email) return null;
    // Chosen off, or no longer true by the time the job ran.
    if (payload.kind === "assigned" && !row.notify_assigned) return null;
    if (payload.kind === "customer_reply" && !row.notify_customer_reply) return null;
    // Answered in the meantime: nothing is late any more.
    if (payload.kind === "due_soon" && (!row.notify_due_soon || row.waiting_on !== "team" || row.status !== "open")) return null;
    if (payload.kind === "mention" && !row.notify_mentions) return null;
    // Everything but a mention is about a request that is theirs.
    if ((payload.kind !== "mention" && row.assignee_id !== payload.membershipId) || row.status === "closed") return null;
    // Nobody is written to about a request they may not see, whatever queued this.
    if (!row.can_see) return null;

    const link = `${webOrigin}/?${row.desk === "employee" ? "desk=employee&" : ""}ticket=${payload.ticketId}`;
    const what =
      payload.kind === "assigned"
        ? "A ticket was assigned to you"
        : payload.kind === "due_soon"
          ? "A reply on your ticket is due soon"
          : payload.kind === "mention"
            ? "A teammate mentioned you on a ticket"
          : "The customer replied on your ticket";
    const heading =
      payload.kind === "assigned"
        ? "A request is yours"
        : payload.kind === "due_soon"
          ? "A reply is due soon"
          : payload.kind === "mention"
            ? "You were mentioned on a request"
            : "The customer replied";
    const laidOut = actionEmail({
      brand: { name: row.workspace_name, color: row.brand_color },
      preview: `${row.reference}: ${row.subject}`,
      heading,
      body: [
        payload.kind === "assigned"
          ? "It was handed to you, and it's waiting in your inbox."
          : payload.kind === "due_soon"
            ? "The customer is waiting on your team, and the reply target is close."
            : payload.kind === "mention"
              ? "A teammate asked for you in a team-only note."
              : "There is a new message from the customer on a request of yours.",
      ],
      facts: [
        { label: "Request", value: row.reference },
        { label: "Subject", value: row.subject },
      ],
      action: { label: "Open the request", url: link },
      note: "You can change which emails you get under Preferences in the agent desk.",
    });
    return {
      to: row.email,
      fromName: `${row.workspace_name} on ${BRAND_NAME}`,
      subject: `${what}: ${row.subject} [${row.reference}]`,
      ...laidOut,
    };
  });

  if (email) await transport.send(email);
}
