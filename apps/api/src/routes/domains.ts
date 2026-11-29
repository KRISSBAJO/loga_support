import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { withWorkspace, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff } from "../lib/auth.ts";
import { requirePermission } from "../lib/permissions.ts";
import { checkOwnership, domainOverview, pendingClaim, recordCheck, removeDomain, saveDomain, type TxtLookup } from "../services/domains.ts";

// The workspace's own address for its customer help center: claim a name,
// show it is yours, or give it up.

const domainBody = z.object({ hostname: z.string().min(1).max(300) });

export function registerDomainApi(app: FastifyInstance, pool: Pool, config: Config, lookup: TxtLookup): void {
  const guarded = { preHandler: [requireStaff(pool, config), requirePermission("settings.manage")] };
  // The address is the workspace's, whichever desk the administrator is working in.
  const whole = { unscoped: true };
  // Each check asks the network a question on the caller's say-so.
  const checkLimit = { config: { rateLimit: { max: config.rateLimits.signIn, timeWindow: "1 minute" } } };

  app.get("/v1/admin/domain", guarded, (request) => withWorkspace(pool, request.staff!.workspaceId, (tx) => domainOverview(tx, config), whole));

  app.put("/v1/admin/domain", guarded, async (request) => {
    const body = domainBody.parse(request.body);
    const staff = request.staff!;
    return withWorkspace(
      pool,
      staff.workspaceId,
      async (tx) => {
        await saveDomain(tx, config, staff, body.hostname);
        return domainOverview(tx, config);
      },
      whole,
    );
  });

  /** Reads the domain's DNS for the record that shows it is theirs. */
  app.post("/v1/admin/domain/verify", { ...guarded, ...checkLimit }, async (request) => {
    const staff = request.staff!;
    const claim = await withWorkspace(pool, staff.workspaceId, pendingClaim, whole);
    const problem = claim ? await checkOwnership(lookup, claim) : null;
    return withWorkspace(
      pool,
      staff.workspaceId,
      async (tx) => {
        if (claim) await recordCheck(tx, staff, claim, problem);
        return domainOverview(tx, config);
      },
      whole,
    );
  });

  app.delete("/v1/admin/domain", guarded, async (request, reply) => {
    const staff = request.staff!;
    await withWorkspace(pool, staff.workspaceId, (tx) => removeDomain(tx, staff), whole);
    return reply.code(204).send();
  });
}
