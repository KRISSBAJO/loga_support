import { hashToken, type Tx } from "@logaxp/db";
import { DomainError } from "../lib/errors.ts";

// Customer ratings ("How did we do?"). A request is rated once, on a five-point
// scale, by its customer: from the link in the email that asks, or from the
// request in the help center. They may change their answer for 30 days after
// being asked. See migration 0058.

export const SCORE_LABELS = { 1: "Very bad", 2: "Bad", 3: "Okay", 4: "Good", 5: "Great" } as const;
export type Score = keyof typeof SCORE_LABELS;
/** How long after being asked a customer may still rate or change their rating. */
const OPEN_DAYS = 30;

export interface CustomerRating {
  reference: string;
  subject: string;
  score: Score | null;
  comment: string | null;
  rated_at: string | null;
  /** Whether a score can still be given or changed. */
  open: boolean;
}

const CUSTOMER_COLUMNS = `t.reference, t.subject, r.score, r.comment, r.rated_at,
  (now() < COALESCE(r.sent_at, r.asked_at) + make_interval(days => ${OPEN_DAYS}) AND t.purged_at IS NULL AND c.erased_at IS NULL) AS open`;

async function byToken(tx: Tx, token: string, lock = false) {
  const { rows } = await tx.query<CustomerRating & { id: string; ticket_id: string }>(
    `SELECT r.id, r.ticket_id, ${CUSTOMER_COLUMNS}
       FROM satisfaction_ratings r
       JOIN tickets t ON t.id = r.ticket_id
       JOIN contacts c ON c.id = r.contact_id
      WHERE r.token_hash = $1${lock ? " FOR UPDATE OF r" : ""}`,
    [hashToken(token)],
  );
  const found = rows[0];
  if (!found) throw new DomainError(404, "rating_not_found", "This link is not valid. It may have been mistyped.");
  return found;
}

const shown = ({ id: _id, ticket_id: _ticket, ...rating }: CustomerRating & { id: string; ticket_id: string }): CustomerRating => rating;

/** What the rating page shows for a link from the email. */
export async function ratingForLink(tx: Tx, token: string): Promise<CustomerRating> {
  return shown(await byToken(tx, token));
}

async function record(tx: Tx, found: CustomerRating & { id: string; ticket_id: string }, input: { score: Score; comment?: string | null | undefined }): Promise<CustomerRating> {
  if (!found.open) throw new DomainError(409, "rating_closed", "This request can no longer be rated.");
  const { rows } = await tx.query<{ score: Score; comment: string | null; rated_at: Date }>(
    `UPDATE satisfaction_ratings
        SET score = $2,
            comment = CASE WHEN $3::boolean THEN NULLIF(btrim($4), '') ELSE comment END,
            rated_at = now(), updated_at = now()
      WHERE id = $1
  RETURNING score, comment, rated_at`,
    [found.id, input.score, input.comment !== undefined, input.comment ?? null],
  );
  const saved = rows[0]!;
  // In the request's history, so an open desk refreshes and the timeline can show it.
  if (found.score !== input.score || input.comment !== undefined) {
    await tx.query(
      `INSERT INTO ticket_events (workspace_id, ticket_id, type, actor_type, data)
       SELECT workspace_id, id, 'ticket.rated', 'contact', $2 FROM tickets WHERE id = $1`,
      [found.ticket_id, JSON.stringify({ score: input.score, previous_score: found.score, has_comment: saved.comment !== null })],
    );
  }
  return { ...shown(found), score: saved.score, comment: saved.comment, rated_at: saved.rated_at.toISOString() };
}

/** A score, and a comment when one is given, from a link in the email. */
export async function rateByLink(tx: Tx, token: string, input: { score: Score; comment?: string | null | undefined }): Promise<CustomerRating> {
  return record(tx, await byToken(tx, token, true), input);
}

async function byRequest(tx: Tx, contactId: string, reference: string, lock = false) {
  const { rows } = await tx.query<CustomerRating & { id: string; ticket_id: string }>(
    `SELECT r.id, r.ticket_id, ${CUSTOMER_COLUMNS}
       FROM satisfaction_ratings r
       JOIN tickets t ON t.id = r.ticket_id
       JOIN contacts c ON c.id = r.contact_id
      WHERE t.reference = $1 AND r.contact_id = $2 AND t.status <> 'open'${lock ? " FOR UPDATE OF r" : ""}`,
    [reference, contactId],
  );
  return rows[0] ?? null;
}

/** For a signed-in customer's own resolved request: its rating, or null when it is not one we ask about. */
export async function ratingForRequest(tx: Tx, contactId: string, reference: string): Promise<CustomerRating | null> {
  const found = await byRequest(tx, contactId, reference);
  return found ? shown(found) : null;
}

export async function rateRequest(tx: Tx, contactId: string, reference: string, input: { score: Score; comment?: string | null | undefined }): Promise<CustomerRating> {
  const found = await byRequest(tx, contactId, reference, true);
  if (!found) throw new DomainError(404, "rating_not_found", "This request cannot be rated.");
  return record(tx, found, input);
}

export interface StaffRating {
  score: Score | null;
  label: string | null;
  comment: string | null;
  rated_at: string | null;
  asked_at: string;
  /** When the email asking went; null while it waits, or when it could not be sent. */
  sent_at: string | null;
  /** Who had the request, and its queue, when it was resolved: the rating counts for them. */
  agent: { id: string; name: string } | null;
  queue: { id: string; name: string } | null;
}

