-- Release 3: a workspace can take its data with it. An administrator asks for
-- an export, the worker builds one archive of everything the workspace holds,
-- and it can be downloaded for a week.

CREATE TABLE workspace_exports (
  id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id                uuid NOT NULL REFERENCES workspaces (id),
  status                      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready', 'failed', 'expired')),
  requested_by_membership_id  uuid NOT NULL,
  created_at                  timestamptz NOT NULL DEFAULT now(),
  completed_at                timestamptz,
  -- After this the file is deleted and only this row remains, as a record that it was made.
  expires_at                  timestamptz,
  storage_key                 text,
  size_bytes                  bigint,
  -- How many of each kind of thing the archive holds, for the list on the settings screen.
  counts                      jsonb NOT NULL DEFAULT '{}'::jsonb,
  error                       text,
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, requested_by_membership_id) REFERENCES staff_memberships (workspace_id, id)
);

CREATE INDEX workspace_exports_recent_idx ON workspace_exports (workspace_id, created_at DESC);

DO $$
BEGIN
  ALTER TABLE workspace_exports ENABLE ROW LEVEL SECURITY;
  CREATE POLICY tenant_isolation ON workspace_exports
    USING (workspace_id = current_workspace_id())
    WITH CHECK (workspace_id = current_workspace_id());
  ALTER TABLE workspace_exports FORCE ROW LEVEL SECURITY;
  GRANT SELECT, INSERT, UPDATE, DELETE ON workspace_exports TO logaxp_app;
END $$;
