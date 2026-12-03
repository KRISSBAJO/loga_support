import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { withWorkspace, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff } from "../lib/auth.ts";
import { requirePermission } from "../lib/permissions.ts";
import { replyChannels, setReplyChannel } from "../services/replyBy.ts";

// Reply by: email or WhatsApp.
//
//   GET /v1/agent/tickets/:id/reply-by   where the next reply goes, and whether there is a choice
//   PUT /v1/agent/tickets/:id/reply-by   { "reply_by": "email" | "whatsapp" | "messenger" | "instagram" | "telegram" | null }  (requests.work)

const idParams = z.object({ id: z.uuid() });
const body = z.object({ reply_by: z.enum(["email", "whatsapp", "messenger", "instagram", "telegram", "sms"]).nullable() });

export function registerReplyByApi(app: FastifyInstance, pool: Pool, config: Config): void {
  const staff = { preHandler: [requireStaff(pool, config)] };
  const work = { preHandler: [requireStaff(pool, config), requirePermission("requests.work")] };

  app.get("/v1/agent/tickets/:id/reply-by", staff, (request) =>
    withWorkspace(pool, request.staff!.workspaceId, (tx) => replyChannels(tx, idParams.parse(request.params).id)),
  );
  app.put("/v1/agent/tickets/:id/reply-by", work, (request) => {
    const { id } = idParams.parse(request.params);
    const { reply_by: channel } = body.parse(request.body);
    return withWorkspace(pool, request.staff!.workspaceId, (tx) =>
      setReplyChannel(tx, { workspaceId: request.staff!.workspaceId, membershipId: request.staff!.membershipId }, id, channel),
    );
  });
}
