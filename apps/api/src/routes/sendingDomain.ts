import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { checkDkim, dkimRecordName, dkimRecordValue, newDkimKey, withWorkspace, type DkimClaim, type Pool, type Tx, type TxtLookup } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff } from "../lib/auth.ts";
import { DomainError } from "../lib/errors.ts";
import { requirePermission } from "../lib/permissions.ts";
import { HOSTNAME, ownNames } from "../services/domains.ts";

// The address the workspace's customers and employees get email from: claim
// one at the company's own domain, prove it by publishing its signing key, or
// go back to the shared address. The signing itself is the worker's.

const LOCAL_PART = /^[a-z0-9]([a-z0-9._-]{0,62}[a-z0-9])?$/;
const addressBody = z.object({ address: z.string().min(3).max(320) });

interface Staff {
  workspaceId: string;
  membershipId: string;
}

/** The two halves of an address as they were meant, or a refusal that says what is wrong. */
function cleanAddress(raw: string, config: Config): { localPart: string; domain: string } {
  const address = raw.trim().toLowerCase();
  const at = address.lastIndexOf("@");
  const localPart = address.slice(0, Math.max(at, 0));
  const domain = address.slice(at + 1).replace(/\.$/, "");
  if (at < 1 || !LOCAL_PART.test(localPart) || localPart.includes("..")) {
    throw new DomainError(422, "invalid_address", "Give a whole address, such as support@yourcompany.com. Before the @, use letters, numbers, dots and dashes.");
  }
  if (!HOSTNAME.test(domain)) throw new DomainError(422, "invalid_address", "The part after the @ is not a domain name. It should look like yourcompany.com.");
  if (ownNames(config).some((own) => domain === own || domain.endsWith(`.${own}`))) {
    throw new DomainError(422, "invalid_address", "That domain belongs to this service. Use a domain of your own.");
  }
  return { localPart, domain };
}

interface Row {
  domain: string;
  local_part: string;
  dkim_selector: string;
  dkim_public_key: string;
  verified_at: Date | null;
  last_checked_at: Date | null;
  last_check_error: string | null;
}

async function row(tx: Tx): Promise<Row | null> {
  const { rows } = await tx.query<Row>(
    `SELECT domain::text AS domain, local_part, dkim_selector, dkim_public_key, verified_at, last_checked_at, last_check_error
       FROM sending_domains`,
  );
  return rows[0] ?? null;
}

/** What the settings page shows. The private key is never part of it. */
async function overview(tx: Tx) {
  const found = await row(tx);
  return {
    sender: found && {
      address: `${found.local_part}@${found.domain}`,
      domain: found.domain,
      verified_at: found.verified_at,
      last_checked_at: found.last_checked_at,
      last_check_error: found.last_check_error,
      record: { type: "TXT", name: dkimRecordName(found.dkim_selector, found.domain), value: dkimRecordValue(found.dkim_public_key) },
    },
  };
}

async function audit(tx: Tx, staff: Staff, action: string, address: string) {
  await tx.query(
    `INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data)
     VALUES ($1, 'staff', $2, $3, 'workspace', $1, $4)`,
    [staff.workspaceId, staff.membershipId, action, JSON.stringify({ address })],
  );
}

export function registerSendingDomainApi(app: FastifyInstance, pool: Pool, config: Config, lookup: TxtLookup): void {
  const guarded = { preHandler: [requireStaff(pool, config), requirePermission("settings.manage")] };
  // The address is the workspace's, whichever desk the administrator is working in.
  const whole = { unscoped: true };
  // Each check asks the network a question on the caller's say-so.
  const checkLimit = { config: { rateLimit: { max: config.rateLimits.signIn, timeWindow: "1 minute" } } };

  app.get("/v1/admin/sending-domain", guarded, (request) => withWorkspace(pool, request.staff!.workspaceId, overview, whole));

  /**
   * Claims an address. A different name before the @ keeps the domain's proof,
   * since the key is the domain's; a different domain starts again with a new key.
   */
  app.put("/v1/admin/sending-domain", guarded, async (request) => {
    const { localPart, domain } = cleanAddress(addressBody.parse(request.body).address, config);
    const staff = request.staff!;
    return withWorkspace(
      pool,
      staff.workspaceId,
      async (tx) => {
        const before = await row(tx);
        if (before?.domain === domain) {
          if (before.local_part !== localPart) {
            await tx.query("UPDATE sending_domains SET local_part = $1", [localPart]);
            await audit(tx, staff, "sending_domain.updated", `${localPart}@${domain}`);
          }
          return overview(tx);
        }
        if (before) await audit(tx, staff, "sending_domain.removed", `${before.local_part}@${before.domain}`);
        const key = newDkimKey(config.secretsKey);
        await tx.query(
          `INSERT INTO sending_domains (workspace_id, domain, local_part, dkim_selector, dkim_public_key, dkim_private_key)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (workspace_id) DO UPDATE
             SET domain = EXCLUDED.domain, local_part = EXCLUDED.local_part, dkim_selector = EXCLUDED.dkim_selector,
                 dkim_public_key = EXCLUDED.dkim_public_key, dkim_private_key = EXCLUDED.dkim_private_key,
                 verified_at = NULL, last_checked_at = NULL, last_check_error = NULL, created_at = now()`,
          [staff.workspaceId, domain, localPart, key.selector, key.publicKey, key.privateKeyEncrypted],
        );
        await audit(tx, staff, "sending_domain.added", `${localPart}@${domain}`);
        return overview(tx);
      },
      whole,
    );
  });

  /** Reads the domain's DNS for the signing key. */
  app.post("/v1/admin/sending-domain/verify", { ...guarded, ...checkLimit }, async (request) => {
    const staff = request.staff!;
    // Read first, so no transaction waits on DNS.
    const claim = await withWorkspace(
      pool,
      staff.workspaceId,
      async (tx): Promise<DkimClaim | null> => {
        const found = await row(tx);
        if (!found) throw new DomainError(404, "not_found", "No sending address has been added.");
        return found.verified_at ? null : { domain: found.domain, selector: found.dkim_selector, publicKey: found.dkim_public_key };
      },
      whole,
    );
    const problem = claim ? await checkDkim(lookup, claim) : null;
    return withWorkspace(
      pool,
      staff.workspaceId,
      async (tx) => {
        if (claim && problem) {
          await tx.query("UPDATE sending_domains SET last_checked_at = now(), last_check_error = $1 WHERE dkim_selector = $2", [problem.message, claim.selector]);
        } else if (claim) {
          // The selector names this exact claim: a change made while DNS was being read is left alone.
          const proven = await tx.query<{ local_part: string }>(
            `UPDATE sending_domains SET verified_at = now(), last_checked_at = now(), last_check_error = NULL
              WHERE dkim_selector = $1 AND verified_at IS NULL RETURNING local_part`,
            [claim.selector],
          );
          if (proven.rows[0]) await audit(tx, staff, "sending_domain.verified", `${proven.rows[0].local_part}@${claim.domain}`);
        }
        return overview(tx);
      },
      whole,
    );
  });

  app.delete("/v1/admin/sending-domain", guarded, async (request, reply) => {
    const staff = request.staff!;
    await withWorkspace(
      pool,
      staff.workspaceId,
      async (tx) => {
        const removed = await tx.query<{ address: string }>("DELETE FROM sending_domains RETURNING local_part || '@' || domain::text AS address");
        if (removed.rows[0]) await audit(tx, staff, "sending_domain.removed", removed.rows[0].address);
      },
      whole,
    );
    return reply.code(204).send();
  });
}
