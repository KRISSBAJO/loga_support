import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { isExpoToken, isPushEndpoint, sendTestNotification, withWorkspace, type NotifyOptions, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff } from "../lib/auth.ts";
import { DomainError } from "../lib/errors.ts";

// A person's own notifications: where they can be reached, when they want
// quiet, what they have been sent and whether it arrived.
//
// Everything here is the signed-in person's own. Nobody reads or changes
// another person's devices, settings or record through these routes.

const number = z.string().regex(/^\d{1,18}$/);
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "A time looks like 22:00.");
const KINDS = ["mention", "reply", "assigned", "escalation", "reminder"] as const;
const settingsBody = z
  .object({
    // Do not disturb for this many minutes from now. 0 turns it off.
    dnd_minutes: z.number().int().min(0).max(7 * 24 * 60),
    // Quiet hours, by the workspace's clock. Both, or null to have none.
    quiet_from: clock.nullable(),
    quiet_to: clock.nullable(),
    urgent_breaks_quiet: z.boolean(),
    push_kinds: z.array(z.enum(KINDS)).max(KINDS.length),
    digest: z.enum(["off", "daily", "weekly"]),
  })
  .partial();
const deviceBody = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("web"),
    subscription: z.object({ endpoint: z.string().max(2000), keys: z.object({ p256dh: z.string().min(40).max(200), auth: z.string().min(10).max(100) }) }),
    label: z.string().trim().max(120).optional(),
  }),
  z.object({ kind: z.literal("expo"), token: z.string().max(300), label: z.string().trim().max(120).optional() }),
]);

export interface NotificationsApiOptions {
  /** Stands in for the push services in tests. */
  pushFetch?: typeof fetch;
}

