-- Who is following a conversation.
--
-- Taking part in a thread follows it: whoever started it, and whoever has
-- answered. Someone can also choose to follow one they have not spoken in, or
-- to stop following one they have. The choice, once made, wins.

/** Everyone following the channel thread that hangs from this post. */
CREATE FUNCTION thread_followers(p_root bigint) RETURNS TABLE (membership_id uuid)
LANGUAGE sql STABLE
AS $$
  SELECT taking_part.membership_id
    FROM (
      SELECT p.author_membership_id AS membership_id FROM channel_posts p
       WHERE (p.id = p_root OR p.parent_id = p_root) AND p.author_membership_id IS NOT NULL AND p.deleted_at IS NULL
      UNION
      SELECT f.membership_id FROM thread_follows f WHERE f.post_id = p_root AND f.following
    ) AS taking_part
   WHERE NOT EXISTS (SELECT 1 FROM thread_follows f WHERE f.post_id = p_root AND f.membership_id = taking_part.membership_id AND NOT f.following)
$$;

CREATE FUNCTION follows_thread(p_membership_id uuid, p_root bigint) RETURNS boolean
LANGUAGE sql STABLE
AS $$ SELECT EXISTS (SELECT 1 FROM thread_followers(p_root) f WHERE f.membership_id = p_membership_id) $$;

/**
 * Everyone following the team's notes on a request: whoever has written a
 * note on it, and whoever chose to follow, less whoever chose to stop. The
 * request's owner is not here unless they have joined in: an owner hears
 * about their request in other ways.
 */
CREATE FUNCTION note_followers(p_ticket_id uuid) RETURNS TABLE (membership_id uuid)
LANGUAGE sql STABLE
AS $$
  SELECT taking_part.membership_id
    FROM (
      SELECT m.author_membership_id AS membership_id FROM messages m
       WHERE m.ticket_id = p_ticket_id AND m.visibility = 'internal' AND m.author_membership_id IS NOT NULL AND m.redacted_at IS NULL
      UNION
      SELECT f.membership_id FROM thread_follows f WHERE f.ticket_id = p_ticket_id AND f.following
    ) AS taking_part
   WHERE NOT EXISTS (SELECT 1 FROM thread_follows f WHERE f.ticket_id = p_ticket_id AND f.membership_id = taking_part.membership_id AND NOT f.following)
$$;

GRANT EXECUTE ON FUNCTION thread_followers(bigint), follows_thread(uuid, bigint), note_followers(uuid) TO logaxp_app;
