import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import pg from "pg";

export type Pool = pg.Pool;
/** A client inside a transaction that has its workspace set. */
export type Tx = pg.PoolClient;

export type Desk = "customer" | "employee";

/**
 * Who is asking, for the length of one request: the desk they are working in
 * and, when it is staff, which staff member. Row-level security reads these
 * (see migration 0016), so a request sees only its own desk's requests and
 * only the ones that person may see.
 */
export interface RequestScope {
  workspaceId: string;
  desk: Desk;
  membershipId?: string;
}
export const requestScope = new AsyncLocalStorage<RequestScope>();

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Loads the repository's root .env file if present. Existing variables win. */
export function loadRootEnv(): void {
  const path = resolve(import.meta.dirname, "../../../.env");
  if (existsSync(path)) process.loadEnvFile(path);
}

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing environment variable ${name}. Copy .env.example to .env at the repository root.`);
  }
  return value;
}

export function createPool(connectionString: string): Pool {
  const pool = new pg.Pool({ connectionString, max: 10 });
  // Without a listener, a dropped idle connection (a database restart, say)
  // would crash the process. The pool replaces the connection by itself.
  pool.on("error", (error) => console.error("database pool: idle connection lost:", error.message));
  return pool;
}

export function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

/**
 * Runs `fn` in a transaction scoped to one workspace. Row-level security
 * policies read the setting made here, so every query inside sees only that
 * workspace's rows. The setting is transaction-local and cannot leak to the
 * next user of the pooled connection.
 *
 * All tenant data access goes through this function. The workspace ID must
 * come from an authenticated session or credential, never from request input.
 */
export async function withWorkspace<T>(
  pool: Pool,
  workspaceId: string,
  fn: (tx: Tx) => Promise<T>,
  options: { unscoped?: boolean } = {},
): Promise<T> {
  if (!isUuid(workspaceId)) throw new Error("withWorkspace requires a workspace UUID");
  // Inside a request, the desk and the staff member come along by themselves,
  // so no query can forget them. `unscoped` is for the few things that must
  // see the whole workspace, such as erasing a customer.
  const scope = options.unscoped ? undefined : requestScope.getStore();
  const scoped = scope?.workspaceId === workspaceId ? scope : undefined;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "SELECT set_config('app.workspace_id', $1, true), set_config('app.desk', $2, true), set_config('app.membership_id', $3, true)",
      [workspaceId, scoped?.desk ?? "", scoped?.membershipId ?? ""],
    );
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export const JOBS = {
  deliverNotification: "deliver_notification",
  sendSignInLink: "send_sign_in_link",
  closeResolvedTickets: "close_resolved_tickets",
  scanAttachment: "scan_attachment",
  sendSignupEmail: "send_signup_email",
  sendStaffSignInLink: "send_staff_sign_in_link",
  notifyStaff: "notify_staff",
  sendStaffInvitation: "send_staff_invitation",
  deliverWebhook: "deliver_webhook",
  buildWorkspaceExport: "build_workspace_export",
  notifyApprover: "notify_approver",
  recordSlaBreaches: "record_sla_breaches",
  runTimedAutomations: "run_timed_automations",
  applyRetention: "apply_retention",
  recheckSendingDomains: "recheck_sending_domains",
  recheckCustomDomains: "recheck_custom_domains",
  sweepAbandonedUploads: "sweep_abandoned_uploads",
  refreshDemo: "refresh_demo",
  remindApprovers: "remind_approvers",
  deliverSlack: "deliver_slack",
  tendAlerts: "tend_alerts",
  notifyPerson: "notify_person",
  sendDigests: "send_digests",
  askForRating: "ask_for_rating",
} as const;

/**
 * Marks open requests whose response or resolution target has passed, once
 * each, and records it in the request's history. Reports are built from these
 * events, so a number can always be traced back to the requests behind it.
 */
export async function recordSlaBreaches(pool: Pool): Promise<number> {
  const workspaces = await pool.query<{ id: string }>("SELECT list_workspace_ids() AS id");
  let recorded = 0;
  for (const { id } of workspaces.rows) {
    recorded += await withWorkspace(pool, id, async (tx) => {
      const response = await tx.query(
        `WITH late AS (
           UPDATE tickets SET response_breached_at = next_response_due_at
            WHERE status = 'open' AND next_response_due_at <= now() AND response_breached_at IS NULL
            RETURNING id, workspace_id, next_response_due_at, (first_response_at IS NULL) AS first
         )
         INSERT INTO ticket_events (workspace_id, ticket_id, type, actor_type, data)
         SELECT workspace_id, id, 'sla.response_breached', 'system', jsonb_build_object('due_at', next_response_due_at, 'first_response', first) FROM late`,
      );
      const resolution = await tx.query(
        `WITH late AS (
           UPDATE tickets SET resolution_breached_at = resolution_due_at
            WHERE status = 'open' AND resolution_due_at <= now() AND resolution_breached_at IS NULL
            RETURNING id, workspace_id, resolution_due_at
         )
         INSERT INTO ticket_events (workspace_id, ticket_id, type, actor_type, data)
         SELECT workspace_id, id, 'sla.resolution_breached', 'system', jsonb_build_object('due_at', resolution_due_at) FROM late`,
      );
      return (response.rowCount ?? 0) + (resolution.rowCount ?? 0);
    });
  }
  return recorded;
}

/**
 * Warns of responses that will be late soon, where the workspace has asked
 * for that: once for each due time, in the request's history and, when the
 * request has an owner who wants it, by email. Returns how many were warned of.
 */
export async function warnOfDueResponses(pool: Pool): Promise<number> {
  const workspaces = await pool.query<{ id: string }>("SELECT list_workspace_ids() AS id");
  let warned = 0;
  for (const { id } of workspaces.rows) {
    warned += await withWorkspace(pool, id, async (tx) => {
      const soon = await tx.query<{ id: string; assignee_id: string | null }>(
        `WITH soon AS (
           UPDATE tickets t SET response_warned_for = t.next_response_due_at
             FROM workspaces w
            WHERE w.id = t.workspace_id AND w.sla_warning_minutes IS NOT NULL
              AND t.status = 'open' AND t.next_response_due_at > now()
              AND t.next_response_due_at <= now() + make_interval(mins => w.sla_warning_minutes)
              AND t.response_warned_for IS DISTINCT FROM t.next_response_due_at
        RETURNING t.id, t.workspace_id, t.next_response_due_at, t.assignee_id
         ), noted AS (
           INSERT INTO ticket_events (workspace_id, ticket_id, type, actor_type, data)
           SELECT workspace_id, id, 'sla.response_warning', 'system', jsonb_build_object('due_at', next_response_due_at) FROM soon
         )
         SELECT id, assignee_id FROM soon`,
      );
      for (const ticket of soon.rows) {
        if (!ticket.assignee_id) continue;
        // In their Activity inbox whatever they chose about email.
        await tx.query("SELECT add_activity($1, 'escalation', NULL, $2, $3, NULL, NULL, NULL, NULL)", [ticket.assignee_id, `due:${ticket.id}`, ticket.id]);
        const payload: NotifyStaffPayload = { workspaceId: id, membershipId: ticket.assignee_id, ticketId: ticket.id, kind: "due_soon" };
        await enqueueJob(tx, JOBS.notifyStaff, payload);
      }
      return soon.rowCount ?? 0;
    });
  }
  return warned;
}

/** Tells an approver on the employee desk that a request is waiting for their decision. */
export interface NotifyApproverPayload {
  workspaceId: string;
  approvalId: string;
  /** True when this is not the first time of asking. */
  reminder?: boolean;
}

/** An approval is chased once a day, this many times, and then left to the team to follow up. */
export const APPROVAL_REMINDERS = 3;
export const APPROVAL_REMINDER_HOURS = 24;

/**
 * Reminds approvers of requests still waiting for their decision: once a day
 * for three days, each noted in the request's history. The demo's made-up
 * people are not written to. Returns how many reminders were queued.
 */
export async function remindApprovers(pool: Pool): Promise<number> {
  const workspaces = await pool.query<{ id: string }>("SELECT list_workspace_ids() AS id");
  let reminded = 0;
  for (const { id } of workspaces.rows) {
    reminded += await withWorkspace(pool, id, async (tx) => {
      const waiting = await tx.query<{ id: string }>(
        `WITH due AS (
           UPDATE approvals a SET reminded_at = now(), reminders = a.reminders + 1
            WHERE a.status = 'pending' AND a.reminders < $1
              AND COALESCE(a.reminded_at, a.created_at) < now() - make_interval(hours => $2)
              AND NOT workspace_is_demo()
        RETURNING a.id, a.workspace_id, a.ticket_id, a.reminders
         ), noted AS (
           INSERT INTO ticket_events (workspace_id, ticket_id, type, actor_type, data)
           SELECT workspace_id, ticket_id, 'approval.reminded', 'system', jsonb_build_object('reminder', reminders) FROM due
         )
         SELECT id FROM due`,
        [APPROVAL_REMINDERS, APPROVAL_REMINDER_HOURS],
      );
      for (const approval of waiting.rows) {
        const payload: NotifyApproverPayload = { workspaceId: id, approvalId: approval.id, reminder: true };
        await enqueueJob(tx, JOBS.notifyApprover, payload);
      }
      return waiting.rowCount ?? 0;
    });
  }
  return reminded;
}

export interface DeliverNotificationPayload {
  workspaceId: string;
  notificationId: string;
}

/**
 * Enqueues a background job inside the caller's transaction, so the job exists
 * if and only if the data it refers to was committed.
 */
export async function enqueueJob(tx: Tx, identifier: string, payload: object): Promise<void> {
  await tx.query("SELECT enqueue_job($1, $2::json)", [identifier, JSON.stringify(payload)]);
}

/** Adds a job to run no earlier than `seconds` from now. */
export async function enqueueJobIn(tx: Tx, identifier: string, payload: object, seconds: number): Promise<void> {
  await tx.query("SELECT enqueue_job_at($1, $2::json, now() + make_interval(secs => $3))", [identifier, JSON.stringify(payload), seconds]);
}

export interface Listener {
  stop(): Promise<void>;
}

/**
 * Subscribes to a PostgreSQL NOTIFY channel on a dedicated connection and
 * reconnects if that connection drops. Notifications sent while disconnected
 * are lost, so callers must treat a notification as "go and look", never as
 * the data itself.
 */
export async function listen(
  connectionString: string,
  channel: string,
  onPayload: (payload: string) => void,
): Promise<Listener> {
  if (!/^[a-z_][a-z0-9_]*$/.test(channel)) throw new Error("Invalid channel name");
  let stopped = false;
  let client: pg.Client | null = null;
  let retry: NodeJS.Timeout | null = null;

  async function connect(): Promise<void> {
    const next = new pg.Client({ connectionString });
    const reconnect = () => {
      if (stopped || client !== next) return;
      client = null;
      retry = setTimeout(() => void connect().catch(() => reconnect()), 2000);
    };
    next.on("notification", (message) => {
      if (message.channel === channel && message.payload) onPayload(message.payload);
    });
    next.on("error", reconnect);
    next.on("end", reconnect);
    client = next;
    try {
      await next.connect();
      await next.query(`LISTEN ${channel}`);
    } catch (error) {
      await next.end().catch(() => undefined);
      throw error;
    }
  }

  await connect();
  return {
    async stop() {
      stopped = true;
      if (retry) clearTimeout(retry);
      await client?.end().catch(() => undefined);
    },
  };
}

/** SHA-256, for high-entropy random tokens only. Never for passwords. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

/** A workspace's own, verified domain for its customer help center. For a query that names `workspaces w`. */
export const CUSTOM_DOMAIN_SQL = "(SELECT cd.hostname::text FROM custom_domains cd WHERE cd.workspace_id = w.id AND cd.verified_at IS NOT NULL)";

/**
 * The host a workspace's customer help center is reached on: its own domain
 * when it has shown one is theirs, the address it was given otherwise.
 */
export function customerPortalHost(slug: string, baseDomain: string, customDomain?: string | null): string {
  if (!customDomain) return `${slug}.${baseDomain}`;
  // In development everything is served on one port, which the base domain carries.
  return `${customDomain}${/:\d+$/.exec(baseDomain)?.[0] ?? ""}`;
}

/**
 * Creates a one-time portal sign-in token for a contact and returns the raw
 * value, which exists only in the email it is about to be put in. The database
 * keeps the hash.
 */
export async function mintPortalLoginToken(
  tx: Tx,
  workspaceId: string,
  contactId: string,
  ttlMinutes: number,
): Promise<string> {
  const token = randomToken();
  await tx.query(
    `INSERT INTO portal_login_tokens (workspace_id, contact_id, token_hash, expires_at)
     VALUES ($1, $2, $3, now() + make_interval(mins => $4))`,
    [workspaceId, contactId, hashToken(token), ttlMinutes],
  );
  return token;
}

export interface SendSignInLinkPayload {
  workspaceId: string;
  contactId: string;
  /** Which front door the link opens: the customer help center or the employee portal. */
  desk?: Desk;
}

/**
 * Closes resolved tickets whose reopen window has passed, recording an event
 * for each. Works through the workspaces one at a time, each in its own scoped
 * transaction, so row-level security stays in force. Returns how many closed.
 */
export async function closeResolvedTickets(pool: Pool): Promise<number> {
  const workspaces = await pool.query<{ id: string }>("SELECT list_workspace_ids() AS id");
  let closed = 0;
  for (const { id } of workspaces.rows) {
    closed += await withWorkspace(pool, id, async (tx) => {
      const result = await tx.query(
        `WITH due AS (
           UPDATE tickets
              SET status = 'closed', version = version + 1, updated_at = now()
            WHERE status = 'resolved' AND reopen_until IS NOT NULL AND reopen_until <= now()
            RETURNING id, workspace_id
         )
         INSERT INTO ticket_events (workspace_id, ticket_id, type, actor_type)
         SELECT workspace_id, id, 'ticket.closed', 'system' FROM due`,
      );
      return result.rowCount ?? 0;
    });
  }
  return closed;
}

export interface ScanAttachmentPayload {
  workspaceId: string;
  attachmentId: string;
}

/**
 * The first line of every notification email. A reply quotes the email it
 * answers, so everything from this line down is the quoted original and is
 * cut from the message shown on the ticket.
 */
export const EMAIL_REPLY_MARKER = "-- Reply above this line --";

/** <workspace slug>+<ticket reply token>@<inbound domain> */
export function replyAddress(workspaceSlug: string, replyToken: string, inboundDomain: string): string {
  return `${workspaceSlug}+${replyToken}@${inboundDomain}`;
}

/** The Message-ID of a notification email. A bounce report quotes it, which is how the bounce finds its notification. */
export function notificationMessageId(notificationId: string, workspaceSlug: string, inboundDomain: string): string {
  return `<n.${notificationId}.${workspaceSlug}@${inboundDomain}>`;
}

export * from "./objectStore.ts";
export * from "./webhooks.ts";
export * from "./automation.ts";
export * from "./retention.ts";
export * from "./sendingDomains.ts";
export * from "./upkeep.ts";
export * from "./billing.ts";
export * from "./alerts.ts";
export * from "./slack.ts";
export * from "./reminders.ts";
export * from "./push.ts";
export * from "./notify.ts";
export * from "./text.ts";
export * from "./whatsapp.ts";
export * from "./social.ts";

/** Runs `fn` in a plain transaction, for the few operations that happen before a workspace exists. */
export async function withTransaction<T>(pool: Pool, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export interface SendSignupEmailPayload {
  signupId: string;
}

/** An email to an agent about their own work: a ticket was given to them, their customer replied, or a reply is nearly late. */
export interface NotifyStaffPayload {
  workspaceId: string;
  membershipId: string;
  ticketId: string;
  kind: "assigned" | "customer_reply" | "due_soon" | "mention";
}

export interface SendStaffSignInLinkPayload {
  email: string;
}

/** One archive of everything a workspace holds, built by the worker. */
export interface BuildWorkspaceExportPayload {
  workspaceId: string;
  exportId: string;
}

/** An invitation to join a workspace's team. The worker makes the link when it sends the email. */
export interface SendStaffInvitationPayload {
  workspaceId: string;
  invitationId: string;
}

/** Removes sign-in links a day after they stopped working. */
export async function purgeExpiredLoginTokens(pool: Pool): Promise<number> {
  const purged = await pool.query("DELETE FROM staff_login_tokens WHERE expires_at < now() - interval '1 day'");
  return purged.rowCount ?? 0;
}

/** Removes registrations that were never finished, a week after their link expired. */
export async function purgeAbandonedSignups(pool: Pool): Promise<number> {
  const purged = await pool.query(
    "DELETE FROM signups WHERE completed_at IS NULL AND expires_at < now() - interval '7 days'",
  );
  return purged.rowCount ?? 0;
}
