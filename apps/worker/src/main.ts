import type { NotifyApproverPayload } from "@logaxp/db";
import { notifyApprover } from "./notifyApprover.ts";
import { run } from "graphile-worker";
import {
  closeResolvedTickets,
  createObjectStore,
  createPool,
  JOBS,
  purgeAbandonedSignups,
  purgeExpiredLoginTokens,
  loadBillingConfig,
  loadRootEnv,
  requireEnv,
  type DeliverNotificationPayload,
  type BuildWorkspaceExportPayload,
  type DeliverWebhookPayload,
  type NotifyStaffPayload,
  type ScanAttachmentPayload,
  type SendSignupEmailPayload,
  type SendStaffInvitationPayload,
  type SendStaffSignInLinkPayload,
  type SendSignInLinkPayload,
} from "@logaxp/db";
import { buildWorkspaceExport, purgeExpiredExports } from "./buildWorkspaceExport.ts";
import { deliverNotification } from "./deliverNotification.ts";
import { renewPaystackAccounts } from "./renewPaystack.ts";
import { deliverWebhook } from "./deliverWebhook.ts";
import { notifyStaff } from "./notifyStaff.ts";
import { createTransport } from "./email.ts";
import type { PortalAddress } from "./portalUrl.ts";
import { scanAttachment, standInScanner } from "./scanAttachment.ts";
import { sendSignInLink } from "./sendSignInLink.ts";
import { sendSignupEmail } from "./sendSignupEmail.ts";
import { sendStaffInvitation } from "./sendStaffInvitation.ts";
import { sendStaffSignInLink } from "./sendStaffSignInLink.ts";

// The background worker. The queue library manages its own tables with the
// owner connection; every task touches tenant data through the application
// role, scoped to the workspace named in its payload.

loadRootEnv();
const appPool = createPool(requireEnv("DATABASE_APP_URL"));
const transport = createTransport(process.env);
const portal: PortalAddress = {
  scheme: process.env.PORTAL_SCHEME ?? "https",
  baseDomain: process.env.PORTAL_BASE_DOMAIN ?? "help.localhost:4301",
  employeeBaseDomain: process.env.EMPLOYEE_PORTAL_BASE_DOMAIN ?? "team.localhost:4301",
};

const webOrigin = process.env.WEB_ORIGIN ?? "http://localhost:4301";
const inboundEmailDomain = process.env.INBOUND_EMAIL_DOMAIN ?? "reply.localhost";
const store = createObjectStore();
const billing = loadBillingConfig(process.env);
const webhooks = {
  secretsKey: requireEnv("SECRETS_KEY"),
  policy: { allowPrivate: process.env.WEBHOOKS_ALLOW_PRIVATE_TARGETS === "true" },
};
// A stand-in that flags only a test marker, not real malware. See scanAttachment.ts.
const scanner = standInScanner;

function isScanPayload(payload: unknown): payload is ScanAttachmentPayload {
  if (typeof payload !== "object" || payload === null) return false;
  const candidate = payload as Record<string, unknown>;
  return typeof candidate.workspaceId === "string" && typeof candidate.attachmentId === "string";
}

function isDeliverNotificationPayload(payload: unknown): payload is DeliverNotificationPayload {
  if (typeof payload !== "object" || payload === null) return false;
  const candidate = payload as Record<string, unknown>;
  return typeof candidate.workspaceId === "string" && typeof candidate.notificationId === "string";
}

function isSignInLinkPayload(payload: unknown): payload is SendSignInLinkPayload {
  if (typeof payload !== "object" || payload === null) return false;
  const candidate = payload as Record<string, unknown>;
  return typeof candidate.workspaceId === "string" && typeof candidate.contactId === "string";
}