export function registerNotificationsApi(app: FastifyInstance, pool: Pool, config: Config, options: NotificationsApiOptions = {}): void {
  const mine = { preHandler: [requireStaff(pool, config)] };
  const as = <T>(request: FastifyRequest, fn: Parameters<typeof withWorkspace<T>>[2]) => withWorkspace(pool, request.staff!.workspaceId, fn);
  const notify: NotifyOptions = { webOrigin: config.webOrigin, vapid: config.push, ...(options.pushFetch ? { fetch: options.pushFetch } : {}), expoAccessToken: config.expoAccessToken };

  const settings = (request: FastifyRequest) =>
    as(request, async (tx) => {
      const found = await tx.query(
        `SELECT m.dnd_until, to_char(m.quiet_from, 'HH24:MI') AS quiet_from, to_char(m.quiet_to, 'HH24:MI') AS quiet_to, m.urgent_breaks_quiet, m.push_kinds, m.digest,
                w.timezone,
                (m.dnd_until IS NOT NULL AND m.dnd_until > now()) AS dnd_now,
                (m.quiet_from IS NOT NULL AND CASE WHEN m.quiet_from <= m.quiet_to
                   THEN (now() AT TIME ZONE w.timezone)::time >= m.quiet_from AND (now() AT TIME ZONE w.timezone)::time < m.quiet_to
                   ELSE (now() AT TIME ZONE w.timezone)::time >= m.quiet_from OR (now() AT TIME ZONE w.timezone)::time < m.quiet_to END) AS quiet_now
           FROM staff_memberships m JOIN workspaces w ON w.id = m.workspace_id WHERE m.id = $1`,
        [request.staff!.membershipId],
      );
      const devices = await tx.query("SELECT id, kind, label, created_at, last_sent_at FROM staff_devices WHERE membership_id = $1 ORDER BY created_at", [request.staff!.membershipId]);
      return {
        ...found.rows[0],
        devices: devices.rows,
        // What a browser needs to subscribe. Null when browser push is not set up on this server.
        push: { web_public_key: config.push?.publicKey ?? null },
      };
    });

  app.get("/v1/staff/notifications/settings", mine, settings);

  app.put("/v1/staff/notifications/settings", mine, async (request) => {
    const body = settingsBody.parse(request.body);
    if ((body.quiet_from === undefined) !== (body.quiet_to === undefined) || (body.quiet_from === null) !== (body.quiet_to === null)) {
      throw new DomainError(422, "quiet_hours_incomplete", "Quiet hours need both a start and an end, or neither.");
    }
    if (body.quiet_from && body.quiet_from === body.quiet_to) throw new DomainError(422, "quiet_hours_empty", "Quiet hours that start and end at the same time cover nothing.");
    await as(request, (tx) =>
      tx.query(
        `UPDATE staff_memberships SET
                dnd_until = CASE WHEN $2::int IS NULL THEN dnd_until WHEN $2 = 0 THEN NULL ELSE now() + make_interval(mins => $2) END,
                quiet_from = CASE WHEN $3 THEN $4::time ELSE quiet_from END,
                quiet_to = CASE WHEN $3 THEN $5::time ELSE quiet_to END,
                urgent_breaks_quiet = COALESCE($6, urgent_breaks_quiet),
                push_kinds = COALESCE($7, push_kinds),
                digest = COALESCE($8, digest)
          WHERE id = $1`,
        [request.staff!.membershipId, body.dnd_minutes ?? null, body.quiet_from !== undefined, body.quiet_from ?? null, body.quiet_to ?? null, body.urgent_breaks_quiet ?? null, body.push_kinds ?? null, body.digest ?? null],
      ),
    );
    return settings(request);
  });

  /** Adds this browser or phone as somewhere to be reached. Adding the same one again changes nothing. */
  app.post("/v1/staff/devices", mine, async (request, reply) => {
    const body = deviceBody.parse(request.body);
    const staff = request.staff!;
    if (body.kind === "web") {
      // Only the browser makers' own push services: this server will not be made to call an address of someone's choosing.
      if (!isPushEndpoint(body.subscription.endpoint)) throw new DomainError(422, "not_a_push_service", "That is not a push address this server sends to.");
    } else if (!isExpoToken(body.token)) {
      throw new DomainError(422, "not_a_push_token", "That is not an Expo push token.");
    }
    const endpoint = body.kind === "web" ? body.subscription.endpoint : body.token;
    const made = await as(request, async (tx) => {
      const count = await tx.query<{ n: number }>("SELECT count(*)::int AS n FROM staff_devices WHERE membership_id = $1", [staff.membershipId]);
      if (count.rows[0]!.n >= 20) throw new DomainError(422, "too_many_devices", "Twenty devices is the most one person can have. Remove one you no longer use.");
      return tx.query<{ id: string }>(
        `INSERT INTO staff_devices (workspace_id, membership_id, kind, endpoint, p256dh, auth, label) VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (membership_id, endpoint) DO UPDATE SET p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, label = COALESCE(EXCLUDED.label, staff_devices.label)
         RETURNING id`,
        [staff.workspaceId, staff.membershipId, body.kind, endpoint, body.kind === "web" ? body.subscription.keys.p256dh : null, body.kind === "web" ? body.subscription.keys.auth : null, body.label || null],
      );
    });
    return reply.code(201).send({ id: made.rows[0]!.id });
  });

  app.delete("/v1/staff/devices/:id", mine, async (request, reply) => {
    const { id } = z.object({ id: z.uuid() }).parse(request.params);
    await as(request, (tx) => tx.query("DELETE FROM staff_devices WHERE id = $1 AND membership_id = $2", [id, request.staff!.membershipId]));
    return reply.code(204).send();
  });

  /** Sends a test message to this person's own devices, now, whatever quiet they have asked for. */
  app.post("/v1/staff/notifications/test", mine, async (request) => {
    const sent = await sendTestNotification(pool, notify, request.staff!.workspaceId, request.staff!.membershipId);
    const deliveries = await as(request, (tx) => tx.query("SELECT route, status, reason, device_label FROM notification_deliveries WHERE notification_id = $1 ORDER BY id", [sent.id]));
    return { sent: sent.sent, deliveries: deliveries.rows };
  });

  /** What I have been sent lately, each with how it went: handed over, failed, held for quiet, or skipped and why. */
  app.get("/v1/staff/notifications", mine, async (request) => {
    const query = z.object({ before: number.optional() }).parse(request.query);
    const { rows } = await as(request, (tx) =>
      tx.query(
        `SELECT n.id::text AS id, n.kind, n.title, n.url, n.urgent, n.created_at, n.opened_at,
                COALESCE((SELECT json_agg(json_build_object('route', d.route, 'status', d.status, 'reason', d.reason, 'device', d.device_label) ORDER BY d.id)
                            FROM notification_deliveries d WHERE d.notification_id = n.id), '[]') AS deliveries
           FROM staff_notifications n
          WHERE n.membership_id = $1 AND ($2::bigint IS NULL OR n.id < $2)
          ORDER BY n.id DESC LIMIT 50`,
        [request.staff!.membershipId, query.before ?? null],
      ),
    );
    return { notifications: rows };
  });

  /**
   * Says a notification was opened, on whichever device. The line in Activity
   * it was about is marked read with it, so it is read everywhere.
   */
  app.post("/v1/staff/notifications/opened", mine, async (request, reply) => {
    const body = z.object({ activity_id: number.optional(), notification_id: number.optional() }).parse(request.body);
    await as(request, async (tx) => {
      const opened = await tx.query<{ activity_id: string | null }>(
        `UPDATE staff_notifications SET opened_at = COALESCE(opened_at, now())
          WHERE membership_id = $1 AND (id = $2 OR ($3::bigint IS NOT NULL AND activity_id = $3)) RETURNING activity_id::text AS activity_id`,
        [request.staff!.membershipId, body.notification_id ?? null, body.activity_id ?? null],
      );
      const activity = body.activity_id ?? opened.rows[0]?.activity_id ?? null;
      if (activity) await tx.query("UPDATE activity_items SET read_at = now() WHERE id = $1 AND membership_id = $2 AND read_at IS NULL", [activity, request.staff!.membershipId]);
    });
    return reply.code(204).send();
  });

  /** How much of one channel I want to be told about: everything, only mentions, or nothing. */
  app.put("/v1/agent/channels/:id/notify", mine, async (request, reply) => {
    const { id } = z.object({ id: z.uuid() }).parse(request.params);
    const body = z.object({ notify: z.enum(["all", "mentions", "none"]) }).parse(request.body);
    const updated = await as(request, (tx) => tx.query("UPDATE channel_members SET notify = $3 WHERE channel_id = $1 AND membership_id = $2", [id, request.staff!.membershipId, body.notify]));
    if (updated.rowCount === 0) throw new DomainError(404, "not_a_member", "Join the channel first. Its notifications are set for each member.");
    return reply.code(204).send();
  });
}
