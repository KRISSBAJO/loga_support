-- Release 1 schema. See BUILD_SPEC.md sections 5.2, 7 and 8.
--
-- Isolation rules enforced here:
--   * Every tenant-owned table has workspace_id and a row-level security policy
--     comparing it to the per-transaction setting app.workspace_id.
--   * Row-level security is FORCED on tenant tables, so even the owner role is
--     filtered. Three lookup tables are enabled but not forced (see the bottom of
--     this file) because narrow SECURITY DEFINER functions must read them before
--     a workspace is known.
--   * Foreign keys between tenant tables are composite (workspace_id, id), so a
--     row can never reference a row in another workspace.
--   * The application role (logaxp_app) owns nothing and cannot bypass policies.

CREATE EXTENSION IF NOT EXISTS citext;

CREATE FUNCTION current_workspace_id() RETURNS uuid
LANGUAGE sql STABLE
AS $$ SELECT nullif(current_setting('app.workspace_id', true), '')::uuid $$;

-- ---------------------------------------------------------------------------
-- Tenancy and staff
-- ---------------------------------------------------------------------------

CREATE TABLE workspaces (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug                     citext NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'),
  name                     text NOT NULL,
  ticket_prefix            text NOT NULL CHECK (ticket_prefix ~ '^[A-Z]{2,5}$'),
  reopen_window_days       integer NOT NULL DEFAULT 7 CHECK (reopen_window_days >= 0),
  response_target_minutes  integer NOT NULL DEFAULT 240 CHECK (response_target_minutes > 0),
  created_at               timestamptz NOT NULL DEFAULT now()
);

-- A person. Global, because one person can work in several workspaces.
-- The application role has no direct access to this table.
CREATE TABLE staff_users (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email          citext NOT NULL UNIQUE,
  password_hash  text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE staff_memberships (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL REFERENCES workspaces (id),
  staff_user_id   uuid NOT NULL REFERENCES staff_users (id),
  display_name    text NOT NULL,
  role            text NOT NULL CHECK (role IN ('admin', 'agent')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  deactivated_at  timestamptz,
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, staff_user_id)
);

-- Global: a session is looked up by token before the workspace is known.
-- Holds only token hashes.
CREATE TABLE staff_sessions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash     text NOT NULL UNIQUE,
  staff_user_id  uuid NOT NULL REFERENCES staff_users (id),
  workspace_id   uuid NOT NULL,
  membership_id  uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  revoked_at     timestamptz,
  FOREIGN KEY (workspace_id, membership_id) REFERENCES staff_memberships (workspace_id, id)
);

CREATE TABLE invitations (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id              uuid NOT NULL REFERENCES workspaces (id),
  email                     citext NOT NULL,
  role                      text NOT NULL CHECK (role IN ('admin', 'agent')),
  token_hash                text NOT NULL UNIQUE,
  invited_by_membership_id  uuid NOT NULL,
  created_at                timestamptz NOT NULL DEFAULT now(),
  expires_at                timestamptz NOT NULL,
  accepted_at               timestamptz,
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, invited_by_membership_id) REFERENCES staff_memberships (workspace_id, id)
);

-- Unused until Release 2 (team queues).
CREATE TABLE teams (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  name          text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, name)
);

-- ---------------------------------------------------------------------------
-- Connected applications
-- ---------------------------------------------------------------------------

CREATE TABLE applications (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  name          text NOT NULL,
  slug          citext NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, slug)
);

CREATE TABLE environments (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL REFERENCES workspaces (id),
  application_id  uuid NOT NULL,
  name            text NOT NULL CHECK (name IN ('production', 'sandbox')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, application_id, name),
  FOREIGN KEY (workspace_id, application_id) REFERENCES applications (workspace_id, id)
);

-- API keys are stored hashed. Signing secrets must be recoverable to verify
-- HMAC signatures, so they are stored encrypted (AES-256-GCM, key held by the API).
CREATE TABLE app_credentials (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id       uuid NOT NULL REFERENCES workspaces (id),
  application_id     uuid NOT NULL,
  environment_id     uuid NOT NULL,
  kind               text NOT NULL CHECK (kind IN ('api_key', 'signing_secret')),
  key_id             text NOT NULL,
  secret_hash        text UNIQUE,
  secret_ciphertext  text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  last_used_at       timestamptz,
  revoked_at         timestamptz,
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, key_id),
  FOREIGN KEY (workspace_id, application_id) REFERENCES applications (workspace_id, id),
  FOREIGN KEY (workspace_id, environment_id) REFERENCES environments (workspace_id, id),
  CHECK (
    (kind = 'api_key' AND secret_hash IS NOT NULL AND secret_ciphertext IS NULL) OR
    (kind = 'signing_secret' AND secret_ciphertext IS NOT NULL AND secret_hash IS NULL)
  )
);

