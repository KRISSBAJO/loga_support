import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { verifyPaystackSignature, verifyStripeSignature, withWorkspace, type Fetch, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff } from "../lib/auth.ts";
import { DomainError } from "../lib/errors.ts";
import {
  billingOverview,
  confirmCheckout,
  handlePaystackEvent,
  handleStripeEvent,
  openPortal,
  setCancel,
  startCheckout,
} from "../services/billing.ts";

// Billing for administrators, and the two addresses the payment providers call.

const checkoutBody = z.object({ country: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, "Choose a country.") });
const confirmBody = z.object({ provider: z.enum(["stripe", "paystack"]), reference: z.string().min(4).max(200) });
const cancelBody = z.object({ cancel: z.boolean() });

async function requireAdmin(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
  if (request.staff?.role !== "admin") {
    throw new DomainError(403, "admin_required", "Only a workspace administrator can do this.");
  }
}

export function registerBillingApi(app: FastifyInstance, pool: Pool, config: Config, fetchImpl: Fetch): void {
  const adminOnly = { preHandler: [requireStaff(pool, config), requireAdmin] };
  const billing = config.billing;
  const actorOf = (request: FastifyRequest) => ({
    workspaceId: request.staff!.workspaceId,
    membershipId: request.staff!.membershipId,
  });

  app.get("/v1/admin/billing", adminOnly, (request) =>
    withWorkspace(pool, request.staff!.workspaceId, (tx) => billingOverview(tx, billing)),
  );

  /** Answers with the provider's page to send the administrator to. */
  app.post("/v1/admin/billing/checkout", adminOnly, async (request) => {
    const actor = actorOf(request);
    const { country } = checkoutBody.parse(request.body);
    return withWorkspace(pool, actor.workspaceId, (tx) => startCheckout(tx, billing, fetchImpl, actor, { country, webOrigin: config.webOrigin }));
  });

  /** The administrator is back from the provider's page: ask the provider what happened. */
  app.post("/v1/admin/billing/confirm", adminOnly, async (request) =>
    confirmCheckout(pool, billing, fetchImpl, actorOf(request), confirmBody.parse(request.body)),
  );

  app.post("/v1/admin/billing/portal", adminOnly, (request) =>
    withWorkspace(pool, request.staff!.workspaceId, (tx) => openPortal(tx, billing, fetchImpl, `${config.webOrigin}/?billing=portal`)),
  );

  app.post("/v1/admin/billing/cancel", adminOnly, async (request, reply) => {
    const actor = actorOf(request);
    const { cancel } = cancelBody.parse(request.body);
    await withWorkspace(pool, actor.workspaceId, (tx) => setCancel(tx, billing, fetchImpl, actor, cancel));
    return reply.code(204).send();
  });

  // --- Provider webhooks --------------------------------------------------------
  // A signature is checked over the exact bytes received, so in this scope the
  // body is kept as it arrived and parsed only after it has been verified.
  void app.register(async (scope) => {
    scope.addContentTypeParser("application/json", { parseAs: "buffer" }, (_request, body, done) => done(null, body));
    const raw = (request: FastifyRequest) => (Buffer.isBuffer(request.body) ? request.body.toString("utf8") : "");
    const refused = () => new DomainError(400, "invalid_signature", "The signature does not match.");
    const header = (request: FastifyRequest, name: string) => {
      const value = request.headers[name];
      return Array.isArray(value) ? value[0] : value;
    };

    scope.post("/v1/billing/webhooks/stripe", async (request) => {
      const body = raw(request);
      if (!billing.stripeWebhookSecret || !verifyStripeSignature(billing.stripeWebhookSecret, body, header(request, "stripe-signature"))) throw refused();
      return { received: true, outcome: await handleStripeEvent(pool, billing, fetchImpl, JSON.parse(body)) };
    });

    scope.post("/v1/billing/webhooks/paystack", async (request) => {
      const body = raw(request);
      if (!billing.paystackSecretKey || !verifyPaystackSignature(billing.paystackSecretKey, body, header(request, "x-paystack-signature"))) throw refused();
      return { received: true, outcome: await handlePaystackEvent(pool, billing, fetchImpl, JSON.parse(body)) };
    });
  });
}
