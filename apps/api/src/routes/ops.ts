import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { enqueueJob, JOBS, withWorkspace, type DeliverNotificationPayload, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { notFound } from "../lib/errors.ts";
import { operatorAccess, OPS_COOKIE } from "../lib/operator.ts";
import { hashToken } from "../lib/secrets.ts";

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

/** A notification still pending after this long counts as stuck. */
const STUCK_MINUTES = 5;

const sessionBody = z.union([
  z.object({ key: z.string().min(1).max(500) }),
  z.object({ email: z.email().max(320), password: z.string().min(1).max(500), code: z.string().trim().max(20).optional() }),
]);
const jobParams = z.object({ id: z.string().regex(/^\d{1,18}$/) });
const deliveryParams = z.object({ workspaceId: z.uuid(), id: z.uuid() });

interface Workspace {
  id: string;
  slug: string;
  name: string;
  created_at: Date;
  ai_enabled: boolean;
}

export function registerOpsApi(app: FastifyInstance, pool: Pool, config: Config): void {
  const access = operatorAccess(pool, config);
  const limited = { config: { rateLimit: { max: config.rateLimits.signIn, timeWindow: "1 minute" } } };
  // Looking is open to every operator. Un-sticking something needs the right to act.
  const operatorOnly = access.allow();
  const actOnly = access.allow("ops.act");
  const audit = access.audit;

  const workspaces = async () => (await pool.query<Workspace>("SELECT * FROM ops_workspaces()")).rows;

  /** With the platform key, or an operator's own email and password. */
  app.post("/v1/ops/session", limited, async (request, reply) => {
    await access.signIn(reply, sessionBody.parse(request.body));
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

  app.post("/v1/ops/jobs/:id/retry", actOnly, async (request, reply) => {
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
  app.post("/v1/ops/deliveries/:workspaceId/:id/replay", actOnly, async (request, reply) => {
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
    const { rows } = await pool.query<{ action: string; target: string | null; created_at: Date; workspace_id: string | null; by: string; data: object }>(
      `SELECT a.action, a.target, a.created_at, a.workspace_id, a.data, COALESCE(o.display_name, 'Platform key') AS by
         FROM operator_audit a JOIN operator_sessions s ON s.id = a.session_id LEFT JOIN operators o ON o.id = s.operator_id
        ORDER BY a.id DESC LIMIT 200`,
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
