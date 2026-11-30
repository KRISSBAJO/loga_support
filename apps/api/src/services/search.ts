import type { Tx } from "@logaxp/db";
import { withoutMentionMarkup, type Viewer } from "./channels.ts";

// Workspace search: one box over requests, their conversations, channels,
// incidents, alerts, articles and files.
//
// Every query here runs as the person searching, inside their desk, so the
// database applies the same rules as everywhere else. What they could not
// open they do not find: not as a result, not as a snippet, not in a count.
// Requests, incidents and articles belong to a desk and are searched in the
// desk the person is working in; channels and alerts belong to the workspace.

export const SEARCH_TYPES = ["requests", "conversations", "channels", "incidents", "alerts", "articles", "files"] as const;
export type SearchType = (typeof SEARCH_TYPES)[number];

export interface SearchInput {
  q: string;
  /** One kind of record, or all of them. */
  type?: SearchType | undefined;
  team_id?: string | undefined;
  author_id?: string | undefined;
  /** Open or resolved, for whatever has such a thing. */
  status?: "open" | "resolved" | undefined;
  /** A connected app: the alerts it raised and the messages it posted. */
  app_id?: string | undefined;
  from?: Date | undefined;
  to?: Date | undefined;
}

export interface SearchHit {
  type: SearchType;
  id: string;
  title: string;
  /** The words around the match, with what was matched between « and ». */
  snippet: string | null;
  /** A second line: who, where, in what state. */
  context: string;
  at: Date;
  /** What to open, and where in it. */
  open:
    | { kind: "request"; ticket_id: string; desk: string; message_id?: string }
    | { kind: "thread"; channel_id: string; thread_id: string; post_id: string }
    | { kind: "incident"; incident_id: string }
    | { kind: "alert"; alert_id: string }
    | { kind: "article"; article_id: string };
}

/** The words either side of the first match, on one line. */
export function snippetOf(text: string | null, q: string, width = 70): string | null {
  if (!text) return null;
  const flat = withoutMentionMarkup(text).replace(/\s+/g, " ").trim();
  const at = flat.toLowerCase().indexOf(q.toLowerCase());
  if (at < 0) return flat.slice(0, width * 2) + (flat.length > width * 2 ? "…" : "");
  const start = Math.max(0, at - width);
  const end = Math.min(flat.length, at + q.length + width);
  return `${start > 0 ? "…" : ""}${flat.slice(start, at)}«${flat.slice(at, at + q.length)}»${flat.slice(at + q.length, end)}${end < flat.length ? "…" : ""}`;
}

