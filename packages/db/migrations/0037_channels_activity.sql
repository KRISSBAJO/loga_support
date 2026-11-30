-- Team channels, threads, mentions and a personal Activity inbox.
--
-- Until now the only place staff could talk to each other was an internal
-- note on one request. From here a workspace has channels: places for a team,
-- for work that crosses teams, and (later) for an incident.
--
-- Three things are kept apart on purpose:
--   * where a request came from (its source),
--   * who is responsible for it (its queue and owner),
--   * where it is being talked about (a channel, a thread).
-- Talking about a request somewhere never changes who owns it.
--
-- Access is decided at the record, never at the link. A post can point at a
-- request; whether a reader sees that request's title is decided by whether
-- they may see the request, each time it is shown. The post stores only the
-- pointer.

-- ---------------------------------------------------------------------------
-- Channels
-- ---------------------------------------------------------------------------

CREATE TABLE channels (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  -- As typed after a #: lower case, no spaces. Unique among channels not archived.
  name          text NOT NULL CHECK (name ~ '^[a-z0-9][a-z0-9_-]{0,48}[a-z0-9]$' OR name ~ '^[a-z0-9]$'),
  topic         text CHECK (topic IS NULL OR char_length(topic) <= 250),
  -- What the channel is for: a team's own, work across teams, or one incident.
  kind          text NOT NULL DEFAULT 'team' CHECK (kind IN ('team', 'cross', 'incident')),
  -- 'workspace': everyone on the team can read it and join. 'private': its members only.
  visibility    text NOT NULL DEFAULT 'workspace' CHECK (visibility IN ('workspace', 'private')),
  -- The queue this channel belongs to, if it is a queue's own.
  team_id       uuid,
  incident_id   uuid,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  archived_at   timestamptz,
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, team_id) REFERENCES teams (workspace_id, id) ON DELETE SET NULL (team_id),
  FOREIGN KEY (workspace_id, incident_id) REFERENCES incidents (workspace_id, id),
  FOREIGN KEY (workspace_id, created_by) REFERENCES staff_memberships (workspace_id, id)
);
CREATE UNIQUE INDEX channels_name_idx ON channels (workspace_id, name) WHERE archived_at IS NULL;

CREATE TABLE channel_members (
  workspace_id        uuid NOT NULL REFERENCES workspaces (id),
  channel_id          uuid NOT NULL,
  membership_id       uuid NOT NULL,
  role                text NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'member')),
  -- The last post this person has seen. Everything after it is unread.
  last_read_post_id   bigint NOT NULL DEFAULT 0,
  joined_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (channel_id, membership_id),
  FOREIGN KEY (workspace_id, channel_id) REFERENCES channels (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, membership_id) REFERENCES staff_memberships (workspace_id, id)
);
CREATE INDEX channel_members_person_idx ON channel_members (workspace_id, membership_id);

CREATE TABLE channel_posts (
  id                    bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id          uuid NOT NULL REFERENCES workspaces (id),
  channel_id            uuid NOT NULL,
  -- Null for a post in the channel itself; the post a reply answers otherwise. Threads are one level deep.
  parent_id             bigint REFERENCES channel_posts (id),
  author_membership_id  uuid,
  body                  text CHECK (body IS NULL OR char_length(body) BETWEEN 1 AND 10000),
  -- A request or an incident this post is about. Only the pointer: what a reader sees of it is worked out when they read.
  ticket_id             uuid,
  incident_id           uuid,
  created_at            timestamptz NOT NULL DEFAULT clock_timestamp(),
  edited_at             timestamptz,
  -- Removed by its author or a moderator. The place in the conversation stays; the words do not.
  deleted_at            timestamptz,
  deleted_by            uuid,
  pinned_at             timestamptz,
  pinned_by             uuid,
  FOREIGN KEY (workspace_id, channel_id) REFERENCES channels (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, author_membership_id) REFERENCES staff_memberships (workspace_id, id),
  FOREIGN KEY (workspace_id, ticket_id) REFERENCES tickets (workspace_id, id),
  FOREIGN KEY (workspace_id, incident_id) REFERENCES incidents (workspace_id, id),
  CHECK (body IS NOT NULL OR deleted_at IS NOT NULL)
);
CREATE INDEX channel_posts_channel_idx ON channel_posts (channel_id, id) WHERE parent_id IS NULL;
CREATE INDEX channel_posts_thread_idx ON channel_posts (parent_id, id) WHERE parent_id IS NOT NULL;
CREATE INDEX channel_posts_ticket_idx ON channel_posts (workspace_id, ticket_id) WHERE ticket_id IS NOT NULL;
CREATE INDEX channel_posts_incident_idx ON channel_posts (workspace_id, incident_id) WHERE incident_id IS NOT NULL;

