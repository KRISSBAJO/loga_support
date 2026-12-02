import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { withWorkspace, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireApiKey } from "../lib/auth.ts";
import { DomainError, notFound } from "../lib/errors.ts";
import { addCustomerReply, type TicketState } from "../services/portal.ts";
import { recordIntegrationFailure, recordIntegrationSuccess } from "../services/integration.ts";
import { validateFieldValues, writeFieldValues } from "../services/fields.ts";
import { createTicket, PRIORITIES, type CreatedTicket } from "../services/tickets.ts";
import { applicationSupportTopics } from "../services/admin.ts";

// The server API: called by a company's backend with an environment API key.
// Context sent here is treated as verified because the caller is authenticated.

const createTicketBody = z.object({
  customer: z.object({
    external_user_id: z.string().min(1).max(255),
    email: z.email().max(320).optional(),
    name: z.string().min(1).max(200).optional(),
    // The company this user belongs to, by your own id for it. Their requests are filed under it.
    organization: z.object({ external_id: z.string().trim().min(1).max(255), name: z.string().trim().min(1).max(200) }).optional(),
  }),
  subject: z.string().trim().min(1).max(300),
  body: z.string().trim().min(1).max(20_000),
  category: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/).optional(),
  // How pressing it is. Normal when left out.
  priority: z.enum(PRIORITIES).optional(),
  context: z.record(z.string(), z.union([z.string().max(2_000), z.number(), z.boolean()])).optional(),
  // Custom fields the workspace has defined, such as a priority. Not verified context.
  fields: z.record(z.string().max(63), z.union([z.string().max(500), z.number(), z.boolean()])).optional(),
});

const idempotencyKeyHeader = z.string().min(1).max(255);

