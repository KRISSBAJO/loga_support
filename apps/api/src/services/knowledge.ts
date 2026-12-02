import type { Tx } from "@logaxp/db";
import { DomainError } from "../lib/errors.ts";

// The knowledge base: articles the team writes for the people it supports.
// Every query here runs inside the caller's desk, so the customer help center
// and the employee portal each see only their own.

interface Actor {
  workspaceId: string;
  membershipId: string;
}

export interface ArticleInput {
  title: string;
  body: string;
  section?: string | null | undefined;
}

const notFound = () => new DomainError(404, "article_not_found", "That article does not exist.");

async function audit(tx: Tx, actor: Actor, action: string, articleId: string, data: object): Promise<void> {
  await tx.query(
    `INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data)
     VALUES ($1, 'staff', $2, $3, 'article', $4, $5)`,
    [actor.workspaceId, actor.membershipId, action, articleId, JSON.stringify(data)],
  );
}

/** "How do I get a refund?" becomes "how-do-i-get-a-refund". */
function slugify(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 70)
    .replace(/-+$/, "");
  return slug || "article";
}

// Words too common to say what a question is about. The search index keeps
// every word, so these are dropped from what is looked for instead.
const COMMON = new Set(
  "the and for but not you your our are was were has have had how what when where why who can cannot could would should did does with from this that there their them they its into about been being will just get got out off any all too very via per".split(" "),
);

/**
 * Turns what someone typed into a search: any of their meaningful words, each
 * matched from its start, best match first. Null when nothing useful was typed.
 */
function searchQuery(text: string): string | null {
  const words = [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])].filter((word) => !COMMON.has(word)).slice(0, 12);
  return words.length > 0 ? words.map((word) => `${word}:*`).join(" | ") : null;
}

const SUMMARY = `a.id, a.slug, a.title, a.section, a.status, a.published_at, a.created_at, a.updated_at, a.view_count,
  (SELECT count(*)::int FROM article_feedback f WHERE f.article_id = a.id AND f.helpful) AS helpful,
  (SELECT count(*)::int FROM article_feedback f WHERE f.article_id = a.id AND NOT f.helpful) AS unhelpful,
  (SELECT m.display_name FROM staff_memberships m WHERE m.id = a.updated_by) AS updated_by,
  a.needs_review, a.reviewed_at, (SELECT m.display_name FROM staff_memberships m WHERE m.id = a.reviewed_by) AS reviewed_by,
  (SELECT m.display_name FROM staff_memberships m WHERE m.id = a.created_by) AS drafted_by,
  a.source_post_id::text AS source_post_id, a.source_ticket_id,
  (SELECT p.channel_id FROM channel_posts p WHERE p.id = a.source_post_id) AS source_channel_id`;

/** Everything the team has written on this desk, drafts included. */
export async function listArticles(tx: Tx, search?: string) {
  const query = search ? searchQuery(search) : null;
  if (search && !query) return [];
  const { rows } = await tx.query(
    query
      ? `SELECT ${SUMMARY} FROM articles a WHERE a.search @@ to_tsquery('simple', $1)
          ORDER BY ts_rank(a.search, to_tsquery('simple', $1)) DESC, a.updated_at DESC LIMIT 200`
      : `SELECT ${SUMMARY} FROM articles a ORDER BY a.section NULLS LAST, a.title LIMIT 500`,
    query ? [query] : [],
  );
  return rows;
}

export async function getArticle(tx: Tx, id: string) {
  const { rows } = await tx.query(`SELECT ${SUMMARY}, a.body FROM articles a WHERE a.id = $1`, [id]);
  if (!rows[0]) throw notFound();
  return rows[0];
}

