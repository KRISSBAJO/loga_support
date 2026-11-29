import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { withWorkspace, type ObjectStore, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff } from "../lib/auth.ts";
import { DomainError } from "../lib/errors.ts";
import { requirePortal } from "../lib/portalAuth.ts";
import { brandFor, MAX_LOGO_BYTES, readLogo, removeLogo, setLogo, updateBranding } from "../services/branding.ts";

// Branding settings for administrators, and the logo as customers fetch it.

const brandingBody = z.object({
  color: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^#[0-9a-f]{6}$/, "Use a colour like #7c3aed.")
    .nullable()
    .optional(),
  greeting: z.string().trim().max(80).nullable().optional(),
});

async function requireAdmin(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
  if (request.staff?.role !== "admin") {
    throw new DomainError(403, "admin_required", "Only a workspace administrator can do this.");
  }
}

export const ADMIN_LOGO_PATH = "/v1/admin/branding/logo";
export const PORTAL_LOGO_PATH = "/v1/portal/logo";

export function registerBrandingApi(app: FastifyInstance, pool: Pool, config: Config, store: ObjectStore): void {
  const adminOnly = { preHandler: [requireStaff(pool, config), requireAdmin] };
  const actorOf = (request: FastifyRequest) => ({
    workspaceId: request.staff!.workspaceId,
    membershipId: request.staff!.membershipId,
  });

  /** An image is sent as it is stored: its real type, never guessed at by the browser, and cacheable because its address changes with it. */
  const sendLogo = (reply: FastifyReply, logo: { data: Buffer; contentType: string } | null) => {
    if (!logo) throw new DomainError(404, "not_found", "No logo");
    return reply
      .header("content-type", logo.contentType)
      .header("x-content-type-options", "nosniff")
      .header("cache-control", "public, max-age=31536000, immutable")
      .send(logo.data);
  };

  app.get("/v1/admin/branding", adminOnly, (request) =>
    withWorkspace(pool, request.staff!.workspaceId, (tx) => brandFor(tx, ADMIN_LOGO_PATH)),
  );

  app.put("/v1/admin/branding", adminOnly, async (request, reply) => {
    const actor = actorOf(request);
    const body = brandingBody.parse(request.body);
    await withWorkspace(pool, actor.workspaceId, (tx) =>
      updateBranding(tx, actor, { color: body.color, greeting: body.greeting === "" ? null : body.greeting }),
    );
    return reply.code(204).send();
  });

  // The file is the request body, as for attachments.
  app.post(ADMIN_LOGO_PATH, { ...adminOnly, bodyLimit: MAX_LOGO_BYTES + 1024 }, async (request, reply) => {
    const actor = actorOf(request);
    if (!Buffer.isBuffer(request.body)) {
      throw new DomainError(415, "unsupported_media_type", "Send the image as the request body with Content-Type application/octet-stream.");
    }
    const data = request.body;
    await withWorkspace(pool, actor.workspaceId, (tx) => setLogo(tx, store, actor, data));
    return reply.code(204).send();
  });

  app.delete(ADMIN_LOGO_PATH, adminOnly, async (request, reply) => {
    const actor = actorOf(request);
    await withWorkspace(pool, actor.workspaceId, (tx) => removeLogo(tx, store, actor));
    return reply.code(204).send();
  });

  /** The administrator's preview, on the desk's own host. */
  app.get(ADMIN_LOGO_PATH, adminOnly, async (request, reply) =>
    sendLogo(reply, await withWorkspace(pool, request.staff!.workspaceId, (tx) => readLogo(tx, store))),
  );

  /** Public, like the help center's sign-in page: the workspace comes from the hostname. */
  app.get(PORTAL_LOGO_PATH, { preHandler: requirePortal(pool, config) }, async (request, reply) =>
    sendLogo(reply, await withWorkspace(pool, request.portal!.workspaceId, (tx) => readLogo(tx, store))),
  );
}
