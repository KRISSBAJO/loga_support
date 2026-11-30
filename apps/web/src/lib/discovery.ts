import { request, type Severity } from "./api.ts";

// Search, saved views, reminders, catch-up and what explains automation:
// their shapes and their calls. Kept apart from api.ts, which is already long.

export const SEARCH_TYPES = ["requests", "conversations", "channels", "incidents", "alerts", "articles", "files"] as const;
export type SearchType = (typeof SEARCH_TYPES)[number];
export interface SearchHit {
  type: SearchType;
  id: string;
  title: string;
  /** The words around the match, with the match between « and ». */
  snippet: string | null;
  context: string;
  at: string;
  open:
    | { kind: "request"; ticket_id: string; desk: string; message_id?: string }
    | { kind: "thread"; channel_id: string; thread_id: string; post_id: string }
    | { kind: "incident"; incident_id: string }
    | { kind: "alert"; alert_id: string }
    | { kind: "article"; article_id: string };
}
export interface SearchResult {
  results: SearchHit[];
  counts: Partial<Record<SearchType, number>>;
  total: number;
}
export interface SearchFilters {
  type?: SearchType | undefined;
  team_id?: string | undefined;
  author_id?: string | undefined;
  status?: "open" | "resolved" | undefined;
  app_id?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
}

export type ViewRecord = "requests" | "alerts" | "incidents";
export interface ViewFilters {
  status?: "open" | "resolved" | "closed" | "any";
  waiting_on?: "team" | "customer" | "third_party";
  team_id?: string;
  assignee?: string;
  priority?: "low" | "normal" | "high" | "urgent";
  topic?: string;
  due?: "overdue" | "soon";
  in_incident?: boolean;
  field?: { key: string; value: string };
  text?: string;
  state?: "open" | "unacknowledged" | "mine" | "resolved" | "suppressed" | "all";
  min_severity?: Severity;
  integration_id?: string;
  lead?: string;
}
export type ViewSort = "updated" | "created" | "due" | "priority" | "severity";
export interface ViewInput {
  name: string;
  record: ViewRecord;
  shared?: boolean;
  filters: ViewFilters;
  columns?: string[];
  sort?: ViewSort;
}
export interface SavedView extends Required<Omit<ViewInput, "columns" | "sort">> {
  id: string;
  desk: string | null;
  columns: string[];
  sort: ViewSort;
  owner_id: string;
  owner_name: string;
  mine: boolean;
  updated_at: string;
}
export type ViewRow = Record<string, unknown> & { id: string; desk?: string; fields?: Record<string, unknown> };

export interface Reminder {
  id: string;
  note: string | null;
  due_at: string | null;
  created_at: string;
  fired_at: string | null;
  ticket_id: string | null;
  post_id: string | null;
  alert_id: string | null;
  incident_id: string | null;
  reference: string | null;
  subject: string | null;
  ticket_desk: string | null;
  alert_title: string | null;
  incident_title: string | null;
  channel_id: string | null;
  thread_id: string | null;
  channel_name: string | null;
  post_excerpt: string | null;
  /** False when what it is about can no longer be opened by this person. */
  accessible: boolean;
}
export interface ReminderTarget {
  ticket_id?: string;
  post_id?: string;
  alert_id?: string;
  incident_id?: string;
}

export interface CatchUp {
  title: string;
  sections: { heading: "FACTS" | "DECISIONS" | "OPEN QUESTIONS" | "NEXT ACTIONS"; points: { text: string; sources: number[]; unverified: boolean }[] }[];
  sources: { n: number; kind: "post" | "update" | "alert"; id: string; author: string; at: string; excerpt: string }[];
  unverified: number;
  based_on: { items: number };
}

export interface RulePreview {
  looked_at: number;
  matched: number;
  would: string[];
  every_request: boolean;
  examples: PreviewedRequest[];
  near_misses: PreviewedRequest[];
}
export interface PreviewedRequest {
  ticket_id: string;
  reference: string;
  subject: string;
  created_at: string;
  reasons: { holds: boolean; says: string }[];
}
export interface RuleVersion {
  version: number;
  snapshot: { name: string; enabled: boolean; mode: "test" | "live"; trigger: string; wait_hours: number | null; conditions: Record<string, string>; actions: { type: string }[] };
  note: string | null;
  saved_at: string;
  saved_by: string | null;
  applied: number;
}
export interface WhyHere {
  reference: string;
  now: { queue: string | null; owner: string | null };
  steps: { at: string; by: string | null; automatic: boolean; what: string }[];
  rules: {
    id: string;
    rule_id: string;
    name: string;
    version: number | null;
    at: string;
    outcome: "applied" | "would_apply" | "skipped_loop";
    because: string[];
    did: { says: string; done: boolean; why_not: string | null }[];
  }[];
}
export interface ArticleRevision {
  id: string;
  title: string;
  section: string | null;
  body: string;
  status: string;
  saved_at: string;
  saved_by: string | null;
}

