import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { withWorkspace, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff, STAFF_COOKIE } from "../lib/auth.ts";
import { requireAdministrator } from "../lib/permissions.ts";
import { samlMetadata } from "../services/saml.ts";
import { deleteConnection, finishSaml, finishSso, getConnection, saveConnection, SsoError, startSso, type SsoDeps } from "../services/sso.ts";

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
const slugParams = z.object({ slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/) });
const connectionBody = z.object({
  protocol: z.enum(["oidc", "saml"]).optional(),
  issuer: z.string().trim().min(8).max(500).optional(),
  client_id: z.string().trim().min(1).max(300).optional(),
  saml_entry_point: z.string().trim().min(8).max(1_000).optional(),
  saml_idp_issuer: z.string().trim().min(1).max(1_000).optional(),
  saml_idp_cert: z.string().min(100).max(20_000).optional(),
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

  // ---- SAML: each workspace has its own name and its own address for answers ----
  void app.register(async (saml) => {
    // A provider posts its answer as a web form. The body is read as text and parsed here,
    // and is bounded: an assertion is a few kilobytes, never megabytes.
    saml.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 256 * 1024 }, (_request, body, done) => {
      done(null, Object.fromEntries(new URLSearchParams(body as string)));
    });

    /** What a provider can be pointed at to learn this workspace's names. Public: it holds nothing secret. */
    saml.get("/v1/staff/sso/saml/:slug", async (request, reply) => {
      const params = slugParams.safeParse(request.params);
      if (!params.success) return reply.code(404).send();
      return reply.type("application/xml").send(samlMetadata(config, params.data.slug));
    });

    /** Where the provider sends the browser back, carrying its answer. Starts the session, or says why not. */
    saml.post("/v1/staff/sso/saml/:slug/acs", signInLimit, async (request, reply) => {
      const params = slugParams.safeParse(request.params);
      const answer = (request.body as { SAMLResponse?: unknown } | null)?.SAMLResponse;
      if (!params.success || typeof answer !== "string" || answer.length === 0) return reply.redirect(failed("expired"), 303);
      try {
        const session = await finishSaml(pool, config, { slug: params.data.slug, samlResponse: answer });
        reply.setCookie(STAFF_COOKIE, session.token, { httpOnly: true, sameSite: "lax", secure: config.production, path: "/", expires: session.expiresAt });
        // 303: the browser fetches the desk afresh, and does not send the provider's form on to it.
        return reply.redirect(`${home}/`, 303);
      } catch (error) {
        if (error instanceof SsoError) return reply.redirect(failed(error.code), 303);
        throw error;
      }
    });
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
