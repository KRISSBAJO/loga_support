import { chooseDesk, chosenDesk, deskHeaders, type Desk } from "./desk.ts";
export type { Desk } from "./desk.ts";
import { uploadFile, type Attachment } from "./attachments.tsx";
import { DESK_HOME } from "./deskHome.ts";

// Typed client for the agent desk API. The session lives in an HTTP-only
// cookie, so there is no token to hold here.

export type Visibility = "public" | "internal";

/** What the conversation list is showing. */
export type TicketFilter =
  | { kind: "view"; view: "all" | "mine" | "unassigned" | "waiting_on_customer" }
  | { kind: "team"; teamId: string }
  | { kind: "search"; query: string };

/** Returned instead of a session when the person belongs to several workspaces. */
export type StaffRole = "admin" | "agent";

export interface TeamMember {
  id: string;
  display_name: string;
  email: string;
  role: StaffRole;
  /** An agent's custom role, if they have one. */
  custom_role_id: string | null;
  /** The desks this person works: Customer Support, Employee Support, or both. */
  desks: Desk[];
  created_at: string;
  /** Set when they have been removed from the team. */
  deactivated_at: string | null;
  open_tickets: number;
  is_you: boolean;
}

export interface PendingInvitation {
  id: string;
  email: string;
  /** The name they were invited by, when one was given. */
  name: string | null;
  role: StaffRole;
  /** The queues they join on accepting. */
  queues: string[];
  created_at: string;
  expires_at: string;
  expired: boolean;
  invited_by: string;
}

export interface PeopleOverview {
  members: TeamMember[];
  invitations: PendingInvitation[];
}

/** What someone holding an invitation link is being invited to. */
export interface InvitationInfo {
  workspace: { name: string };
  email: string;
  role: StaffRole;
  needs_password: boolean;
  /** The name they were invited by, to start the form with. */
  name: string | null;
}

export interface BulkInviteRow {
  email: string;
  name?: string | null;
  role?: string | null;
  queues?: string[] | null;
}
export interface BulkInviteResult {
  dry_run: boolean;
  invited: number;
  left_out: number;
  counts: Partial<Record<string, number>>;
  sending_seconds: number;
  rows: { line: number; email: string; name: string | null; role: StaffRole; queues: string[]; outcome: string; message: string | null }[];
}

export interface AdminQueue {
  id: string;
  name: string;
  description: string | null;
  /** plum, blue, teal, green, amber, orange, rose or slate. */
  color: string;
  /** The one queue that catches requests no topic matches. */
  is_fallback: boolean;
  open_count: number;
  member_ids: string[];
  /** Topics as the keys a connected application sends, for example tuition_fees. */
  categories: string[];
}

export interface QueuesOverview {
  queues: AdminQueue[];
  members: { id: string; display_name: string; role: StaffRole }[];
  support_applications?: { id: string; name: string; topics: ApplicationSupportTopic[] }[];
}

export type QueueTopicChange = { application_id: string; key: string } | { application_id: string; label: string };

export interface QueueDraft {
  name: string;
  description: string | null;
  /** Left out, a new queue takes the colour used least. */
  color?: string;
  member_ids: string[];
  categories?: string[];
  support_topics?: QueueTopicChange[];
  fallback?: true;
}

/** What a workspace's customers see: its accent colour, opening line and logo. */
export interface Brand {
  color: string | null;
  greeting: string | null;
  logo_url: string | null;
}

export type FieldType = "text" | "number" | "select" | "checkbox" | "date";
export type FieldValue = string | number | boolean | null;

/** A custom field as an administrator manages it. */
export interface FieldDefinition {
  id: string;
  key: string;
  label: string;
  field_type: FieldType;
  options: string[];
  archived: boolean;
}

/** A custom field on one request, with its value. */
export interface TicketField {
  key: string;
  label: string;
  type: FieldType;
  options: string[];
  value: FieldValue;
}

/** Where a workspace stands with its plan. "cancelling" is paid up but will not renew. */
export type BillingState = "trialing" | "trial_ended" | "active" | "cancelling" | "past_due" | "cancelled";

export interface BillingOverview {
  state: BillingState;
  /** True when there is no plan, so the team can read but not work. */
  paused: boolean;
  trial_ends_at: string;
  trial_days_left: number;
  seats_in_use: number;
  /** One seat for one month, in each currency's smallest unit. */
  prices: { USD: number; NGN: number };
  providers_ready: { stripe: boolean; paystack: boolean };
  plan: {
    country: string | null;
    provider: "stripe" | "paystack";
    currency: "USD" | "NGN" | null;
    seats: number | null;
    unit_amount: number | null;
    billing_email: string | null;
    current_period_end: string | null;
    cancel_at_period_end: boolean;
  } | null;
}

/** How the administrator came back from a payment provider's page. */
export interface BillingReturn {
  kind: "stripe" | "paystack" | "cancelled" | "portal";
  reference: string | null;
}

/** What a workspace has used this calendar month (UTC), counted from its own records. */
export interface Usage {
  period: { starts_at: string; ends_at: string };
  seats: { active: number; admins: number; agents: number; invited: number };
  requests: { this_month: number; last_month: number; open_now: number; history: { month: string; requests: number }[] };
  messages: { from_customers: number; replies: number; notes: number; by_channel: { channel: string; messages: number }[] };
  customers: { total: number; new_this_month: number };
  emails: { sent: number; failed: number };
  ai: { calls: number; input_tokens: number; output_tokens: number };
  storage: { files: number; bytes: number };
  webhooks: { delivered: number; failed: number };
}

export interface WorkspaceExport {
  id: string;
  status: "pending" | "ready" | "failed" | "expired";
  requested_by: string;
  created_at: string;
  completed_at: string | null;
  expires_at: string | null;
  size_bytes: number | null;
  /** How many of each kind of thing the archive holds. */
  counts: Record<string, number>;
  error: string | null;
}

export interface WebhookDelivery {
  id: string;
  event_type: string;
  status: "pending" | "delivered" | "failed";
  attempts: number;
  last_status_code: number | null;
  last_error: string | null;
  created_at: string;
  delivered_at: string | null;
}

export interface WebhookEndpoint {
  id: string;
  url: string;
  description: string | null;
  environment_id: string | null;
  events: string[];
  enabled: boolean;
  created_at: string;
  /** The ten most recent. */
  deliveries: WebhookDelivery[];
}

export interface WebhooksOverview {
  /** Every event a workspace can subscribe to. */
  events: { type: string; label: string; detail: string }[];
  endpoints: WebhookEndpoint[];
  environments: { id: string; application: string; name: string }[];
}

export interface WebhookDraft {
  url: string;
  description: string | null;
  events: string[];
  environment_id?: string | null;
}

export interface EmployeeTask {
  id: string;
  title: string;
  assignee_id: string | null;
  assignee_name: string | null;
  due_on: string | null;
  done_at: string | null;
}

export interface EmployeeRequest {
  service: { id: string; name: string; kind: "service" | "problem"; confidential: boolean };
  requester: { department: string | null; manager: string | null };
  answers: { label: string; value: string | boolean }[];
  approval: {
    status: "pending" | "approved" | "declined";
    note: string | null;
    created_at: string;
    decided_at: string | null;
    approver: string | null;
  } | null;
  tasks: EmployeeTask[];
}

export interface ServiceField {
  key: string;
  label: string;
  type: "text" | "textarea" | "select" | "date" | "checkbox";
  required: boolean;
  options?: string[];
}

export interface AdminService {
  id: string;
  name: string;
  description: string | null;
  kind: "service" | "problem";
  fields: ServiceField[];
  team_id: string | null;
  requires_approval: boolean;
  confidential: boolean;
  default_approver_id: string | null;
  task_templates: string[];
  archived: boolean;
  staff_ids: string[];
}

export interface AdminEmployee {
  id: string;
  name: string | null;
  email: string;
  department: string | null;
  manager_id: string | null;
  active: boolean;
  /** While they are away: who decides their approvals, and until which day. Null when they decide their own. */
  delegate_id: string | null;
  delegate_until: string | null;
}

export interface EmployeeImportRow {
  name: string;
  email: string;
  department: string | null;
  manager_email: string | null;
}

export interface EmployeeDeskOverview {
  enabled: boolean;
  portal_url: string;
  services: AdminService[];
  employees: AdminEmployee[];
  staff: { id: string; display_name: string; role: StaffRole; desks: Desk[] }[];
  queues: { id: string; name: string }[];
}

/** What an administrator sends to create or change a service. */
export interface ServiceDraft {
  name?: string;
  description?: string | null;
  kind?: "service" | "problem";
  fields?: { label: string; type: ServiceField["type"]; required: boolean; options?: string[] }[];
  queue_id?: string | null;
  requires_approval?: boolean;
  confidential?: boolean;
  default_approver_id?: string | null;
  tasks?: string[];
  staff_ids?: string[];
  archived?: boolean;
}

export type Weekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";

/** When the team works and what it holds itself to. */
/** Whether this person's role lets them do something. The server checks too; this decides what to show. */
// A server older than this page sends no list: then nothing is shown as allowed, and the server still decides.
export const can = (me: Pick<Me, "permissions">, permission: string): boolean => (me.permissions ?? []).includes(permission);

/** Permissions that open a page under Settings. People and roles are for administrators and are not among them. */
const SETTINGS_PERMISSIONS = ["settings.manage", "developer.manage", "billing.manage", "data.manage", "audit.view"];
export const canOpenSettings = (me: Pick<Me, "permissions" | "role">): boolean =>
  me.role === "admin" || SETTINGS_PERMISSIONS.some((permission) => can(me, permission));

/** One thing a role can allow. */
export interface RoleCatalogEntry {
  id: string;
  group: string;
  label: string;
  detail: string;
}

export interface RoleSummary {
  /** "admin" and "agent" for the two built-in roles. */
  id: string;
  name: string;
  description: string | null;
  permissions: string[];
  /** Active people who hold it. */
  members: number;
}

export interface RolesOverview {
  built_in: RoleSummary[];
  roles: RoleSummary[];
  catalog: RoleCatalogEntry[];
}

/** The workspace's single sign-on connection. The client secret is never sent back. */
export interface SsoConnection {
  /** How the provider is spoken to. */
  protocol: "oidc" | "saml";
  /** OpenID Connect. Null for a SAML connection. */
  issuer: string | null;
  client_id: string | null;
  /** SAML. Null for an OpenID Connect connection. */
  saml_entry_point: string | null;
  saml_idp_issuer: string | null;
  saml_idp_cert: string | null;
  email_domains: string[];
  enabled: boolean;
  /** Add people the provider vouches for who are not on the team yet. */
  auto_provision: boolean;
  default_desks: Desk[];
  default_custom_role_id: string | null;
  /** Agents must use it. Administrators may still use a password. */
  enforced: boolean;
  updated_at: string;
  last_sign_in_at: string | null;
}

export interface SsoOverview {
  connection: SsoConnection | null;
  /** To register with the provider. */
  callback_url: string;
  /** To give to the team. */
  sign_in_url: string;
  /** For SAML: this workspace's own names, to give the provider, and when the provider's certificate runs out. */
  saml: { entity_id: string; acs_url: string; metadata_url: string; certificate_expires_at: string | null };
}

