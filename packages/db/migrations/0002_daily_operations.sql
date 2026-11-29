-- Release 2, first part: team queues and routing, assignment, saved replies,
-- search, and the notification that drives live push. See BUILD_SPEC.md 13.
-- Reply by email, attachments and notification preferences get their own
-- migrations when they are built.

-- ---------------------------------------------------------------------------
-- Teams and routing
-- ---------------------------------------------------------------------------

-- At most one team per workspace catches tickets no rule matches.
ALTER TABLE teams ADD COLUMN is_fallback boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX teams_one_fallback_idx ON teams (workspace_id) WHERE is_fallback;

CREATE TABLE team_memberships (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id   uuid NOT NULL REFERENCES workspaces (id),
  team_id        uuid NOT NULL,
  membership_id  uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, team_id, membership_id),
  FOREIGN KEY (workspace_id, team_id) REFERENCES teams (workspace_id, id),
  FOREIGN KEY (workspace_id, membership_id) REFERENCES staff_memberships (workspace_id, id)
);

-- What the customer or the connected app says the request is about.
ALTER TABLE tickets
  ADD COLUMN category text CHECK (category ~ '^[a-z][a-z0-9_]{0,62}$');

-- A rule sends matching tickets to a team. NULL means "any". The most specific
-- match wins: application and category, then application, then category.
CREATE TABLE routing_rules (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL REFERENCES workspaces (id),
  application_id  uuid,
  category        text CHECK (category ~ '^[a-z][a-z0-9_]{0,62}$'),
  team_id         uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE NULLS NOT DISTINCT (workspace_id, application_id, category),
  FOREIGN KEY (workspace_id, application_id) REFERENCES applications (workspace_id, id),
  FOREIGN KEY (workspace_id, team_id) REFERENCES teams (workspace_id, id),
  -- A rule that matches everything is the fallback team's job.
  CHECK (application_id IS NOT NULL OR category IS NOT NULL)
);

CREATE INDEX tickets_team_idx ON tickets (workspace_id, team_id) WHERE status = 'open';

-- ---------------------------------------------------------------------------
-- Saved replies
-- ---------------------------------------------------------------------------

CREATE TABLE saved_replies (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id              uuid NOT NULL REFERENCES workspaces (id),
  title                     text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  body                      text NOT NULL CHECK (length(body) BETWEEN 1 AND 20000),
  created_by_membership_id  uuid NOT NULL,
  created_at                timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, title),
  FOREIGN KEY (workspace_id, created_by_membership_id) REFERENCES staff_memberships (workspace_id, id)
);

-- ---------------------------------------------------------------------------
-- Search
-- ---------------------------------------------------------------------------

-- 'simple' (no stemming) because customers write in many languages. Generated
-- columns follow the row: redacting a message empties its search entry too.
ALTER TABLE tickets
  ADD COLUMN search tsvector
  GENERATED ALWAYS AS (to_tsvector('simple'::regconfig, reference || ' ' || subject)) STORED;
ALTER TABLE messages
  ADD COLUMN search tsvector
  GENERATED ALWAYS AS (to_tsvector('simple'::regconfig, coalesce(body, ''))) STORED;

CREATE INDEX tickets_search_idx ON tickets USING gin (search);
CREATE INDEX messages_search_idx ON messages USING gin (search);

-- ---------------------------------------------------------------------------
-- Live push
-- ---------------------------------------------------------------------------

-- Tells API processes that a workspace has new events. The payload is only the
-- workspace ID; listeners then read the events through the normal, scoped
-- cursor query. Delivered on commit, so a listener never sees uncommitted work.
CREATE FUNCTION notify_ticket_event() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM pg_notify('ticket_events', NEW.workspace_id::text);
  RETURN NULL;
END
$$;

CREATE TRIGGER ticket_events_notify
AFTER INSERT ON ticket_events
FOR EACH ROW EXECUTE FUNCTION notify_ticket_event();

-- ---------------------------------------------------------------------------
-- Row-level security and grants for the new tables
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['team_memberships', 'routing_rules', 'saved_replies'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
         USING (workspace_id = current_workspace_id())
         WITH CHECK (workspace_id = current_workspace_id())', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO logaxp_app', t);
  END LOOP;
END $$;