-- The fields an application is allowed to send as verified context.
CREATE TABLE context_field_definitions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL REFERENCES workspaces (id),
  application_id  uuid NOT NULL,
  key             text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,62}$'),
  label           text NOT NULL,
  value_type      text NOT NULL CHECK (value_type IN ('string', 'number', 'boolean', 'timestamp')),
  -- Display order in the agent's context panel.
  position        integer NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, application_id, key),
  FOREIGN KEY (workspace_id, application_id) REFERENCES applications (workspace_id, id)
);

-- ---------------------------------------------------------------------------
-- End customers
-- ---------------------------------------------------------------------------

-- A company whose employees are end customers. Not the workspace. No UI until Release 4.
CREATE TABLE customer_organizations (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  name          text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id)
);

-- Erasure anonymises the row (email and name set to NULL, erased_at set) so
-- ticket counts stay correct.
CREATE TABLE contacts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  email         citext,
  display_name  text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  erased_at     timestamptz,
  UNIQUE (workspace_id, id)
);

-- Identity is the application's stable external user ID, never the email.
CREATE TABLE contact_identities (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id      uuid NOT NULL REFERENCES workspaces (id),
  contact_id        uuid NOT NULL,
  application_id    uuid NOT NULL,
  external_user_id  text NOT NULL CHECK (length(external_user_id) BETWEEN 1 AND 255),
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, application_id, external_user_id),
  FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts (workspace_id, id),
  FOREIGN KEY (workspace_id, application_id) REFERENCES applications (workspace_id, id)
);

CREATE TABLE organization_memberships (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id     uuid NOT NULL REFERENCES workspaces (id),
  organization_id  uuid NOT NULL,
  contact_id       uuid NOT NULL,
  is_manager       boolean NOT NULL DEFAULT false,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, organization_id, contact_id),
  FOREIGN KEY (workspace_id, organization_id) REFERENCES customer_organizations (workspace_id, id),
  FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts (workspace_id, id)
);

CREATE TABLE portal_sessions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  contact_id    uuid NOT NULL,
  token_hash    text NOT NULL UNIQUE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  revoked_at    timestamptz,
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts (workspace_id, id)
);

-- Identity tokens are accepted once. Rows can be deleted after expires_at.
CREATE TABLE used_identity_tokens (
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  jti           text NOT NULL,
  expires_at    timestamptz NOT NULL,
  PRIMARY KEY (workspace_id, jti)
);

-- ---------------------------------------------------------------------------
-- Tickets
-- ---------------------------------------------------------------------------

-- status, waiting_on and assignee are deliberately separate. The customer-facing
-- status is derived in code and never stored.
CREATE TABLE tickets (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id          uuid NOT NULL REFERENCES workspaces (id),
  reference             text NOT NULL,
  subject               text NOT NULL CHECK (length(subject) BETWEEN 1 AND 300),
  application_id        uuid NOT NULL,
  environment_id        uuid NOT NULL,
  contact_id            uuid NOT NULL,
  organization_id       uuid,
  status                text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'closed')),
  waiting_on            text NOT NULL DEFAULT 'team' CHECK (waiting_on IN ('team', 'customer', 'third_party')),
  assignee_id           uuid,
  team_id               uuid,
  next_response_due_at  timestamptz,
  snoozed_until         timestamptz,
  first_response_at     timestamptz,
  resolved_at           timestamptz,
  reopen_until          timestamptz,
  resolution_reason     text,
  version               integer NOT NULL DEFAULT 1,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, reference),
  FOREIGN KEY (workspace_id, application_id) REFERENCES applications (workspace_id, id),
  FOREIGN KEY (workspace_id, environment_id) REFERENCES environments (workspace_id, id),
  FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts (workspace_id, id),
  FOREIGN KEY (workspace_id, organization_id) REFERENCES customer_organizations (workspace_id, id),
  FOREIGN KEY (workspace_id, assignee_id) REFERENCES staff_memberships (workspace_id, id),
  FOREIGN KEY (workspace_id, team_id) REFERENCES teams (workspace_id, id)
);