export type SsoInput = Pick<SsoConnection, "protocol" | "email_domains" | "enabled" | "auto_provision" | "default_desks" | "default_custom_role_id" | "enforced"> & {
  issuer?: string;
  client_id?: string;
  client_secret?: string;
  saml_entry_point?: string;
  saml_idp_issuer?: string;
  saml_idp_cert?: string;
};

/** The workspace's own address for its customer help center. */
export interface DomainOverview {
  /** The address the workspace was given, which always works. */
  default_url: string;
  domain: {
    hostname: string;
    /** Null until its DNS has been seen to hold the value below. */
    verified_at: string | null;
    last_checked_at: string | null;
    last_check_error: string | null;
    /** Set while a proven domain's record is missing. It stops serving a few days after this. */
    missing_since: string | null;
    records: { purpose: "ownership" | "traffic"; type: string; name: string; value: string }[];
  } | null;
}

/** The address the workspace's customers and employees get email from. */
export interface SendingOverview {
  sender: {
    address: string;
    domain: string;
    /** Null until the domain's DNS has been seen to hold the key below, or after it has gone. */
    verified_at: string | null;
    last_checked_at: string | null;
    last_check_error: string | null;
    record: { type: string; name: string; value: string };
  } | null;
}

/** Directory sync: where the identity provider calls, and whether it has a token to call with. */
export interface ScimOverview {
  base_url: string;
  token: { created_at: string; last_used_at: string | null } | null;
  /** People on the team who were added by the directory. */
  managed: number;
}

/** How long the workspace keeps the content of closed requests. */
export interface RetentionSettings {
  /** Null: everything is kept. */
  months: number | null;
  updated_at: string | null;
  /** A changed period waits until then before it removes anything. */
  takes_effect_at: string | null;
  /** Requests whose content has been removed so far. */
  removed: number;
  /** What the period in force would remove at the next check. */
  due: { requests: number; oldest: string | null } | null;
}

/** One line of the workspace's audit log. */
export interface AuditEntry {
  id: string;
  created_at: string;
  actor_type: "staff" | "operator" | "system" | "api";
  actor_id: string | null;
  actor_name: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  data: Record<string, unknown>;
}

export interface AuditFilter {
  /** Whole days, in the workspace's time zone. */
  from?: string;
  to?: string;
  /** An action, or the part before its dot. */
  action?: string;
  /** A staff member's id. */
  actor?: string;
}

export interface AuditFacets {
  kinds: string[];
  people: { id: string; name: string }[];
  timezone: string;
}

const auditQuery = (filter: AuditFilter, before?: string) => {
  const query = new URLSearchParams({ ...filter, ...(before ? { before } : {}) }).toString();
  return query ? `?${query}` : "";
};

export type AutomationTrigger = "request_created" | "customer_replied" | "waiting_on_customer";

export type AutomationAction =
  | { type: "set_queue"; team_id: string }
  | { type: "assign"; membership_id: string }
  | { type: "add_note"; body: string }
  | { type: "send_reply"; body: string }
  | { type: "resolve"; reason: string };

export interface AutomationRuleInput {
  name: string;
  enabled: boolean;
  /** "test" records what the rule would do and changes nothing. */
  mode: "test" | "live";
  trigger: AutomationTrigger;
  wait_hours: number | null;
  /** All that are present must hold. */
  conditions: { topic?: string; application_id?: string; organization_id?: string; team_id?: string; contains?: string };
  actions: AutomationAction[];
}

export interface AutomationRule extends AutomationRuleInput {
  id: string;
  created_at: string;
  updated_at: string;
  applied_7d: number;
  would_apply_7d: number;
  /** Times loop protection stopped it. */
  stopped_7d: number;
}

type Named = { id: string; name: string };
export interface AutomationOptions {
  teams: Named[];
  members: Named[];
  applications: Named[];
  organizations: Named[];
}

export interface AutomationRun {
  id: string;
  outcome: "applied" | "would_apply" | "skipped_loop";
  /** Each action, with whether it was done and, if not, why. */
  actions: (AutomationAction & { done?: boolean; why?: string })[];
  created_at: string;
  ticket_id: string;
  reference: string;
  subject: string;
}

/** A company some of the workspace's customers belong to. */
export interface Organization {
  id: string;
  name: string;
  /** Email domains whose senders belong here. */
  domains: string[];
  /** For the team only. */
  notes: string | null;
  /** The company's id in the connected application, when the application named it. */
  external_id: string | null;
  created_at: string;
  people: number;
  requests: number;
  open_requests: number;
  last_request_at: string | null;
}

export interface OrganizationDetail extends Organization {
  members: { id: string; name: string | null; email: string | null; requests: number }[];
  recent: { id: string; reference: string; subject: string; status: string; created_at: string; customer_name: string | null }[];
}

export type IncidentStatus = "investigating" | "identified" | "monitoring" | "resolved";

/** One fault that several requests are about. */
export interface Incident {
  id: string;
  title: string;
  /** What the team knows. Never shown outside the team. */
  summary: string | null;
  status: IncidentStatus;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
  created_by: string | null;
  /** Linked requests this person can see, and how many of them are still open. */
  requests: number;
  open_requests: number;
  /** Who is leading. Where there is a lead, they publish what customers are told. */
  lead_id: string | null;
  lead_name: string | null;
  /** The channel opened for working it, if there is one. */
  channel: { id: string; name: string } | null;
  alerts: number;
}

export interface IncidentDetail extends Incident {
  updates: {
    id: string;
    audience: "customers" | "team";
    /** "update": something said. "decision": something decided. "system": something that happened. */
    kind: "update" | "decision" | "system";
    body: string;
    status: IncidentStatus;
    sent_to: number;
    resolved: number;
    created_at: string;
    author: string | null;
  }[];
  linked: { id: string; reference: string; subject: string; status: string; customer_name: string | null; linked_at: string }[];
  linked_alerts: { id: string; title: string; status: "firing" | "resolved"; severity: Severity; fired_at: string; resolved_at: string | null; app: string }[];
}

/** A knowledge base article, as the team's list shows it. */
export interface ArticleSummary {
  id: string;
  /** Its address in the portal. Set when it is created and never changed. */
  slug: string;
  title: string;
  section: string | null;
  status: "draft" | "published";
  published_at: string | null;
  created_at: string;
  updated_at: string;
  updated_by: string | null;
  view_count: number;
  helpful: number;
  unhelpful: number;
  /** Drafted from what the team said among themselves: someone else must read it before it is published. */
  needs_review: boolean;
  reviewed_at: string | null;
  reviewed_by: string | null;
  drafted_by: string | null;
  source_post_id: string | null;
  source_ticket_id: string | null;
  source_channel_id: string | null;
}

export interface Article extends ArticleSummary {
  body: string;
}

export interface ArticleChanges {
  title?: string;
  body?: string;
  section?: string | null;
  status?: "draft" | "published";
}

/** The counts in a report that can be opened to the requests behind them. */
export type ReportMetric = "received" | "resolved" | "reopened" | "response_missed" | "resolution_missed";

export interface ReportTotals {
  received: number;
  resolved: number;
  reopened: number;
  response_missed: number;
  resolution_missed: number;
  first_replies: number;
  first_replies_on_time: number;
  /** Counted in working time when the workspace keeps hours. Null when there was nothing to measure. */
  first_reply_median_minutes: number | null;
  first_reply_p90_minutes: number | null;
  resolution_median_minutes: number | null;
}

export interface ReportSlice {
  id: string | null;
  /** Null for requests with none: no topic, no queue, no reason. */
  name: string | null;
  requests: number;
}

export type RatingScore = 1 | 2 | 3 | 4 | 5;

/** A request's customer rating ("How did we do?"), as the desk sees it. */
export interface TicketRating {
  score: RatingScore | null;
  label: string | null;
  comment: string | null;
  rated_at: string | null;
  asked_at: string;
  /** When the email asking went; null while it waits (half an hour after resolving) or when it could not be sent. */
  sent_at: string | null;
  agent: { id: string; name: string } | null;
  queue: { id: string; name: string } | null;
}

export interface SatisfactionSplit {
  id: string;
  name: string;
  ratings: number;
  good: number;
  /** Share Good or Great, in whole percent. */
  score: number | null;
}

export interface SatisfactionReport {
  asked: number;
  answered: number;
  /** Share of answers that were Good or Great, in whole percent; null without answers. */
  score: number | null;
  previous_score: number | null;
  response_rate: number | null;
  average: number | null;
  good: number;
  bad: number;
  by_score: { score: RatingScore; label: string; ratings: number }[];
  by_person: SatisfactionSplit[];
  by_queue: SatisfactionSplit[];
  recent: { ticket_id: string; reference: string; subject: string; score: RatingScore; label: string; comment: string | null; rated_at: string; agent: string | null }[];
}

/** The AI agent that answers customers from published articles. */
export interface AiAgentSettings {
  enabled: boolean;
  /** The name customers see beside its replies. */
  name: string;
  instructions: string | null;
  /** The queues it answers in; null for every queue. */
  team_ids: string[] | null;
  max_replies: number;
}

export interface AiAgentSetup {
  agent: AiAgentSettings;
  /** Whether this server has an AI provider key at all. */
  ai_available: boolean;
  /** Whether the workspace has AI assistance on. */
  ai_enabled: boolean;
}

export interface AiAgentTry {
  action: "answer" | "resolve" | "handover";
  reply: string;
  signature: string;
  sources: { title: string; url: string }[];
  reason: string | null;
  summary: string | null;
  articles_found: number;
}

export interface AiAgentTurn {
  status: "pending" | "working" | "answered" | "resolved" | "handed_over" | "failed";
  reason: string | null;
  sources: { title: string; url: string }[];
  finished_at: string | null;
  reply_message_id: string | null;
}

export interface AgentReport {
  requests: number;
  resolved: number;
  handed_over: number;
  answered_only: number;
  replies: number;
  rated: number;
  good: number;
  resolution_rate: number | null;
  rating_score: number | null;
}

export interface Report {
  range: { from: string; to: string; timezone: string };
  working_hours: boolean;
  has_resolution_target: boolean;
  totals: ReportTotals;
  /** The same counts for the period of equal length just before. */
  previous: ReportTotals;
  days: { day: string; received: number; resolved: number }[];
  open_now: { open: number; unassigned: number; overdue: number; waiting_on_customer: number };
  by_source: ReportSlice[];
  by_topic: ReportSlice[];
  /** Requests from customers who belong to a company. */
  by_organization: ReportSlice[];
  by_queue: ReportSlice[];
  resolution_reasons: ReportSlice[];
  people: { id: string; name: string; replies: number; resolved: number }[];
  per_thousand: { application: string; environment: string; transactions: number; days_reported: number; requests: number; per_thousand: number }[];
  /** Customer ratings given in the period. */
  satisfaction: SatisfactionReport;
  /** What the AI agent did with customers in the period. */
  ai_agent: AgentReport;
}

export interface ReportRequests {
  next_cursor: string | null;
  range: { from: string; to: string; timezone: string };
  metric: ReportMetric;
  requests: { event_id: string; at: string; id: string; reference: string; subject: string; status: string }[];
}

