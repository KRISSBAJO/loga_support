import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { withWorkspace, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff } from "../lib/auth.ts";
import { requireCustomer, requirePortal } from "../lib/portalAuth.ts";
import { requirePermission } from "../lib/permissions.ts";
import { rateByLink, rateRequest, ratingForLink, ratingForTicket, ratingSettings, setRatingSettings, type Score } from "../services/ratings.ts";

// Customer ratings ("How did we do?").
//
//   GET  /v1/portal/ratings/:token                the rating page, from the email's link (no sign-in)
//   POST /v1/portal/ratings/:token                give or change the score, and a comment
//   POST /v1/portal/requests/:reference/rating    the same, signed in to the help center
//   GET  /v1/agent/tickets/:id/rating             a request's rating, for the desk
//   GET  /v1/admin/ratings                        whether customers are asked
//   PUT  /v1/admin/ratings

const tokenParams = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{40,60}$/) });
const referenceParams = z.object({ reference: z.string().regex(/^[A-Z]{2,5}-[0-9A-Z]{4,10}$/) });
const idParams = z.object({ id: z.uuid() });
const rateBody = z.object({
  score: z.number().int().min(1).max(5).transform((score) => score as Score),
  // Left out: the comment stays as it is. Null or empty: it is removed.
  comment: z.string().trim().max(2000).nullable().optional(),
});
const settingsBody = z.object({ ask_for_ratings: z.boolean() });

export function registerRatingsApi(app: FastifyInstance, pool: Pool, config: Config): void {
  const portal = requirePortal(pool, config);
  const link = { preHandler: portal, config: { rateLimit: { max: config.rateLimits.portalSignIn, timeWindow: "1 minute" } } };
  const customer = { preHandler: [portal, requireCustomer(pool)] };
  const staff = { preHandler: [requireStaff(pool, config)] };
  const admin = { preHandler: [requireStaff(pool, config), requirePermission("settings.manage")] };

  app.get("/v1/portal/ratings/:token", link, async (request, reply) => {
    const { token } = tokenParams.parse(request.params);
    const rating = await withWorkspace(pool, request.portal!.workspaceId, (tx) => ratingForLink(tx, token));
    return reply.header("cache-control", "no-store").send(rating);
  });

  app.post("/v1/portal/ratings/:token", link, async (request, reply) => {
    const { token } = tokenParams.parse(request.params);
    const body = rateBody.parse(request.body);
    const rating = await withWorkspace(pool, request.portal!.workspaceId, (tx) => rateByLink(tx, token, body));
    return reply.header("cache-control", "no-store").send(rating);
  });

  app.post("/v1/portal/requests/:reference/rating", customer, async (request) => {
    const { reference } = referenceParams.parse(request.params);
    const body = rateBody.parse(request.body);
    const person = request.customer!;
    return withWorkspace(pool, person.workspaceId, (tx) => rateRequest(tx, person.contactId, reference, body));
  });

  app.get("/v1/agent/tickets/:id/rating", staff, async (request) => {
    const { id } = idParams.parse(request.params);
    return { rating: await withWorkspace(pool, request.staff!.workspaceId, (tx) => ratingForTicket(tx, id)) };
  });

  app.get("/v1/admin/ratings", admin, (request) => withWorkspace(pool, request.staff!.workspaceId, ratingSettings));
  app.put("/v1/admin/ratings", admin, (request) => {
    const { ask_for_ratings: ask } = settingsBody.parse(request.body);
    return withWorkspace(pool, request.staff!.workspaceId, (tx) => setRatingSettings(tx, ask));
  });
}
