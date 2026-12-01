import { CUSTOM_DOMAIN_SQL, customerPortalHost, hashToken, randomToken, withWorkspace, type Pool } from "@logaxp/db";
import type { EmailTransport } from "./email.ts";
import { actionEmail } from "./emailLayout.ts";
import type { PortalAddress } from "./portalUrl.ts";

// Asks a customer how we did, once, after their request was resolved.
//
// The email holds five links, one per score. Each opens the help center's
// rating page with the score and a token in the URL fragment (never sent to a
// server or written to a log); the page records the score and offers a box for
// a comment. Only the token's hash is kept. Nothing is sent when the request
// was reopened in the meantime, when the customer has no address we may write
// to, or when the workspace has stopped asking.

export interface AskForRatingPayload {
  workspaceId: string;
  ratingId: string;
}

export const SCORES = [
  { score: 1, label: "Very bad" },
  { score: 2, label: "Bad" },
  { score: 3, label: "Okay" },
  { score: 4, label: "Good" },
  { score: 5, label: "Great" },
] as const;

/** The link for one score. Portals live at <workspace slug>.<baseDomain>, or the workspace's own domain. */
export function ratingUrl(portal: PortalAddress, slug: string, customDomain: string | null, desk: "customer" | "employee", token: string, score: number): string {
  const host =
    desk === "employee" ? `${slug}.${portal.employeeBaseDomain ?? "team.localhost:4301"}` : customerPortalHost(slug, portal.baseDomain, customDomain);
  return `${portal.scheme}://${host}/rate#${new URLSearchParams({ rating: token, score: String(score) }).toString()}`;
}

export async function askForRating(pool: Pool, transport: EmailTransport, portal: PortalAddress, payload: AskForRatingPayload): Promise<"sent" | "skipped"> {
  return withWorkspace(pool, payload.workspaceId, async (tx) => {
    const { rows } = await tx.query<{
      sent_at: Date | null;
      score: number | null;
      status: string;
      reference: string;
      subject: string;
      desk: "customer" | "employee";
      email: string | null;
      name: string | null;
      usable: boolean;
      asking: boolean;
      workspace_name: string;
      slug: string;
      custom_domain: string | null;
      brand_color: string | null;
      agent: string | null;
    }>(
      `SELECT r.sent_at, r.score, t.status, t.reference, t.subject, t.desk,
              c.email, c.display_name AS name,
              (c.erased_at IS NULL AND c.email_undeliverable_at IS NULL AND c.email_notifications) AS usable,
              w.ask_for_ratings AS asking, w.name AS workspace_name, w.slug, ${CUSTOM_DOMAIN_SQL} AS custom_domain, w.brand_color,
              m.display_name AS agent
         FROM satisfaction_ratings r
         JOIN tickets t ON t.id = r.ticket_id
         JOIN contacts c ON c.id = r.contact_id
         JOIN workspaces w ON w.id = r.workspace_id
         LEFT JOIN staff_memberships m ON m.id = r.assignee_id
        WHERE r.id = $1
          FOR UPDATE OF r`,
      [payload.ratingId],
    );
    const asked = rows[0];
    // Reopened since: the next time it is resolved asks again.
    if (!asked || asked.sent_at || asked.score !== null || asked.status !== "resolved" || !asked.asking || !asked.usable || !asked.email) {
      return "skipped";
    }

    const token = randomToken();
    await tx.query("UPDATE satisfaction_ratings SET token_hash = $2, sent_at = now(), updated_at = now() WHERE id = $1", [payload.ratingId, hashToken(token)]);
    const greeting = asked.name ? `Hi ${asked.name.split(/\s+/)[0]},` : "Hi,";
    const layout = actionEmail({
      brand: { name: asked.workspace_name, color: asked.brand_color },
      preview: `How did we do with ${asked.reference}? One click tells us.`,
      heading: "How did we do?",
      body: [
        greeting,
        `Your request “${asked.subject}” (${asked.reference}) was resolved${asked.agent ? ` by ${asked.agent}` : ""}. How was the help you got? Choose one; you can add a comment on the next page.`,
      ],
      choices: SCORES.map(({ score, label }) => ({ label, url: ratingUrl(portal, asked.slug, asked.custom_domain, asked.desk, token, score) })),
      note: "One click is enough. You can change your answer for 30 days. If something is still wrong, reply to our last email and the request opens again.",
    });
    // Sent inside the transaction: if it fails, the token is not kept and the queue tries again.
    await transport.send({
      to: asked.email,
      workspaceId: payload.workspaceId,
      fromName: `${asked.workspace_name} Support`,
      subject: `How did we do? [${asked.reference}]`,
      ...layout,
    });
    return "sent";
  });
}
