import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { withWorkspace, type ObjectStore, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { signedDownloadUrl, verifyDownloadLink } from "../lib/attachmentLinks.ts";
import { requireStaff } from "../lib/auth.ts";
import { DomainError, notFound } from "../lib/errors.ts";
import { requireCustomer, requirePortal } from "../lib/portalAuth.ts";
import {
  authorizeAgentDownload,
  authorizeCustomerDownload,
  downloadTarget,
  MAX_ATTACHMENT_BYTES,
  storeUpload,
} from "../services/attachments.ts";

// Uploading and downloading attachments.
//
// Upload: the raw file is the request body. It is checked and stored, and the
// response names it; the client then sends that ID with its message.
// Download: an authenticated request passes an access check and receives a
// signed link to the attachment host. That host has no cookies and serves
// every file as a download, so a hostile file cannot run in a session.

const idParams = z.object({ id: z.uuid() });
const uploadQuery = z.object({ filename: z.string().max(255).optional() });
const downloadQuery = z.object({
  w: z.uuid(),
  exp: z.coerce.number().int(),
  sig: z.string().min(20).max(100),
});

export function registerFileRoutes(app: FastifyInstance, pool: Pool, config: Config, store: ObjectStore): void {
  const filesHost = new URL(config.attachmentsBaseUrl).host;
  const links = { baseUrl: config.attachmentsBaseUrl, secretsKey: config.secretsKey };

  // The attachment host serves downloads and nothing else.
  app.addHook("onRequest", async (request) => {
    if (request.headers.host === filesHost && !request.url.startsWith("/a/")) throw notFound("Page");
  });

  app.addContentTypeParser(
    "application/octet-stream",
    { parseAs: "buffer", bodyLimit: MAX_ATTACHMENT_BYTES },
    (_request, body, done) => done(null, body),
  );
  const upload = {
    bodyLimit: MAX_ATTACHMENT_BYTES,
    config: { rateLimit: { max: config.rateLimits.upload, timeWindow: "1 minute" } },
  };
  const fileBody = (body: unknown): Buffer => {
    if (!Buffer.isBuffer(body)) {
      throw new DomainError(415, "unsupported_media_type", "Send the file as the request body with Content-Type application/octet-stream.");
    }
    return body;
  };

  const staffOnly = requireStaff(pool, config);
  const customerOnly = [requirePortal(pool, config), requireCustomer(pool)];

  app.post("/v1/agent/attachments", { ...upload, preHandler: staffOnly }, async (request, reply) => {
    const staff = request.staff!;
    const { filename } = uploadQuery.parse(request.query);
    const data = fileBody(request.body);
    const stored = await withWorkspace(pool, staff.workspaceId, (tx) =>
      storeUpload(tx, store, {
        workspaceId: staff.workspaceId,
        uploader: { type: "staff", membershipId: staff.membershipId },
        filename,
        data,
      }),
    );
    return reply.code(201).send(stored);
  });

  app.post("/v1/portal/attachments", { ...upload, preHandler: customerOnly }, async (request, reply) => {
    const customer = request.customer!;
    const { filename } = uploadQuery.parse(request.query);
    const data = fileBody(request.body);
    const stored = await withWorkspace(pool, customer.workspaceId, (tx) =>
      storeUpload(tx, store, {
        workspaceId: customer.workspaceId,
        uploader: { type: "contact", contactId: customer.contactId },
        filename,
        data,
      }),
    );
    return reply.code(201).send(stored);
  });

  app.get("/v1/agent/attachments/:id/link", { preHandler: staffOnly }, async (request) => {
    const staff = request.staff!;
    const { id } = idParams.parse(request.params);
    await withWorkspace(pool, staff.workspaceId, (tx) => authorizeAgentDownload(tx, id, staff.membershipId));
    return signedDownloadUrl(links, staff.workspaceId, id);
  });

  app.get("/v1/portal/attachments/:id/link", { preHandler: customerOnly }, async (request) => {
    const customer = request.customer!;
    const { id } = idParams.parse(request.params);
    await withWorkspace(pool, customer.workspaceId, (tx) => authorizeCustomerDownload(tx, customer, id));
    return signedDownloadUrl(links, customer.workspaceId, id);
  });

  /** The download itself. No session: the signed link is the authority. */
  app.get("/a/:id", async (request, reply) => {
    if (request.headers.host !== filesHost) throw notFound("Page");
    const { id } = idParams.parse(request.params);
    const link = downloadQuery.parse(request.query);
    if (!verifyDownloadLink(config.secretsKey, { workspaceId: link.w, attachmentId: id, expires: link.exp, signature: link.sig })) {
      throw new DomainError(403, "invalid_download_link", "This download link is not valid or has expired.");
    }
    // Looked up again: the file may have been erased or quarantined since the link was made.
    const target = await withWorkspace(pool, link.w, (tx) => downloadTarget(tx, id));
    const data = await store.get(target.storage_key);
    return reply
      .header("content-type", target.content_type)
      .header("content-disposition", `attachment; filename="${target.filename}"`)
      .header("x-content-type-options", "nosniff")
      .header("content-security-policy", "default-src 'none'; sandbox")
      .header("cache-control", "private, no-store")
      .send(data);
  });
}