/** A new article starts as a draft: nobody outside the team can see it. */
export async function createArticle(tx: Tx, actor: Actor, input: ArticleInput) {
  const base = slugify(input.title);
  // The address must be free on this desk. A second "Refunds" becomes "refunds-2".
  const taken = await tx.query<{ slug: string }>("SELECT slug FROM articles WHERE slug = $1 OR slug LIKE $2", [base, `${base}-%`]);
  const used = new Set(taken.rows.map((row) => row.slug));
  let slug = base;
  for (let n = 2; used.has(slug); n += 1) slug = `${base}-${n}`;

  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO articles (workspace_id, slug, title, section, body, created_by, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $6) RETURNING id`,
    [actor.workspaceId, slug, input.title, input.section || null, input.body, actor.membershipId],
  );
  await audit(tx, actor, "article.created", rows[0]!.id, { title: input.title });
  return getArticle(tx, rows[0]!.id);
}

export async function updateArticle(
  tx: Tx,
  actor: Actor,
  id: string,
  changes: Partial<ArticleInput> & { status?: "draft" | "published" | undefined },
) {
  const current = await tx.query<{ status: string; body: string; title: string; section: string | null; needs_review: boolean; reviewed_at: Date | null }>(
    "SELECT status, title, body, section, needs_review, reviewed_at FROM articles WHERE id = $1 FOR UPDATE",
    [id],
  );
  const before = current.rows[0];
  if (!before) throw notFound();
  const publishing = changes.status === "published" && before.status !== "published";
  if (publishing && (changes.body ?? before.body).trim() === "") {
    throw new DomainError(422, "article_empty", "Write the article before publishing it.");
  }
  // Written from what the team said among themselves: a second person reads it before anyone outside can.
  if (publishing && before.needs_review && !before.reviewed_at) {
    throw new DomainError(422, "review_needed", "This article was drafted from an internal discussion. Someone other than its drafter must review it before it is published.");
  }
  // What it said before this change is kept.
  const rewritten = (changes.title !== undefined && changes.title !== before.title) || (changes.body !== undefined && changes.body !== before.body) || changes.section !== undefined || (changes.status !== undefined && changes.status !== before.status);
  if (rewritten) {
    await tx.query("INSERT INTO article_revisions (workspace_id, article_id, title, section, body, status, saved_by) VALUES ($1, $2, $3, $4, $5, $6, $7)", [
      actor.workspaceId, id, before.title, before.section, before.body, before.status, actor.membershipId,
    ]);
    // A change to the words after a review needs reading again.
    if (before.needs_review && before.reviewed_at && before.status !== "published" && (changes.body !== undefined && changes.body !== before.body)) {
      await tx.query("UPDATE articles SET reviewed_by = NULL, reviewed_at = NULL WHERE id = $1", [id]);
      if (changes.status === "published") throw new DomainError(422, "review_needed", "The words changed after the review. It needs reviewing again before it is published.");
    }
  }

  await tx.query(
    `UPDATE articles SET
            title = COALESCE($2, title),
            body = COALESCE($3, body),
            section = CASE WHEN $4 THEN $5 ELSE section END,
            status = COALESCE($6, status),
            published_at = CASE WHEN $6 = 'published' AND status <> 'published' THEN now()
                                WHEN $6 = 'draft' THEN NULL ELSE published_at END,
            updated_by = $7, updated_at = now()
      WHERE id = $1`,
    [id, changes.title ?? null, changes.body ?? null, changes.section !== undefined, changes.section || null, changes.status ?? null, actor.membershipId],
  );
  if (changes.status && changes.status !== before.status) {
    await audit(tx, actor, changes.status === "published" ? "article.published" : "article.unpublished", id, { title: changes.title ?? before.title });
  }
  return getArticle(tx, id);
}

export async function deleteArticle(tx: Tx, actor: Actor, id: string): Promise<void> {
  const removed = await tx.query<{ title: string }>("DELETE FROM articles WHERE id = $1 RETURNING title", [id]);
  if (!removed.rows[0]) throw notFound();
  await audit(tx, actor, "article.deleted", id, { title: removed.rows[0].title });
}

// ---- What a portal reads: published articles only. ----

const excerpt = `left(regexp_replace(regexp_replace(a.body, '[#*\`>_\\[\\]]', '', 'g'), '\\s+', ' ', 'g'), 180)`;

/** Only articles intentionally published for the calling application. */
export async function applicationFaq(tx: Tx, applicationId: string) {
  const { rows } = await tx.query<{ slug: string; title: string; body: string }>(
    `SELECT a.slug, a.title, a.body FROM articles a
       JOIN applications app ON app.workspace_id = a.workspace_id AND app.id = $1
      WHERE a.desk = 'customer' AND a.status = 'published'
        AND lower(a.section) = lower(app.slug::text || ' FAQs')
      ORDER BY a.title, a.slug LIMIT 30`,
    [applicationId],
  );
  return rows;
}

/** Published articles on this portal's desk; with a search, the closest matches first. */
export async function publishedArticles(tx: Tx, search?: string, limit = 100) {
  const query = search ? searchQuery(search) : null;
  if (search && !query) return [];
  const { rows } = await tx.query<{ slug: string; title: string; section: string | null; excerpt: string }>(
    query
      ? `SELECT a.slug, a.title, a.section, ${excerpt} AS excerpt FROM articles a
          WHERE a.status = 'published' AND a.search @@ to_tsquery('simple', $1)
          ORDER BY ts_rank(a.search, to_tsquery('simple', $1)) DESC, a.title LIMIT $2`
      : `SELECT a.slug, a.title, a.section, ${excerpt} AS excerpt FROM articles a
          WHERE a.status = 'published' ORDER BY a.section NULLS LAST, a.title LIMIT $1`,
    query ? [query, limit] : [limit],
  );
  return rows;
}

/** One published article, as a signed-in reader sees it. Reading it is counted. */
export async function readArticle(tx: Tx, contactId: string, slug: string) {
  const { rows } = await tx.query<{ id: string; slug: string; title: string; section: string | null; body: string; updated_at: Date }>(
    `UPDATE articles SET view_count = view_count + 1 WHERE slug = $1 AND status = 'published'
     RETURNING id, slug, title, section, body, updated_at`,
    [slug],
  );
  const article = rows[0];
  if (!article) throw notFound();
  const mine = await tx.query<{ helpful: boolean }>("SELECT helpful FROM article_feedback WHERE article_id = $1 AND contact_id = $2", [article.id, contactId]);
  const { id: _id, ...shown } = article;
  return { ...shown, your_feedback: mine.rows[0]?.helpful ?? null };
}

/** "Did this help?" One answer for each reader; answering again changes it. */
export async function rateArticle(tx: Tx, reader: { workspaceId: string; contactId: string }, slug: string, helpful: boolean): Promise<void> {
  const article = await tx.query<{ id: string }>("SELECT id FROM articles WHERE slug = $1 AND status = 'published'", [slug]);
  if (!article.rows[0]) throw notFound();
  await tx.query(
    `INSERT INTO article_feedback (workspace_id, article_id, contact_id, helpful) VALUES ($1, $2, $3, $4)
     ON CONFLICT (workspace_id, article_id, contact_id) DO UPDATE SET helpful = EXCLUDED.helpful, created_at = now()`,
    [reader.workspaceId, article.rows[0].id, reader.contactId, helpful],
  );
}

// ---- For AI drafts: what the team has already written about a question. ----

const MAX_ARTICLE_CHARS = 4_000;

/** The published articles on this desk closest to some text, with their text cut to a size a prompt can carry. */
export async function articlesAbout(tx: Tx, text: string, limit = 3) {
  const query = searchQuery(text);
  if (!query) return [];
  const { rows } = await tx.query<{ slug: string; title: string; body: string }>(
    `SELECT a.slug, a.title, left(a.body, $3) AS body FROM articles a
      WHERE a.status = 'published' AND a.search @@ to_tsquery('simple', $1)
      ORDER BY ts_rank(a.search, to_tsquery('simple', $1)) DESC, a.title LIMIT $2`,
    [query, limit, MAX_ARTICLE_CHARS],
  );
  return rows;
}

/** Notes that a request asked something no article answers. One entry for each request. */
export async function recordGap(tx: Tx, workspaceId: string, ticketId: string, question: string): Promise<void> {
  await tx.query(
    `INSERT INTO knowledge_gaps (workspace_id, ticket_id, question) VALUES ($1, $2, $3)
     ON CONFLICT (workspace_id, ticket_id) DO UPDATE SET question = EXCLUDED.question, created_at = now()`,
    [workspaceId, ticketId, question],
  );
}

/** Questions without an article, newest first, each with the request it came from. */
export async function listGaps(tx: Tx) {
  const { rows } = await tx.query<{ id: string; question: string; created_at: Date; ticket_id: string; reference: string }>(
    `SELECT g.id, g.question, g.created_at, g.ticket_id, t.reference
       FROM knowledge_gaps g JOIN tickets t ON t.id = g.ticket_id
      ORDER BY g.created_at DESC LIMIT 50`,
  );
  return rows;
}

/** Someone has written the article, or decided it is not needed. */
export async function dismissGap(tx: Tx, id: string): Promise<void> {
  const removed = await tx.query("DELETE FROM knowledge_gaps WHERE id = $1", [id]);
  if (removed.rowCount === 0) throw new DomainError(404, "gap_not_found", "That entry no longer exists.");
}