-- Internal notes on a request can answer one another.
ALTER TABLE messages ADD COLUMN reply_to_id uuid;
ALTER TABLE messages ADD FOREIGN KEY (workspace_id, reply_to_id) REFERENCES messages (workspace_id, id);
CREATE INDEX messages_reply_idx ON messages (reply_to_id) WHERE reply_to_id IS NOT NULL;

-- Who is following a conversation: a channel thread (by its first post) or the
-- notes on a request. Taking part follows it; this records the choice to stop,
-- or to follow without having taken part.
CREATE TABLE thread_follows (
  workspace_id   uuid NOT NULL REFERENCES workspaces (id),
  membership_id  uuid NOT NULL,
  post_id        bigint REFERENCES channel_posts (id) ON DELETE CASCADE,
  ticket_id      uuid,
  following      boolean NOT NULL,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CHECK ((post_id IS NULL) <> (ticket_id IS NULL)),
  FOREIGN KEY (workspace_id, membership_id) REFERENCES staff_memberships (workspace_id, id),
  FOREIGN KEY (workspace_id, ticket_id) REFERENCES tickets (workspace_id, id)
);
CREATE UNIQUE INDEX thread_follows_post_idx ON thread_follows (membership_id, post_id) WHERE post_id IS NOT NULL;
CREATE UNIQUE INDEX thread_follows_ticket_idx ON thread_follows (membership_id, ticket_id) WHERE ticket_id IS NOT NULL;

-- Whether a queue may be mentioned as a whole (@payments), which tells every member of it.
ALTER TABLE teams ADD COLUMN mentionable boolean NOT NULL DEFAULT true;

-- ---------------------------------------------------------------------------
-- Activity: what needs one person's attention
-- ---------------------------------------------------------------------------

CREATE TABLE activity_items (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id   uuid NOT NULL REFERENCES workspaces (id),
  -- Whose inbox this is in.
  membership_id  uuid NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('mention', 'reply', 'assigned', 'escalation')),
  -- Who did it. Null when the system did.
  actor_id       uuid,
  -- Where it happened. The words are not copied here: they are read from the
  -- record when the inbox is opened, so losing access to the record loses them.
  ticket_id      uuid,
  message_id     uuid,
  channel_id     uuid,
  post_id        bigint REFERENCES channel_posts (id) ON DELETE CASCADE,
  incident_id    uuid,
  -- Updates that belong together share this, so a busy thread is one line that says "5 replies", not five lines.
  group_key      text NOT NULL,
  events         integer NOT NULL DEFAULT 1,
  -- Everyone who added to it, most recent last, for "Amaka and 2 others".
  actors         uuid[] NOT NULL DEFAULT '{}',
  read_at        timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, membership_id) REFERENCES staff_memberships (workspace_id, id),
  FOREIGN KEY (workspace_id, actor_id) REFERENCES staff_memberships (workspace_id, id),
  FOREIGN KEY (workspace_id, ticket_id) REFERENCES tickets (workspace_id, id),
  FOREIGN KEY (workspace_id, message_id) REFERENCES messages (workspace_id, id),
  FOREIGN KEY (workspace_id, channel_id) REFERENCES channels (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, incident_id) REFERENCES incidents (workspace_id, id)
);
-- One unread line for each group in each inbox: the next update joins it.
CREATE UNIQUE INDEX activity_unread_group_idx ON activity_items (membership_id, group_key) WHERE read_at IS NULL;
CREATE INDEX activity_inbox_idx ON activity_items (membership_id, updated_at DESC);

ALTER TABLE staff_memberships
  -- Which kinds of activity also send an email. In the inbox they all appear.
  ADD COLUMN notify_mentions boolean NOT NULL DEFAULT true;

