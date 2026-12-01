-- Reactions on posts, and direct messages.
--
-- A reaction is one emoji from one person on one post: a quick "seen it",
-- "thanks" or "on it" without a reply. Anyone who can read the post can react.
--
-- A direct message is a private conversation between two people, or a small
-- group, outside any channel. It is a channel of its own kind, so posts,
-- threads, unread counts, pins and search all work as they do in channels.
-- It has no name anyone chose: it is shown as the other people's names, and
-- the same people always come back to the same conversation.

CREATE TABLE post_reactions (
  workspace_id   uuid NOT NULL REFERENCES workspaces (id),
  post_id        bigint NOT NULL REFERENCES channel_posts (id) ON DELETE CASCADE,
  membership_id  uuid NOT NULL,
  emoji          text NOT NULL CHECK (char_length(emoji) BETWEEN 1 AND 16),
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, membership_id, emoji),
  FOREIGN KEY (workspace_id, membership_id) REFERENCES staff_memberships (workspace_id, id)
);
CREATE INDEX post_reactions_post_idx ON post_reactions (post_id, created_at);

-- Seen by whoever can read the post. Each person adds and takes away only their own.
ALTER TABLE post_reactions ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON post_reactions
  USING (workspace_id = current_workspace_id()
         AND (current_staff_id() IS NULL OR EXISTS (SELECT 1 FROM channel_posts p WHERE p.id = post_reactions.post_id)))
  WITH CHECK (workspace_id = current_workspace_id()
              AND (current_staff_id() IS NULL
                   OR (membership_id = current_staff_id() AND EXISTS (SELECT 1 FROM channel_posts p WHERE p.id = post_reactions.post_id))));
ALTER TABLE post_reactions FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, DELETE ON post_reactions TO logaxp_app;

ALTER TABLE channels
  DROP CONSTRAINT channels_kind_check,
  ADD CONSTRAINT channels_kind_check CHECK (kind IN ('team', 'cross', 'incident', 'direct')),
  -- A direct conversation is only ever for the people in it.
  ADD CONSTRAINT channels_direct_private CHECK (kind <> 'direct' OR visibility = 'private');

/** What a channel is called to one person: its name, or for a direct conversation the other people in it. */
CREATE FUNCTION channel_label(p_channel_id uuid, p_viewer uuid) RETURNS text
LANGUAGE sql STABLE
AS $$
  SELECT CASE WHEN c.kind = 'direct'
              THEN COALESCE((SELECT string_agg(m.display_name, ', ' ORDER BY lower(m.display_name))
                               FROM channel_members n JOIN staff_memberships m ON m.id = n.membership_id
                              WHERE n.channel_id = c.id AND n.membership_id IS DISTINCT FROM p_viewer), 'Just you')
              ELSE c.name END
    FROM channels c WHERE c.id = p_channel_id
$$;
GRANT EXECUTE ON FUNCTION channel_label(uuid, uuid) TO logaxp_app;

-- A reaction shows up on open desks as it happens, like a new post.
CREATE OR REPLACE FUNCTION reaction_signal() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM pg_notify('desk_signals', COALESCE(NEW.workspace_id, OLD.workspace_id)::text || ':channels');
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS post_reaction_signal ON post_reactions;
CREATE TRIGGER post_reaction_signal AFTER INSERT OR DELETE ON post_reactions FOR EACH ROW EXECUTE FUNCTION reaction_signal();
