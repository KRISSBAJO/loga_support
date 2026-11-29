import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { withWorkspace, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff, STAFF_COOKIE } from "../lib/auth.ts";
import { requireAdministrator } from "../lib/permissions.ts";
import { deleteConnection, finishSso, getConnection, saveConnection, SsoError, startSso, type SsoDeps } from "../services/sso.ts";

// Single sign-on: the two addresses a sign-in passes through, and the
// connection's settings. The settings are for administrators only, like
// everything else about who can get in.

const startQuery = z
  .object({
    workspace: z.string().trim().min(1).max(63).optional(),
    email: z.email().max(254).optional(),
  })
  .refine((query) => query.workspace || query.email, "Say which workspace or which email address.");
const callbackQuery = z.object({
  code: z.string().min(1).max(4_000).optional(),
  state: z.string().min(10).max(200).optional(),
  // Sent by the provider when the person cancels or it refuses them.
  error: z.string().max(200).optional(),
});
const connectionBody = z.object({
  issuer: z.string().trim().min(8).max(500),
  client_id: z.string().trim().min(1).max(300),
  client_secret: z.string().min(1).max(2_000).optional(),
  email_domains: z.array(z.string().trim().min(1).max(253)).min(1).max(20),
  enabled: z.boolean(),
  auto_provision: z.boolean(),
  default_desks: z.array(z.enum(["customer", "employee"])).min(1).max(2),
  default_custom_role_id: z.uuid().nullable().optional(),
  enforced: z.boolean(),
});

export function registerSsoApi(app: FastifyInstance, pool: Pool, config: Config, deps: SsoDeps): void {
  const signInLimit = { config: { rateLimit: { max: config.rateLimits.signIn, timeWindow: "1 minute" } } };
  const home = config.webOrigin.replace(/\/+$/, "");
  /** Back to the sign-in page, which says what went wrong. The code is one of ours, never the provider's text. */
  const failed = (code: string) => `${home}/?sso_error=${encodeURIComponent(code)}`;

  /** Sends the browser to the workspace's identity provider. */
  app.get("/v1/staff/sso/start", signInLimit, async (request, reply) => {
    const query = startQuery.safeParse(request.query);
    if (!query.success) return reply.redirect(failed("not_set_up"));
    try {
      return reply.redirect(await startSso(pool, config, deps, query.data));
    } catch (error) {
      if (error instanceof SsoError) return reply.redirect(failed(error.code));
      throw error;
    }
  });

  /** Where the provider sends the browser back. Starts the session, or says why not. */
  app.get("/v1/staff/sso/callback", signInLimit, async (request, reply) => {
    const query = callbackQuery.safeParse(request.query);
    if (!query.success || query.data.error || !query.data.code || !query.data.state) {
      return reply.redirect(failed(query.success && query.data.error ? "cancelled" : "expired"));
    }
    try {
      const session = await finishSso(pool, config, deps, { code: query.data.code, state: query.data.state });
      reply.setCookie(STAFF_COOKIE, session.token, { httpOnly: true, sameSite: "lax", secure: config.production, path: "/", expires: session.expiresAt });
      return reply.redirect(`${home}/`);
    } catch (error) {
      if (error instanceof SsoError) return reply.redirect(failed(error.code));
      throw error;
    }
  });

  // ---- Settings ----
  const adminOnly = { preHandler: [requireStaff(pool, config), requireAdministrator] };
  const actor = (request: FastifyRequest) => ({ workspaceId: request.staff!.workspaceId, membershipId: request.staff!.membershipId });
  const whole = { unscoped: true };

  app.get("/v1/admin/sso", adminOnly, (request) => withWorkspace(pool, request.staff!.workspaceId, (tx) => getConnection(tx, config), whole));

  app.put("/v1/admin/sso", adminOnly, async (request) => saveConnection(pool, config, deps, actor(request), connectionBody.parse(request.body)));

  app.delete("/v1/admin/sso", adminOnly, async (request, reply) => {
    await withWorkspace(pool, request.staff!.workspaceId, (tx) => deleteConnection(tx, actor(request)), whole);
    return reply.code(204).send();
  });
}
