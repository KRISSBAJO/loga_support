import { withWorkspace, type Pool, type Tx } from "@logaxp/db";
import { records, withoutMentionMarkup, type Viewer } from "./channels.ts";

// The Activity inbox: what needs one person's attention. A mention, an answer
// in a conversation they are part of, a request handed to them, a reply that
// is about to be late.
//
// A line holds only pointers. The words beside it (a request's title, the
// start of a note) are read from the record each time the inbox is opened,
// as that person. If they can no longer see the record, the line says so and
// shows nothing of it.

export type ActivityFilter = "all" | "unread" | "mentions" | "assigned";

interface Row {
  id: string;
  kind: "mention" | "reply" | "assigned" | "escalation" | "reminder";
  /** What the person wrote to themselves, on a reminder. */
  note: string | null;
  events: number;
  actors: string[];
  read_at: Date | null;
  updated_at: Date;
  ticket_id: string | null;
  message_id: string | null;
  channel_id: string | null;
  post_id: string | null;
  // Read as this person: null when the channel or the post is no longer theirs to read.
  channel_name: string | null;
  channel_kind: string | null;
  thread_id: string | null;
  post_excerpt: string | null;
  post_visible: boolean;
  alert_id: string | null;
  // Read as this person: null when the alert is in a private channel that is no longer theirs.
  alert_title: string | null;
  alert_status: string | null;
  alert_severity: string | null;
  incident_id: string | null;
}

const excerpt = (text: string | null) => (text ? withoutMentionMarkup(text).replace(/\s+/g, " ").slice(0, 200) : null);

export async function listActivity(pool: Pool, viewer: Viewer, options: { filter?: ActivityFilter | undefined; before?: string | undefined; limit?: number | undefined } = {}) {
  const limit = Math.min(100, Math.max(1, options.limit ?? 40));
  const filter = options.filter ?? "all";
  const { rows, names } = await withWorkspace(pool, viewer.workspaceId, async (tx) => {
    const found = await tx.query<Row>(
      `SELECT a.id::text AS id, a.kind, a.note, a.events, a.actors, a.read_at, a.updated_at, a.ticket_id, a.message_id, a.channel_id, a.post_id::text AS post_id,
              channel_label(c.id, $1) AS channel_name, c.kind AS channel_kind, COALESCE(p.parent_id, p.id)::text AS thread_id,
              CASE WHEN p.deleted_at IS NULL THEN left(p.body, 400) END AS post_excerpt, (p.id IS NOT NULL) AS post_visible,
              a.alert_id, al.title AS alert_title, al.status AS alert_status, al.severity AS alert_severity, a.incident_id
         FROM activity_items a
         LEFT JOIN channels c ON c.id = a.channel_id
         LEFT JOIN channel_posts p ON p.id = a.post_id
         LEFT JOIN alerts al ON al.id = a.alert_id
        WHERE a.membership_id = $1
          AND ($2::bigint IS NULL OR a.id < $2)
          AND ($3 <> 'unread' OR a.read_at IS NULL)
          AND ($3 <> 'mentions' OR a.kind = 'mention')
          AND ($3 <> 'assigned' OR a.kind IN ('assigned', 'escalation'))
        ORDER BY a.updated_at DESC, a.id DESC
        LIMIT $4`,
      [viewer.membershipId, options.before ?? null, filter, limit + 1],
    );
    const people = await tx.query<{ id: string; display_name: string }>("SELECT id, display_name FROM staff_memberships WHERE id = ANY ($1::uuid[])", [
      [...new Set(found.rows.flatMap((row) => row.actors))],
    ]);
    return { rows: found.rows, names: new Map(people.rows.map((person) => [person.id, person.display_name])) };
  });

  // Requests and notes: asked of the whole workspace and narrowed to this person, so a
  // request on a desk they work is found whichever desk they are in now.
  const ticketIds = [...new Set(rows.map((row) => row.ticket_id).filter((id): id is string => id !== null))];
  const tickets = new Map<string, { reference: string; subject: string; desk: string }>();
  const notes = new Map<string, string | null>();
  if (ticketIds.length > 0) {
    await withWorkspace(
      pool,
      viewer.workspaceId,
      async (tx) => {
        const seen = await tx.query<{ id: string; reference: string; subject: string; desk: string }>(
          "SELECT t.id, t.reference, t.subject, t.desk FROM tickets t WHERE t.id = ANY ($1::uuid[]) AND staff_can_see($2, t.desk, t.service_id, t.confidential)",
          [ticketIds, viewer.membershipId],
        );
        for (const ticket of seen.rows) tickets.set(ticket.id, ticket);
        const bodies = await tx.query<{ id: string; body: string | null }>(
          "SELECT m.id, left(m.body, 400) AS body FROM messages m WHERE m.id = ANY ($1::uuid[]) AND m.ticket_id = ANY ($2::uuid[])",
          [rows.map((row) => row.message_id).filter((id): id is string => id !== null), [...tickets.keys()]],
        );
        for (const note of bodies.rows) notes.set(note.id, note.body);
      },
      { unscoped: true },
    );
  }

  const incidents = await records(pool, viewer, [], [...new Set(rows.map((row) => row.incident_id).filter((id): id is string => id !== null))]);

  const items = rows.slice(0, limit).map((row) => {
    if (row.alert_id) {
      // An alert, handed to this person or left with nobody on it. It leads to the alert itself.
      const accessible = row.alert_title !== null;
      return {
        id: row.id, kind: row.kind, events: row.events, actors: [...row.actors].reverse().map((id) => names.get(id) ?? "Someone"), read: row.read_at !== null, updated_at: row.updated_at, accessible,
        where: accessible ? { type: "alert" as const, alert_id: row.alert_id, title: row.alert_title!, status: row.alert_status!, severity: row.alert_severity! } : null,
        note: row.note,
        excerpt: null,
      };
    }
    if (row.incident_id && !row.channel_id && !row.ticket_id) {
      const incident = incidents.get(row.incident_id);
      const accessible = incident?.visible === true && incident.type === "incident";
      return {
        id: row.id, kind: row.kind, events: row.events, actors: [...row.actors].reverse().map((id) => names.get(id) ?? "Someone"), read: row.read_at !== null, updated_at: row.updated_at, accessible,
        where: accessible ? { type: "incident" as const, incident_id: row.incident_id, title: incident.title, status: incident.status, desk: incident.desk } : null,
        note: row.note,
        excerpt: null,
      };
    }
    const ticket = row.ticket_id ? tickets.get(row.ticket_id) : undefined;
    const inChannel = row.channel_id !== null;
    const accessible = inChannel ? row.channel_name !== null && (row.post_id === null || row.post_visible) : row.ticket_id === null || ticket !== undefined;
    return {
      id: row.id,
      kind: row.kind,
      events: row.events,
      // Most recent first, for "Amaka and 2 others".
      actors: [...row.actors].reverse().map((id) => names.get(id) ?? "Someone"),
      read: row.read_at !== null,
      updated_at: row.updated_at,
      accessible,
      where: !accessible
        ? null
        : inChannel
          ? { type: "channel" as const, channel_id: row.channel_id!, channel_name: row.channel_name!, direct: row.channel_kind === "direct", post_id: row.post_id, thread_id: row.thread_id }
          : { type: "ticket" as const, ticket_id: row.ticket_id!, reference: ticket!.reference, subject: ticket!.subject, desk: ticket!.desk, message_id: row.message_id },
      note: row.note,
      excerpt: !accessible ? null : inChannel ? excerpt(row.post_excerpt) : excerpt(row.message_id ? (notes.get(row.message_id) ?? null) : null),
    };
  });
  return { items, next: rows.length > limit ? rows[limit - 1]!.id : null };
}