const like = (q: string) => `%${q.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;

interface Found {
  hits: SearchHit[];
  count: number;
}
type Finder = (tx: Tx, viewer: Viewer, input: SearchInput, limit: number) => Promise<Found>;

/** Runs one kind's query. Each row carries the whole count beside it, so a page and its total come from the same reading. */
async function run<Row extends { total: number }>(tx: Tx, sql: string, values: unknown[], toHit: (row: Row) => SearchHit): Promise<Found> {
  const { rows } = await tx.query<Row>(sql, values);
  return { hits: rows.map(toHit), count: rows[0]?.total ?? 0 };
}

const FINDERS: Record<SearchType, Finder> = {
  requests: (tx, _viewer, input, limit) => {
    // Who wrote something is a question about a message, not about a request.
    if (input.author_id || input.app_id) return Promise.resolve({ hits: [], count: 0 });
    return run<{ id: string; reference: string; subject: string; status: string; desk: string; team: string | null; customer: string | null; updated_at: Date; total: number }>(
      tx,
      `SELECT t.id, t.reference, t.subject, t.status, t.desk, tm.name AS team, c.display_name AS customer, t.updated_at, count(*) OVER ()::int AS total
         FROM tickets t
         JOIN contacts c ON c.workspace_id = t.workspace_id AND c.id = t.contact_id
         LEFT JOIN teams tm ON tm.id = t.team_id
        WHERE (t.subject ILIKE $1 OR t.reference ILIKE $1 OR c.display_name ILIKE $1)
          AND ($2::uuid IS NULL OR t.team_id = $2)
          AND ($3::text IS NULL OR ($3 = 'open') = (t.status = 'open'))
          AND ($4::timestamptz IS NULL OR t.created_at >= $4) AND ($5::timestamptz IS NULL OR t.created_at < $5)
        ORDER BY t.updated_at DESC LIMIT $6`,
      [like(input.q), input.team_id ?? null, input.status ?? null, input.from ?? null, input.to ?? null, limit],
      (row) => ({
        type: "requests",
        id: row.id,
        title: `${row.reference} · ${row.subject}`,
        snippet: null,
        context: [row.customer, row.team, row.status].filter(Boolean).join(" · "),
        at: row.updated_at,
        open: { kind: "request", ticket_id: row.id, desk: row.desk },
      }),
    );
  },

  conversations: (tx, _viewer, input, limit) => {
    if (input.app_id) return Promise.resolve({ hits: [], count: 0 });
    return run<{ id: string; ticket_id: string; reference: string; subject: string; desk: string; body: string; visibility: string; author: string | null; created_at: Date; total: number }>(
      tx,
      `SELECT m.id, t.id AS ticket_id, t.reference, t.subject, t.desk, m.body, m.visibility, m.created_at,
              COALESCE(a.display_name, c.display_name) AS author, count(*) OVER ()::int AS total
         FROM messages m
         JOIN tickets t ON t.id = m.ticket_id
         LEFT JOIN staff_memberships a ON a.id = m.author_membership_id
         LEFT JOIN contacts c ON c.workspace_id = m.workspace_id AND c.id = m.author_contact_id
        WHERE m.body ILIKE $1 AND m.redacted_at IS NULL
          AND ($2::uuid IS NULL OR t.team_id = $2)
          AND ($3::uuid IS NULL OR m.author_membership_id = $3)
          AND ($4::text IS NULL OR ($4 = 'open') = (t.status = 'open'))
          AND ($5::timestamptz IS NULL OR m.created_at >= $5) AND ($6::timestamptz IS NULL OR m.created_at < $6)
        ORDER BY m.created_at DESC LIMIT $7`,
      [like(input.q), input.team_id ?? null, input.author_id ?? null, input.status ?? null, input.from ?? null, input.to ?? null, limit],
      (row) => ({
        type: "conversations",
        id: row.id,
        title: `${row.reference} · ${row.subject}`,
        snippet: snippetOf(row.body, input.q),
        context: `${row.author ?? "System"} · ${row.visibility === "internal" ? "team-only note" : "reply"}`,
        at: row.created_at,
        open: { kind: "request", ticket_id: row.ticket_id, desk: row.desk, message_id: row.id },
      }),
    );
  },

  channels: (tx, _viewer, input, limit) => {
    if (input.status) return Promise.resolve({ hits: [], count: 0 });
    return run<{ id: string; thread_id: string; channel_id: string; channel: string; body: string; author: string | null; app: string | null; created_at: Date; total: number }>(
      tx,
      `SELECT p.id::text AS id, COALESCE(p.parent_id, p.id)::text AS thread_id, c.id AS channel_id, c.name AS channel, p.body, p.created_at,
              a.display_name AS author, g.name AS app, count(*) OVER ()::int AS total
         FROM channel_posts p
         JOIN channels c ON c.id = p.channel_id
         LEFT JOIN staff_memberships a ON a.id = p.author_membership_id
         LEFT JOIN integrations g ON g.id = p.integration_id
        WHERE p.deleted_at IS NULL AND p.body ILIKE $1
          AND ($2::uuid IS NULL OR c.team_id = $2)
          AND ($3::uuid IS NULL OR p.author_membership_id = $3)
          AND ($4::uuid IS NULL OR p.integration_id = $4)
          AND ($5::timestamptz IS NULL OR p.created_at >= $5) AND ($6::timestamptz IS NULL OR p.created_at < $6)
        ORDER BY p.id DESC LIMIT $7`,
      [like(input.q), input.team_id ?? null, input.author_id ?? null, input.app_id ?? null, input.from ?? null, input.to ?? null, limit],
      (row) => ({
        type: "channels",
        id: row.id,
        title: `#${row.channel}`,
        snippet: snippetOf(row.body, input.q),
        context: row.author ?? (row.app ? `${row.app} (app)` : "Someone"),
        at: row.created_at,
        open: { kind: "thread", channel_id: row.channel_id, thread_id: row.thread_id, post_id: row.id },
      }),
    );
  },

  incidents: (tx, _viewer, input, limit) => {
    if (input.team_id || input.app_id) return Promise.resolve({ hits: [], count: 0 });
    return run<{ id: string; title: string; summary: string | null; status: string; lead: string | null; updated_at: Date; total: number }>(
      tx,
      `SELECT i.id, i.title, i.summary, i.status, l.display_name AS lead, i.updated_at, count(*) OVER ()::int AS total
         FROM incidents i LEFT JOIN staff_memberships l ON l.id = i.lead_id
        WHERE (i.title ILIKE $1 OR i.summary ILIKE $1
               OR EXISTS (SELECT 1 FROM incident_updates u WHERE u.incident_id = i.id AND u.body ILIKE $1))
          AND ($2::uuid IS NULL OR i.created_by = $2 OR i.lead_id = $2)
          AND ($3::text IS NULL OR ($3 = 'resolved') = (i.status = 'resolved'))
          AND ($4::timestamptz IS NULL OR i.created_at >= $4) AND ($5::timestamptz IS NULL OR i.created_at < $5)
        ORDER BY i.updated_at DESC LIMIT $6`,
      [like(input.q), input.author_id ?? null, input.status ?? null, input.from ?? null, input.to ?? null, limit],
      (row) => ({
        type: "incidents",
        id: row.id,
        title: row.title,
        snippet: snippetOf(row.summary, input.q),
        context: [row.status, row.lead ? `lead ${row.lead}` : null].filter(Boolean).join(" · "),
        at: row.updated_at,
        open: { kind: "incident", incident_id: row.id },
      }),
    );
  },

  alerts: (tx, _viewer, input, limit) => {
    if (input.author_id) return Promise.resolve({ hits: [], count: 0 });
    return run<{ id: string; title: string; status: string; severity: string; service: string | null; app: string; fired_at: Date; total: number }>(
      tx,
      `SELECT a.id, a.title, a.status, a.severity, a.service, i.name AS app, a.fired_at, count(*) OVER ()::int AS total
         FROM alerts a JOIN integrations i ON i.id = a.integration_id LEFT JOIN channels c ON c.id = a.channel_id
        WHERE (a.title ILIKE $1 OR a.service ILIKE $1 OR a.labels::text ILIKE $1)
          AND ($2::uuid IS NULL OR c.team_id = $2)
          AND ($3::uuid IS NULL OR a.integration_id = $3)
          AND ($4::text IS NULL OR ($4 = 'resolved') = (a.status = 'resolved'))
          AND ($5::timestamptz IS NULL OR a.fired_at >= $5) AND ($6::timestamptz IS NULL OR a.fired_at < $6)
        ORDER BY a.fired_at DESC LIMIT $7`,
      [like(input.q), input.team_id ?? null, input.app_id ?? null, input.status ?? null, input.from ?? null, input.to ?? null, limit],
      (row) => ({
        type: "alerts",
        id: row.id,
        title: row.title,
        snippet: null,
        context: [row.app, row.severity, row.status, row.service].filter(Boolean).join(" · "),
        at: row.fired_at,
        open: { kind: "alert", alert_id: row.id },
      }),
    );
  },

  articles: (tx, _viewer, input, limit) => {
    if (input.team_id || input.app_id || input.status) return Promise.resolve({ hits: [], count: 0 });
    return run<{ id: string; title: string; body: string; status: string; section: string | null; updated_at: Date; total: number }>(
      tx,
      `SELECT a.id, a.title, a.body, a.status, a.section, a.updated_at, count(*) OVER ()::int AS total
         FROM articles a
        WHERE (a.title ILIKE $1 OR a.body ILIKE $1)
          AND ($2::uuid IS NULL OR a.created_by = $2 OR a.updated_by = $2)
          AND ($3::timestamptz IS NULL OR a.updated_at >= $3) AND ($4::timestamptz IS NULL OR a.updated_at < $4)
        ORDER BY a.updated_at DESC LIMIT $5`,
      [like(input.q), input.author_id ?? null, input.from ?? null, input.to ?? null, limit],
      (row) => ({
        type: "articles",
        id: row.id,
        title: row.title,
        snippet: snippetOf(row.body, input.q),
        context: [row.section, row.status === "published" ? "published" : "draft"].filter(Boolean).join(" · "),
        at: row.updated_at,
        open: { kind: "article", article_id: row.id },
      }),
    );
  },

  files: (tx, _viewer, input, limit) => {
    if (input.app_id) return Promise.resolve({ hits: [], count: 0 });
    return run<{ id: string; filename: string; ticket_id: string; message_id: string; reference: string; subject: string; desk: string; size_bytes: number; created_at: Date; total: number }>(
      tx,
      `SELECT f.id, f.filename, t.id AS ticket_id, f.message_id, t.reference, t.subject, t.desk, f.size_bytes, f.created_at, count(*) OVER ()::int AS total
         FROM attachments f JOIN tickets t ON t.id = f.ticket_id
        WHERE f.filename ILIKE $1 AND f.scan_status = 'clean'
          AND ($2::uuid IS NULL OR t.team_id = $2)
          AND ($3::uuid IS NULL OR f.uploaded_by_membership_id = $3)
          AND ($4::text IS NULL OR ($4 = 'open') = (t.status = 'open'))
          AND ($5::timestamptz IS NULL OR f.created_at >= $5) AND ($6::timestamptz IS NULL OR f.created_at < $6)
        ORDER BY f.created_at DESC LIMIT $7`,
      [like(input.q), input.team_id ?? null, input.author_id ?? null, input.status ?? null, input.from ?? null, input.to ?? null, limit],
      (row) => ({
        type: "files",
        id: row.id,
        title: row.filename,
        snippet: null,
        context: `${row.reference} · ${row.subject} · ${Math.max(1, Math.round(row.size_bytes / 1024))} KB`,
        at: row.created_at,
        open: { kind: "request", ticket_id: row.ticket_id, desk: row.desk, message_id: row.message_id },
      }),
    );
  },
};

/**
 * Searches everything, or one kind. Asked for everything, each kind gives its
 * first few and how many more there are; asked for one, it gives a full page.
 */
export async function searchWorkspace(tx: Tx, viewer: Viewer, input: SearchInput) {
  const kinds = input.type ? [input.type] : SEARCH_TYPES;
  const limit = input.type ? 40 : 6;
  const results: SearchHit[] = [];
  const counts = {} as Record<SearchType, number>;
  for (const kind of kinds) {
    const found = await FINDERS[kind](tx, viewer, input, limit);
    results.push(...found.hits);
    counts[kind] = found.count;
  }
  return { results, counts, total: Object.values(counts).reduce((sum, count) => sum + count, 0) };
}
