import { DomainError } from "../lib/errors.ts";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { enqueueJob, JOBS, withWorkspace, type Pool, type SendSignInLinkPayload } from "@logaxp/db";
import type { Config } from "../config.ts";
import {
  exchangeIdentityToken,
  exchangeLoginToken,
  markSessionEmbedded,
  PORTAL_COOKIE,
  portalSessionToken,
  requireCustomer,
  requirePortal,
  revokePortalSession,
} from "../lib/portalAuth.ts";
import { brandFor } from "../services/branding.ts";
import { createRequest, getRequest, listRequests, pendingContext, postCustomerMessage } from "../services/portal.ts";
import { incidentForRequest } from "../services/incidents.ts";
import { ratingForRequest } from "../services/ratings.ts";
import { PORTAL_LOGO_PATH } from "./branding.ts";

// The customer portal API. Served on <workspace>.<portal base domain>; the
// hostname decides the workspace.

// `embedded` is sent by the help center when it is shown inside another site's page.
const embedded = z.boolean().optional();
const sessionBody = z.union([
  z.object({ identity_token: z.string().min(20).max(8_000), embedded }),
  z.object({ login_token: z.string().min(20).max(200), embedded }),
]);
const signInLinkBody = z.object({ email: z.email().max(320) });
const attachmentIds = z.array(z.uuid()).max(5).optional();
const requestBody = z.object({
  subject: z.string().trim().min(1).max(300),
  body: z.string().trim().min(1).max(20_000),
  attachment_ids: attachmentIds,
});
const replyBody = z.object({ body: z.string().trim().min(1).max(20_000), attachment_ids: attachmentIds });
const preferencesBody = z.object({ email_notifications: z.boolean() });
const referenceParams = z.object({ reference: z.string().regex(/^[A-Z]{2,5}-[0-9A-Z]{4,10}$/) });