export async function unreadActivity(tx: Tx, viewer: Viewer): Promise<number> {
  const { rows } = await tx.query<{ n: number }>("SELECT count(*)::int AS n FROM activity_items WHERE membership_id = $1 AND read_at IS NULL", [viewer.membershipId]);
  return rows[0]!.n;
}

/**
 * Marks lines read: the ones named, everything, or everything about one
 * request or one thread (which is what opening it does). Read on one device
 * is read on all of them: the state is this, not anything the browser keeps.
 */
export async function markActivityRead(
  tx: Tx,
  viewer: Viewer,
  what: { ids?: string[] | undefined; all?: boolean | undefined; ticketId?: string | undefined; threadId?: string | undefined; unread?: boolean | undefined },
): Promise<number> {
  const updated = await tx.query(
    `UPDATE activity_items a SET read_at = CASE WHEN $6 THEN NULL ELSE now() END
      WHERE a.membership_id = $1 AND (a.read_at IS NULL) <> $6
        -- A conversation has one unread line: an older one is not marked unread beside it.
        AND (NOT $6 OR NOT EXISTS (SELECT 1 FROM activity_items o WHERE o.membership_id = a.membership_id AND o.group_key = a.group_key AND o.read_at IS NULL))
        AND ($2::boolean
             OR a.id = ANY ($3::bigint[])
             OR ($4::uuid IS NOT NULL AND a.ticket_id = $4)
             OR ($5::bigint IS NOT NULL AND a.post_id IN (SELECT p.id FROM channel_posts p WHERE p.id = $5 OR p.parent_id = $5)))`,
    [viewer.membershipId, what.all === true, what.ids ?? [], what.ticketId ?? null, what.threadId ?? null, what.unread === true],
  );
  return updated.rowCount ?? 0;
}
