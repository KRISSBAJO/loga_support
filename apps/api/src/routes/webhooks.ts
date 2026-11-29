import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { withWorkspace, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff } from "../lib/auth.ts";
import { DomainError } from "../lib/errors.ts";
import {
  createEndpoint,
  deleteEndpoint,
  retryDelivery,
  sendTestDelivery,
  updateEndpoint,
  webhooksOverview,
} from "../services/webhooks.ts";

// Outbound webhook settings. Administrators only; the workspace comes from the session.

const idParams = z.object({ id: z.uuid() });
const url = z.string().trim().min(1).max(2000);
const description = z.string().trim().max(200).nullable().optional();
const events = z.array(z.string().max(60)).max(20);
const createBody = z.object({ url, description, events });
const updateBody = z.object({ url: url.optional(), description, events: events.optional(), enabled: z.boolean().optional() });

async function requireAdmin(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
  if (request.staff?.role !== "admin") {
    throw new DomainError(403, "admin_required", "Only a workspace administrator can do this.");
  }
}

export function registerWebhookApi(app: FastifyInstance, pool: Pool, config: Config): void {
  const adminOnly = { preHandler: [requireStaff(pool, config), requireAdmin] };
  const policy = { allowPrivate: config.webhooksAllowPrivateTargets };
  const actorOf = (request: FastifyRequest) => ({
    workspaceId: request.staff!.workspaceId,
    membershipId: request.staff!.membershipId,
  });

  app.get("/v1/admin/webhooks", adminOnly, (request) =>
    withWorkspace(pool, request.staff!.workspaceId, (tx) => webhooksOverview(tx)),
  );

  // The response is the only time the signing secret is shown.
  app.post("/v1/admin/webhooks", adminOnly, async (request, reply) => {
    const actor = actorOf(request);
    const body = createBody.parse(request.body);
    const created = await withWorkspace(pool, actor.workspaceId, (tx) => createEndpoint(tx, actor, body, policy, config.secretsKey));
    return reply.code(201).header("cache-control", "no-store").send(created);
  });

  app.patch("/v1/admin/webhooks/:id", adminOnly, async (request, reply) => {
    const actor = actorOf(request);
    const { id } = idParams.parse(request.params);
    const body = updateBody.parse(request.body);
    await withWorkspace(pool, actor.workspaceId, (tx) => updateEndpoint(tx, actor, id, body, policy));
    return reply.code(204).send();
  });

  app.delete("/v1/admin/webhooks/:id", adminOnly, async (request, reply) => {
    const actor = actorOf(request);
    const { id } = idParams.parse(request.params);
    await withWorkspace(pool, actor.workspaceId, (tx) => deleteEndpoint(tx, actor, id));
    return reply.code(204).send();
  });

  app.post("/v1/admin/webhooks/:id/test", adminOnly, async (request, reply) => {
    const actor = actorOf(request);
    const { id } = idParams.parse(request.params);
    const queued = await withWorkspace(pool, actor.workspaceId, (tx) => sendTestDelivery(tx, actor, id));
    return reply.code(202).send(queued);
  });

  app.post("/v1/admin/webhook-deliveries/:id/retry", adminOnly, async (request, reply) => {
    const actor = actorOf(request);
    const { id } = idParams.parse(request.params);
    await withWorkspace(pool, actor.workspaceId, (tx) => retryDelivery(tx, actor, id));
    return reply.code(202).send();
  });
}
