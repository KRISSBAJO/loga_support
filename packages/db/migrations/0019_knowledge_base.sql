-- The knowledge base.
--
-- Articles the team writes once so the same question does not need a person
-- each time. Each desk has its own: what customers read in the help center
-- and what employees read in the employee portal never mix, by the same row
-- rule that keeps the two desks' requests apart.
--
-- An article is a draft until someone publishes it. Only published articles
-- exist for a portal. Its address (slug) is set when it is created and never
-- changes, so a link sent to a customer keeps working after a rename.

CREATE TABLE articles (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  desk          text NOT NULL DEFAULT COALESCE(current_desk(), 'customer') CHECK (desk IN ('customer', 'employee')),
  slug          text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,89}$'),
  title         text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  -- An optional heading articles are grouped under, such as "Payments".
  section       text CHECK (section IS NULL OR char_length(section) BETWEEN 1 AND 80),
  body          text NOT NULL CHECK (char_length(body) <= 50000),
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  published_at  timestamptz,
  created_by    uuid,
  updated_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  view_count    integer NOT NULL DEFAULT 0,
  search        tsvector GENERATED ALWAYS AS (
                  setweight(to_tsvector('simple', title), 'A') || setweight(to_tsvector('simple', body), 'B')
                ) STORED,
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, desk, slug),
  FOREIGN KEY (workspace_id, created_by) REFERENCES staff_memberships (workspace_id, id),
  FOREIGN KEY (workspace_id, updated_by) REFERENCES staff_memberships (workspace_id, id)
);
CREATE INDEX articles_search_idx ON articles USING gin (search);

ALTER TABLE articles ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON articles
  USING (workspace_id = current_workspace_id() AND (current_desk() IS NULL OR desk = current_desk()))
  WITH CHECK (workspace_id = current_workspace_id() AND (current_desk() IS NULL OR desk = current_desk()));
ALTER TABLE articles FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON articles TO logaxp_app;

-- Whether an article helped: one answer for each reader, which they can change.
CREATE TABLE article_feedback (
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  article_id    uuid NOT NULL,
  contact_id    uuid NOT NULL,
  helpful       boolean NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, article_id, contact_id),
  FOREIGN KEY (workspace_id, article_id) REFERENCES articles (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts (workspace_id, id) ON DELETE CASCADE
);
ALTER TABLE article_feedback ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON article_feedback
  USING (workspace_id = current_workspace_id() AND article_id IN (SELECT id FROM articles))
  WITH CHECK (workspace_id = current_workspace_id() AND article_id IN (SELECT id FROM articles));
ALTER TABLE article_feedback FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON article_feedback TO logaxp_app;
