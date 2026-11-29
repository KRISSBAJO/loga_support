-- Application settings: a record of what each connected application sent and
-- whether it worked, so an administrator can see the last successful event and
-- why the latest failure happened (BUILD_SPEC.md 3.3). Plus the lookup the
-- scheduled maintenance job needs.

-- Append-only. Holds error codes and messages written by this platform, never
-- request bodies, so it carries no customer data.
CREATE TABLE integration_events (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id    uuid NOT NULL REFERENCES workspaces (id),
  application_id  uuid NOT NULL,
  environment_id  uuid NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('ticket_created', 'identity_token_exchanged')),
  outcome         text NOT NULL CHECK (outcome IN ('success', 'failure')),
  error_code      text,
  error_message   text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, application_id) REFERENCES applications (workspace_id, id),
  FOREIGN KEY (workspace_id, environment_id) REFERENCES environments (workspace_id, id),
  CHECK ((outcome = 'failure') = (error_code IS NOT NULL))
);

CREATE INDEX integration_events_latest_idx
  ON integration_events (workspace_id, environment_id, outcome, id DESC);

ALTER TABLE integration_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE integration_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON integration_events
  USING (workspace_id = current_workspace_id())
  WITH CHECK (workspace_id = current_workspace_id());
GRANT SELECT, INSERT ON integration_events TO logaxp_app;

-- Scheduled maintenance works through every workspace in turn, each inside its
-- own scoped transaction. This gives it the list of IDs and nothing else.
CREATE FUNCTION list_workspace_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$ SELECT id FROM workspaces $$;

REVOKE ALL ON FUNCTION list_workspace_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION list_workspace_ids() TO logaxp_app;
