-- Finding things, keeping lists, and trusting the rules.
--
-- Collaboration, phase 3:
--   * saved views: a filter over requests, alerts or incidents that a person
--     keeps for themselves or shares with the team;
--   * reminders: "bring this back to me on Thursday", for one person only;
--   * a history of every automation rule, so a change can be undone;
--   * knowledge articles drafted from a discussion, which must be reviewed by
--     someone else before they can be published;
--   * revisions of every article.
--
-- Workspace search needs no tables: it reads what is already there, as the
-- person searching, so what they cannot open they cannot find.

-- ---------------------------------------------------------------------------
-- Saved views
-- ---------------------------------------------------------------------------
-- A view holds a filter, not a copy. Opening it runs the filter again against
-- the records themselves, as the person looking, so a change made anywhere
-- shows here, and a shared view never shows anyone a record that is not theirs
-- to see.

CREATE TABLE saved_views (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  owner_id      uuid NOT NULL,
  -- Shared: everyone on the team can open it. Only its owner or an administrator can change it.
  shared        boolean NOT NULL DEFAULT false,
  name          text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  record        text NOT NULL CHECK (record IN ('requests', 'alerts', 'incidents')),
  -- Requests and incidents belong to a desk. A view of them is for one desk.
  desk          text CHECK (desk IS NULL OR desk IN ('customer', 'employee')),
  filters       jsonb NOT NULL DEFAULT '{}',
  columns       text[] NOT NULL DEFAULT '{}',
  sort          text NOT NULL DEFAULT 'updated' CHECK (sort IN ('updated', 'created', 'due', 'priority', 'severity')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, owner_id) REFERENCES staff_memberships (workspace_id, id),
  CHECK ((record = 'alerts') = (desk IS NULL))
);
CREATE INDEX saved_views_owner_idx ON saved_views (workspace_id, owner_id);

ALTER TABLE saved_views ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON saved_views
  USING (workspace_id = current_workspace_id() AND (current_staff_id() IS NULL OR shared OR owner_id = current_staff_id()))
  WITH CHECK (workspace_id = current_workspace_id());
ALTER TABLE saved_views FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON saved_views TO logaxp_app;

-- ---------------------------------------------------------------------------
-- Reminders
-- ---------------------------------------------------------------------------
-- One person's own. A reminder changes nothing about the thing it is on: not
-- its owner, not its queue, not when the team's reply is due.