CREATE INDEX tickets_inbox_idx ON tickets (workspace_id, status, next_response_due_at);
CREATE INDEX tickets_contact_idx ON tickets (workspace_id, contact_id, created_at DESC);
CREATE INDEX tickets_assignee_idx ON tickets (workspace_id, assignee_id) WHERE status = 'open';

CREATE TABLE ticket_participants (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  ticket_id     uuid NOT NULL,
  contact_id    uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, ticket_id, contact_id),
  FOREIGN KEY (workspace_id, ticket_id) REFERENCES tickets (workspace_id, id),
  FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts (workspace_id, id)
);

-- channel is an open set: portal, api, desk, email, later widget, whatsapp.
-- Redaction and erasure purge the body; they do not hide it.
CREATE TABLE messages (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id               uuid NOT NULL REFERENCES workspaces (id),
  ticket_id                  uuid NOT NULL,
  author_type                text NOT NULL CHECK (author_type IN ('contact', 'staff', 'system')),
  author_contact_id          uuid,
  author_membership_id       uuid,
  channel                    text NOT NULL,
  visibility                 text NOT NULL CHECK (visibility IN ('public', 'internal')),
  body                       text,
  redacted_at                timestamptz,
  redacted_by_membership_id  uuid,
  -- seq, not created_at, defines timeline order: timestamps can tie.
  seq                        bigint GENERATED ALWAYS AS IDENTITY,
  created_at                 timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, ticket_id) REFERENCES tickets (workspace_id, id),
  FOREIGN KEY (workspace_id, author_contact_id) REFERENCES contacts (workspace_id, id),
  FOREIGN KEY (workspace_id, author_membership_id) REFERENCES staff_memberships (workspace_id, id),
  FOREIGN KEY (workspace_id, redacted_by_membership_id) REFERENCES staff_memberships (workspace_id, id),
  CHECK (
    (author_type = 'contact' AND author_contact_id IS NOT NULL AND author_membership_id IS NULL) OR
    (author_type = 'staff' AND author_membership_id IS NOT NULL AND author_contact_id IS NULL) OR
    (author_type = 'system' AND author_contact_id IS NULL AND author_membership_id IS NULL)
  ),
  -- A customer can never author a team-only message.
  CHECK (author_type <> 'contact' OR visibility = 'public'),
  CHECK (body IS NOT NULL OR redacted_at IS NOT NULL)
);

CREATE INDEX messages_ticket_idx ON messages (workspace_id, ticket_id, seq);

-- The verified context captured at submission. Never updated.
CREATE TABLE ticket_context_snapshots (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  ticket_id     uuid NOT NULL,
  source        text NOT NULL CHECK (source IN ('server_api', 'identity_token')),
  captured_at   timestamptz NOT NULL DEFAULT now(),
  fields        jsonb NOT NULL,
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, ticket_id),
  FOREIGN KEY (workspace_id, ticket_id) REFERENCES tickets (workspace_id, id)
);

-- Append-only. The id is the cursor clients read after. It carries no message
-- text, so it survives redaction and erasure unchanged.
-- Known limitation: ids are assigned before commit, so a reader can briefly see
-- id N+1 before N is visible. Readers must tolerate re-reading a short overlap;
-- revisit before live push ships in Release 2.
CREATE TABLE ticket_events (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  ticket_id     uuid NOT NULL,
  type          text NOT NULL,
  actor_type    text NOT NULL CHECK (actor_type IN ('contact', 'staff', 'system', 'api')),
  actor_id      uuid,
  data          jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, ticket_id) REFERENCES tickets (workspace_id, id)
);

CREATE INDEX ticket_events_cursor_idx ON ticket_events (workspace_id, id);

-- ---------------------------------------------------------------------------
-- Delivery
-- ---------------------------------------------------------------------------

-- Written in the same transaction as the message it announces.
CREATE TABLE notifications (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  ticket_id     uuid NOT NULL,
  message_id    uuid NOT NULL,
  contact_id    uuid NOT NULL,
  channel       text NOT NULL DEFAULT 'email',
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'suppressed')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  sent_at       timestamptz,
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, ticket_id) REFERENCES tickets (workspace_id, id),
  FOREIGN KEY (workspace_id, message_id) REFERENCES messages (workspace_id, id),
  FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts (workspace_id, id)
);

-- Append-only.
CREATE TABLE delivery_attempts (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id     uuid NOT NULL REFERENCES workspaces (id),
  notification_id  uuid NOT NULL,
  attempted_at     timestamptz NOT NULL DEFAULT now(),
  outcome          text NOT NULL CHECK (outcome IN ('delivered', 'failed')),
  error            text,
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, notification_id) REFERENCES notifications (workspace_id, id)
);