export const PRIORITIES = ["urgent", "high", "normal", "low"] as const;
export type Priority = (typeof PRIORITIES)[number];
export const PRIORITY_LABEL: Record<Priority, string> = { urgent: "Urgent", high: "High", normal: "Normal", low: "Low" };

/** A target for one queue, or for one priority: exactly one of the two is set. */
export interface SlaRule {
  team_id: string | null;
  team_name?: string | null;
  priority: Priority | null;
  response_target_minutes: number;
  resolution_target_minutes: number | null;
}

export interface SlaSettings {
  timezone: string;
  /** Each day's hours as [opens, closes] pairs. A day left out is a day off; no days at all means every hour counts. */
  hours: Partial<Record<Weekday, [string, string][]>>;
  response_target_minutes: number;
  resolution_target_minutes: number | null;
  holidays: { day: string; name: string }[];
  /** Warn this many minutes before a reply is due. Null: no warnings. */
  warning_minutes: number | null;
  /** Targets of their own for one queue or one priority. */
  rules: SlaRule[];
  /** What these settings mean for a request arriving this minute. */
  example: { response_due_at: string; resolution_due_at: string | null };
}

export interface WorkspaceChoices {
  workspaces: { slug: string; name: string }[];
}

export interface Me {
  /** True for a visitor to the public demo: they can look round, and nothing they do is saved. */
  demo?: boolean;
  /** The platform's support team, looking with this workspace's permission. Read-only. */
  support?: boolean;
  membership_id: string;
  display_name: string;
  role: "admin" | "agent";
  /** "Administrator", "Agent", or the name of their custom role. */
  role_name: string;
  /** What their role lets them do. See `can`. */
  permissions: string[];
  /** The desks this person has been given, and the one they are working in now. */
  desks: Desk[];
  desk: Desk;
  workspace: { name: string; slug: string };
  /** Where this workspace's customers go for help. */
  help_center_url: string;
  /** Where its own employees go. Null until the employee desk is turned on. */
  employee_portal_url: string | null;
  /** Enough about the plan for the desk to show a notice. */
  billing: { state: BillingState; trial_days_left: number; paused: boolean };
  /** AI assistance: whether the server has a model provider, and whether this workspace has it switched on. */
  ai: { available: boolean; enabled: boolean };
}

/** Text from the AI, with what it was built from so the agent can judge it. */
export interface AiAnswer {
  text: string;
  based_on: { messages: number; verified_facts: number; saved_replies: number; articles: number };
  /** The published articles a draft relied on. */
  sources: { title: string; url: string }[];
  /** A question the customer asked that no article answers. It is added to Knowledge for the team. */
  gap: string | null;
}

/** A question an AI draft found no article for, and the request it came from. */
export interface ArticleGap {
  id: string;
  question: string;
  created_at: string;
  ticket_id: string;
  reference: string;
}

export interface StaffPreferences {
  notify_assigned: boolean;
  notify_due_soon: boolean;
  notify_mentions: boolean;
  notify_customer_reply: boolean;
}

export interface AiAdmin {
  enabled: boolean;
  usage: { kind: string; provider: string; model: string; calls: number; input_tokens: number; output_tokens: number }[];
}

export interface InboxTicket {
  id: string;
  reference: string;
  subject: string;
  status: "open" | "resolved" | "closed";
  waiting_on: "team" | "customer" | "third_party";
  category: string | null;
  assignee_id: string | null;
  assignee_name: string | null;
  team_id: string | null;
  team_name: string | null;
  /** The queue's colour: plum, blue, teal, green, amber, orange, rose or slate. */
  team_color?: string | null;
  next_response_due_at: string | null;
  priority: Priority;
  updated_at: string;
  customer_name: string | null;
  customer_email: string | null;
  application_name: string;
  latest_message: string | null;
  latest_visibility: Visibility | null;
}

export interface Message {
  id: string;
  /** For a team-only note: the note it answers. */
  reply_to_id?: string | null;
  author_id?: string | null;
  author_type: "contact" | "staff" | "system";
  author_name: string | null;
  channel: string;
  visibility: Visibility;
  body: string | null;
  redacted: boolean;
  created_at: string;
  attachments: Attachment[];
  /** For a public reply: whether the customer was emailed about it. */
  delivery: { status: "pending" | "sent" | "failed" | "suppressed"; error: string | null; created_at: string } | null;
}

export interface TicketDetail extends Omit<InboxTicket, "latest_message" | "latest_visibility"> {
  contact_id: string;
  /** The customer's personal data has been erased. */
  customer_erased: boolean;
  /** An email to this customer bounced or was reported as spam. */
  customer_email_undeliverable: boolean;
  /** False when the customer has turned off reply emails. */
  customer_email_notifications: boolean;
  environment_name: string;
  resolution_reason: string | null;
  customer_status: "request_received" | "team_working" | "needs_your_reply" | "resolved";
  messages: Message[];
  /** The workspace's custom fields, each with this request's value or null. */
  fields: TicketField[];
  /** For an employee's request: its service, answers, approval and steps. Null for a customer's. */
  employee: EmployeeRequest | null;
  /** When the team first answered. Null until it has. */
  first_response_at: string | null;
  /** When the request should be resolved by. Null with no target, or while the clock is stopped. */
  resolution_due_at: string | null;
  /** The resolution clock is stopped because the team is waiting for the customer. */
  resolution_paused: boolean;
  /** Set when a target was missed. */
  response_breached_at: string | null;
  resolution_breached_at: string | null;
  /** The rules the due times were worked out by. */
  sla: { timezone: string; working_hours: boolean; response_target_minutes: number; resolution_target_minutes: number | null };
  /** The customer's company, with how many of its other requests are open. */
  organization: { id: string; name: string; notes: string | null; other_open: number } | null;
  /** The incident this request is linked to, if any. */
  incident: { id: string; title: string; status: IncidentStatus } | null;
  verified_context: {
    source: "server_api" | "identity_token";
    captured_at: string;
    fields: { key: string; label: string; value: string | number | boolean }[];
  } | null;
}

// ---- Connected apps, alerts and Slack ----

export interface AppIdentity {
  id: string;
  name: string;
  /** One of a fixed set of pictures the desk draws. */
  icon: string;
}
export type Severity = "critical" | "high" | "warning" | "info";
export interface AlertCardData {
  id: string;
  status: "firing" | "resolved";
  title: string;
  severity: Severity;
  service: string | null;
  environment: string | null;
  labels: Record<string, string>;
  source_url: string | null;
  first_fired_at: string;
  fired_at: string;
  resolved_at: string | null;
  acknowledged_at: string | null;
  acknowledged_by: string | null;
  owner_id: string | null;
  owner_name: string | null;
  /** Fired during planned work: kept, and nobody was told. */
  suppressed: boolean;
  escalated_at: string | null;
  events: number;
  reopened: number;
  channel_id: string | null;
  channel_name: string | null;
  post_id: string | null;
  incident_id: string | null;
  replies: number;
  app: AppIdentity;
}
export interface AlertDetail extends AlertCardData {
  rule_name: string | null;
  history: { id: string; kind: string; occurred_at: string; created_at: string; data: Record<string, unknown>; actor: string | null }[];
  /** The application's events that made this an alert, when a rule did. */
  triggers: { id: string; event: string; occurred_at: string; fields: Record<string, unknown> }[];
  incident: { id: string; title: string; status: IncidentStatus } | null;
}
export type AlertState = "open" | "unacknowledged" | "mine" | "resolved" | "suppressed" | "all";

export interface AlertRule {
  id: string;
  name: string;
  event: string;
  group_by: string[];
  threshold: number;
  window_minutes: number;
  severity: Severity;
  title: string;
  resolve_event: string | null;
  quiet_minutes: number | null;
  channel_id: string | null;
  enabled: boolean;
}
export type RuleInput = Omit<AlertRule, "id" | "enabled" | "channel_id"> & { channel_id?: string | null; enabled?: boolean };
export interface Integration {
  id: string;
  kind: "monitoring" | "events";
  name: string;
  icon: string;
  description: string | null;
  token_hint: string;
  old_secret_still_works: boolean | null;
  previous_token_expires_at: string | null;
  allowed_events: string[];
  allowed_fields: string[];
  default_channel_id: string | null;
  escalate_after_minutes: number | null;
  escalate_to: string | null;
  /** A chain of people to page. When set, it is followed in place of the two above. */
  escalation_policy_id: string | null;
  enabled: boolean;
  last_success_at: string | null;
  last_failure_at: string | null;
  last_failure: string | null;
  channels: { id: string; name: string; visibility: "workspace" | "private" }[];
  firing: number;
  health: "healthy" | "failing" | "quiet" | "off";
}
export interface IntegrationDetail extends Integration {
  rules: AlertRule[];
  maintenance: { id: string; service: string | null; starts_at: string; ends_at: string; reason: string | null; active: boolean }[];
  /** Present only in the answer to connecting the app or making a new secret. */
  secret?: string;
}
export interface IntegrationInput {
  kind?: "monitoring" | "events";
  name?: string;
  icon?: string;
  description?: string | null;
  channel_ids?: string[];
  default_channel_id?: string | null;
  allowed_events?: string[];
  allowed_fields?: string[];
  escalate_after_minutes?: number | null;
  escalate_to?: string | null;
  escalation_policy_id?: string | null;
  enabled?: boolean;
}
export interface IntegrationTemplate {
  id: string;
  label: string;
  summary: string;
  integration: IntegrationInput & { kind: "monitoring" | "events"; name: string };
  rules: RuleInput[];
}
export interface AppDelivery {
  id: string;
  received_at: string;
  outcome: "accepted" | "duplicate" | "late" | "ignored" | "suppressed" | "rejected" | "test";
  detail: string | null;
  results: { what: string; outcome: string; alert_id?: string }[];
  can_replay: boolean;
  replay_of: string | null;
  replayed_by: string | null;
}
export type SocialChannel = "messenger" | "instagram" | "telegram" | "sms";
export type ReplyChannel = "email" | "whatsapp" | SocialChannel;

export interface ReplyChannels {
  /** Chosen for this request; null answers where it came from. */
  reply_by: ReplyChannel | null;
  automatic: boolean;
  /** Where the next reply will actually go. */
  next: ReplyChannel | "help_center";
  /** Every channel a reply could go on; a choice is offered when there are two or more. */
  options: ReplyChannel[];
  /** Their Messenger, Instagram and Telegram accounts. */
  accounts: { channel: SocialChannel; handle: string | null }[];
  /** Why the next reply goes somewhere other than chosen, or as the template. */
  note: string | null;
  email: string | null;
  phone: string | null;
  whatsapp_window_ends_at: string | null;
  can_choose: boolean;
}

export interface CustomerSummary {
  id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  requests: number;
  /** Where they have written from: portal, widget, email, whatsapp, api. */
  channels: string[];
}

export interface CustomerProfile extends CustomerSummary {
  employee: boolean;
  accounts: { channel: SocialChannel; handle: string | null }[];
  recent_requests: { id: string; reference: string; subject: string; status: string; channel: string | null; created_at: string }[];
  possible_matches: (CustomerSummary & { reason: "email" | "name" })[];
}

interface ChannelHealth {
  application_id: string;
  application_name: string;
  connected_at: string;
  connected_by: string | null;
  last_inbound_at: string | null;
  last_ok_at: string | null;
  last_error: string | null;
  last_error_at: string | null;
}

