import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { withWorkspace, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireApiKey, requireStaff } from "../lib/auth.ts";
import { requirePermission } from "../lib/permissions.ts";
import { DomainError } from "../lib/errors.ts";
import { requireCustomer, requirePortal } from "../lib/portalAuth.ts";
import {
  applicationFaq,
  createArticle,
  deleteArticle,
  dismissGap,
  listGaps,
  getArticle,
  listArticles,
  publishedArticles,
  rateArticle,
  readArticle,
  updateArticle,
} from "../services/knowledge.ts";

// The knowledge base. The team writes on the desk it is working in; a signed-in
// customer or employee reads what has been published for their portal.

const title = z.string().trim().min(1).max(200);
const body = z.string().max(50_000);
const section = z.string().trim().max(80).nullable();
const createBody = z.object({ title, body: body.default(""), section: section.optional() });
const updateBody = z
  .object({ title, body, section, status: z.enum(["draft", "published"]) })
  .partial()
  .refine((changes) => Object.keys(changes).length > 0, "Nothing to change.");
const idParams = z.object({ id: z.uuid() });
const slugParams = z.object({ slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,89}$/) });
const searchQuery = z.object({ q: z.string().trim().max(300).optional() });
const feedbackBody = z.object({ helpful: z.boolean() });

export function registerKnowledgeApi(app: FastifyInstance, pool: Pool, config: Config): void {
  const staffOnly = { preHandler: requireStaff(pool, config) };
  const writeOnly = { preHandler: [requireStaff(pool, config), requirePermission("knowledge.write")] };
  const actor = (request: { staff?: { workspaceId: string; membershipId: string } }) => ({
    workspaceId: request.staff!.workspaceId,
    membershipId: request.staff!.membershipId,
  });

  app.get("/v1/agent/articles", staffOnly, async (request) => {
    const { q } = searchQuery.parse(request.query);
    return { articles: await withWorkspace(pool, request.staff!.workspaceId, (tx) => listArticles(tx, q || undefined)) };
  });

  app.get("/v1/agent/articles/:id", staffOnly, async (request) => {
    const { id } = idParams.parse(request.params);
    return withWorkspace(pool, request.staff!.workspaceId, (tx) => getArticle(tx, id));
  });

  app.post("/v1/agent/articles", writeOnly, async (request, reply) => {
    const input = createBody.parse(request.body);
    const article = await withWorkspace(pool, request.staff!.workspaceId, (tx) => createArticle(tx, actor(request), input));
    return reply.code(201).send(article);
  });

  app.patch("/v1/agent/articles/:id", writeOnly, async (request) => {
    const { id } = idParams.parse(request.params);
    const changes = updateBody.parse(request.body);
    return withWorkspace(pool, request.staff!.workspaceId, (tx) => updateArticle(tx, actor(request), id, changes));
  });

  app.delete("/v1/agent/articles/:id", staffOnly, async (request, reply) => {
    if (!request.staff!.permissions.includes("data.manage")) {
      throw new DomainError(403, "permission_required", "Your role does not allow deleting an article. You can unpublish it instead.");
    }
    const { id } = idParams.parse(request.params);
    await withWorkspace(pool, request.staff!.workspaceId, (tx) => deleteArticle(tx, actor(request), id));
    return reply.code(204).send();
  });

  // Questions an AI draft found no article for.
  app.get("/v1/agent/article-gaps", staffOnly, async (request) => ({
    gaps: await withWorkspace(pool, request.staff!.workspaceId, (tx) => listGaps(tx)),
  }));

  app.delete("/v1/agent/article-gaps/:id", writeOnly, async (request, reply) => {
    const { id } = idParams.parse(request.params);
    await withWorkspace(pool, request.staff!.workspaceId, (tx) => dismissGap(tx, id));
    return reply.code(204).send();
  });

  // ---- Connected applications ----
  app.get("/v1/knowledge/faq", { preHandler: requireApiKey(pool) }, async (request, reply) => {
    const client = request.apiClient!;
    reply.header("Cache-Control", "private, no-store");
    return { articles: await withWorkspace(pool, client.workspaceId, (tx) => applicationFaq(tx, client.applicationId)) };
  });

  // ---- The portals ----
  const readerOnly = { preHandler: [requirePortal(pool, config), requireCustomer(pool)] };

  app.get("/v1/portal/articles", readerOnly, async (request) => {
    const { q } = searchQuery.parse(request.query);
    return { articles: await withWorkspace(pool, request.customer!.workspaceId, (tx) => publishedArticles(tx, q || undefined, q ? 8 : 100)) };
  });

  app.get("/v1/portal/articles/:slug", readerOnly, async (request) => {
    const { slug } = slugParams.parse(request.params);
    const reader = request.customer!;
    return withWorkspace(pool, reader.workspaceId, (tx) => readArticle(tx, reader.contactId, slug));
  });

  app.post("/v1/portal/articles/:slug/feedback", readerOnly, async (request, reply) => {
    const { slug } = slugParams.parse(request.params);
    const { helpful } = feedbackBody.parse(request.body);
    const reader = request.customer!;
    await withWorkspace(pool, reader.workspaceId, (tx) => rateArticle(tx, reader, slug, helpful));
    return reply.code(204).send();
  });
}
