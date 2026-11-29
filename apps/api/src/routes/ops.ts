import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { enqueueJob, JOBS, withWorkspace, type DeliverNotificationPayload, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { DomainError, notFound, unauthorized } from "../lib/errors.ts";
import { hashToken, randomToken } from "../lib/secrets.ts";

// The operations console (BUILD_SPEC.md 3.4): what a platform operator needs to
// see that the system is healthy and to un-stick it when it is not.
//
// It shows the job queue, deliveries that failed or are stuck, integration
// failures, and the list of workspaces. It does not show ticket content,
// customer names or addresses. An operator signs in with the platform's
// operator key; everything they do is written to operator_audit, and a
// replayed delivery is also written to that workspace's own audit log.
//
// Tenant data is read one workspace at a time, each in its own scoped
// transaction, so row-level security stays in force here too.

const OPS_COOKIE = "lxp_ops";
const SESSION_HOURS = 8;
/** A notification still pending after this long counts as stuck. */
const STUCK_MINUTES = 5;

const sessionBody = z.object({ key: z.string().min(1).max(500) });
const jobParams = z.object({ id: z.string().regex(/^\d{1,18}$/) });
const deliveryParams = z.object({ workspaceId: z.uuid(), id: z.uuid() });

declare module "fastify" {
  interface FastifyRequest {
    operatorSessionId?: string;
  }
}

interface Workspace {
  id: string;
  slug: string;
  name: string;
  created_at: Date;
  ai_enabled: boolean;
}

export function registerOpsApi(app: FastifyInstance, pool: Pool, config: Config): void {
  const key = config.operatorAccessKey;
  const limited = { config: { rateLimit: { max: config.rateLimits.signIn, timeWindow: "1 minute" } } };

  const requireOperator = async (request: FastifyRequest, _reply: FastifyReply): Promise<void> => {
    // With no operator key configured the console does not exist.
    if (!key) throw notFound("Page");
    const origin = request.headers.origin;
    if (request.method !== "GET" && origin && origin !== config.webOrigin) {
      throw new DomainError(403, "forbidden_origin", "Requests from this origin are not allowed.");
    }
    const token = request.cookies[OPS_COOKIE];
    const session = token
      ? await pool.query<{ id: string }>(
          "SELECT id FROM operator_sessions WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now()",
          [hashToken(token)],
        )
      : null;
    const id = session?.rows[0]?.id;
    if (!id) throw unauthorized();
    request.operatorSessionId = id;
  };
  const operatorOnly = { preHandler: requireOperator };

  const audit = (request: FastifyRequest, action: string, details: { workspaceId?: string; target?: string; data?: object } = {}) =>
    pool.query("INSERT INTO operator_audit (session_id, action, workspace_id, target, data) VALUES ($1, $2, $3, $4, $5)", [
      request.operatorSessionId,
      action,
      details.workspaceId ?? null,
      details.target ?? null,
      JSON.stringify(details.data ?? {}),
    ]);

  const workspaces = async () => (await pool.query<Workspace>("SELECT * FROM ops_workspaces()")).rows;

  app.post("/v1/ops/session", limited, async (request, reply) => {
    if (!key) throw notFound("Page");
    const given = Buffer.from(sessionBody.parse(request.body).key);
    const expected = Buffer.from(key);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw unauthorized("That operator key is not correct.");
    }
    const token = randomToken();
    const expiresAt = new Date(Date.now() + SESSION_HOURS * 60 * 60 * 1000);
    const created = await pool.query<{ id: string }>(
      "INSERT INTO operator_sessions (token_hash, expires_at) VALUES ($1, $2) RETURNING id",
      [hashToken(token), expiresAt],
    );
    await pool.query("INSERT INTO operator_audit (session_id, action) VALUES ($1, 'operator.signed_in')", [created.rows[0]!.id]);
    reply.setCookie(OPS_COOKIE, token, { httpOnly: true, sameSite: "strict", secure: config.production, path: "/", expires: expiresAt });
    return reply.code(204).send();
  });

  app.delete("/v1/ops/session", async (request, reply) => {
    const token = request.cookies[OPS_COOKIE];
    if (token) await pool.query("UPDATE operator_sessions SET revoked_at = now() WHERE token_hash = $1", [hashToken(token)]);
    reply.clearCookie(OPS_COOKIE, { path: "/" });
    return reply.code(204).send();
  });

  /** Health at a glance. */
  app.get("/v1/ops/overview", operatorOnly, async () => {
    const queue = await pool.query<{ ready: string; scheduled: string; running: string; failed: string }>(
      "SELECT * FROM ops_queue_summary()",
    );
    const all = await workspaces();
    let openTickets = 0;
    let stuckDeliveries = 0;
    let failedDeliveries = 0;
    for (const workspace of all) {
      const counts = await withWorkspace(pool, workspace.id, (tx) =>
        tx.query<{ open: number; stuck: number; failed: number }>(
          `SELECT (SELECT count(*)::int FROM tickets WHERE status = 'open') AS open,
                  (SELECT count(*)::int FROM notifications
                    WHERE status = 'pending' AND created_at < now() - make_interval(mins => $1)) AS stuck,
                  (SELECT count(*)::int FROM notifications WHERE status = 'failed') AS failed`,
          [STUCK_MINUTES],
        ),
      );
      openTickets += counts.rows[0]!.open;
      stuckDeliveries += counts.rows[0]!.stuck;
      failedDeliveries += counts.rows[0]!.failed;
    }
    const numbers = queue.rows[0]!;
    return {
      queue: {
        ready: Number(numbers.ready),
        scheduled: Number(numbers.scheduled),
        running: Number(numbers.running),
        failed: Number(numbers.failed),
      },
      workspaces: all.length,
      open_tickets: openTickets,
      deliveries: { stuck: stuckDeliveries, failed: failedDeliveries },
    };
  });

  /** Jobs that are running, have been retried, or have given up. */
  app.get("/v1/ops/jobs", operatorOnly, async () => {
    const { rows } = await pool.query("SELECT * FROM ops_jobs(100)");
    return { jobs: rows };
  });

  app.post("/v1/ops/jobs/:id/retry", operatorOnly, async (request, reply) => {
    const { id } = jobParams.parse(request.params);
    const retried = await pool.query<{ ok: boolean }>("SELECT ops_retry_job($1::bigint) AS ok", [id]);
    if (!retried.rows[0]?.ok) throw notFound("Job");
    await audit(request, "job.retried", { target: `job:${id}` });
    return reply.code(204).send();
  });

  /** Notification emails that failed, or have been waiting too long. No addresses, no text. */
  app.get("/v1/ops/deliveries", operatorOnly, async () => {
    const deliveries = [];
    for (const workspace of await workspaces()) {
      const found = await withWorkspace(pool, workspace.id, (tx) =>
        tx.query<{ id: string; status: string; reference: string; created_at: Date; error: string | null }>(
          `SELECT n.id, n.status, t.reference, n.created_at,
                  (SELECT a.error FROM delivery_attempts a
                    WHERE a.workspace_id = n.workspace_id AND a.notification_id = n.id AND a.outcome = 'failed'
                    ORDER BY a.attempted_at DESC LIMIT 1) AS error
             FROM notifications n
             JOIN tickets t ON t.workspace_id = n.workspace_id AND t.id = n.ticket_id
            WHERE n.status = 'failed'
               OR (n.status = 'pending' AND n.created_at < now() - make_interval(mins => $1))
            ORDER BY n.created_at DESC
            LIMIT 50`,
          [STUCK_MINUTES],
        ),
      );
      for (const row of found.rows) {
        deliveries.push({ ...row, workspace_id: workspace.id, workspace: workspace.name });
      }
    }
    deliveries.sort((a, b) => b.created_at.getTime() - a.created_at.getTime());
    return { deliveries: deliveries.slice(0, 200) };
  });

  /** Puts a failed or stuck notification back in the queue. */
  app.post("/v1/ops/deliveries/:workspaceId/:id/replay", operatorOnly, async (request, reply) => {
    const { workspaceId, id } = deliveryParams.parse(request.params);
    const known = (await workspaces()).some((workspace) => workspace.id === workspaceId);
    if (!known) throw notFound("Delivery");

    await withWorkspace(pool, workspaceId, async (tx) => {
      const reset = await tx.query(
        "UPDATE notifications SET status = 'pending' WHERE id = $1 AND status IN ('failed', 'pending') RETURNING id",
        [id],
      );
      if (reset.rowCount === 0) throw notFound("Delivery");
      const payload: DeliverNotificationPayload = { workspaceId, notificationId: id };
      await enqueueJob(tx, JOBS.deliverNotification, payload);
      // The workspace's own administrators can see that an operator did this.
      await tx.query(
        `INSERT INTO audit_log (workspace_id, actor_type, action, target_type, target_id)
         VALUES ($1, 'operator', 'notification.replayed', 'notification', $2)`,
        [workspaceId, id],
      );
    });
    await audit(request, "delivery.replayed", { workspaceId, target: `notification:${id}` });
    return reply.code(204).send();
  });

  /** The latest rejected request from each connected application, with the reason. */
  app.get("/v1/ops/integrations", operatorOnly, async () => {
    const failures = [];
    for (const workspace of await workspaces()) {
      const found = await withWorkspace(pool, workspace.id, (tx) =>
        tx.query<{ application: string; environment: string; kind: string; error_code: string; error_message: string; created_at: Date }>(
          `SELECT a.name AS application, e.name AS environment, i.kind, i.error_code, i.error_message, i.created_at
             FROM integration_events i
             JOIN applications a ON a.workspace_id = i.workspace_id AND a.id = i.application_id
             JOIN environments e ON e.workspace_id = i.workspace_id AND e.id = i.environment_id
            WHERE i.outcome = 'failure' AND i.created_at > now() - interval '7 days'
            ORDER BY i.id DESC
            LIMIT 20`,
        ),
      );
      for (const row of found.rows) failures.push({ ...row, workspace: workspace.name });
    }
    failures.sort((a, b) => b.created_at.getTime() - a.created_at.getTime());
    return { failures: failures.slice(0, 100) };
  });

  app.get("/v1/ops/workspaces", operatorOnly, async () => {
    const list = [];
    for (const workspace of await workspaces()) {
      const counts = await withWorkspace(pool, workspace.id, (tx) =>
        tx.query<{ open: number; staff: number; tickets: number }>(
          `SELECT (SELECT count(*)::int FROM tickets WHERE status = 'open') AS open,
                  (SELECT count(*)::int FROM tickets) AS tickets,
                  (SELECT count(*)::int FROM staff_memberships WHERE deactivated_at IS NULL) AS staff`,
        ),
      );
      list.push({ ...workspace, ...counts.rows[0]! });
    }
    return { workspaces: list };
  });

  app.get("/v1/ops/audit", operatorOnly, async () => {
    const { rows } = await pool.query<{ action: string; target: string | null; created_at: Date; workspace_id: string | null }>(
      "SELECT action, target, created_at, workspace_id FROM operator_audit ORDER BY id DESC LIMIT 100",
    );
    const names = new Map((await workspaces()).map((workspace) => [workspace.id, workspace.name]));
    return {
      entries: rows.map(({ workspace_id: workspaceId, ...entry }) => ({
        ...entry,
        workspace: workspaceId ? (names.get(workspaceId) ?? null) : null,
      })),
    };
  });
}
