import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { withWorkspace, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff } from "../lib/auth.ts";
import { requirePermission } from "../lib/permissions.ts";
import { customerProfile, mergeCustomers, setCustomerAddresses } from "../services/customerLinks.ts";

// One customer across channels.
//
//   GET   /v1/agent/customers/:id        the customer, the channels they used, their requests, possible matches
//   PATCH /v1/agent/customers/:id        give them an email address or WhatsApp number (customers.manage)
//   POST  /v1/agent/customers/:id/merge  merge another customer into this one (customers.manage)

const idParams = z.object({ id: z.uuid() });
const addressBody = z.object({
  email: z.string().max(320).nullable().optional(),
  phone: z.string().max(40).nullable().optional(),
});
const mergeBody = z.object({ other_id: z.uuid() });

export function registerCustomerLinksApi(app: FastifyInstance, pool: Pool, config: Config): void {
  const staff = { preHandler: [requireStaff(pool, config)] };
  const manage = { preHandler: [requireStaff(pool, config), requirePermission("customers.manage")] };
  const actor = (request: FastifyRequest) => ({ workspaceId: request.staff!.workspaceId, membershipId: request.staff!.membershipId });

  app.get("/v1/agent/customers/:id", staff, (request) =>
    withWorkspace(pool, request.staff!.workspaceId, (tx) => customerProfile(tx, idParams.parse(request.params).id)),
  );
  app.patch("/v1/agent/customers/:id", manage, (request) => {
    const { id } = idParams.parse(request.params);
    const body = addressBody.parse(request.body);
    return withWorkspace(pool, request.staff!.workspaceId, (tx) => setCustomerAddresses(tx, actor(request), id, body));
  });
  app.post("/v1/agent/customers/:id/merge", manage, (request) => {
    const { id } = idParams.parse(request.params);
    const { other_id: otherId } = mergeBody.parse(request.body);
    return mergeCustomers(pool, actor(request), id, otherId);
  });
}