CREATE TABLE idempotency_keys (
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  scope         text NOT NULL,
  key           text NOT NULL CHECK (length(key) BETWEEN 1 AND 255),
  request_hash  text NOT NULL,
  response      jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, scope, key)
);

-- ---------------------------------------------------------------------------
-- Audit
-- ---------------------------------------------------------------------------

-- Security-relevant actions by staff and operators. Append-only.
-- Separate from ticket_events, which records what happened to a ticket.
CREATE TABLE audit_log (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  actor_type    text NOT NULL CHECK (actor_type IN ('staff', 'operator', 'system', 'api')),
  actor_id      uuid,
  action        text NOT NULL,
  target_type   text,
  target_id     uuid,
  data          jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX audit_log_workspace_idx ON audit_log (workspace_id, id);

-- ---------------------------------------------------------------------------
-- Row-level security and grants
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  t text;
  forced_tables text[] := ARRAY[
    'invitations', 'teams', 'applications', 'environments', 'context_field_definitions',
    'customer_organizations', 'contacts', 'contact_identities', 'organization_memberships',
    'portal_sessions', 'used_identity_tokens', 'tickets', 'ticket_participants', 'messages',
    'ticket_context_snapshots', 'ticket_events', 'notifications', 'delivery_attempts',
    'idempotency_keys', 'audit_log'
  ];
  -- Read by SECURITY DEFINER lookups before a workspace is known, so the owner
  -- must not be filtered. The application role still is.
  lookup_tables text[] := ARRAY['staff_memberships', 'app_credentials'];
BEGIN
  FOREACH t IN ARRAY forced_tables || lookup_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
         USING (workspace_id = current_workspace_id())
         WITH CHECK (workspace_id = current_workspace_id())', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO logaxp_app', t);
  END LOOP;

  FOREACH t IN ARRAY forced_tables LOOP
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;

-- A workspace can read and update only its own row. Creating workspaces is not
-- something the application role can do.
ALTER TABLE workspaces ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_workspace ON workspaces
  USING (id = current_workspace_id())
  WITH CHECK (id = current_workspace_id());
GRANT SELECT, UPDATE ON workspaces TO logaxp_app;

-- Append-only and immutable tables.
REVOKE UPDATE, DELETE ON ticket_events FROM logaxp_app;
REVOKE UPDATE, DELETE ON audit_log FROM logaxp_app;
REVOKE UPDATE, DELETE ON delivery_attempts FROM logaxp_app;
REVOKE UPDATE ON ticket_context_snapshots FROM logaxp_app;

GRANT SELECT, INSERT, UPDATE ON staff_sessions TO logaxp_app;

-- ---------------------------------------------------------------------------
-- Lookups that must run before a workspace is known.
-- These are the only cross-workspace doorways. Each returns the minimum.
-- ---------------------------------------------------------------------------

CREATE FUNCTION resolve_workspace_by_slug(p_slug text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$ SELECT id FROM workspaces WHERE slug = p_slug::citext $$;

CREATE FUNCTION staff_login_lookup(p_slug text, p_email text)
RETURNS TABLE (workspace_id uuid, staff_user_id uuid, membership_id uuid, password_hash text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT w.id, u.id, m.id, u.password_hash
  FROM workspaces w
  JOIN staff_memberships m ON m.workspace_id = w.id
  JOIN staff_users u ON u.id = m.staff_user_id
  WHERE w.slug = p_slug::citext
    AND u.email = p_email::citext
    AND m.deactivated_at IS NULL
$$;

CREATE FUNCTION resolve_api_key(p_secret_hash text)
RETURNS TABLE (workspace_id uuid, credential_id uuid, application_id uuid, environment_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT c.workspace_id, c.id, c.application_id, c.environment_id
  FROM app_credentials c
  WHERE c.kind = 'api_key'
    AND c.secret_hash = p_secret_hash
    AND c.revoked_at IS NULL
$$;

REVOKE ALL ON FUNCTION resolve_workspace_by_slug(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION staff_login_lookup(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION resolve_api_key(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_workspace_by_slug(text) TO logaxp_app;
GRANT EXECUTE ON FUNCTION staff_login_lookup(text, text) TO logaxp_app;
GRANT EXECUTE ON FUNCTION resolve_api_key(text) TO logaxp_app;