-- ---------------------------------------------------------------------------
-- Who may read what
-- ---------------------------------------------------------------------------
-- A workspace-visible channel is readable by everyone on the team. A private
-- one by its members. Outside any person (the worker, a migration) the
-- workspace is enough, as elsewhere.

ALTER TABLE channel_members ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON channel_members
  USING (workspace_id = current_workspace_id())
  WITH CHECK (workspace_id = current_workspace_id());
ALTER TABLE channel_members FORCE ROW LEVEL SECURITY;

ALTER TABLE channels ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON channels
  USING (workspace_id = current_workspace_id()
         AND (current_staff_id() IS NULL
              OR visibility = 'workspace'
              OR EXISTS (SELECT 1 FROM channel_members m WHERE m.channel_id = channels.id AND m.membership_id = current_staff_id())))
  WITH CHECK (workspace_id = current_workspace_id());
ALTER TABLE channels FORCE ROW LEVEL SECURITY;

ALTER TABLE channel_posts ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON channel_posts
  USING (workspace_id = current_workspace_id()
         AND (current_staff_id() IS NULL OR EXISTS (SELECT 1 FROM channels c WHERE c.id = channel_posts.channel_id)))
  WITH CHECK (workspace_id = current_workspace_id()
              AND (current_staff_id() IS NULL OR EXISTS (SELECT 1 FROM channels c WHERE c.id = channel_posts.channel_id)));
ALTER TABLE channel_posts FORCE ROW LEVEL SECURITY;

ALTER TABLE thread_follows ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON thread_follows
  USING (workspace_id = current_workspace_id())
  WITH CHECK (workspace_id = current_workspace_id());
ALTER TABLE thread_follows FORCE ROW LEVEL SECURITY;

-- An inbox is its owner's alone.
ALTER TABLE activity_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON activity_items
  USING (workspace_id = current_workspace_id() AND (current_staff_id() IS NULL OR membership_id = current_staff_id()))
  WITH CHECK (workspace_id = current_workspace_id());
ALTER TABLE activity_items FORCE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON channels, channel_members, channel_posts, thread_follows, activity_items TO logaxp_app;

/**
 * Puts something in one person's Activity inbox. If they already have an
 * unread line for the same conversation, that line is brought up to date
 * instead: its count goes up, it points at the newest thing, and it moves to
 * the top. Nobody is told about what they did themselves.
 */
CREATE FUNCTION add_activity(
  p_membership_id uuid, p_kind text, p_actor_id uuid, p_group_key text,
  p_ticket_id uuid, p_message_id uuid, p_channel_id uuid, p_post_id bigint, p_incident_id uuid
) RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  IF p_membership_id IS NULL OR p_membership_id = p_actor_id THEN RETURN; END IF;
  INSERT INTO activity_items (workspace_id, membership_id, kind, actor_id, group_key, ticket_id, message_id, channel_id, post_id, incident_id, actors)
  VALUES (current_workspace_id(), p_membership_id, p_kind, p_actor_id, p_group_key, p_ticket_id, p_message_id, p_channel_id, p_post_id, p_incident_id,
          CASE WHEN p_actor_id IS NULL THEN '{}'::uuid[] ELSE ARRAY[p_actor_id] END)
  ON CONFLICT (membership_id, group_key) WHERE read_at IS NULL DO UPDATE
    SET events = activity_items.events + 1,
        -- A mention outranks a reply: a line that holds one says so.
        kind = CASE WHEN activity_items.kind = 'mention' OR EXCLUDED.kind = 'mention' THEN 'mention' ELSE EXCLUDED.kind END,
        actor_id = EXCLUDED.actor_id,
        actors = CASE WHEN p_actor_id IS NULL THEN activity_items.actors
                      ELSE array_remove(activity_items.actors, p_actor_id) || p_actor_id END,
        ticket_id = EXCLUDED.ticket_id, message_id = EXCLUDED.message_id, channel_id = EXCLUDED.channel_id,
        post_id = EXCLUDED.post_id, incident_id = EXCLUDED.incident_id,
        updated_at = now();
END $$;
GRANT EXECUTE ON FUNCTION add_activity(uuid, text, uuid, text, uuid, uuid, uuid, bigint, uuid) TO logaxp_app;
