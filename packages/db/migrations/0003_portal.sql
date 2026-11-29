-- The customer portal: sessions that remember which application the customer
-- came from and the verified context they arrived with, and one-time sign-in
-- links sent by email. See BUILD_SPEC.md 4.2, 4.3 and 14.

-- A session started from a signed identity token carries that token's context
-- until the customer submits a request. It is consumed by the first request.
ALTER TABLE portal_sessions
  ADD COLUMN application_id uuid NOT NULL,
  ADD COLUMN environment_id uuid NOT NULL,
  -- Set when the customer proved control of this address through an email link.
  -- Such a session may see every request filed under that address.
  ADD COLUMN verified_email citext,
  ADD COLUMN pending_context jsonb,
  ADD COLUMN pending_context_captured_at timestamptz,
  ADD FOREIGN KEY (workspace_id, application_id) REFERENCES applications (workspace_id, id),
  ADD FOREIGN KEY (workspace_id, environment_id) REFERENCES environments (workspace_id, id),
  ADD CHECK ((pending_context IS NULL) = (pending_context_captured_at IS NULL));

-- A link in an email. Usable once. Only the hash is stored.
CREATE TABLE portal_login_tokens (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  contact_id    uuid NOT NULL,
  token_hash    text NOT NULL UNIQUE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  used_at       timestamptz,
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts (workspace_id, id)
);

ALTER TABLE portal_login_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE portal_login_tokens FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON portal_login_tokens
  USING (workspace_id = current_workspace_id())
  WITH CHECK (workspace_id = current_workspace_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON portal_login_tokens TO logaxp_app;

CREATE INDEX contacts_email_idx ON contacts (workspace_id, email) WHERE email IS NOT NULL;
