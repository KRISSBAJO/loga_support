import { applyRetention, deliverSlackMessage, fireDueReminders, notifyPerson, purgeDueWorkspaces, sendDigests, tendAlerts, textFromEnv, vapidFromEnv, type NotifyOptions, type NotifyPersonPayload, type DeliverSlackPayload, remindApprovers, refreshDemoWorkspace, recheckCustomDomains, recheckSendingDomains, recordSlaBreaches, runTimedAutomations, sweepAbandonedUploads, warnOfDueResponses } from "@logaxp/db";
import { sendAsCompany } from "./sendAsCompany.ts";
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
import { clamavScanner } from "./clamav.ts";
import { scanAttachment, standInScanner, type Scanner } from "./scanAttachment.ts";
import { sendSignInLink } from "./sendSignInLink.ts";
import { sendSignupEmail } from "./sendSignupEmail.ts";
import { sendStaffInvitation } from "./sendStaffInvitation.ts";
import { actionEmail } from "./emailLayout.ts";
import { sendStaffSignInLink } from "./sendStaffSignInLink.ts";
import { askForRating, type AskForRatingPayload } from "./askForRating.ts";

// The background worker. The queue library manages its own tables with the
// owner connection; every task touches tenant data through the application
// role, scoped to the workspace named in its payload.

loadRootEnv();
const appPool = createPool(requireEnv("DATABASE_APP_URL"));
// Email for a workspace's customers and employees goes from the workspace's own address when it has proven one.
const transport = sendAsCompany(createTransport(process.env), appPool, requireEnv("SECRETS_KEY"));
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
// Every upload is scanned by ClamAV before anyone can download it. The stand-in
// (which flags only a test marker, not real malware) must be asked for by name
// and is refused in production.
const scannerChoice = process.env.ATTACHMENT_SCANNER ?? "clamav";
if (scannerChoice !== "clamav" && scannerChoice !== "standin") throw new Error("ATTACHMENT_SCANNER must be clamav or standin");
if (scannerChoice === "standin" && process.env.NODE_ENV === "production") {
  throw new Error("ATTACHMENT_SCANNER=standin is not a malware scanner and cannot be used in production");
}
const clamav = clamavScanner({
  host: process.env.CLAMAV_HOST ?? "127.0.0.1",
  port: Number(process.env.CLAMAV_PORT ?? 3310),
  timeoutMs: Number(process.env.CLAMAV_TIMEOUT_SECONDS ?? 60) * 1000,
});
const scanner: Scanner = scannerChoice === "clamav" ? clamav : standInScanner;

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

// How a member of staff is reached: push to their devices, and email through the same sender as everything else.
const notifyOptions: NotifyOptions = {
  webOrigin,
  vapid: vapidFromEnv(process.env),
  text: textFromEnv(process.env),
  secretsKey: requireEnv("SECRETS_KEY"),
  expoAccessToken: process.env.EXPO_ACCESS_TOKEN || null,
  ...(process.env.EXPO_PUSH_URL ? { expoUrl: process.env.EXPO_PUSH_URL } : {}),
  // Laid out in the product's one email design when the sender describes how it should look.
  sendEmail: ({ layout, ...email }) => transport.send(layout ? { ...email, ...actionEmail(layout) } : email),
};