export type VoiceSettings =
  | { available: false; schedules: { id: string; name: string }[] }
  | { available: true; enabled: boolean; greeting: string | null; schedule_ids: string[]; voicemail: boolean; schedules: { id: string; name: string }[] };

export interface TicketCall {
  id: string;
  direction: "in" | "out";
  status: "ringing" | "answered" | "voicemail" | "missed" | "failed";
  who: string | null;
  duration_seconds: number | null;
  recording_seconds: number | null;
  has_recording: boolean;
  created_at: string;
}

export interface SocialOverview {
  meta: (ChannelHealth & {
    page_id: string;
    page_name: string | null;
    instagram_id: string | null;
    instagram_username: string | null;
    messenger_enabled: boolean;
    instagram_enabled: boolean;
    verify_token: string;
  }) | null;
  telegram: (ChannelHealth & { bot_id: string; bot_username: string }) | null;
  sms: (ChannelHealth & { account_sid: string; phone_number: string }) | null;
  applications: { id: string; name: string }[];
  last_30_days: Record<SocialChannel, { received: number; sent: number; failed: number }>;
  meta_webhook_url: string;
}

export interface WhatsAppOverview {
  connection: {
    phone_number_id: string;
    display_phone: string | null;
    verified_name: string | null;
    verify_token: string;
    application_id: string;
    application_name: string;
    template_name: string | null;
    template_language: string;
    connected_at: string;
    connected_by: string | null;
    last_inbound_at: string | null;
    last_ok_at: string | null;
    last_error: string | null;
    last_error_at: string | null;
  } | null;
  applications: { id: string; name: string }[];
  last_30_days: { received: number; sent: number; failed: number };
  webhook_url: string;
}

export interface WhatsAppSetup {
  phone_number_id?: string;
  access_token?: string;
  app_secret?: string;
  application_id?: string;
  template_name?: string | null;
  template_language?: string;
}

export type TicketWhatsApp =
  | { whatsapp: false }
  | {
      whatsapp: true;
      phone: string;
      connected: boolean;
      window_ends_at: string | null;
      window_open: boolean;
      template_set: boolean;
      replies: { message_id: string | null; kind: "text" | "template"; status: "sent" | "delivered" | "read" | "failed"; error: string | null; updated_at: string }[];
    };

export interface SlackOverview {
  connection: { team_name: string | null; connected_at: string; connected_by: string | null; last_ok_at: string | null; last_error: string | null; last_error_at: string | null } | null;
  routes: { id: string; event: "alert" | "incident"; integration_id: string | null; integration_name: string | null; min_severity: Severity | null; slack_channel_id: string; slack_channel_name: string | null; enabled: boolean }[];
  messages: { id: string; kind: string; slack_channel_id: string; status: "pending" | "sent" | "failed"; attempts: number; last_error: string | null; created_at: string; sent_at: string | null; text: string }[];
  events_url: string;
  interactions_url: string;
}
export interface SlackRouteInput {
  event: "alert" | "incident";
  integration_id?: string | null;
  min_severity?: Severity | null;
  slack_channel_id: string;
  slack_channel_name?: string | null;
  enabled?: boolean;
}

// ---- The directory ----

export interface DirectoryPerson {
  id: string;
  display_name: string;
  role_name: string;
  desks: Desk[];
  responsibilities: string | null;
  /** Their last day away, while they are. */
  away_until: string | null;
  queues: string[];
  /** The same queues with their colours. */
  queue_tags?: { name: string; color: string }[];
  services: string[];
  /** What they can be asked about beyond everyday work: "Integrations", "Desk settings", "Billing". */
  administers: string[];
}
export interface DirectoryTeam {
  id: string;
  name: string;
  /** The queue's colour. */
  color?: string;
  desk: Desk;
  is_fallback: boolean;
  description: string | null;
  /** Who to go to when this queue's work is stuck. */
  lead_id: string | null;
  lead_name: string | null;
  members: { id: string; name: string }[];
  channel: { id: string; name: string } | null;
}

// ---- Channels, threads and the Activity inbox ----

export interface Channel {
  id: string;
  name: string;
  topic: string | null;
  /** "direct" is a private conversation between two people or a few. */
  kind: "team" | "cross" | "incident" | "direct";
  visibility: "workspace" | "private";
  archived_at: string | null;
  /** What to show: the name, or for a direct conversation the other people in it. */
  label: string;
  /** For a direct conversation, the other people in it. */
  direct_with: { id: string; name: string }[] | null;
  /** Null when this person can read the channel and has not joined it. */
  my_role: "owner" | "member" | null;
  /** How much of this channel I am notified about. Null when I have not joined it. */
  my_notify: ChannelNotify | null;
  member_count: number;
  unread: number;
}
export type ChannelNotify = "all" | "mentions" | "none";
export type PushKind = "mention" | "reply" | "assigned" | "escalation" | "reminder";
export interface NotificationSettings {
  dnd_until: string | null;
  dnd_now: boolean;
  /** "22:00". Both set, or both null. By the workspace's clock. */
  quiet_from: string | null;
  quiet_to: string | null;
  quiet_now: boolean;
  urgent_breaks_quiet: boolean;
  push_kinds: PushKind[];
  digest: "off" | "daily" | "weekly";
  /** The workspace's clock: working hours and reply targets. */
  timezone: string;
  /** This person's own clock, or null to follow the workspace's. */
  my_timezone: string | null;
  /** The clock their quiet hours, digest and calendar follow: their own, else the workspace's. */
  clock: string;
  devices: { id: string; kind: "web" | "expo"; label: string | null; created_at: string; last_sent_at: string | null }[];
  /** Null when browser notifications are not set up on this server. */
  push: { web_public_key: string | null };
  /** In international form, or null. Texts go to it only once it is confirmed. */
  phone: string | null;
  phone_verified: boolean;
  text_route: TextRoute;
  text_kinds: PushKind[];
  /** Which ways of texting this server can use at all. */
  text_available: { sms: boolean; whatsapp: boolean };
  /** What the workspace has decided for everyone. */
  workspace: { mandatory_kinds: PushKind[]; urgent_always_breaks: boolean; text_allowed: boolean };
}
export type TextRoute = "off" | "sms" | "whatsapp";
export interface OncallSchedule {
  id: string;
  name: string;
  shift_days: number;
  starts_at: string;
  members: { id: string; name: string; active: boolean }[];
  /** Follow the sun: the hours of each day it covers, on its own clock. null covers the whole day. */
  hours: RotaHours | null;
  /** Inside its hours now (always, for a rota with none). */
  in_hours: boolean;
  /** When its hours next begin, while outside them. */
  opens_at: string | null;
  /** Who is on call when its hours begin again. */
  back_on: { id: string; name: string } | null;
  on_call: { id: string; name: string } | null;
  /** When whoever is on call now hands over. */
  until: string;
  next: { id: string; name: string } | null;
  overrides: { id: string; membership_id: string; name: string; starts_at: string; ends_at: string; reason: string | null }[];
}
export interface RotaHours {
  from: string;
  to: string;
  timezone: string;
}
export interface OncallScheduleInput {
  name: string;
  shift_days: number;
  member_ids: string[];
  hours?: RotaHours | null;
}
export interface EscalationPolicy {
  id: string;
  name: string;
  steps: {
    position: number;
    after_minutes: number;
    schedule_id: string | null;
    schedule_name: string | null;
    /** Follow the sun: whoever is on call now in the first of these that has someone. */
    schedule_ids: string[] | null;
    schedule_names: string[] | null;
    membership_id: string | null;
    member_name: string | null;
  }[];
  used_by: { id: string; name: string }[];
}
export interface EscalationPolicyInput {
  name: string;
  steps: { after_minutes: number; schedule_id?: string; schedule_ids?: string[]; membership_id?: string }[];
}
export interface NotificationPolicy {
  mandatory_kinds: PushKind[];
  urgent_always_breaks: boolean;
  text_allowed: boolean;
  teams_connected: boolean;
  teams_ok_at: string | null;
  teams_error: string | null;
  available: { sms: boolean; whatsapp: boolean; sms_services: string[] };
}
export interface AdminDelivery {
  id: string;
  membership_id: string;
  person: string;
  kind: string;
  title: string;
  urgent: boolean;
  route: string;
  status: "sent" | "failed" | "held" | "skipped";
  reason: string | null;
  /** The device, or the service that carried a text. */
  via: string | null;
  created_at: string;
  opened_at: string | null;
}
export type NewDevice =
  | { kind: "web"; subscription: { endpoint: string; keys: { p256dh: string; auth: string } }; label?: string }
  | { kind: "expo"; token: string; label?: string };
export interface ChannelDetail extends Channel {
  members: { id: string; display_name: string; role: "owner" | "member"; active: boolean }[];
}
/** A request or incident a post points at, as this reader may see it. */
export type RecordPreview =
  | { type: "ticket"; id: string; visible: true; reference: string; subject: string; status: string; desk: string }
  | { type: "incident"; id: string; visible: true; title: string; status: string; desk: string }
  | { type: "ticket" | "incident"; id: string; visible: false };
export interface ChannelPost {
  id: string;
  channel_id: string;
  parent_id: string | null;
  author_id: string | null;
  author_name: string | null;
  body: string | null;
  created_at: string;
  edited_at: string | null;
  deleted: boolean;
  pinned_at: string | null;
  reply_count: number;
  last_reply_at: string | null;
  following: boolean;
  record: RecordPreview | null;
  /** The connected app that sent it, when no person did. */
  app: AppIdentity | null;
  /** What a line written by the system is about: "resolved", "acknowledged". */
  app_event: string | null;
  /** Came in from a Slack thread. */
  via_slack: boolean;
  /** The alert this post is the conversation about, as it stands now. */
  alert: AlertCardData | null;
  /** Each emoji once: how many, whether I am one of them, and who. */
  reactions: PostReaction[];
  /** The call this post is the card for. */
  call: CallCard | null;
}
/** A call started from a conversation, as its card shows it. */
export interface CallCard {
  id: string;
  title: string;
  join_url: string;
  started_at: string;
  invited: number;
}
export interface VideoSettings {
  connection: { provider: string; api_url: string; account_name: string | null; ok_at: string | null; error: string | null; connected_by: string | null; updated_at: string } | null;
  default_api_url: string;
}
export interface PostReaction {
  emoji: string;
  count: number;
  mine: boolean;
  people: string[];
}
export interface Discussion {
  id: string;
  thread_id: string;
  channel_id: string;
  channel_name: string;
  visibility: "workspace" | "private";
  author_name: string | null;
  excerpt: string | null;
  created_at: string;
  reply_count: number;
}
export type ActivityFilter = "all" | "unread" | "mentions" | "assigned";
export interface ActivityItem {
  id: string;
  kind: "mention" | "reply" | "assigned" | "escalation" | "reminder";
  /** What the person wrote to themselves, on a reminder. */
  note: string | null;
  events: number;
  /** Most recent first. */
  actors: string[];
  read: boolean;
  updated_at: string;
  /** False when this person can no longer see what the line was about. */
  accessible: boolean;
  where:
    | { type: "ticket"; ticket_id: string; reference: string; subject: string; desk: string; message_id: string | null }
    | { type: "channel"; channel_id: string; channel_name: string; post_id: string | null; thread_id: string | null; /** A direct message: channel_name is the people in it. */ direct?: boolean }
    | { type: "alert"; alert_id: string; title: string; status: "firing" | "resolved"; severity: Severity }
    | { type: "incident"; incident_id: string; title: string; status: IncidentStatus; desk: string }
    | null;
  excerpt: string | null;
}

