-- Single sign-on from the native app.
--
-- The app cannot receive a cookie from the identity provider's page, and a
-- session token must never travel in a URL. So the app opens the sign-in in
-- the phone's browser with a return address of its own (logarelay://...) and
-- the hash of a secret it keeps (PKCE). When the provider vouches for the
-- person, the browser is sent back to the app with a one-time code. The app
-- trades the code and its secret for a session token. A code is good for two
-- minutes and once; without the app's secret it is worth nothing.

CREATE TABLE app_sso_handoffs (
  -- What the phone's browser carries in a cookie between leaving for the provider and coming back.
  handoff_hash     text PRIMARY KEY,
  return_url       text NOT NULL CHECK (char_length(return_url) BETWEEN 6 AND 300),
  -- base64url(sha256(the app's secret)).
  challenge        text NOT NULL CHECK (challenge ~ '^[A-Za-z0-9_-]{43}$'),
  created_at       timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz NOT NULL,
  -- Filled in once the provider has vouched for the person.
  code_hash        text UNIQUE,
  code_expires_at  timestamptz,
  staff_user_id    uuid,
  workspace_id     uuid REFERENCES workspaces (id),
  membership_id    uuid,
  used_at          timestamptz
);
CREATE INDEX app_sso_handoffs_expiry_idx ON app_sso_handoffs (expires_at);
GRANT SELECT, INSERT, UPDATE, DELETE ON app_sso_handoffs TO logaxp_app;
