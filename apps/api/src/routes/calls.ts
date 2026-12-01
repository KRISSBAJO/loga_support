import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { withWorkspace, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff } from "../lib/auth.ts";
import { requirePermission } from "../lib/permissions.ts";
import { callsAvailable, deleteVideoConnection, getVideoConnection, saveVideoConnection, startCall, testVideoConnection, type CallDeps } from "../services/calls.ts";

// Voice and video calls, through Patvero.
//
//   GET    /v1/admin/video          the connection (never the key)
//   PUT    /v1/admin/video          connect, or replace the key; Patvero is asked first
//   POST   /v1/admin/video/test     ask Patvero again
//   DELETE /v1/admin/video          disconnect
//   GET    /v1/agent/calls/available   whether the desk can start calls
//   POST   /v1/agent/calls          start one from a channel, direct message, incident or request

const connectionBody = z.object({
  api_url: z.string().trim().max(300).optional(),
  api_key: z.string().trim().min(8).max(500),
});
const callBody = z
  .object({ channel_id: z.uuid().optional(), incident_id: z.uuid().optional(), ticket_id: z.uuid().optional() })
  .refine((body) => [body.channel_id, body.incident_id, body.ticket_id].filter(Boolean).length === 1, "Start a call from one channel, incident or request.");

export function registerCallsApi(app: FastifyInstance, pool: Pool, config: Config, deps: CallDeps): void {
  const admin = { preHandler: [requireStaff(pool, config), requirePermission("developer.manage")] };
  const read = { preHandler: [requireStaff(pool, config)] };
  const work = { preHandler: [requireStaff(pool, config), requirePermission("requests.work")] };
  const actor = (request: FastifyRequest) => ({ workspaceId: request.staff!.workspaceId, membershipId: request.staff!.membershipId });
  const viewer = (request: FastifyRequest) => ({ ...actor(request), role: request.staff!.role });

  app.get("/v1/admin/video", admin, (request) => withWorkspace(pool, request.staff!.workspaceId, getVideoConnection));
  app.put("/v1/admin/video", admin, (request) => saveVideoConnection(pool, config, deps, actor(request), connectionBody.parse(request.body)));
  app.post("/v1/admin/video/test", admin, (request) => testVideoConnection(pool, config, deps, actor(request)));
  app.delete("/v1/admin/video", admin, async (request, reply) => {
    await withWorkspace(pool, request.staff!.workspaceId, (tx) => deleteVideoConnection(tx, actor(request)));
    return reply.code(204).send();
  });

  app.get("/v1/agent/calls/available", read, (request) => withWorkspace(pool, request.staff!.workspaceId, callsAvailable));
  app.post("/v1/agent/calls", work, async (request, reply) => {
    const body = callBody.parse(request.body);
    const place = body.channel_id ? { channelId: body.channel_id } : body.incident_id ? { incidentId: body.incident_id } : { ticketId: body.ticket_id! };
    return reply.code(201).send(await startCall(pool, config, deps, viewer(request), place));
  });
}
