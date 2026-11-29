import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { unauthorized } from "../lib/errors.ts";
import { processDeliveryEvent, processInboundEmail } from "../services/inboundEmail.ts";

// Webhooks from the email provider: inbound replies, and bounce or complaint
// reports. The provider (or an adapter in front of it) authenticates with a
// shared secret and posts the provider-neutral shapes below, so choosing a
// provider later means writing an adapter, not changing this.

const inboundBody = z.object({
  message_id: z.string().min(3).max(998),
  from: z.string().min(3).max(500),
  to: z.array(z.string().min(3).max(500)).min(1).max(50),
  subject: z.string().max(998).optional(),
  text: z.string().max(200_000),
  headers: z.record(z.string().max(100), z.string().max(2_000)).optional(),
  verdicts: z.object({ spam: z.boolean().optional(), dmarc: z.enum(["pass", "fail", "none"]).optional() }).optional(),
});

const eventBody = z.object({
  type: z.enum(["bounce", "complaint"]),
  message_id: z.string().min(3).max(998),
  reason: z.string().max(1_000).optional(),
});

export function registerInboundApi(app: FastifyInstance, pool: Pool, config: Config): void {
  const expected = Buffer.from(`Bearer ${config.inboundEmailSecret}`);
  const providerOnly = {
    bodyLimit: 1024 * 1024,
    preHandler: async (request: FastifyRequest, _reply: FastifyReply): Promise<void> => {
      const given = Buffer.from(request.headers.authorization ?? "");
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw unauthorized();
    },
  };

  // Always 200 once authenticated: the outcome is in the body. A provider
  // retries on any other status, and a rejected email should not be retried.
  app.post("/v1/inbound/email", providerOnly, async (request) => {
    return processInboundEmail(pool, config, inboundBody.parse(request.body));
  });

  app.post("/v1/inbound/email-events", providerOnly, async (request) => {
    return processDeliveryEvent(pool, config, eventBody.parse(request.body));
  });
}
