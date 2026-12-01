import { ApiError, type Brand } from "../lib/api.ts";
import { uploadFile, type Attachment, type AttachmentLabels } from "../lib/attachments.tsx";
import { embedded, sessionHeaders, setSessionToken } from "./embed.ts";
import { t } from "./strings.ts";

// Client for the customer portal API. The hostname the portal is served on
// decides the workspace; nothing here names one.

export type CustomerStatus = "request_received" | "team_working" | "needs_your_reply" | "resolved";

export interface PortalMe {
  name: string | null;
  email: string | null;
  workspace: { name: string; brand: Brand };
  /** On the employee portal: how many requests are waiting for this person's decision. */
  approvals_waiting: number;
  pending_context: {
    captured_at: string;
    fields: { key: string; label: string; value: string | number | boolean }[];
  } | null;
}

/** Something an employee can ask for, with the questions its form asks. */
export interface CatalogService {
  id: string;
  name: string;
  description: string | null;
  kind: "service" | "problem";
  fields: { key: string; label: string; type: "text" | "textarea" | "select" | "date" | "checkbox"; required: boolean; options?: string[] }[];
  requires_approval: boolean;
  confidential: boolean;
}

/** A request waiting for this person's decision: who, what and the answers. */
export interface ApprovalSummary {
  id: string;
  created_at: string;
  service: string;
  requester: string | null;
  department: string | null;
  answers: { label: string; value: string | boolean }[];
  /** Whose decision this is, when it is being made for a colleague who is away. */
  on_behalf_of?: string | null;
}

/** Where this person's approvals go while they are away. */
export interface Delegation {
  delegate: { id: string; name: string | null } | null;
  until: string | null;
  people: { id: string; name: string | null }[];
}

/** A published article, as a list shows it. */
export interface PortalArticleSummary {
  slug: string;
  title: string;
  section: string | null;
  excerpt: string;
}

export interface PortalArticle {
  slug: string;
  title: string;
  section: string | null;
  body: string;
  updated_at: string;
  /** Whether this reader said it helped. Null until they answer. */
  your_feedback: boolean | null;
}

export interface RequestSummary {
  reference: string;
  subject: string;
  customer_status: CustomerStatus;
  latest_message: string | null;
  updated_at: string;
}

export type Score = 1 | 2 | 3 | 4 | 5;

/** "How did we do?" for one resolved request. */
export interface CustomerRating {
  reference: string;
  subject: string;
  score: Score | null;
  comment: string | null;
  rated_at: string | null;
  /** Whether a score can still be given or changed (30 days after being asked). */
  open: boolean;
}

export interface RequestDetail {
  reference: string;
  subject: string;
  customer_status: CustomerStatus;
  created_at: string;
  can_reply: boolean;
  reply_reopens: boolean;
  /** Set when the team has linked this request to a wider problem it is handling. */
  incident: { title: string; status: "investigating" | "identified" | "monitoring" | "resolved"; updated_at: string } | null;
  /** Once resolved: the customer's rating, or the chance to give one. Null when it is not asked for. */
  rating: CustomerRating | null;
  messages: {
    id: string;
    from: "you" | "team";
    author_name: string | null;
    /** Written by the company's AI assistant. */
    ai?: boolean;
    body: string | null;
    redacted: boolean;
    created_at: string;
    attachments: Attachment[];
  }[];
}

export const fileLabels = (): AttachmentLabels => ({
  add: t("attach.add"),
  uploading: t("attach.uploading"),
  checking: t("attach.checking"),
  blocked: t("attach.blocked"),
  remove: t("attach.remove"),
  failed: t("attach.failed"),
});

