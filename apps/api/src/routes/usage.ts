import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { withWorkspace, type ObjectStore, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff } from "../lib/auth.ts";
import { requirePermission } from "../lib/permissions.ts";
import { DomainError } from "../lib/errors.ts";
import { downloadExport, listExports, requestExport, usageOverview } from "../services/usage.ts";

// Usage figures and workspace export. Administrators only.

const idParams = z.object({ id: z.uuid() });

export function registerUsageApi(app: FastifyInstance, pool: Pool, config: Config, store: ObjectStore): void {
  const billingOnly = { preHandler: [requireStaff(pool, config), requirePermission("billing.manage")] };
  const dataOnly = { preHandler: [requireStaff(pool, config), requirePermission("data.manage")] };
  const actorOf = (request: FastifyRequest) => ({
    workspaceId: request.staff!.workspaceId,
    membershipId: request.staff!.membershipId,
  });

  app.get("/v1/admin/usage", billingOnly, (request) => withWorkspace(pool, request.staff!.workspaceId, (tx) => usageOverview(tx), { unscoped: true }));

  app.get("/v1/admin/exports", dataOnly, async (request) => ({
    exports: await withWorkspace(pool, request.staff!.workspaceId, (tx) => listExports(tx)),
  }));

  app.post("/v1/admin/exports", dataOnly, async (request, reply) => {
    const actor = actorOf(request);
    const started = await withWorkspace(pool, actor.workspaceId, (tx) => requestExport(tx, actor));
    return reply.code(202).send(started);
  });

  /** The archive itself, sent as a file to save. It holds the workspace's data, so it is never cached. */
  app.get("/v1/admin/exports/:id/download", dataOnly, async (request, reply) => {
    const actor = actorOf(request);
    const { id } = idParams.parse(request.params);
    const archive = await withWorkspace(pool, actor.workspaceId, (tx) => downloadExport(tx, store, actor, id));
    return reply
      .header("content-type", "application/zip")
      .header("content-disposition", `attachment; filename="${archive.filename}"`)
      .header("cache-control", "no-store")
      .header("x-content-type-options", "nosniff")
      .send(archive.data);
  });
}
