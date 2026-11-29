import { sendingIdentity, withWorkspace, type Pool } from "@logaxp/db";
import type { EmailTransport } from "./email.ts";

/**
 * Sends a workspace's email from its own address when it has proven one.
 *
 * An email that names its workspace is given that workspace's address and
 * signing key just before it goes; one that does not (an invitation to the
 * team, a registration email) goes from the shared address as before. If the
 * address cannot be read, the email still goes, from the shared address:
 * a reply reaching the customer matters more than whose name is on it.
 */
export function sendAsCompany(inner: EmailTransport, pool: Pool, secretsKey: string): EmailTransport {
  return {
    ...(inner.description ? { description: inner.description } : {}),
    async send(email) {
      if (!email.workspaceId || email.sender) return inner.send(email);
      let sender = null;
      try {
        sender = await withWorkspace(pool, email.workspaceId, (tx) => sendingIdentity(tx, secretsKey), { unscoped: true });
      } catch (error) {
        console.error(`could not read the sending address of workspace ${email.workspaceId}; using the shared address:`, error);
      }
      return inner.send(sender ? { ...email, sender } : email);
    },
  };
}
