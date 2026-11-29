-- The rest of Release 2: AI assistance, notification preferences, and the
-- operations console. See BUILD_SPEC.md sections 3.4, 12 and 13.

-- ---------------------------------------------------------------------------
-- AI assistance
-- ---------------------------------------------------------------------------

-- A workspace can turn AI off. When it is off, none of its data is sent to a
-- model provider.
ALTER TABLE workspaces ADD COLUMN ai_enabled boolean NOT NULL DEFAULT true;

-- Every model call, metered per workspace from the first one. Holds counts and
-- names only: never the prompt or the output.
CREATE TABLE ai_usage (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id   uuid NOT NULL REFERENCES workspaces (id),
  membership_id  uuid NOT NULL,
  ticket_id      uuid NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('summary', 'draft')),
  provider       text NOT NULL,
  model          text NOT NULL,
  input_tokens   integer NOT NULL CHECK (input_tokens >= 0),
  output_tokens  integer NOT NULL CHECK (output_tokens >= 0),
  created_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, membership_id) REFERENCES staff_memberships (workspace_id, id),
  FOREIGN KEY (workspace_id, ticket_id) REFERENCES tickets (workspace_id, id)
);

CREATE INDEX ai_usage_workspace_idx ON ai_usage (workspace_id, created_at DESC);

ALTER TABLE ai_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_usage FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ai_usage
  USING (workspace_id = current_workspace_id())
  WITH CHECK (workspace_id = current_workspace_id());
GRANT SELECT, INSERT ON ai_usage TO logaxp_app;

-- ---------------------------------------------------------------------------
-- Notification preferences
-- ---------------------------------------------------------------------------

-- A customer can stop the "the team replied" emails. Replies still appear in
-- the help center.
ALTER TABLE contacts ADD COLUMN email_notifications boolean NOT NULL DEFAULT true;

-- An agent chooses which emails they get about their own work.
ALTER TABLE staff_memberships
  ADD COLUMN notify_assigned boolean NOT NULL DEFAULT true,
  ADD COLUMN notify_customer_reply boolean NOT NULL DEFAULT true;

-- The email address of a member of the current workspace, for sending them a
-- notification. Answers only for members of the workspace the transaction is
-- scoped to, so it cannot be used to look up anyone else's staff.
CREATE FUNCTION staff_email_for_membership(p_membership_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT u.email::text
    FROM staff_memberships m
    JOIN staff_users u ON u.id = m.staff_user_id
   WHERE m.id = p_membership_id
     AND m.workspace_id = current_workspace_id()
     AND m.deactivated_at IS NULL
$$;

REVOKE ALL ON FUNCTION staff_email_for_membership(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff_email_for_membership(uuid) TO logaxp_app;

-- ---------------------------------------------------------------------------
-- Operations console
-- ---------------------------------------------------------------------------

-- A platform operator's session. Operators sign in with the platform's
-- operator key, not a workspace account.
CREATE TABLE operator_sessions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash  text NOT NULL UNIQUE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz
);

-- Everything an operator does through the console. Append-only.
CREATE TABLE operator_audit (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  session_id    uuid NOT NULL REFERENCES operator_sessions (id),
  action        text NOT NULL,
  workspace_id  uuid REFERENCES workspaces (id),
  target        text,
  data          jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at    timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE ON operator_sessions TO logaxp_app;
GRANT SELECT, INSERT ON operator_audit TO logaxp_app;

-- For the console's workspace list: names, not contents.
CREATE FUNCTION ops_workspaces()
RETURNS TABLE (id uuid, slug text, name text, created_at timestamptz, ai_enabled boolean)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$ SELECT w.id, w.slug::text, w.name, w.created_at, w.ai_enabled FROM workspaces w ORDER BY w.created_at DESC $$;

REVOKE ALL ON FUNCTION ops_workspaces() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops_workspaces() TO logaxp_app;