async function request<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const response = await fetch(path, {
    method: init.method ?? "GET",
    credentials: "same-origin",
    headers: { ...sessionHeaders(), ...(init.body === undefined ? {} : { "content-type": "application/json" }) },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  if (response.status === 204) return undefined as T;
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = (payload as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(response.status, error?.code ?? "unknown", error?.message ?? "");
  }
  return payload as T;
}

export const portalApi = {
  info: () => request<{ workspace: { name: string; brand: Brand }; widget_sites?: string[] | null }>("/v1/portal/info"),
  /** Signs in. Embedded in another site's page, the session comes back as a token this page keeps. */
  createSession: async (token: { identity_token: string } | { login_token: string }) => {
    const session = await request<{ session_token: string } | undefined>("/v1/portal/session", {
      method: "POST",
      body: embedded ? { ...token, embedded: true } : token,
    });
    if (session?.session_token) setSessionToken(session.session_token);
  },
  /** In the public demo: come in as its sample customer, with no email. Fails anywhere else. */
  enterDemo: async () => {
    const session = await request<{ session_token: string } | undefined>("/v1/portal/demo-session", { method: "POST", body: { embedded } });
    if (session?.session_token) setSessionToken(session.session_token);
  },
  signOut: async () => {
    await request<void>("/v1/portal/session", { method: "DELETE" });
    setSessionToken(null);
  },
  requestSignInLink: (email: string) => request<void>("/v1/portal/sign-in-link", { method: "POST", body: { email } }),
  me: () => request<PortalMe>("/v1/portal/me"),
  preferences: () => request<{ email_notifications: boolean }>("/v1/portal/preferences"),
  savePreferences: (emailNotifications: boolean) =>
    request<void>("/v1/portal/preferences", { method: "PUT", body: { email_notifications: emailNotifications } }),
  requests: () => request<{ requests: RequestSummary[] }>("/v1/portal/requests"),
  createRequest: (subject: string, body: string, attachmentIds: string[] = []) =>
    request<{ reference: string }>("/v1/portal/requests", {
      method: "POST",
      body: { subject, body, attachment_ids: attachmentIds },
    }),
  request: (reference: string) => request<RequestDetail>(`/v1/portal/requests/${reference}`),
  reply: (reference: string, body: string, attachmentIds: string[] = []) =>
    request<{ id: string }>(`/v1/portal/requests/${reference}/messages`, {
      method: "POST",
      body: { body, attachment_ids: attachmentIds },
    }),
  upload: (file: File) => uploadFile("/v1/portal/attachments", file, sessionHeaders()),

  // The knowledge base.
  articles: (search = "") => request<{ articles: PortalArticleSummary[] }>(`/v1/portal/articles${search ? `?q=${encodeURIComponent(search)}` : ""}`),
  article: (slug: string) => request<PortalArticle>(`/v1/portal/articles/${slug}`),
  /** The rating page from the email's link: no sign-in, the token is the key. */
  ratingByLink: (token: string) => request<CustomerRating>(`/v1/portal/ratings/${encodeURIComponent(token)}`),
  rateByLink: (token: string, input: { score: Score; comment?: string | null }) =>
    request<CustomerRating>(`/v1/portal/ratings/${encodeURIComponent(token)}`, { method: "POST", body: input }),
  rateRequest: (reference: string, input: { score: Score; comment?: string | null }) =>
    request<CustomerRating>(`/v1/portal/requests/${reference}/rating`, { method: "POST", body: input }),
  rateArticle: (slug: string, helpful: boolean) => request<void>(`/v1/portal/articles/${slug}/feedback`, { method: "POST", body: { helpful } }),

  // The employee portal.
  services: () => request<{ services: CatalogService[] }>("/v1/portal/services"),
  requestService: (serviceId: string, values: Record<string, string | boolean>, attachmentIds: string[] = []) =>
    request<{ reference: string; needs_approval: boolean }>("/v1/portal/service-requests", {
      method: "POST",
      body: { service_id: serviceId, values, attachment_ids: attachmentIds },
    }),
  progress: (reference: string) =>
    request<{
      service: string | null;
      approval: { status: "pending" | "approved" | "declined"; note: string | null; approver: string | null } | null;
      tasks: { total: number; done: number };
    }>(`/v1/portal/requests/${reference}/progress`),
  approvals: () => request<{ approvals: ApprovalSummary[] }>("/v1/portal/approvals"),
  delegation: () => request<Delegation>("/v1/portal/delegation"),
  setDelegation: (delegateId: string | null, until: string | null) =>
    request<Delegation>("/v1/portal/delegation", { method: "PUT", body: { delegate_id: delegateId, until } }),
  decide: (id: string, decision: "approved" | "declined", note: string) =>
    request<void>(`/v1/portal/approvals/${id}/decision`, { method: "POST", body: { decision, ...(note ? { note } : {}) } }),
  attachmentLink: (id: string) => request<{ url: string }>(`/v1/portal/attachments/${id}/link`),
};
