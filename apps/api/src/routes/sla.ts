import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { withWorkspace, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff } from "../lib/auth.ts";
import { requirePermission } from "../lib/permissions.ts";
import { DomainError } from "../lib/errors.ts";
import { saveSlaSettings, slaSettings, WEEKDAYS } from "../services/sla.ts";

// Working hours and service targets. Administrators only.

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/, "Use a 24-hour time, such as 09:00.");
const day = z.array(z.tuple([time, time])).max(4);
const settingsBody = z.object({
  timezone: z.string().min(1).max(64),
  hours: z.object(Object.fromEntries(WEEKDAYS.map((weekday) => [weekday, day.optional()])) as Record<(typeof WEEKDAYS)[number], z.ZodOptional<typeof day>>),
  // Up to 30 days, counted in working time.
  response_target_minutes: z.number().int().min(5).max(43_200),
  resolution_target_minutes: z.number().int().min(5).max(129_600).nullable(),
  holidays: z
    .array(z.object({ day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), name: z.string().trim().min(1).max(80) }))
    .max(100),
  warning_minutes: z.number().int().min(5).max(1_440).nullable().optional(),
  rules: z
    .array(
      z.object({
        team_id: z.uuid().nullable(),
        priority: z.enum(["low", "normal", "high", "urgent"]).nullable(),
        response_target_minutes: z.number().int().min(5).max(43_200),
        resolution_target_minutes: z.number().int().min(5).max(129_600).nullable(),
      }),
    )
    .max(60)
    .optional(),
});

export function registerSlaApi(app: FastifyInstance, pool: Pool, config: Config): void {
  const adminOnly = { preHandler: [requireStaff(pool, config), requirePermission("settings.manage")] };

  app.get("/v1/admin/sla", adminOnly, (request) => withWorkspace(pool, request.staff!.workspaceId, (tx) => slaSettings(tx)));

  app.put("/v1/admin/sla", adminOnly, async (request) => {
    const body = settingsBody.parse(request.body);
    const staff = request.staff!;
    return withWorkspace(pool, staff.workspaceId, async (tx) => {
      await saveSlaSettings(tx, { workspaceId: staff.workspaceId, membershipId: staff.membershipId }, body);
      return slaSettings(tx);
    });
  });
}
