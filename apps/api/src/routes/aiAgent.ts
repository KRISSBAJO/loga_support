import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { withWorkspace, type Pool } from "@logaxp/db";
import type { AiClient } from "../ai/types.ts";
import type { Config } from "../config.ts";
import { requireStaff } from "../lib/auth.ts";
import { requirePermission } from "../lib/permissions.ts";
import { agentSettings, saveAgentSettings, tryAgent } from "../services/aiAgent.ts";

// The AI agent that answers customers.
//
//   GET  /v1/admin/ai-agent              its setup, and whether this server has AI at all
//   PUT  /v1/admin/ai-agent              change it (any of the fields)
//   POST /v1/admin/ai-agent/try          what it would say to a question, without a customer
//   GET  /v1/agent/tickets/:id/ai-agent  what it did on a request: each turn, why, and its sources

const settingsBody = z
  .object({
    enabled: z.boolean(),
    name: z.string().trim().min(1).max(40),
    instructions: z.string().trim().max(2000).nullable(),
    team_ids: z.array(z.uuid()).max(50).nullable(),
    max_replies: z.number().int().min(1).max(10),
  })
  .partial();
const tryBody = z.object({ question: z.string().trim().min(3).max(2000) });
const idParams = z.object({ id: z.uuid() });

export function registerAiAgentApi(app: FastifyInstance, pool: Pool, config: Config, ai: AiClient): void {
  const admin = { preHandler: [requireStaff(pool, config), requirePermission("settings.manage")] };
  const staff = { preHandler: [requireStaff(pool, config)] };
  const portals = { scheme: config.portalScheme, customerDomain: config.portalBaseDomain, employeeDomain: config.employeePortalBaseDomain };
  const actor = (request: { staff?: { workspaceId: string; membershipId: string } }) => ({ workspaceId: request.staff!.workspaceId, membershipId: request.staff!.membershipId });

  app.get("/v1/admin/ai-agent", admin, async (request) => {
    const settings = await withWorkspace(pool, request.staff!.workspaceId, agentSettings);
    const { ai_enabled: aiEnabled, ...agent } = settings;
    return { agent, ai_available: ai.available, ai_enabled: aiEnabled };
  });

  app.put("/v1/admin/ai-agent", admin, async (request) => {
    const body = settingsBody.parse(request.body);
    const { ai_enabled: aiEnabled, ...agent } = await withWorkspace(pool, request.staff!.workspaceId, (tx) => saveAgentSettings(tx, actor(request), body));
    return { agent, ai_available: ai.available, ai_enabled: aiEnabled };
  });

  app.post("/v1/admin/ai-agent/try", { ...admin, config: { rateLimit: { max: config.rateLimits.ai, timeWindow: "1 minute" } } }, async (request) => {
    const { question } = tryBody.parse(request.body);
    return tryAgent(pool, ai, portals, request.staff!.workspaceId, question);
  });

  app.get("/v1/agent/tickets/:id/ai-agent", staff, async (request) => {
    const { id } = idParams.parse(request.params);
    return withWorkspace(pool, request.staff!.workspaceId, async (tx) => {
      const { rows } = await tx.query<{ status: string; reason: string | null; sources: { title: string; url: string }[]; finished_at: Date | null; reply_message_id: string | null }>(
        `SELECT status, reason, sources, finished_at, reply_message_id FROM ai_agent_turns
          WHERE ticket_id = $1 AND status <> 'skipped' ORDER BY created_at`,
        [id],
      );
      const handed = await tx.query<{ at: Date | null }>("SELECT ai_handed_over_at AS at FROM tickets WHERE id = $1", [id]);
      return {
        handed_over_at: handed.rows[0]?.at?.toISOString() ?? null,
        turns: rows.map((row) => ({ ...row, finished_at: row.finished_at?.toISOString() ?? null })),
      };
    });
  });
}
