-- Questions without an article.
--
-- When an AI draft is written, the model is given the desk's closest published
-- articles. If a customer asked something an article should answer and none
-- does, that is recorded here, so the team can see what to write next. One
-- entry for each request; the newest question replaces an older one.

CREATE TABLE knowledge_gaps (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  desk          text NOT NULL DEFAULT COALESCE(current_desk(), 'customer') CHECK (desk IN ('customer', 'employee')),
  ticket_id     uuid NOT NULL,
  question      text NOT NULL CHECK (char_length(question) BETWEEN 1 AND 200),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, ticket_id),
  FOREIGN KEY (workspace_id, ticket_id) REFERENCES tickets (workspace_id, id)
);

-- Seen only with the request it came from: the same desk, and for a
-- confidential request the same people.
ALTER TABLE knowledge_gaps ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON knowledge_gaps
  USING (workspace_id = current_workspace_id() AND ticket_id IN (SELECT id FROM tickets))
  WITH CHECK (workspace_id = current_workspace_id() AND ticket_id IN (SELECT id FROM tickets));
ALTER TABLE knowledge_gaps FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON knowledge_gaps TO logaxp_app;
