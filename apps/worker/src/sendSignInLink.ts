import { CUSTOM_DOMAIN_SQL, mintPortalLoginToken, withWorkspace, type Pool, type SendSignInLinkPayload } from "@logaxp/db";
import type { EmailTransport } from "./email.ts";
import { actionEmail } from "./emailLayout.ts";
import { portalSignInUrl, type PortalAddress } from "./portalUrl.ts";

const SIGN_IN_LINK_MINUTES = 15;

/**
 * Emails a customer a link to sign in to the portal. The token is created
 * here, so it never sits in the job queue.
 */
export async function sendSignInLink(
  pool: Pool,
  transport: EmailTransport,
  portal: PortalAddress,
  payload: SendSignInLinkPayload,
): Promise<void> {
  const email = await withWorkspace(pool, payload.workspaceId, async (tx) => {
    const { rows } = await tx.query<{ email: string | null; workspace_name: string; workspace_slug: string; custom_domain: string | null; brand_color: string | null }>(
      `SELECT c.email, w.name AS workspace_name, w.slug AS workspace_slug, ${CUSTOM_DOMAIN_SQL} AS custom_domain, w.brand_color
         FROM contacts c JOIN workspaces w ON w.id = c.workspace_id
        WHERE c.id = $1 AND c.erased_at IS NULL`,
      [payload.contactId],
    );
    const contact = rows[0];
    if (!contact?.email) return null;

    const token = await mintPortalLoginToken(tx, payload.workspaceId, payload.contactId, SIGN_IN_LINK_MINUTES);
    return {
      to: contact.email,
      workspaceId: payload.workspaceId,
      fromName: payload.desk === "employee" ? contact.workspace_name : `${contact.workspace_name} Support`,
      subject:
        payload.desk === "employee"
          ? `Your sign-in link for the ${contact.workspace_name} employee portal`
          : `Your sign-in link for ${contact.workspace_name} support`,
      // A customer's email is the company's, in its own colour.
      ...actionEmail({
        brand: { name: contact.workspace_name, color: contact.brand_color },
        preview: `Sign in to see your requests. The link works for ${SIGN_IN_LINK_MINUTES} minutes.`,
        heading: payload.desk === "employee" ? "Sign in to the employee portal" : "Sign in to see your requests",
        body: [
          payload.desk === "employee"
            ? `Here is your link to ${contact.workspace_name}'s employee portal, where you can ask for help and follow what you've asked.`
            : `Here is your link to ${contact.workspace_name} support, where you can follow your requests and reply.`,
        ],
        action: { label: "Sign in", url: portalSignInUrl(portal, contact.workspace_slug, token, "/", payload.desk ?? "customer", contact.custom_domain) },
        note: `It works once and expires in ${SIGN_IN_LINK_MINUTES} minutes. If you didn't ask for it, you can ignore this email.`,
      }),
    };
  });

  // Sent after the token is committed, so the link in the email always works.
  if (email) await transport.send(email);
}