const runner = await run({
  connectionString: requireEnv("DATABASE_OWNER_URL"),
  concurrency: 5,
  pollInterval: 1000,
  // Every ten minutes, close resolved requests whose reopen window has passed.
  crontab: `*/10 * * * * ${JOBS.closeResolvedTickets}`,
  taskList: {
    [JOBS.deliverNotification]: async (payload) => {
      if (!isDeliverNotificationPayload(payload)) throw new Error("Malformed deliver_notification payload");
      await deliverNotification(appPool, transport, portal, inboundEmailDomain, payload);
    },
    [JOBS.scanAttachment]: async (payload, helpers) => {
      if (!isScanPayload(payload)) throw new Error("Malformed scan_attachment payload");
      const verdict = await scanAttachment(appPool, store, scanner, payload);
      if (verdict === "quarantined") helpers.logger.warn(`attachment ${payload.attachmentId} quarantined`);
    },
    [JOBS.closeResolvedTickets]: async (_payload, helpers) => {
      const closed = await closeResolvedTickets(appPool);
      if (closed > 0) helpers.logger.info(`closed ${closed} resolved ticket(s)`);
      // Housekeeping that shares the schedule: forget registrations nobody finished.
      const purged = await purgeAbandonedSignups(appPool);
      if (purged > 0) helpers.logger.info(`purged ${purged} abandoned registration(s)`);
      await purgeExpiredLoginTokens(appPool);
      const renewals = await renewPaystackAccounts(appPool, billing, fetch);
      if (renewals.renewed + renewals.declined + renewals.ended > 0) {
        helpers.logger.info(`paystack renewals: ${renewals.renewed} renewed, ${renewals.declined} declined, ${renewals.ended} ended`);
      }
      const expired = await purgeExpiredExports(appPool, store);
      if (expired > 0) helpers.logger.info(`deleted ${expired} expired export file(s)`);
    },
    [JOBS.notifyStaff]: async (payload) => {
      const job = payload as Partial<NotifyStaffPayload> | null;
      if (
        typeof job?.workspaceId !== "string" ||
        typeof job.membershipId !== "string" ||
        typeof job.ticketId !== "string" ||
        (job.kind !== "assigned" && job.kind !== "customer_reply")
      ) {
        throw new Error("Malformed notify_staff payload");
      }
      await notifyStaff(appPool, transport, webOrigin, job as NotifyStaffPayload);
    },
    [JOBS.notifyApprover]: async (payload) => {
      const job = payload as Partial<NotifyApproverPayload> | null;
      if (typeof job?.workspaceId !== "string" || typeof job.approvalId !== "string") {
        throw new Error("Malformed notify_approver payload");
      }
      await notifyApprover(appPool, transport, portal, { workspaceId: job.workspaceId, approvalId: job.approvalId });
    },
    [JOBS.sendStaffSignInLink]: async (payload) => {
      const email = (payload as Partial<SendStaffSignInLinkPayload> | null)?.email;
      if (typeof email !== "string") throw new Error("Malformed send_staff_sign_in_link payload");
      await sendStaffSignInLink(appPool, transport, webOrigin, { email });
    },
    [JOBS.buildWorkspaceExport]: async (payload, helpers) => {
      const job = payload as Partial<BuildWorkspaceExportPayload> | null;
      if (typeof job?.workspaceId !== "string" || typeof job.exportId !== "string") {
        throw new Error("Malformed build_workspace_export payload");
      }
      const outcome = await buildWorkspaceExport(appPool, store, { workspaceId: job.workspaceId, exportId: job.exportId });
      if (outcome === "failed") helpers.logger.warn(`workspace export ${job.exportId} failed`);
    },
    [JOBS.deliverWebhook]: async (payload, helpers) => {
      const job = payload as Partial<DeliverWebhookPayload> | null;
      if (typeof job?.workspaceId !== "string" || typeof job.deliveryId !== "string") {
        throw new Error("Malformed deliver_webhook payload");
      }
      const outcome = await deliverWebhook(appPool, webhooks, { workspaceId: job.workspaceId, deliveryId: job.deliveryId }, helpers.job.attempts);
      // Failing the job is how it gets tried again later, with the queue's own backoff.
      if (outcome === "retry") throw new Error(`webhook delivery ${job.deliveryId} will be retried`);
    },
    [JOBS.sendStaffInvitation]: async (payload) => {
      const job = payload as Partial<SendStaffInvitationPayload> | null;
      if (typeof job?.workspaceId !== "string" || typeof job.invitationId !== "string") {
        throw new Error("Malformed send_staff_invitation payload");
      }
      await sendStaffInvitation(appPool, transport, webOrigin, { workspaceId: job.workspaceId, invitationId: job.invitationId });
    },
    [JOBS.sendSignupEmail]: async (payload) => {
      const signupId = (payload as Partial<SendSignupEmailPayload> | null)?.signupId;
      if (typeof signupId !== "string") throw new Error("Malformed send_signup_email payload");
      await sendSignupEmail(appPool, transport, webOrigin, { signupId });
    },
    [JOBS.sendSignInLink]: async (payload) => {
      if (!isSignInLinkPayload(payload)) throw new Error("Malformed send_sign_in_link payload");
      await sendSignInLink(appPool, transport, portal, payload);
    },
  },
});

console.log(`worker started; email: ${transport.description ?? "custom transport"}`);
await runner.promise;
await appPool.end();
