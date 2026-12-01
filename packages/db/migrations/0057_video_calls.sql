-- Calls, through Patvero.
--
-- A workspace connects its Patvero account once (an API key that may create
-- meetings and read the workspace). Anyone working the desk can then start a
-- call from a channel, a direct message, an incident or a request: Patvero
-- makes the room and invites the people in that conversation by email, and
-- the conversation shows a card with the way in. LogaRelay keeps a record of
-- each call; the call itself, and anything said in it, stays in Patvero.

CREATE TABLE video_connections (
  workspace_id        uuid PRIMARY KEY REFERENCES workspaces (id),
  provider            text NOT NULL DEFAULT 'patvero' CHECK (provider IN ('patvero')),
  api_url             text NOT NULL CHECK (char_length(api_url) BETWEEN 10 AND 300),
  -- Encrypted with the server's secrets key. Never returned.
  api_key_ciphertext  text NOT NULL,
  -- The Patvero workspace the key belongs to, as Patvero names it.
  account_name        text CHECK (account_name IS NULL OR char_length(account_name) <= 200),
  ok_at               timestamptz,
  error               text CHECK (error IS NULL OR char_length(error) <= 300),
  connected_by        uuid,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, connected_by) REFERENCES staff_memberships (workspace_id, id)
);
ALTER TABLE video_connections ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON video_connections
  USING (workspace_id = current_workspace_id())
  WITH CHECK (workspace_id = current_workspace_id());
ALTER TABLE video_connections FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON video_connections TO logaxp_app;

CREATE TABLE calls (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  started_by    uuid NOT NULL,
  -- Where it was started from.
  channel_id    uuid,
  ticket_id     uuid,
  incident_id   uuid,
  provider      text NOT NULL DEFAULT 'patvero',
  meeting_id    text NOT NULL CHECK (char_length(meeting_id) <= 200),
  join_url      text NOT NULL CHECK (join_url ~ '^https://' AND char_length(join_url) <= 1000),
  join_code     text CHECK (join_code IS NULL OR char_length(join_code) <= 100),
  title         text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 255),
  invited       integer NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  CHECK (num_nonnulls(channel_id, ticket_id, incident_id) >= 1),
  FOREIGN KEY (workspace_id, started_by) REFERENCES staff_memberships (workspace_id, id),
  FOREIGN KEY (workspace_id, channel_id) REFERENCES channels (workspace_id, id) ON DELETE SET NULL (channel_id),
  FOREIGN KEY (workspace_id, ticket_id) REFERENCES tickets (workspace_id, id),
  FOREIGN KEY (workspace_id, incident_id) REFERENCES incidents (workspace_id, id)
);
CREATE INDEX calls_channel_idx ON calls (channel_id, created_at DESC);
-- A call is seen by whoever can see where it was started.
ALTER TABLE calls ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON calls
  USING (workspace_id = current_workspace_id()
         AND (current_staff_id() IS NULL
              OR (channel_id IS NOT NULL AND EXISTS (SELECT 1 FROM channels c WHERE c.id = calls.channel_id))
              OR (ticket_id IS NOT NULL AND EXISTS (SELECT 1 FROM tickets t WHERE t.id = calls.ticket_id))
              OR (incident_id IS NOT NULL AND EXISTS (SELECT 1 FROM incidents i WHERE i.id = calls.incident_id))))
  WITH CHECK (workspace_id = current_workspace_id());
ALTER TABLE calls FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON calls TO logaxp_app;

-- A post can be the card for a call.
ALTER TABLE channel_posts
  ADD COLUMN call_id uuid,
  ADD FOREIGN KEY (workspace_id, call_id) REFERENCES calls (workspace_id, id);
