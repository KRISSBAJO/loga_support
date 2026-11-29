import { employeePortal } from "./desk.ts";
// Every customer-facing string goes through t(), so a second language is a
// new dictionary and not a hunt through components (BUILD_SPEC.md 3.2).

const en = {
  "brand.helpCenter": "Help center",
  "brand.poweredBy": "Powered by {brand}",
  "common.loading": "Loading…",
  "common.signOut": "Sign out",
  "common.error": "Something went wrong. Please try again.",

  "status.request_received": "Request received",
  "status.team_working": "Our team is working on it",
  "status.needs_your_reply": "We need your reply",
  "status.resolved": "Resolved",

  "home.title": "How can we help?",
  "home.greeting": "Hi {name}, how can we help?",
  "home.needsReply": "We need your reply",
  "home.start.title": "Start a request",
  "home.start.included": "This will be included with your request",
  "home.start.verified": "Sent securely by {app}, so you do not need to type it.",
  "home.start.subject": "What is it about?",
  "home.start.subjectPlaceholder": "A short summary",
  "home.start.body": "Tell us what happened",
  "home.start.bodyPlaceholder": "The more detail you give, the faster we can help.",
  "home.start.submit": "Send request",
  "home.start.sending": "Sending…",
  "home.requests.title": "My requests",
  "home.requests.empty": "You have not sent any requests yet.",
  "home.requests.open": "Open request {reference}",
  "home.requests.updated": "Updated {when}",
  "home.emails.label": "Email me when the team replies",
  "home.emails.off": "You will not get emails. Replies will be here in your help center.",

  "request.back": "All requests",
  "request.you": "You",
  "request.team": "Support team",
  "request.redacted": "This message was removed.",
  "request.reply.label": "Your reply",
  "request.reply.placeholder": "Write your reply…",
  "request.reply.submit": "Send reply",
  "request.reply.reopens": "This request is resolved. Replying will reopen it.",
  "request.closed": "This request is closed. If you still need help, please start a new request.",
  "request.notFound": "We could not find that request.",

  "attach.add": "Attach a file",
  "attach.uploading": "Uploading…",
  "attach.checking": "Being checked",
  "attach.blocked": "Blocked by our security check",
  "attach.remove": "Remove",
  "attach.failed": "That file could not be attached. Images, PDFs and text files up to 10 MB are accepted.",

  "signIn.title": "Sign in to see your requests",
  "signIn.body": "Enter the email address you use with {workspace}. We will send you a link that signs you in.",
  "signIn.email": "Email address",
  "signIn.submit": "Email me a sign-in link",
  "signIn.sent": "If that address has requests with us, a sign-in link is on its way. It works once and expires in 15 minutes.",
  "signIn.expired": "That sign-in link has expired or was already used. Enter your email to get a new one.",
  "signIn.invalid": "We could not sign you in from that link. Please go back to the app and try again.",

  "portal.notFound": "This help center does not exist.",
  "widget.close": "Close",

  "emp.title": "What do you need?",
  "emp.greeting": "Hi {name}, what do you need?",
  "emp.services": "Request a service",
  "emp.problems": "Report a problem",
  "emp.none": "Nothing has been set up here yet.",
  "emp.back": "All services",
  "emp.optional": "optional",
  "emp.choose": "Choose…",
  "emp.submit": "Send request",
  "emp.needsApproval": "Needs your manager's approval",
  "emp.confidential": "Confidential",
  "emp.confidentialNote": "This is confidential. Only the people who handle this service will see what you write.",
  "emp.approvalNote": "Your manager will be asked to approve this before work begins. They see your answers below.",
  "emp.approvals.title": "Waiting for your decision",
  "emp.approvals.hint": "Work on these starts once you approve.",
  "emp.approvals.asked": "Asked {when}",
  "emp.approvals.note": "Add a note (optional)",
  "emp.approve": "Approve",
  "emp.decline": "Decline",
  "emp.approved": "Approved",
  "emp.declined": "Declined",
  "emp.yes": "Yes",
  "emp.no": "No",
  "emp.progress.pending": "Waiting for {name} to approve",
  "emp.progress.approved": "Approved by {name}",
  "emp.progress.declined": "Declined by {name}",
  "emp.progress.steps": "{done} of {total} steps done",
} as const;

// The same pages serve a company's own employees, who are not its customers.
const forEmployees: Partial<Record<keyof typeof en, string>> = {
  "brand.helpCenter": "Employee portal",
  "status.team_working": "The team is working on it",
  "home.requests.empty": "You have not asked for anything yet.",
  "home.emails.off": "You will not get emails. Replies will be here in the employee portal.",
  "request.team": "The team",
  "request.closed": "This request is closed. If you still need help, please make a new one.",
  "signIn.title": "Sign in to the employee portal",
  "signIn.body": "Enter your work email address at {workspace}. We will send you a link that signs you in.",
  "signIn.sent": "If that address is on the employee list, a sign-in link is on its way. It works once and expires in 15 minutes.",
  "portal.notFound": "This employee portal does not exist.",
};

export type StringKey = keyof typeof en;

export function t(key: StringKey, values: Record<string, string> = {}): string {
  return ((employeePortal ? forEmployees[key] : undefined) ?? en[key]).replace(/\{(\w+)\}/g, (match, name: string) => values[name] ?? match);
}