export interface Counts {
  all_open: number;
  mine: number;
  unassigned: number;
  waiting_on_customer: number;
  teams: { id: string; name: string; color: string; is_fallback: boolean; open_count: number }[];
}

export interface Member {
  id: string;
  display_name: string;
  role: string;
}

export interface SavedReply {
  id: string;
  title: string;
  body: string;
}

export interface AdminEnvironment {
  id: string;
  name: string;
  credentials: {
    id: string;
    kind: string;
    key_id: string;
    /** What an administrator called it. Credentials made with the workspace have none. */
    name: string | null;
    created_at: string;
    last_used_at: string | null;
    revoked_at: string | null;
  }[];
  last_success: { kind: string; at: string } | null;
  latest_failure: { kind: string; at: string; code: string; message: string; resolved: boolean } | null;
}

export type ApplicationSupportTopic = {
  key: string;
  label: string;
  queue_id: string | null;
  visible: boolean;
  position: number;
};
export type ApplicationTopicOverview = {
  topics: ApplicationSupportTopic[];
  queues: { id: string; name: string; is_fallback: boolean }[];
};

export interface AdminApplication {
  id: string;
  name: string;
  slug: string;
  context_fields: { id: string; key: string; label: string; value_type: string }[];
  environments: AdminEnvironment[];
}

/** A newly created credential. `secret` is returned once and never again. */
export interface CreatedCredential {
  id: string;
  key_id: string;
  name: string;
  secret: string;
}

export interface Viewer {
  membership_id: string;
  display_name: string;
  state: "viewing" | "typing";
}

// ---- Calendar: the desk's own time ----

/** The request behind a reply or resolution coming due. */
export interface CalendarTicket {
  id: string;
  reference: string;
  subject: string;
  desk: Desk;
  priority: Priority;
  waiting_on: string;
  customer_name: string | null;
  queue: { id: string; name: string; color: string } | null;
  assignee: { id: string; name: string } | null;
  /** Assigned to the person asking. */
  mine: boolean;
}

export type CalendarReminderTarget =
  | { type: "ticket"; id: string; desk: Desk }
  | { type: "alert"; id: string }
  | { type: "incident"; id: string }
  | { type: "thread"; channel_id: string; thread_id: string | null };

export type CalendarItem =
  | { kind: "reply_due"; id: string; at: string; late: boolean; ticket: CalendarTicket }
  | { kind: "resolution_due"; id: string; at: string; late: boolean; ticket: CalendarTicket }
  | { kind: "reminder"; id: string; reminder_id: string | number; at: string; note: string | null; accessible: boolean; title: string; target: CalendarReminderTarget }
  | { kind: "planned_work"; id: string; from: string; to: string; title: string; reason: string | null; service: string | null; app: { id: string; name: string } }
  | { kind: "incident"; id: string; incident_id: string; from: string; to: string | null; title: string; status: string; desk: Desk; lead_name: string | null }
  | { kind: "alert"; id: string; alert_id: string; at: string; title: string; severity: Severity; status: string; acknowledged: boolean; app_name: string }
  | { kind: "away"; id: string; person: { id: string; name: string }; until: string };

export type CalendarKind = CalendarItem["kind"];

/** One turn on a rota, or cover laid over it. */
export interface CalendarOnCall {
  schedule_id: string;
  schedule_name: string;
  membership_id: string;
  name: string;
  from: string;
  to: string;
  cover: boolean;
  /** The cover's own id, to remove it. */
  cover_id?: string;
  reason?: string | null;
}

export interface CalendarRange {
  from: string;
  to: string;
  /** The workspace's time zone, for showing every time. */
  timezone: string;
  /** Opening hours by weekday. An empty object means the desk works round the clock. */
  working_hours: Partial<Record<Weekday, [string, string][]>>;
  holidays: { day: string; name: string }[];
  items: CalendarItem[];
  on_call: CalendarOnCall[];
  people: { id: string; name: string }[];
  queues: { id: string; name: string; color: string }[];
  /** `timezone` is the person's own clock, when they have set one. */
  me: { id: string; name: string; timezone?: string | null };
}

