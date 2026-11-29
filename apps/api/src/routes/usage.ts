import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { withWorkspace, type ObjectStore, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff } from "../lib/auth.ts";
import { DomainError } from "../lib/errors.ts";
import { downloadExport, listExports, requestExport, usageOverview } from "../services/usage.ts";

// Usage figures and workspace export. Administrators only.

const idParams = z.object({ id: z.uuid() });

async function requireAdmin(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
  if (request.staff?.role !== "admin") {
    throw new DomainError(403, "admin_required", "Only a workspace administrator can do this.");
  }
}

export function registerUsageApi(app: FastifyInstance, pool: Pool, config: Config, store: ObjectStore): void {
  const adminOnly = { preHandler: [requireStaff(pool, config), requireAdmin] };
  const actorOf = (request: FastifyRequest) => ({
    workspaceId: request.staff!.workspaceId,
    membershipId: request.staff!.membershipId,
  });

  app.get("/v1/admin/usage", adminOnly, (request) => withWorkspace(pool, request.staff!.workspaceId, (tx) => usageOverview(tx), { unscoped: true }));

  app.get("/v1/admin/exports", adminOnly, async (request) => ({
    exports: await withWorkspace(pool, request.staff!.workspaceId, (tx) => listExports(tx)),
  }));

  app.post("/v1/admin/exports", adminOnly, async (request, reply) => {
    const actor = actorOf(request);
    const started = await withWorkspace(pool, actor.workspaceId, (tx) => requestExport(tx, actor));
    return reply.code(202).send(started);
  });

  /** The archive itself, sent as a file to save. It holds the workspace's data, so it is never cached. */
  app.get("/v1/admin/exports/:id/download", adminOnly, async (request, reply) => {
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