export function registerPortalApi(app: FastifyInstance, pool: Pool, config: Config): void {
  const portal = requirePortal(pool, config);
  const portalOnly = { preHandler: portal };
  const customerOnly = { preHandler: [portal, requireCustomer(pool)] };
  const signInLimit = { rateLimit: { max: config.rateLimits.portalSignIn, timeWindow: "1 minute" } };

  /** Public: lets the sign-in page show whose help center this is. */
  app.get("/v1/portal/info", portalOnly, async (request, reply) => {
    const workspace = await withWorkspace(pool, request.portal!.workspaceId, async (tx) => ({
      ...(await tx.query<{ name: string; widget_sites: string[] | null }>("SELECT name, widget_origins AS widget_sites FROM workspaces")).rows[0]!,
      brand: await brandFor(tx, PORTAL_LOGO_PATH),
    }));
    // The sites allowed to show this help center inside their pages; null for any. The help
    // center reads it and will not draw itself inside a page that is not listed.
    const { widget_sites: widgetSites, ...shown } = workspace;
    // Nothing here is private, and the widget reads it from the company's own
    // site to dress its button, so any site may read it. No credentials are involved.
    reply.header("access-control-allow-origin", "*");
    return { workspace: shown, desk: request.portal!.desk, widget_sites: widgetSites };
  });

  /** Sign in with a token from the company's backend, or with a link from an email. */
  app.post("/v1/portal/session", { ...portalOnly, config: signInLimit }, async (request, reply) => {
    const { workspaceId, desk } = request.portal!;
    const body = sessionBody.parse(request.body);
    // An identity token is a connected application vouching for its customer.
    // It says nothing about who is an employee.
    if (desk === "employee" && "identity_token" in body) {
      throw new DomainError(401, "invalid_identity_token", "Sign in to the employee portal with your work email address.");
    }
    const session =
      "identity_token" in body
        ? await exchangeIdentityToken(pool, config, workspaceId, body.identity_token)
        : await exchangeLoginToken(pool, workspaceId, body.login_token);
    if (body.embedded) {
      // Inside another site's page a cookie would be a third-party cookie, which
      // browsers refuse. The page holds the token itself and sends it in a header.
      const expiresAt = await markSessionEmbedded(pool, workspaceId, session.token);
      return reply.code(200).header("cache-control", "no-store").send({ session_token: session.token, expires_at: expiresAt });
    }
    // No Domain attribute: the cookie belongs to this workspace's hostname only.
    reply.setCookie(PORTAL_COOKIE, session.token, {
      httpOnly: true,
      sameSite: "lax",
      secure: config.production,
      path: "/",
      expires: session.expiresAt,
    });
    return reply.code(204).send();
  });

  app.delete("/v1/portal/session", portalOnly, async (request, reply) => {
    const token = portalSessionToken(request);
    if (token) await revokePortalSession(pool, request.portal!.workspaceId, token);
    reply.clearCookie(PORTAL_COOKIE, { path: "/" });
    return reply.code(204).send();
  });

  /**
   * Emails a sign-in link if the address belongs to a customer here. The
   * response is the same either way, so it cannot be used to test addresses.
   */
  app.post("/v1/portal/sign-in-link", { ...portalOnly, config: signInLimit }, async (request, reply) => {
    const { workspaceId, desk } = request.portal!;
    const { email } = signInLinkBody.parse(request.body);
    await withWorkspace(pool, workspaceId, async (tx) => {
      // The demo's customers are made up. Nobody is written to on its behalf.
      if ((await tx.query<{ demo: boolean }>("SELECT workspace_is_demo() AS demo")).rows[0]?.demo) return;
      // The employee portal knows only listed employees; the help center, only customers.
      const contact = await tx.query<{ id: string }>(
        `SELECT c.id FROM contacts c
          WHERE c.email = $1 AND c.erased_at IS NULL
            AND EXISTS (SELECT 1 FROM employees e WHERE e.contact_id = c.id AND e.deactivated_at IS NULL) = $2
          ORDER BY c.created_at DESC
          LIMIT 1`,
        [email, desk === "employee"],
      );
      const contactId = contact.rows[0]?.id;
      if (contactId) {
        const payload: SendSignInLinkPayload = { workspaceId, contactId, desk };
        await enqueueJob(tx, JOBS.sendSignInLink, payload);
      }
    });
    return reply.code(204).send();
  });

  app.get("/v1/portal/me", customerOnly, async (request) => {
    const customer = request.customer!;
    return withWorkspace(pool, customer.workspaceId, async (tx) => {
      const profile = await tx.query<{ display_name: string | null; email: string | null; workspace_name: string }>(
        `SELECT c.display_name, c.email, w.name AS workspace_name
           FROM contacts c JOIN workspaces w ON w.id = c.workspace_id
          WHERE c.id = $1`,
        [customer.contactId],
      );
      const row = profile.rows[0]!;
      return {
        name: row.display_name,
        email: row.email,
        workspace: { name: row.workspace_name, brand: await brandFor(tx, PORTAL_LOGO_PATH) },
        desk: request.portal!.desk,
        // On the employee portal: how many requests are waiting for this person's decision.
        approvals_waiting: customer.employeeId
          ? (await tx.query<{ n: number }>(
              "SELECT count(*)::int AS n FROM approvals WHERE approver_employee_id = $1 AND status = 'pending'",
              [customer.employeeId],
            )).rows[0]!.n
          : 0,
        pending_context: await pendingContext(tx, customer),
      };
    });
  });

  /** Whether the customer wants an email when the team replies. Replies always show in the help center. */
  app.get("/v1/portal/preferences", customerOnly, async (request) => {
    const customer = request.customer!;
    const found = await withWorkspace(pool, customer.workspaceId, (tx) =>
      tx.query<{ email_notifications: boolean }>("SELECT email_notifications FROM contacts WHERE id = $1", [customer.contactId]),
    );
    return found.rows[0];
  });

  app.put("/v1/portal/preferences", customerOnly, async (request, reply) => {
    const customer = request.customer!;
    const body = preferencesBody.parse(request.body);
    await withWorkspace(pool, customer.workspaceId, (tx) =>
      tx.query("UPDATE contacts SET email_notifications = $2 WHERE id = $1", [customer.contactId, body.email_notifications]),
    );
    return reply.code(204).send();
  });

  app.get("/v1/portal/requests", customerOnly, async (request) => {
    const customer = request.customer!;
    return { requests: await withWorkspace(pool, customer.workspaceId, (tx) => listRequests(tx, customer)) };
  });

  app.post("/v1/portal/requests", customerOnly, async (request, reply) => {
    const customer = request.customer!;
    // An employee asks through a service, so the request reaches the right people and only them.
    if (request.portal!.desk === "employee") {
      throw new DomainError(422, "service_required", "Choose what you need from the list of services.");
    }
    const body = requestBody.parse(request.body);
    const ticket = await withWorkspace(pool, customer.workspaceId, (tx) =>
      createRequest(tx, customer, { subject: body.subject, body: body.body, attachmentIds: body.attachment_ids }),
    );
    return reply.code(201).send({ reference: ticket.reference, customer_status: ticket.customer_status });
  });

  app.get("/v1/portal/requests/:reference", customerOnly, async (request) => {
    const customer = request.customer!;
    const { reference } = referenceParams.parse(request.params);
    return withWorkspace(pool, customer.workspaceId, async (tx) => ({
      // getRequest refuses a request that is not this person's, so what follows is theirs.
      ...(await getRequest(tx, customer, reference)),
      incident: await incidentForRequest(tx, reference),
      // Once resolved: how they rated it, or the chance to.
      rating: await ratingForRequest(tx, customer.contactId, reference),
    }));
  });

  app.post("/v1/portal/requests/:reference/messages", customerOnly, async (request, reply) => {
    const customer = request.customer!;
    const { reference } = referenceParams.parse(request.params);
    const { body, attachment_ids: files } = replyBody.parse(request.body);
    const message = await withWorkspace(pool, customer.workspaceId, (tx) =>
      postCustomerMessage(tx, customer, reference, body, files),
    );
    return reply.code(201).send(message);
  });
}