export interface CalendarHistoryDay {
  day: string;
  received: number;
  resolved: number;
  missed: number;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  /** Anything more the server said about what went wrong, such as which lines of a file. */
  readonly details: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export async function request<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const response = await fetch(path, {
    method: init.method ?? "GET",
    credentials: "same-origin",
    headers: { ...deskHeaders(), ...(init.body === undefined ? {} : { "content-type": "application/json" }) },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  if (response.status === 204) return undefined as T;
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = (payload as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
    // The desk this browser remembered has been taken away: forget it and start again in the one they have.
    if (error?.code === "desk_not_allowed" && chosenDesk()) {
      chooseDesk(null);
      window.location.assign(DESK_HOME);
    }
    throw new ApiError(response.status, error?.code ?? "unknown", error?.message ?? "Something went wrong.", error?.details);
  }
  return payload as T;
}

function ticketsPath(filter: TicketFilter): string {
  switch (filter.kind) {
    case "view":
      return `/v1/agent/tickets?view=${filter.view}`;
    case "team":
      return `/v1/agent/tickets?view=team&team_id=${filter.teamId}`;
    case "search":
      return `/v1/agent/search?q=${encodeURIComponent(filter.query)}`;
  }
}

export const api = {
  /** Signs in, or, for someone in several workspaces, returns them to choose from. */
  signIn: (email: string, password: string, workspace?: string) =>
    request<WorkspaceChoices | undefined>("/v1/staff/sessions", { method: "POST", body: { email, password, workspace } }),
  requestSignInLink: (email: string) => request<void>("/v1/staff/sign-in-link", { method: "POST", body: { email } }),
  signInWithLink: (token: string, workspace?: string) =>
    request<WorkspaceChoices | undefined>("/v1/staff/sessions/link", { method: "POST", body: { token, workspace } }),
  signOut: () => request<void>("/v1/staff/sessions", { method: "DELETE" }),
  me: () => request<Me>("/v1/staff/me"),

  tickets: (filter: TicketFilter, cursor?: string) => request<{ tickets: InboxTicket[]; next_cursor?: string | null }>(
    ticketsPath(filter) + (cursor ? "&cursor=" + encodeURIComponent(cursor) : "")),
  counts: () => request<Counts>("/v1/agent/inbox-counts"),
  members: () => request<{ members: Member[] }>("/v1/agent/members"),
  ticket: (id: string) => request<TicketDetail>(`/v1/agent/tickets/${id}`),

  alerts: (state: AlertState = "open") => request<{ alerts: AlertCardData[]; unacknowledged: number }>(`/v1/agent/alerts?state=${state}`),
  unacknowledgedAlerts: () => request<{ unacknowledged: number }>("/v1/agent/alerts/unacknowledged"),
  alert: (id: string) => request<AlertDetail>(`/v1/agent/alerts/${id}`),
  acknowledgeAlert: (id: string, acknowledged = true) => request<AlertDetail>(`/v1/agent/alerts/${id}/acknowledge`, { method: "POST", body: { acknowledged } }),
  assignAlert: (id: string, membershipId: string | null) => request<AlertDetail>(`/v1/agent/alerts/${id}/owner`, { method: "PUT", body: { membership_id: membershipId } }),
  closeAlert: (id: string) => request<AlertDetail>(`/v1/agent/alerts/${id}/close`, { method: "POST", body: {} }),
  alertToIncident: (id: string, input: { incident_id?: string; title?: string; lead_id?: string }) => request<IncidentDetail>(`/v1/agent/alerts/${id}/incident`, { method: "POST", body: input }),
  setIncidentLead: (id: string, membershipId: string | null) => request<IncidentDetail>(`/v1/agent/incidents/${id}/lead`, { method: "PUT", body: { membership_id: membershipId } }),
  openIncidentChannel: (id: string) => request<{ id: string; name: string }>(`/v1/agent/incidents/${id}/channel`, { method: "POST", body: {} }),

  integrations: () => request<{ integrations: Integration[]; templates: IntegrationTemplate[]; icons: string[]; events_url: string }>("/v1/admin/integrations"),
  integration: (id: string) => request<IntegrationDetail>(`/v1/admin/integrations/${id}`),
  connectIntegration: (input: IntegrationInput & { kind: "monitoring" | "events"; name: string }) => request<IntegrationDetail>("/v1/admin/integrations", { method: "POST", body: input }),
  updateIntegration: (id: string, input: IntegrationInput) => request<IntegrationDetail>(`/v1/admin/integrations/${id}`, { method: "PATCH", body: input }),
  removeIntegration: (id: string) => request<void>(`/v1/admin/integrations/${id}`, { method: "DELETE" }),
  rotateIntegrationSecret: (id: string, endOldNow = false) => request<IntegrationDetail>(`/v1/admin/integrations/${id}/rotate`, { method: "POST", body: { end_old_now: endOldNow } }),
  testIntegration: (id: string) => request<{ posted: boolean; detail: string; channel_id: string | null }>(`/v1/admin/integrations/${id}/test`, { method: "POST", body: {} }),
  saveAlertRule: (integrationId: string, ruleId: string | null, rule: RuleInput) =>
    request<IntegrationDetail>(`/v1/admin/integrations/${integrationId}/rules${ruleId ? `/${ruleId}` : ""}`, { method: ruleId ? "PUT" : "POST", body: rule }),
  removeAlertRule: (integrationId: string, ruleId: string) => request<IntegrationDetail>(`/v1/admin/integrations/${integrationId}/rules/${ruleId}`, { method: "DELETE" }),
  addMaintenance: (integrationId: string, window: { starts_at: string; ends_at: string; service?: string | null; reason?: string | null }) =>
    request<IntegrationDetail>(`/v1/admin/integrations/${integrationId}/maintenance`, { method: "POST", body: window }),
  endMaintenance: (integrationId: string, windowId: string) => request<IntegrationDetail>(`/v1/admin/integrations/${integrationId}/maintenance/${windowId}`, { method: "DELETE" }),
  appDeliveries: (integrationId: string) => request<{ deliveries: AppDelivery[]; next: string | null }>(`/v1/admin/integrations/${integrationId}/deliveries`),
  appDelivery: (integrationId: string, deliveryId: string) => request<AppDelivery & { payload: unknown }>(`/v1/admin/integrations/${integrationId}/deliveries/${deliveryId}`),
  replayDelivery: (integrationId: string, deliveryId: string) => request<{ outcome: string; detail: string | null }>(`/v1/admin/integrations/${integrationId}/deliveries/${deliveryId}/replay`, { method: "POST", body: {} }),

  slack: () => request<SlackOverview>("/v1/admin/slack"),
  whatsapp: () => request<WhatsAppOverview>("/v1/admin/whatsapp"),
  social: () => request<SocialOverview>("/v1/admin/social"),
  saveMetaPage: (input: { page_id?: string; access_token?: string; app_secret?: string; application_id?: string; messenger_enabled?: boolean; instagram_enabled?: boolean }) =>
    request<SocialOverview>("/v1/admin/social/meta", { method: "PUT", body: input }),
  disconnectMetaPage: () => request<void>("/v1/admin/social/meta", { method: "DELETE" }),
  saveTelegram: (input: { bot_token?: string; application_id?: string }) => request<SocialOverview>("/v1/admin/social/telegram", { method: "PUT", body: input }),
  disconnectTelegram: () => request<void>("/v1/admin/social/telegram", { method: "DELETE" }),
  saveSms: (input: { account_sid?: string; auth_token?: string; phone_number?: string; application_id?: string }) =>
    request<SocialOverview>("/v1/admin/social/sms", { method: "PUT", body: input }),
  disconnectSms: () => request<void>("/v1/admin/social/sms", { method: "DELETE" }),
  voiceSettings: () => request<VoiceSettings>("/v1/admin/voice"),
  saveVoiceSettings: (input: { enabled?: boolean; greeting?: string | null; schedule_ids?: string[]; voicemail?: boolean }) =>
    request<VoiceSettings>("/v1/admin/voice", { method: "PUT", body: input }),
  ticketCalls: (ticketId: string) => request<{ calls: TicketCall[]; can_call: boolean; why_not: string | null }>(`/v1/agent/tickets/${ticketId}/calls`),
  callCustomer: (ticketId: string) => request<{ call_id: string; ringing: string }>(`/v1/agent/tickets/${ticketId}/calls`, { method: "POST", body: {} }),
  saveWhatsApp: (input: WhatsAppSetup) => request<WhatsAppOverview>("/v1/admin/whatsapp", { method: "PUT", body: input }),
  disconnectWhatsApp: () => request<void>("/v1/admin/whatsapp", { method: "DELETE" }),
  ticketWhatsApp: (id: string) => request<TicketWhatsApp>(`/v1/agent/tickets/${id}/whatsapp`),
  replyChannels: (ticketId: string) => request<ReplyChannels>(`/v1/agent/tickets/${ticketId}/reply-by`),
  setReplyChannel: (ticketId: string, replyBy: ReplyChannel | null) =>
    request<ReplyChannels>(`/v1/agent/tickets/${ticketId}/reply-by`, { method: "PUT", body: { reply_by: replyBy } }),
  customer: (id: string) => request<CustomerProfile | { merged_into_id: string }>(`/v1/agent/customers/${id}`),
  setCustomerAddresses: (id: string, input: { email?: string | null; phone?: string | null }) =>
    request<CustomerProfile>(`/v1/agent/customers/${id}`, { method: "PATCH", body: input }),
  mergeCustomers: (id: string, otherId: string) =>
    request<{ moved_requests: number; customer: CustomerProfile }>(`/v1/agent/customers/${id}/merge`, { method: "POST", body: { other_id: otherId } }),
  connectSlack: (input: { bot_token: string; signing_secret: string }) => request<void>("/v1/admin/slack", { method: "PUT", body: input }),
  disconnectSlack: () => request<void>("/v1/admin/slack", { method: "DELETE" }),
  saveSlackRoute: (routeId: string | null, route: SlackRouteInput) => request<void>(`/v1/admin/slack/routes${routeId ? `/${routeId}` : ""}`, { method: routeId ? "PUT" : "POST", body: route }),
  removeSlackRoute: (routeId: string) => request<void>(`/v1/admin/slack/routes/${routeId}`, { method: "DELETE" }),
  testSlackRoute: (routeId: string) => request<void>(`/v1/admin/slack/routes/${routeId}/test`, { method: "POST", body: {} }),
  retrySlackMessage: (messageId: string) => request<void>(`/v1/admin/slack/messages/${messageId}/retry`, { method: "POST", body: {} }),

  directory: () => request<{ people: DirectoryPerson[]; teams: DirectoryTeam[] }>("/v1/agent/directory"),
  saveProfile: (profile: { responsibilities?: string | null; away_until?: string | null }) => request<void>("/v1/staff/profile", { method: "PUT", body: profile }),
  setQueueLead: (queueId: string, membershipId: string | null) => request<void>(`/v1/admin/queues/${queueId}/lead`, { method: "PUT", body: { membership_id: membershipId } }),
  channels: () => request<{ channels: Channel[] }>("/v1/agent/channels"),
  channel: (id: string) => request<ChannelDetail>(`/v1/agent/channels/${id}`),
  createChannel: (channel: { name: string; topic?: string | null; visibility?: "workspace" | "private"; member_ids?: string[] }) =>
    request<ChannelDetail>("/v1/agent/channels", { method: "POST", body: channel }),
  updateChannel: (id: string, change: { name?: string; topic?: string | null; archived?: boolean }) => request<ChannelDetail>(`/v1/agent/channels/${id}`, { method: "PATCH", body: change }),
  joinChannel: (id: string) => request<void>(`/v1/agent/channels/${id}/join`, { method: "POST", body: {} }),
  leaveChannel: (id: string) => request<void>(`/v1/agent/channels/${id}/leave`, { method: "POST", body: {} }),
  setChannelMember: (id: string, change: { membership_id: string; role?: "owner" | "member"; remove?: boolean }) =>
    request<ChannelDetail>(`/v1/agent/channels/${id}/members`, { method: "POST", body: change }),
  readChannel: (id: string) => request<void>(`/v1/agent/channels/${id}/read`, { method: "POST", body: {} }),
  channelPosts: (id: string, before?: string) =>
    request<{ posts: ChannelPost[]; pinned: ChannelPost[]; next: string | null }>(`/v1/agent/channels/${id}/posts${before ? `?before=${before}` : ""}`),
  createPost: (channelId: string, post: { body: string; parent_id?: string; ticket_id?: string; incident_id?: string }) =>
    request<{ id: string }>(`/v1/agent/channels/${channelId}/posts`, { method: "POST", body: post }),
  thread: (postId: string) => request<{ post: ChannelPost; replies: ChannelPost[] }>(`/v1/agent/posts/${postId}`),
  deletePost: (postId: string) => request<void>(`/v1/agent/posts/${postId}`, { method: "DELETE" }),
  /** Change a post's words, or what it points to (null takes the link away). Its author only. */
  editPost: (postId: string, change: { body?: string; ticket_id?: string | null; incident_id?: string | null }) =>
    request<void>(`/v1/agent/posts/${postId}`, { method: "PATCH", body: change }),
  reactToPost: (postId: string, emoji: string, on: boolean) =>
    request<{ reactions: PostReaction[] }>(`/v1/agent/posts/${postId}/reactions`, { method: "POST", body: { emoji, on } }),
  /** The direct conversation with these people: the one there is, or a new one. */
  openDirect: (memberIds: string[]) => request<ChannelDetail>("/v1/agent/direct", { method: "POST", body: { member_ids: memberIds } }),
  pinPost: (postId: string, pinned: boolean) => request<void>(`/v1/agent/posts/${postId}/pin`, { method: "POST", body: { pinned } }),
  followThread: (postId: string, following: boolean) => request<void>(`/v1/agent/posts/${postId}/follow`, { method: "POST", body: { following } }),
  discussions: (ticketId: string) => request<{ discussions: Discussion[] }>(`/v1/agent/tickets/${ticketId}/discussions`),
  activity: (filter: ActivityFilter = "unread") => request<{ items: ActivityItem[]; next: string | null }>(`/v1/agent/activity?filter=${filter}`),
  unreadActivity: () => request<{ unread: number }>("/v1/agent/activity/unread"),
  readActivity: (what: { ids?: string[]; all?: boolean; ticket_id?: string; thread_id?: string; unread?: boolean }) =>
    request<{ changed: number }>("/v1/agent/activity/read", { method: "POST", body: what }),

  postMessage: (id: string, body: string, visibility: Visibility, attachmentIds: string[] = [], replyToId?: string) =>
    request<{ id: string }>(`/v1/agent/tickets/${id}/messages`, {
      method: "POST",
      body: { body, visibility, attachment_ids: attachmentIds, ...(replyToId ? { reply_to_id: replyToId } : {}) },
    }),
  upload: (file: File) => uploadFile("/v1/agent/attachments", file, deskHeaders()),
  attachmentLink: (id: string) => request<{ url: string }>(`/v1/agent/attachments/${id}/link`),
  claim: (id: string) => request<void>(`/v1/agent/tickets/${id}/claim`, { method: "POST", body: {} }),
  assign: (id: string, change: { assignee_id?: string | null; team_id?: string | null }) =>
    request<void>(`/v1/agent/tickets/${id}/assign`, { method: "POST", body: change }),
  resolve: (id: string, reason: string) =>
    request<void>(`/v1/agent/tickets/${id}/resolve`, { method: "POST", body: { resolution_reason: reason } }),
  presence: (id: string, state: "viewing" | "typing" | "left") =>
    request<{ viewers: Viewer[] }>(`/v1/agent/tickets/${id}/presence`, { method: "POST", body: { state } }),

  redact: (id: string, messageId: string) =>
    request<void>(`/v1/agent/tickets/${id}/messages/${messageId}/redact`, { method: "POST", body: {} }),

  aiAgent: () => request<AiAgentSetup>("/v1/admin/ai-agent"),
  saveAiAgent: (input: Partial<AiAgentSettings>) => request<AiAgentSetup>("/v1/admin/ai-agent", { method: "PUT", body: input }),
  tryAiAgent: (question: string) => request<AiAgentTry>("/v1/admin/ai-agent/try", { method: "POST", body: { question } }),
  ticketAiAgent: (id: string) => request<{ handed_over_at: string | null; turns: AiAgentTurn[] }>(`/v1/agent/tickets/${id}/ai-agent`),
  ticketRating: (id: string) => request<{ rating: TicketRating | null }>(`/v1/agent/tickets/${id}/rating`),
  ratingSettings: () => request<{ ask_for_ratings: boolean }>("/v1/admin/ratings"),
  setRatingSettings: (ask: boolean) => request<{ ask_for_ratings: boolean }>("/v1/admin/ratings", { method: "PUT", body: { ask_for_ratings: ask } }),
  aiSummary: (id: string) => request<AiAnswer>(`/v1/agent/tickets/${id}/ai/summary`, { method: "POST", body: {} }),
  aiDraft: (id: string) => request<AiAnswer>(`/v1/agent/tickets/${id}/ai/draft`, { method: "POST", body: {} }),
  notificationSettings: () => request<NotificationSettings>("/v1/staff/notifications/settings"),
  saveNotificationSettings: (change: Partial<Pick<NotificationSettings, "quiet_from" | "quiet_to" | "urgent_breaks_quiet" | "push_kinds" | "digest" | "text_route" | "text_kinds" | "my_timezone">> & { dnd_minutes?: number }) =>
    request<NotificationSettings>("/v1/staff/notifications/settings", { method: "PUT", body: change }),
  sendPhoneCode: (phone: string) => request<{ phone: string; sent_by: "sms" | "whatsapp" }>("/v1/staff/notifications/phone", { method: "POST", body: { phone } }),
  confirmPhone: (code: string) => request<NotificationSettings>("/v1/staff/notifications/phone/verify", { method: "POST", body: { code } }),
  removePhone: () => request<NotificationSettings>("/v1/staff/notifications/phone", { method: "DELETE" }),
  oncall: () => request<{ schedules: OncallSchedule[] }>("/v1/agent/oncall"),
  createOncallSchedule: (body: OncallScheduleInput) => request<OncallSchedule>("/v1/admin/oncall/schedules", { method: "POST", body }),
  saveOncallSchedule: (id: string, body: OncallScheduleInput) => request<OncallSchedule>(`/v1/admin/oncall/schedules/${id}`, { method: "PUT", body }),
  removeOncallSchedule: (id: string) => request<void>(`/v1/admin/oncall/schedules/${id}`, { method: "DELETE" }),
  // Calls, through Patvero
  videoSettings: () => request<VideoSettings>("/v1/admin/video"),
  saveVideo: (body: { api_url?: string; api_key: string }) => request<VideoSettings>("/v1/admin/video", { method: "PUT", body }),
  testVideo: () => request<{ ok: boolean; error: string | null }>("/v1/admin/video/test", { method: "POST", body: {} }),
  disconnectVideo: () => request<void>("/v1/admin/video", { method: "DELETE" }),
  /** Teammates, customers and organizations by name, for the global search box. */
  quickFind: (q: string) =>
    request<{
      people: { id: string; name: string; you: boolean }[];
      customers: { id: string; name: string | null; email: string | null; ticket_id: string; desk: string; reference: string }[];
      organizations: { id: string; name: string }[];
    }>(`/v1/agent/quick-find?q=${encodeURIComponent(q)}`),
  callsAvailable: () => request<{ enabled: boolean; provider: string | null }>("/v1/agent/calls/available"),
  startCall: (place: { channel_id: string } | { incident_id: string } | { ticket_id: string }) =>
    request<{ id: string; title: string; join_url: string; invited: number; channel_id: string | null }>("/v1/agent/calls", { method: "POST", body: place }),
  addOncallCover: (id: string, body: { membership_id: string; starts_at: string; ends_at: string; reason?: string }) => request<{ id: string }>(`/v1/admin/oncall/schedules/${id}/overrides`, { method: "POST", body }),
  removeOncallCover: (id: string, coverId: string) => request<void>(`/v1/admin/oncall/schedules/${id}/overrides/${coverId}`, { method: "DELETE" }),
  calendar: (from: string, to: string) => request<CalendarRange>(`/v1/agent/calendar?${new URLSearchParams({ from, to })}`),
  calendarHistory: (from: string, to: string) => request<{ days: CalendarHistoryDay[] }>(`/v1/agent/calendar/history?${new URLSearchParams({ from, to })}`),
  calendarFeed: () => request<{ enabled: boolean; created_at: string | null }>("/v1/staff/calendar-feed"),
  /** A new private address for calendar apps. It is shown this once; any earlier one stops working. */
  createCalendarFeed: () => request<{ url: string }>("/v1/staff/calendar-feed", { method: "POST", body: {} }),
  removeCalendarFeed: () => request<void>("/v1/staff/calendar-feed", { method: "DELETE" }),
  moveReminder: (id: string, dueAt: string) => request<void>(`/v1/agent/reminders/${id}`, { method: "PATCH", body: { due_at: dueAt } }),
  escalationPolicies: () => request<{ policies: EscalationPolicy[] }>("/v1/admin/escalation-policies"),
  createEscalationPolicy: (body: EscalationPolicyInput) => request<EscalationPolicy>("/v1/admin/escalation-policies", { method: "POST", body }),
  saveEscalationPolicy: (id: string, body: EscalationPolicyInput) => request<EscalationPolicy>(`/v1/admin/escalation-policies/${id}`, { method: "PUT", body }),
  removeEscalationPolicy: (id: string) => request<void>(`/v1/admin/escalation-policies/${id}`, { method: "DELETE" }),
  notificationPolicy: () => request<NotificationPolicy>("/v1/admin/notification-policy"),
  saveNotificationPolicy: (change: Partial<Pick<NotificationPolicy, "mandatory_kinds" | "urgent_always_breaks" | "text_allowed">> & { teams_webhook_url?: string | null }) =>
    request<NotificationPolicy>("/v1/admin/notification-policy", { method: "PUT", body: change }),
  testTeams: () => request<{ ok: boolean; error: string | null }>("/v1/admin/notification-policy/teams-test", { method: "POST", body: {} }),
  adminDeliveries: (filter: { status?: string; route?: string; member_id?: string; before?: string }) =>
    request<{ deliveries: AdminDelivery[]; summary: { route: string; status: string; total: number }[] }>(`/v1/admin/notifications/deliveries?${new URLSearchParams(filter).toString()}`),
  addDevice: (device: NewDevice) => request<{ id: string }>("/v1/staff/devices", { method: "POST", body: device }),
  removeDevice: (id: string) => request<void>(`/v1/staff/devices/${id}`, { method: "DELETE" }),
  testNotification: () => request<{ sent: number; deliveries: { route: string; status: string; reason: string | null }[] }>("/v1/staff/notifications/test", { method: "POST", body: {} }),
  setChannelNotify: (id: string, notify: ChannelNotify) => request<void>(`/v1/agent/channels/${id}/notify`, { method: "PUT", body: { notify } }),
  passwordState: () => request<{ needs_current: boolean }>("/v1/staff/password"),
  changePassword: (next: string, current?: string) => request<void>("/v1/staff/password", { method: "PUT", body: { new_password: next, ...(current ? { current_password: current } : {}) } }),
  preferences: () => request<StaffPreferences>("/v1/staff/preferences"),
  savePreferences: (preferences: StaffPreferences) => request<void>("/v1/staff/preferences", { method: "PUT", body: preferences }),

  savedReplies: () => request<{ saved_replies: SavedReply[] }>("/v1/agent/saved-replies"),
  createSavedReply: (title: string, body: string) =>
    request<SavedReply>("/v1/agent/saved-replies", { method: "POST", body: { title, body } }),

  // Administrators only.
  adminAi: () => request<AiAdmin>("/v1/admin/ai"),
  setAdminAi: (enabled: boolean) => request<void>("/v1/admin/ai", { method: "PUT", body: { enabled } }),
  createApplication: (body: { name: string; slug: string }) =>
    request<{ id: string; name: string; slug: string }>("/v1/admin/applications", { method: "POST", body }),
  adminApplications: () => request<{ applications: AdminApplication[] }>("/v1/admin/applications"),
  applicationSupportTopics: (id: string) => request<ApplicationTopicOverview>(`/v1/admin/applications/${id}/support-topics`),
  saveApplicationSupportTopic: (id: string, key: string | null, topic: Omit<ApplicationSupportTopic, "key" | "queue_id"> & { queue_id: string }) =>
    request<void>(`/v1/admin/applications/${id}/support-topics${key ? "/" + encodeURIComponent(key) : ""}`, { method: key ? "PUT" : "POST", body: topic }),
  createApiKey: (environmentId: string, name: string) =>
    request<CreatedCredential>(`/v1/admin/environments/${environmentId}/api-keys`, { method: "POST", body: { name } }),
  createSigningSecret: (environmentId: string, name: string) =>
    request<CreatedCredential>(`/v1/admin/environments/${environmentId}/signing-secrets`, { method: "POST", body: { name } }),
  revokeCredential: (id: string) => request<void>(`/v1/admin/credentials/${id}`, { method: "DELETE" }),

  // People and invitations
  adminPeople: () => request<PeopleOverview>("/v1/admin/people"),
  inviteTeammate: (email: string, role: StaffRole) =>
    request<{ id: string }>("/v1/admin/invitations", { method: "POST", body: { email, role } }),
  resendInvitation: (id: string) => request<void>(`/v1/admin/invitations/${id}/resend`, { method: "POST", body: {} }),
  bulkInvite: (body: { rows: BulkInviteRow[]; role: StaffRole; team_ids: string[]; dry_run: boolean }) =>
    request<BulkInviteResult>("/v1/admin/invitations/bulk", { method: "POST", body }),
  resendWaitingInvitations: () => request<{ sent: number }>("/v1/admin/invitations/resend-waiting", { method: "POST", body: {} }),
  revokeInvitation: (id: string) => request<void>(`/v1/admin/invitations/${id}`, { method: "DELETE" }),
  sso: () => request<SsoOverview>("/v1/admin/sso"),
  saveSso: (connection: SsoInput) => request<SsoOverview>("/v1/admin/sso", { method: "PUT", body: connection }),
  removeSso: () => request<void>("/v1/admin/sso", { method: "DELETE" }),
  roles: () => request<RolesOverview>("/v1/admin/roles"),
  createRole: (role: { name: string; description: string | null; permissions: string[] }) => request<{ id: string }>("/v1/admin/roles", { method: "POST", body: role }),
  updateRole: (id: string, role: { name: string; description: string | null; permissions: string[] }) =>
    request<void>(`/v1/admin/roles/${id}`, { method: "PUT", body: role }),
  deleteRole: (id: string) => request<void>(`/v1/admin/roles/${id}`, { method: "DELETE" }),
  updateMember: (id: string, change: { role?: StaffRole; active?: boolean; desks?: Desk[]; custom_role_id?: string | null }) =>
    request<void>(`/v1/admin/members/${id}`, { method: "PATCH", body: change }),

  articles: (search = "") => request<{ articles: ArticleSummary[] }>(`/v1/agent/articles${search ? `?q=${encodeURIComponent(search)}` : ""}`),
  domain: () => request<DomainOverview>("/v1/admin/domain"),
  saveDomain: (hostname: string) => request<DomainOverview>("/v1/admin/domain", { method: "PUT", body: { hostname } }),
  verifyDomain: () => request<DomainOverview>("/v1/admin/domain/verify", { method: "POST" }),
  removeDomain: () => request<void>("/v1/admin/domain", { method: "DELETE" }),
  scim: () => request<ScimOverview>("/v1/admin/scim"),
  makeScimToken: () => request<ScimOverview & { secret: string }>("/v1/admin/scim/token", { method: "POST" }),
  removeScim: () => request<void>("/v1/admin/scim", { method: "DELETE" }),
  widgetSites: () => request<{ sites: string[] | null }>("/v1/admin/widget"),
  saveWidgetSites: (sites: string[] | null) => request<{ sites: string[] | null }>("/v1/admin/widget", { method: "PUT", body: { sites } }),
  sendingDomain: () => request<SendingOverview>("/v1/admin/sending-domain"),
  saveSendingDomain: (address: string) => request<SendingOverview>("/v1/admin/sending-domain", { method: "PUT", body: { address } }),
  verifySendingDomain: () => request<SendingOverview>("/v1/admin/sending-domain/verify", { method: "POST" }),
  removeSendingDomain: () => request<void>("/v1/admin/sending-domain", { method: "DELETE" }),
  retention: () => request<RetentionSettings>("/v1/admin/retention"),
  retentionPreview: (months: number) => request<{ requests: number; oldest: string | null }>(`/v1/admin/retention/preview?months=${months}`),
  saveRetention: (months: number | null) => request<RetentionSettings>("/v1/admin/retention", { method: "PUT", body: { months } }),
  auditLog: (filter: AuditFilter, before?: string) =>
    request<{ entries: AuditEntry[]; next: string | null; facets: AuditFacets }>(`/v1/admin/audit${auditQuery(filter, before)}`),
  /** Where the browser downloads the log as CSV. */
  auditExportUrl: (filter: AuditFilter) => `/v1/admin/audit/export${auditQuery(filter)}`,
  automations: () => request<{ rules: AutomationRule[]; options: AutomationOptions }>("/v1/admin/automations"),
  createAutomation: (rule: AutomationRuleInput) => request<AutomationRule>("/v1/admin/automations", { method: "POST", body: rule }),
  updateAutomation: (id: string, rule: AutomationRuleInput) => request<AutomationRule>(`/v1/admin/automations/${id}`, { method: "PUT", body: rule }),
  deleteAutomation: (id: string) => request<void>(`/v1/admin/automations/${id}`, { method: "DELETE" }),
  automationRuns: (id: string) => request<{ runs: AutomationRun[] }>(`/v1/admin/automations/${id}/runs`),
  organizations: (search = "") => request<{ organizations: Organization[] }>(`/v1/agent/organizations${search ? `?q=${encodeURIComponent(search)}` : ""}`),
  organization: (id: string) => request<OrganizationDetail>(`/v1/agent/organizations/${id}`),
  createOrganization: (organization: { name: string; domains: string[]; notes: string | null }) =>
    request<OrganizationDetail>("/v1/agent/organizations", { method: "POST", body: organization }),
  updateOrganization: (id: string, changes: { name?: string; domains?: string[]; notes?: string | null }) =>
    request<OrganizationDetail>(`/v1/agent/organizations/${id}`, { method: "PATCH", body: changes }),
  deleteOrganization: (id: string) => request<void>(`/v1/agent/organizations/${id}`, { method: "DELETE" }),
  setContactOrganization: (contactId: string, organizationId: string | null) =>
    request<void>(`/v1/agent/contacts/${contactId}/organization`, { method: "PUT", body: { organization_id: organizationId } }),
  incidents: () => request<{ incidents: Incident[] }>("/v1/agent/incidents"),
  incident: (id: string) => request<IncidentDetail>(`/v1/agent/incidents/${id}`),
  createIncident: (incident: { title: string; summary: string | null; ticket_ids?: string[] }) =>
    request<IncidentDetail>("/v1/agent/incidents", { method: "POST", body: incident }),
  postIncidentUpdate: (id: string, update: { body: string; audience: "customers" | "team"; status?: IncidentStatus; resolve_requests?: boolean; kind?: "update" | "decision" }) =>
    request<IncidentDetail>(`/v1/agent/incidents/${id}/updates`, { method: "POST", body: update }),
  linkIncident: (id: string, ticketId: string) => request<void>(`/v1/agent/incidents/${id}/tickets/${ticketId}`, { method: "PUT" }),
  unlinkIncident: (id: string, ticketId: string) => request<void>(`/v1/agent/incidents/${id}/tickets/${ticketId}`, { method: "DELETE" }),
  articleGaps: () => request<{ gaps: ArticleGap[] }>("/v1/agent/article-gaps"),
  dismissArticleGap: (id: string) => request<void>(`/v1/agent/article-gaps/${id}`, { method: "DELETE" }),
  article: (id: string) => request<Article>(`/v1/agent/articles/${id}`),
  createArticle: (article: { title: string; body: string; section: string | null }) => request<Article>("/v1/agent/articles", { method: "POST", body: article }),
  updateArticle: (id: string, changes: ArticleChanges) => request<Article>(`/v1/agent/articles/${id}`, { method: "PATCH", body: changes }),
  deleteArticle: (id: string) => request<void>(`/v1/agent/articles/${id}`, { method: "DELETE" }),
  report: (days: number) => request<Report>(`/v1/agent/reports?days=${days}`),
  reportRequests: (metric: ReportMetric, days: number, previous?: ReportRequests) => {
    const query = new URLSearchParams({metric, days: String(days)});
    if (previous?.next_cursor) {
      query.set("before", previous.next_cursor);
      query.set("from", previous.range.from);
      query.set("to", previous.range.to);
    }
    return request<ReportRequests>(`/v1/agent/reports/requests?${query}`);
  },
  setPriority: (id: string, priority: Priority) => request<void>(`/v1/agent/tickets/${id}/priority`, { method: "POST", body: { priority } }),
  sla: () => request<SlaSettings>("/v1/admin/sla"),
  saveSla: (settings: Omit<SlaSettings, "example">) => request<SlaSettings>("/v1/admin/sla", { method: "PUT", body: settings }),

  // Employee Support: what an administrator sets up, and the steps staff work through.
  employeeDesk: () => request<EmployeeDeskOverview>("/v1/admin/employee-desk"),
  enableEmployeeDesk: () => request<void>("/v1/admin/employee-desk/enable", { method: "POST", body: {} }),
  createService: (draft: ServiceDraft) => request<{ id: string }>("/v1/admin/services", { method: "POST", body: draft }),
  updateService: (id: string, draft: ServiceDraft) => request<void>(`/v1/admin/services/${id}`, { method: "PATCH", body: draft }),
  importEmployees: (rows: EmployeeImportRow[]) => request<{ added: number; updated: number }>("/v1/admin/employees/import", { method: "POST", body: { rows } }),
  setEmployeeDelegation: (id: string, delegateId: string | null, until: string | null) =>
    request<void>(`/v1/admin/employees/${id}/delegation`, { method: "PUT", body: { delegate_id: delegateId, until } }),
  addEmployee: (details: { name: string; email: string; department?: string | null; manager_id?: string | null }) =>
    request<{ id: string }>("/v1/admin/employees", { method: "POST", body: details }),
  updateEmployee: (id: string, change: { name?: string; department?: string | null; manager_id?: string | null; active?: boolean }) =>
    request<void>(`/v1/admin/employees/${id}`, { method: "PATCH", body: change }),
  addTask: (ticketId: string, task: { title: string }) =>
    request<{ id: string }>(`/v1/agent/tickets/${ticketId}/tasks`, { method: "POST", body: task }),
  updateTask: (id: string, change: { title?: string; assignee_id?: string | null; due_on?: string | null; done?: boolean }) =>
    request<void>(`/v1/agent/tasks/${id}`, { method: "PATCH", body: change }),
  removeTask: (id: string) => request<void>(`/v1/agent/tasks/${id}`, { method: "DELETE" }),
  lookupInvitation: (token: string) =>
    request<InvitationInfo>("/v1/staff/invitations/lookup", { method: "POST", body: { token } }),
  acceptInvitation: (token: string, displayName: string, password?: string) =>
    request<void>("/v1/staff/invitations/accept", {
      method: "POST",
      body: { token, display_name: displayName, ...(password ? { password } : {}) },
    }),

  // Billing
  adminBilling: () => request<BillingOverview>("/v1/admin/billing"),
  /** Answers with the payment provider's own page to go to. */
  startCheckout: (country: string) =>
    request<{ url: string; provider: "stripe" | "paystack" }>("/v1/admin/billing/checkout", { method: "POST", body: { country } }),
  confirmBilling: (provider: "stripe" | "paystack", reference: string) =>
    request<{ paid: boolean; state: BillingState }>("/v1/admin/billing/confirm", { method: "POST", body: { provider, reference } }),
  billingPortal: () => request<{ url: string }>("/v1/admin/billing/portal", { method: "POST", body: {} }),
  setBillingCancel: (cancel: boolean) => request<void>("/v1/admin/billing/cancel", { method: "POST", body: { cancel } }),

  // Usage and export
  adminUsage: () => request<Usage>("/v1/admin/usage"),
  adminExports: () => request<{ exports: WorkspaceExport[] }>("/v1/admin/exports"),
  startExport: () => request<{ id: string }>("/v1/admin/exports", { method: "POST", body: {} }),
  exportDownloadUrl: (id: string) => `/v1/admin/exports/${id}/download`,

  // Branding
  adminBranding: () => request<Brand>("/v1/admin/branding"),
  saveBranding: (change: { color?: string | null; greeting?: string | null }) =>
    request<void>("/v1/admin/branding", { method: "PUT", body: change }),
  uploadLogo: async (file: File) => {
    const response = await fetch("/v1/admin/branding/logo", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/octet-stream" },
      body: file,
    });
    if (!response.ok) {
      const payload = (await response.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
      throw new ApiError(response.status, payload?.error?.code ?? "unknown", payload?.error?.message ?? "");
    }
  },
  removeLogo: () => request<void>("/v1/admin/branding/logo", { method: "DELETE" }),

  // Custom fields
  adminFields: () => request<{ fields: FieldDefinition[] }>("/v1/admin/fields"),
  createField: (field: { label: string; type: FieldType; options?: string[] }) =>
    request<{ id: string; key: string }>("/v1/admin/fields", { method: "POST", body: field }),
  updateField: (id: string, change: { label?: string; options?: string[]; archived?: boolean }) =>
    request<void>(`/v1/admin/fields/${id}`, { method: "PATCH", body: change }),
  setTicketFields: (ticketId: string, values: Record<string, FieldValue>) =>
    request<void>(`/v1/agent/tickets/${ticketId}/fields`, { method: "PUT", body: { values } }),

  // Webhooks
  adminWebhooks: () => request<WebhooksOverview>("/v1/admin/webhooks"),
  /** `secret` is returned once and never again. */
  createWebhook: (endpoint: WebhookDraft) =>
    request<{ id: string; secret: string }>("/v1/admin/webhooks", { method: "POST", body: endpoint }),
  updateWebhook: (id: string, change: Partial<WebhookDraft> & { enabled?: boolean }) =>
    request<void>(`/v1/admin/webhooks/${id}`, { method: "PATCH", body: change }),
  deleteWebhook: (id: string) => request<void>(`/v1/admin/webhooks/${id}`, { method: "DELETE" }),
  testWebhook: (id: string) => request<{ id: string }>(`/v1/admin/webhooks/${id}/test`, { method: "POST", body: {} }),
  retryWebhookDelivery: (id: string) => request<void>(`/v1/admin/webhook-deliveries/${id}/retry`, { method: "POST", body: {} }),

  // Queues
  adminQueues: () => request<QueuesOverview>("/v1/admin/queues"),
  createQueue: (queue: QueueDraft) => request<{ id: string }>("/v1/admin/queues", { method: "POST", body: queue }),
  updateQueue: (id: string, queue: Partial<QueueDraft>) =>
    request<void>(`/v1/admin/queues/${id}`, { method: "PATCH", body: queue }),
  deleteQueue: (id: string) => request<{ moved: number }>(`/v1/admin/queues/${id}`, { method: "DELETE" }),
  addContextField: (applicationId: string, field: { key: string; label: string; value_type: string }) =>
    request<unknown>(`/v1/admin/applications/${applicationId}/context-fields`, { method: "POST", body: field }),
  removeContextField: (id: string) => request<void>(`/v1/admin/context-fields/${id}`, { method: "DELETE" }),
  sendTestTicket: () => request<{ id: string; reference: string }>("/v1/admin/test-ticket", { method: "POST", body: {} }),
  eraseContact: (contactId: string) =>
    request<{ tickets: number; messages: number }>(`/v1/admin/contacts/${contactId}/erase`, { method: "POST", body: {} }),
};