const query = (values: Record<string, string | undefined>) =>
  Object.entries(values)
    .filter((entry): entry is [string, string] => Boolean(entry[1]))
    .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
    .join("&");

export const discovery = {
  search: (q: string, filters: SearchFilters = {}) => request<SearchResult>(`/v1/agent/workspace-search?${query({ q, ...filters })}`),

  views: () => request<{ views: SavedView[]; suggested: ViewInput[] }>("/v1/agent/views"),
  saveView: (id: string | null, view: ViewInput) => request<SavedView>(`/v1/agent/views${id ? `/${id}` : ""}`, { method: id ? "PUT" : "POST", body: view }),
  deleteView: (id: string) => request<void>(`/v1/agent/views/${id}`, { method: "DELETE" }),
  openView: (id: string) => request<{ view: SavedView; rows: ViewRow[]; total: number }>(`/v1/agent/views/${id}/results`),
  tryView: (view: Pick<ViewInput, "record" | "filters" | "sort">) => request<{ rows: ViewRow[]; total: number }>("/v1/agent/views/preview", { method: "POST", body: view }),

  reminders: () => request<{ reminders: Reminder[] }>("/v1/agent/reminders"),
  remind: (target: ReminderTarget, dueAt: string | null, note?: string | null) => request<{ id: string }>("/v1/agent/reminders", { method: "POST", body: { ...target, due_at: dueAt, note: note ?? null } }),
  changeReminder: (id: string, change: { done?: boolean; due_at?: string | null }) => request<void>(`/v1/agent/reminders/${id}`, { method: "PATCH", body: change }),
  snooze: (activityId: string, until: string) => request<{ id: string }>(`/v1/agent/activity/${activityId}/snooze`, { method: "POST", body: { until } }),

  catchUpThread: (postId: string) => request<CatchUp>(`/v1/agent/posts/${postId}/catch-up`, { method: "POST", body: {} }),
  catchUpIncident: (incidentId: string) => request<CatchUp>(`/v1/agent/incidents/${incidentId}/catch-up`, { method: "POST", body: {} }),
  articleFromThread: (postId: string, title?: string) => request<{ id: string; title: string }>(`/v1/agent/posts/${postId}/article`, { method: "POST", body: title ? { title } : {} }),
  articleFromRequest: (ticketId: string, title?: string) => request<{ id: string; title: string }>(`/v1/agent/tickets/${ticketId}/article`, { method: "POST", body: title ? { title } : {} }),
  reviewArticle: (articleId: string) => request<void>(`/v1/agent/articles/${articleId}/review`, { method: "POST", body: {} }),
  articleRevisions: (articleId: string) => request<{ revisions: ArticleRevision[] }>(`/v1/agent/articles/${articleId}/revisions`),

  previewRule: (rule: { conditions: object; actions: object[] }) => request<RulePreview>("/v1/admin/automations/preview", { method: "POST", body: rule }),
  ruleVersions: (ruleId: string) => request<{ versions: RuleVersion[] }>(`/v1/admin/automations/${ruleId}/versions`),
  rollbackRule: (ruleId: string, version: number) => request<unknown>(`/v1/admin/automations/${ruleId}/rollback`, { method: "POST", body: { version } }),
  why: (ticketId: string) => request<WhyHere>(`/v1/agent/tickets/${ticketId}/why`),
};

/** Times people actually choose when they say "not now". */
export function laterChoices(now = new Date()): { label: string; at: Date }[] {
  const at = (days: number, hour: number) => {
    const date = new Date(now);
    date.setDate(date.getDate() + days);
    date.setHours(hour, 0, 0, 0);
    return date;
  };
  const untilMonday = (8 - now.getDay()) % 7 || 7;
  return [
    { label: "In an hour", at: new Date(now.getTime() + 3_600_000) },
    ...(now.getHours() < 15 ? [{ label: "This afternoon, 4 pm", at: at(0, 16) }] : []),
    { label: "Tomorrow, 9 am", at: at(1, 9) },
    { label: "Next Monday, 9 am", at: at(untilMonday, 9) },
  ];
}