export function registerServerApi(app: FastifyInstance, pool: Pool, config: Config): void {
  app.get("/v1/support/topics", { preHandler: requireApiKey(pool) }, async (request, reply) => {
    const client = request.apiClient!;
    reply.header("Cache-Control", "private, no-store");
    const topics = await withWorkspace(pool, client.workspaceId, (tx) => applicationSupportTopics(tx, client.applicationId));
    return { topics: topics.filter((topic) => topic.visible).map(({ key, label }) => ({ key, label })) };
  });

  app.post(
    "/v1/tickets",
    {
      preHandler: requireApiKey(pool),
      config: { rateLimit: { max: config.rateLimits.createTicket, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const client = request.apiClient!;
      const idempotencyKey = idempotencyKeyHeader.safeParse(request.headers["idempotency-key"]);
      if (!idempotencyKey.success) {
        throw new DomainError(
          400,
          "idempotency_key_required",
          "Send an Idempotency-Key header so a retried request returns the same ticket.",
        );
      }
      const scope = `create_ticket:${client.environmentId}`;

      // Any rejection from here on is recorded for the settings screen, so the
      // administrator can see why their integration's latest call failed.
      const result = await (async () => {
        const body = createTicketBody.parse(request.body);
        const requestHash = createHash("sha256").update(JSON.stringify(body)).digest("hex");
        return withWorkspace(pool, client.workspaceId, async (tx) => {
        // A concurrent request with the same key waits here until this
        // transaction ends, then finds the stored response.
        const claimed = await tx.query(
          `INSERT INTO idempotency_keys (workspace_id, scope, key, request_hash)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT DO NOTHING
           RETURNING 1`,
          [client.workspaceId, scope, idempotencyKey.data, requestHash],
        );

        if (claimed.rowCount === 0) {
          const previous = await tx.query<{ request_hash: string; response: CreatedTicket | null }>(
            "SELECT request_hash, response FROM idempotency_keys WHERE scope = $1 AND key = $2",
            [scope, idempotencyKey.data],
          );
          const stored = previous.rows[0];
          if (!stored || stored.request_hash !== requestHash) {
            throw new DomainError(
              422,
              "idempotency_key_reused",
              "This Idempotency-Key was already used with a different request.",
            );
          }
          if (!stored.response) {
            throw new DomainError(409, "request_in_progress", "The original request has not finished.");
          }
          return { ticket: stored.response, replayed: true };
        }

        // Refuse an unknown or badly typed field before anything is created.
        const fields = body.fields ? await validateFieldValues(tx, body.fields) : null;

        const ticket = await createTicket(tx, {
          workspaceId: client.workspaceId,
          applicationId: client.applicationId,
          environmentId: client.environmentId,
          customer: {
            externalUserId: body.customer.external_user_id,
            email: body.customer.email,
            name: body.customer.name,
          },
          organization: body.customer.organization
            ? { externalId: body.customer.organization.external_id, name: body.customer.organization.name }
            : undefined,
          subject: body.subject,
          body: body.body,
          category: body.category,
          priority: body.priority,
          verifiedContext: body.context,
          contextSource: "server_api",
          channel: "api",
          actor: { type: "api", id: client.credentialId },
        });
        if (fields) await writeFieldValues(tx, ticket.id, fields);
        await tx.query("UPDATE idempotency_keys SET response = $3 WHERE scope = $1 AND key = $2", [
          scope,
          idempotencyKey.data,
          JSON.stringify(ticket),
        ]);
        // "Last used" is for a person reading the settings page, so the minute is enough. Writing it on
        // every request made all of a key's requests queue behind this one row (found by the load test).
        await tx.query(
          "UPDATE app_credentials SET last_used_at = now() WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')",
          [client.credentialId],
        );
        await recordIntegrationSuccess(tx, client, "ticket_created");
        return { ticket, replayed: false };
        });
      })().catch(async (error: unknown) => {
        await recordIntegrationFailure(pool, client, "ticket_created", error);
        throw error;
      });

      if (result.replayed) reply.header("Idempotent-Replayed", "true");
      return reply.code(201).send(result.ticket);
    },
  );
  app.post(
    "/v1/tickets/:id/customer-replies",
    {
      preHandler: requireApiKey(pool),
      config: { rateLimit: { max: config.rateLimits.createTicket, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const client = request.apiClient!;
      const { id } = z.object({ id: z.uuid() }).parse(request.params);
      const body = z.object({
        external_user_id: z.string().min(1).max(255),
        body: z.string().trim().min(1).max(20_000),
      }).parse(request.body);
      const key = idempotencyKeyHeader.safeParse(request.headers["idempotency-key"]);
      if (!key.success) {
        throw new DomainError(400, "idempotency_key_required", "Send an Idempotency-Key so this reply can safely be retried.");
      }
      const scope = "customer_reply:" + client.environmentId;
      const hash = createHash("sha256").update(JSON.stringify([id, body])).digest("hex");
      const result = await withWorkspace(pool, client.workspaceId, async (tx) => {
        const claimed = await tx.query(
          `INSERT INTO idempotency_keys (workspace_id, scope, key, request_hash)
           VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING 1`,
          [client.workspaceId, scope, key.data, hash],
        );
        if (claimed.rowCount === 0) {
          const saved = (await tx.query<{ request_hash: string; response: Awaited<ReturnType<typeof addCustomerReply>> | null }>(
            "SELECT request_hash, response FROM idempotency_keys WHERE scope = $1 AND key = $2", [scope, key.data],
          )).rows[0];
          if (saved?.request_hash !== hash) throw new DomainError(422, "idempotency_key_reused", "This key was used for a different reply.");
          if (!saved.response) throw new DomainError(409, "request_in_progress", "The reply is still being saved.");
          return { message: saved.response, replayed: true };
        }
        const ticket = (await tx.query<TicketState & { id: string; contact_id: string }>(
          `SELECT t.id, t.contact_id, t.status, t.waiting_on, t.first_response_at, t.reopen_until
           FROM tickets t
           JOIN contact_identities i ON i.workspace_id = t.workspace_id AND i.contact_id = t.contact_id
             AND i.application_id = t.application_id
           JOIN contacts c ON c.workspace_id = t.workspace_id AND c.id = t.contact_id AND c.erased_at IS NULL
           WHERE t.id = $1 AND t.application_id = $2 AND t.environment_id = $3
             AND i.external_user_id = $4
           FOR UPDATE OF t`,
          [id, client.applicationId, client.environmentId, body.external_user_id],
        )).rows[0];
        if (!ticket) throw notFound("Request");
        const message = await addCustomerReply(tx, {
          workspaceId: client.workspaceId, ticket, contactId: ticket.contact_id, body: body.body, channel: "api",
        });
        await tx.query("UPDATE idempotency_keys SET response = $3 WHERE scope = $1 AND key = $2",
          [scope, key.data, JSON.stringify(message)]);
        return { message, replayed: false };
      });
      if (result.replayed) reply.header("Idempotent-Replayed", "true");
      return reply.code(201).send(result.message);
    },
  );

}