CREATE TABLE reminders (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id   uuid NOT NULL REFERENCES workspaces (id),
  membership_id  uuid NOT NULL,
  ticket_id      uuid,
  post_id        bigint REFERENCES channel_posts (id) ON DELETE CASCADE,
  alert_id       uuid,
  incident_id    uuid,
  note           text CHECK (note IS NULL OR char_length(note) <= 300),
  -- When to bring it back. None: saved for later, with no time set.
  due_at         timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  -- When it was brought back, and when the person said they were done with it.
  fired_at       timestamptz,
  done_at        timestamptz,
  CHECK (num_nonnulls(ticket_id, post_id, alert_id, incident_id) = 1),
  FOREIGN KEY (workspace_id, membership_id) REFERENCES staff_memberships (workspace_id, id),
  FOREIGN KEY (workspace_id, ticket_id) REFERENCES tickets (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, alert_id) REFERENCES alerts (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, incident_id) REFERENCES incidents (workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX reminders_mine_idx ON reminders (membership_id) WHERE done_at IS NULL;
CREATE INDEX reminders_due_idx ON reminders (due_at) WHERE fired_at IS NULL AND done_at IS NULL AND due_at IS NOT NULL;

ALTER TABLE reminders ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON reminders
  USING (workspace_id = current_workspace_id() AND (current_staff_id() IS NULL OR membership_id = current_staff_id()))
  WITH CHECK (workspace_id = current_workspace_id() AND (current_staff_id() IS NULL OR membership_id = current_staff_id()));
ALTER TABLE reminders FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON reminders TO logaxp_app;

-- A reminder that comes due is a line in its owner's Activity.
ALTER TABLE activity_items DROP CONSTRAINT activity_items_kind_check;
ALTER TABLE activity_items ADD CONSTRAINT activity_items_kind_check CHECK (kind IN ('mention', 'reply', 'assigned', 'escalation', 'reminder'));
ALTER TABLE activity_items ADD COLUMN note text CHECK (note IS NULL OR char_length(note) <= 300);

/** Workspaces that have a reminder due now, so the worker visits only those. */
CREATE FUNCTION list_workspaces_with_due_reminders() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT DISTINCT workspace_id FROM reminders WHERE fired_at IS NULL AND done_at IS NULL AND due_at <= now()
$$;
REVOKE ALL ON FUNCTION list_workspaces_with_due_reminders() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION list_workspaces_with_due_reminders() TO logaxp_app;

-- ---------------------------------------------------------------------------
-- Automation: every version of a rule
-- ---------------------------------------------------------------------------

CREATE TABLE automation_rule_versions (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  rule_id       uuid NOT NULL,
  version       integer NOT NULL,
  -- The rule as it was saved: name, enabled, mode, trigger, wait_hours, conditions, actions.
  snapshot      jsonb NOT NULL,
  -- Why this version exists, when it was not an ordinary save: "Rolled back to version 2".
  note          text,
  saved_by      uuid,
  saved_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (rule_id, version),
  FOREIGN KEY (workspace_id, rule_id) REFERENCES automation_rules (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, saved_by) REFERENCES staff_memberships (workspace_id, id)
);
ALTER TABLE automation_rule_versions ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON automation_rule_versions
  USING (workspace_id = current_workspace_id() AND rule_id IN (SELECT id FROM automation_rules))
  WITH CHECK (workspace_id = current_workspace_id());
ALTER TABLE automation_rule_versions FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON automation_rule_versions TO logaxp_app;

-- The rules that already exist start their history here.
INSERT INTO automation_rule_versions (workspace_id, rule_id, version, snapshot, saved_by, saved_at)
SELECT r.workspace_id, r.id, 1,
       jsonb_build_object('name', r.name, 'enabled', r.enabled, 'mode', r.mode, 'trigger', r.trigger, 'wait_hours', r.wait_hours,
                          'conditions', r.conditions, 'actions', r.actions),
       r.created_by, r.updated_at
  FROM automation_rules r;

-- A run says which version of the rule ran, so "why did this happen?" can be answered after the rule has changed.
ALTER TABLE automation_runs ADD COLUMN rule_version integer;

-- ---------------------------------------------------------------------------
-- Knowledge from discussions
-- ---------------------------------------------------------------------------

ALTER TABLE articles
  -- Where a draft came from: a thread in a channel, or the team's notes on a request.
  ADD COLUMN source_post_id bigint REFERENCES channel_posts (id) ON DELETE SET NULL,
  ADD COLUMN source_ticket_id uuid,
  -- Written from what the team said among themselves. Such an article cannot
  -- be published until someone other than its drafter has read it through.
  ADD COLUMN needs_review boolean NOT NULL DEFAULT false,
  ADD COLUMN reviewed_by uuid,
  ADD COLUMN reviewed_at timestamptz,
  ADD FOREIGN KEY (workspace_id, source_ticket_id) REFERENCES tickets (workspace_id, id) ON DELETE SET NULL (source_ticket_id),
  ADD FOREIGN KEY (workspace_id, reviewed_by) REFERENCES staff_memberships (workspace_id, id);

-- What an article said before each change.
CREATE TABLE article_revisions (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  article_id    uuid NOT NULL,
  title         text NOT NULL,
  section       text,
  body          text NOT NULL,
  status        text NOT NULL,
  saved_by      uuid,
  saved_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, article_id) REFERENCES articles (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, saved_by) REFERENCES staff_memberships (workspace_id, id)
);
CREATE INDEX article_revisions_idx ON article_revisions (article_id, id DESC);
ALTER TABLE article_revisions ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON article_revisions
  USING (workspace_id = current_workspace_id() AND article_id IN (SELECT id FROM articles))
  WITH CHECK (workspace_id = current_workspace_id());
ALTER TABLE article_revisions FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON article_revisions TO logaxp_app;

-- ---------------------------------------------------------------------------
-- AI catch-up
-- ---------------------------------------------------------------------------
-- A summary of a thread or an incident has no request to be counted against.

ALTER TABLE ai_usage ALTER COLUMN ticket_id DROP NOT NULL;
ALTER TABLE ai_usage DROP CONSTRAINT ai_usage_kind_check;
ALTER TABLE ai_usage ADD CONSTRAINT ai_usage_kind_check CHECK (kind IN ('summary', 'draft', 'catch_up'));
DROP POLICY tenant_isolation ON ai_usage;
CREATE POLICY tenant_isolation ON ai_usage
  USING (workspace_id = current_workspace_id()
         AND ((current_desk() IS NULL AND current_staff_id() IS NULL) OR ticket_id IS NULL OR EXISTS (SELECT 1 FROM tickets t WHERE t.id = ai_usage.ticket_id)))
  WITH CHECK (workspace_id = current_workspace_id()
              AND ((current_desk() IS NULL AND current_staff_id() IS NULL) OR ticket_id IS NULL OR EXISTS (SELECT 1 FROM tickets t WHERE t.id = ai_usage.ticket_id)));

-- Search looks inside words, so "sync" finds "resynchronise". These make that quick as the workspace grows.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX channel_posts_words_idx ON channel_posts USING gin (body gin_trgm_ops) WHERE deleted_at IS NULL;
CREATE INDEX messages_words_idx ON messages USING gin (body gin_trgm_ops);