/** The rating of a request, for anyone on the desk who can open it. Null when the customer was never asked. */
export async function ratingForTicket(tx: Tx, ticketId: string): Promise<StaffRating | null> {
  const { rows } = await tx.query<{
    score: Score | null; comment: string | null; rated_at: Date | null; asked_at: Date; sent_at: Date | null;
    agent_id: string | null; agent_name: string | null; queue_id: string | null; queue_name: string | null;
  }>(
    `SELECT r.score, r.comment, r.rated_at, r.asked_at, r.sent_at,
            m.id AS agent_id, m.display_name AS agent_name, q.id AS queue_id, q.name AS queue_name
       FROM satisfaction_ratings r
       LEFT JOIN staff_memberships m ON m.id = r.assignee_id
       LEFT JOIN teams q ON q.id = r.team_id
      WHERE r.ticket_id = $1`,
    [ticketId],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    score: row.score,
    label: row.score ? SCORE_LABELS[row.score] : null,
    comment: row.comment,
    rated_at: row.rated_at?.toISOString() ?? null,
    asked_at: row.asked_at.toISOString(),
    sent_at: row.sent_at?.toISOString() ?? null,
    agent: row.agent_id ? { id: row.agent_id, name: row.agent_name ?? "" } : null,
    queue: row.queue_id ? { id: row.queue_id, name: row.queue_name ?? "" } : null,
  };
}

export async function ratingSettings(tx: Tx): Promise<{ ask_for_ratings: boolean }> {
  const { rows } = await tx.query<{ ask_for_ratings: boolean }>("SELECT ask_for_ratings FROM workspaces");
  return rows[0]!;
}

export async function setRatingSettings(tx: Tx, ask: boolean): Promise<{ ask_for_ratings: boolean }> {
  await tx.query("UPDATE workspaces SET ask_for_ratings = $1", [ask]);
  return { ask_for_ratings: ask };
}

/** The ratings given in a report's period, by when they were given. Within the reader's desk and visibility. */
export async function satisfactionReport(tx: Tx, range: { starts: Date; ends: Date; previous_starts: Date }) {
  const totals = await tx.query<{ asked: number; answered: number; good: number; bad: number; average: number | null; previous_answered: number; previous_good: number }>(
    `SELECT count(*) FILTER (WHERE sent_at >= $1 AND sent_at < $2)::int AS asked,
            count(*) FILTER (WHERE rated_at >= $1 AND rated_at < $2)::int AS answered,
            count(*) FILTER (WHERE rated_at >= $1 AND rated_at < $2 AND score >= 4)::int AS good,
            count(*) FILTER (WHERE rated_at >= $1 AND rated_at < $2 AND score <= 2)::int AS bad,
            round(avg(score) FILTER (WHERE rated_at >= $1 AND rated_at < $2), 2)::float8 AS average,
            count(*) FILTER (WHERE rated_at >= $3 AND rated_at < $1)::int AS previous_answered,
            count(*) FILTER (WHERE rated_at >= $3 AND rated_at < $1 AND score >= 4)::int AS previous_good
       FROM satisfaction_ratings
      WHERE (sent_at >= $3 AND sent_at < $2) OR (rated_at >= $3 AND rated_at < $2)`,
    [range.starts, range.ends, range.previous_starts],
  );
  const t = totals.rows[0]!;
  const percent = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : null);

  const scores = await tx.query<{ score: Score; ratings: number }>(
    `SELECT s.score, count(r.id)::int AS ratings
       FROM generate_series(1, 5) AS s(score)
       LEFT JOIN satisfaction_ratings r ON r.score = s.score AND r.rated_at >= $1 AND r.rated_at < $2
      GROUP BY s.score ORDER BY s.score`,
    [range.starts, range.ends],
  );
  const split = async (select: string, join: string) =>
    (
      await tx.query<{ id: string; name: string; ratings: number; good: number }>(
        `SELECT ${select}, count(*)::int AS ratings, count(*) FILTER (WHERE r.score >= 4)::int AS good
           FROM satisfaction_ratings r ${join}
          WHERE r.rated_at >= $1 AND r.rated_at < $2
          GROUP BY 1, 2
          ORDER BY ratings DESC, 2
          LIMIT 25`,
        [range.starts, range.ends],
      )
    ).rows.map((row) => ({ ...row, score: percent(row.good, row.ratings) }));
  const recent = await tx.query<{ ticket_id: string; reference: string; subject: string; score: Score; comment: string | null; rated_at: Date; agent: string | null }>(
    `SELECT t.id AS ticket_id, t.reference, t.subject, r.score, r.comment, r.rated_at, m.display_name AS agent
       FROM satisfaction_ratings r
       JOIN tickets t ON t.id = r.ticket_id
       LEFT JOIN staff_memberships m ON m.id = r.assignee_id
      WHERE r.rated_at >= $1 AND r.rated_at < $2
      ORDER BY (r.comment IS NOT NULL) DESC, r.rated_at DESC
      LIMIT 12`,
    [range.starts, range.ends],
  );

  return {
    asked: t.asked,
    answered: t.answered,
    /** Share of answers that were Good or Great, as a whole percent; null without answers. */
    score: percent(t.good, t.answered),
    previous_score: percent(t.previous_good, t.previous_answered),
    /** Share of the emails sent in the period that were answered. */
    response_rate: percent(t.answered, t.asked),
    average: t.average,
    good: t.good,
    bad: t.bad,
    by_score: scores.rows.map((row) => ({ score: row.score, label: SCORE_LABELS[row.score], ratings: row.ratings })),
    by_person: await split("m.id, m.display_name AS name", "JOIN staff_memberships m ON m.id = r.assignee_id"),
    by_queue: await split("q.id, q.name", "JOIN teams q ON q.id = r.team_id"),
    recent: recent.rows.map((row) => ({ ...row, label: SCORE_LABELS[row.score], rated_at: row.rated_at.toISOString() })),
  };
}