const runner = await run({
  connectionString: requireEnv("DATABASE_OWNER_URL"),
  concurrency: 5,
  pollInterval: 1000,
  // Every ten minutes, close resolved requests whose reopen window has passed.
  crontab: [`*/10 * * * * ${JOBS.closeResolvedTickets}`, `* * * * * ${JOBS.recordSlaBreaches}`, `*/5 * * * * ${JOBS.runTimedAutomations}`, `17 * * * * ${JOBS.applyRetention}`, `43 4 * * * ${JOBS.recheckSendingDomains}`, `13 5 * * * ${JOBS.recheckCustomDomains}`, `37 * * * * ${JOBS.sweepAbandonedUploads}`, `7 * * * * ${JOBS.refreshDemo}`, `23 * * * * ${JOBS.remindApprovers}`, `* * * * * ${JOBS.tendAlerts}`, `5 * * * * ${JOBS.sendDigests}`].join("\n"),
  taskList: {
    [JOBS.deliverNotification]: async (payload) => {
      if (!isDeliverNotificationPayload(payload)) throw new Error("Malformed deliver_notification payload");
      await deliverNotification(appPool, transport, portal, inboundEmailDomain, payload, { secretsKey: requireEnv("SECRETS_KEY"), ...(process.env.WHATSAPP_API_URL ? { apiBase: process.env.WHATSAPP_API_URL } : {}), ...(process.env.TELEGRAM_API_URL ? { telegramBase: process.env.TELEGRAM_API_URL } : {}), ...(process.env.TWILIO_API_URL ? { twilioBase: process.env.TWILIO_API_URL } : {}), ...(process.env.PUBLIC_API_URL ? { publicApiUrl: process.env.PUBLIC_API_URL } : {}) });
    },
    [JOBS.scanAttachment]: async (payload, helpers) => {
      if (!isScanPayload(payload)) throw new Error("Malformed scan_attachment payload");
      try {
        const verdict = await scanAttachment(appPool, store, scanner, payload);
        if (verdict === "quarantined") helpers.logger.warn(`attachment ${payload.attachmentId} quarantined`);
      } catch (error) {
        // No verdict: the file stays blocked. Throwing hands the job back to the queue, which tries again with a growing wait.
        helpers.logger.warn(`attachment ${payload.attachmentId} not scanned yet (attempt ${helpers.job.attempts}): ${(error as Error).message}`);
        throw error;
      }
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
        (job.kind !== "assigned" && job.kind !== "customer_reply" && job.kind !== "due_soon" && job.kind !== "mention")
      ) {
        throw new Error("Malformed notify_staff payload");
      }
      await notifyStaff(appPool, transport, webOrigin, job as NotifyStaffPayload);
    },
    [JOBS.recheckSendingDomains]: async (_payload, helpers) => {
      const lapsed = await recheckSendingDomains(appPool);
      if (lapsed > 0) helpers.logger.warn(`${lapsed} sending address(es) stopped being used: their DNS record has gone`);
    },
    [JOBS.notifyPerson]: async (payload, helpers) => {
      const job = payload as Partial<NotifyPersonPayload> | null;
      if (typeof job?.workspaceId !== "string" || typeof job.activityId !== "string") throw new Error("Malformed notify_person payload");
      const outcome = await notifyPerson(appPool, notifyOptions, { workspaceId: job.workspaceId, activityId: job.activityId });
      if (outcome !== "nothing") helpers.logger.info(`notification for activity ${job.activityId}: ${outcome}`);
    },
    [JOBS.sendDigests]: async (_payload, helpers) => {
      const sent = await sendDigests(appPool, notifyOptions);
      if (sent > 0) helpers.logger.info(`sent ${sent} digest(s)`);
    },
    [JOBS.tendAlerts]: async (_payload, helpers) => {
      const reminded = await fireDueReminders(appPool);
      if (reminded > 0) helpers.logger.info(`${reminded} reminder(s) came due`);
      const changed = await tendAlerts(appPool);
      if (changed > 0) helpers.logger.info(`alerts: ${changed} escalated, resolved after going quiet, or announced after planned work`);
    },
    [JOBS.deliverSlack]: async (payload, helpers) => {
      const job = payload as Partial<DeliverSlackPayload> | null;
      if (typeof job?.workspaceId !== "string" || typeof job.messageId !== "string") throw new Error("Malformed deliver_slack payload");
      const outcome = await deliverSlackMessage(appPool, { secretsKey: requireEnv("SECRETS_KEY"), webOrigin, ...(process.env.SLACK_API_URL ? { apiBase: process.env.SLACK_API_URL } : {}) }, { workspaceId: job.workspaceId, messageId: job.messageId });
      if (outcome === "failed") helpers.logger.warn(`slack message ${job.messageId} was refused and will not be tried again`);
    },
    [JOBS.remindApprovers]: async (_payload, helpers) => {
      const reminded = await remindApprovers(appPool);
      if (reminded > 0) helpers.logger.info(`reminded ${reminded} approver(s) of a request still waiting`);
    },
    [JOBS.refreshDemo]: async (_payload, helpers) => {
      const days = await refreshDemoWorkspace(appPool);
      if (days > 0) helpers.logger.info(`the demo workspace's dates were moved forward ${days} day(s)`);
    },
    [JOBS.recheckCustomDomains]: async (_payload, helpers) => {
      const lapsed = await recheckCustomDomains(appPool);
      if (lapsed > 0) helpers.logger.warn(`${lapsed} custom domain(s) stopped serving: their DNS record has been missing for days`);
    },
    [JOBS.sweepAbandonedUploads]: async (_payload, helpers) => {
      const removed = await sweepAbandonedUploads(appPool, store);
      if (removed > 0) helpers.logger.info(`removed ${removed} upload(s) that were never sent`);
    },
    [JOBS.applyRetention]: async (_payload, helpers) => {
      // Workspaces an operator asked to have deleted, a week ago or more, and still suspended.
      const purged = await purgeDueWorkspaces(appPool, store);
      if (purged.length > 0) helpers.logger.warn(`deleted ${purged.length} workspace(s) at an operator's request: ${purged.join(", ")}`);
      const removed = await applyRetention(appPool, store);
      if (removed.requests > 0) {
        helpers.logger.info(`retention removed the content of ${removed.requests} request(s), ${removed.files} file(s), ${removed.customers} customer(s)`);
      }
    },
    [JOBS.runTimedAutomations]: async (_payload, helpers) => {
      const acted = await runTimedAutomations(appPool);
      if (acted > 0) helpers.logger.info(`automation looked at ${acted} waiting request(s)`);
    },
    [JOBS.recordSlaBreaches]: async (_payload, helpers) => {
      const warned = await warnOfDueResponses(appPool);
      if (warned > 0) helpers.logger.info(`${warned} response(s) are due soon`);
      const missed = await recordSlaBreaches(appPool);
      if (missed > 0) helpers.logger.info(`recorded ${missed} missed service target(s)`);
    },
    [JOBS.notifyApprover]: async (payload) => {
      const job = payload as Partial<NotifyApproverPayload> | null;
      if (typeof job?.workspaceId !== "string" || typeof job.approvalId !== "string") {
        throw new Error("Malformed notify_approver payload");
      }
      await notifyApprover(appPool, transport, portal, { workspaceId: job.workspaceId, approvalId: job.approvalId, ...(job.reminder === true ? { reminder: true } : {}) });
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
    [JOBS.askForRating]: async (payload, helpers) => {
      const job = payload as Partial<AskForRatingPayload> | null;
      if (typeof job?.workspaceId !== "string" || typeof job.ratingId !== "string") throw new Error("Malformed ask_for_rating payload");
      const outcome = await askForRating(appPool, transport, portal, { workspaceId: job.workspaceId, ratingId: job.ratingId });
      if (outcome === "sent") helpers.logger.info(`asked for a rating (${job.ratingId})`);
    },
    [JOBS.sendSignInLink]: async (payload) => {
      if (!isSignInLinkPayload(payload)) throw new Error("Malformed send_sign_in_link payload");
      await sendSignInLink(appPool, transport, portal, payload);
    },
  },
});

console.log(`worker started; email: ${transport.description ?? "custom transport"}`);
if (scannerChoice === "clamav") {
  // Said once at start-up so a missing scanner is noticed. Uploads are safe either way: they wait.
  clamav.version().then(
    (version) => console.log(`attachment scanner: ${version}`),
    (error: Error) => console.warn(`attachment scanner: ClamAV is not answering yet (${error.message}). Uploads stay blocked until it does.`),
  );
} else {
  console.warn("attachment scanner: STAND-IN. This is not a malware scanner; use it only for local development.");
}
await runner.promise;
await appPool.end();
