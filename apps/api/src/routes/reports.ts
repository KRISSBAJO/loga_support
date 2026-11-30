import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { withWorkspace, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireApiKey, requireStaff } from "../lib/auth.ts";
import { requirePermission } from "../lib/permissions.ts";
import { DomainError } from "../lib/errors.ts";
import { METRIC_EVENTS, recordTransactions, report, reportRequests, type Metric } from "../services/reports.ts";

// Reports for the desk a person is working in, and the server API call a
// connected application uses to say how busy it was.

const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date such as 2026-11-30.")
  .refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)), "That is not a real date.");
const rangeQuery = z.object({
  from: date.optional(),
  to: date.optional(),
  days: z.coerce.number().int().min(1).max(366).optional(),
});
const requestsQuery = rangeQuery.extend({
  metric: z.enum(Object.keys(METRIC_EVENTS) as [Metric, ...Metric[]]),
  before: z.string().regex(/^[1-9]\d{0,18}$/).refine(value => value.length < 19 || value <= "9223372036854775807").optional(),
});

const transactionsBody = z.object({ day: date, count: z.number().int().min(0).max(1_000_000_000_000) });

export function registerReportsApi(app: FastifyInstance, pool: Pool, config: Config): void {
  const staffOnly = { preHandler: [requireStaff(pool, config), requirePermission("reports.view")] };

  app.get("/v1/agent/reports", staffOnly, async (request) => {
    const query = rangeQuery.parse(request.query);
    const staff = request.staff!;
    return withWorkspace(pool, staff.workspaceId, (tx) => report(tx, staff.desk, query));
  });

  app.get("/v1/agent/reports/requests", staffOnly, async (request) => {
    const { metric, before, ...range } = requestsQuery.parse(request.query);
    return withWorkspace(pool, request.staff!.workspaceId, (tx) => reportRequests(tx, range, metric, before));
  });

  app.put(
    "/v1/transactions",
    { preHandler: requireApiKey(pool), config: { rateLimit: { max: config.rateLimits.createTicket, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const client = request.apiClient!;
      const body = transactionsBody.parse(request.body);
      // A count for a day far in the future is a mistake in the caller's clock or code.
      if (Date.parse(`${body.day}T00:00:00Z`) > Date.now() + 2 * 86_400_000) {
        throw new DomainError(422, "day_in_future", "That day has not happened yet.");
      }
      await withWorkspace(pool, client.workspaceId, (tx) => recordTransactions(tx, client, body.day, body.count));
      return reply.code(204).send();
    },
  );
}
