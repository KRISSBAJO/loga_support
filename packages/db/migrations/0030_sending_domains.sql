-- Company sending domains.
--
-- A workspace can have the emails its customers and employees receive come
-- from an address at its own domain (support@acme.com) instead of from the
-- platform's shared address.
--
--   * One sending address for each workspace.
--   * Each gets a signing key of its own (DKIM). The workspace publishes the
--     public half in its domain's DNS; only someone who controls the domain
--     can. Until that record is seen, email goes out as before.
--   * Mail from a proven address is signed with the private half, which is
--     what lets a receiving mail server accept it as really from that domain.
--   * The record is looked at again every day. If it has gone, the workspace
--     drops back to the shared address rather than send mail that would be
--     marked as forged.
--
-- Two workspaces of one company may send from the same domain: each has its
-- own key and its own record, so neither can sign as the other.

CREATE TABLE sending_domains (
  workspace_id      uuid PRIMARY KEY REFERENCES workspaces (id),
  domain            citext NOT NULL CHECK (char_length(domain::text) BETWEEN 4 AND 253),
  -- The part before the @.
  local_part        text NOT NULL CHECK (local_part ~ '^[a-z0-9]([a-z0-9._-]{0,62}[a-z0-9])?$'),
  -- Where the public key is published: <selector>._domainkey.<domain>.
  dkim_selector     text NOT NULL CHECK (dkim_selector ~ '^[a-z0-9]{6,40}$'),
  -- The public half, as it goes in DNS.
  dkim_public_key   text NOT NULL,
  -- The private half, encrypted with the application's secrets key. Never returned by the API.
  dkim_private_key  text NOT NULL,
  verified_at       timestamptz,
  last_checked_at   timestamptz,
  -- What the last check found, in words an administrator can act on.
  last_check_error  text,
  created_at        timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE sending_domains ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sending_domains
  USING (workspace_id = current_workspace_id())
  WITH CHECK (workspace_id = current_workspace_id());
ALTER TABLE sending_domains FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON sending_domains TO logaxp_app;
