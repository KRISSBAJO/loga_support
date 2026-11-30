-- Single sign-on by SAML 2.0, beside OpenID Connect.
--
-- A workspace has one single sign-on connection, of one kind or the other.
-- Everything a connection decides (which email domains, whether newcomers are
-- added, their role and desks, whether it is required) is the same for both;
-- only how the provider is spoken to differs.
--
-- For SAML the workspace gives three things from its provider: the address
-- people are sent to, the provider's own name for itself, and the certificate
-- its answers are signed with. The certificate is public and is stored as it
-- is. Nothing secret is held for SAML.

ALTER TABLE sso_connections
  ADD COLUMN protocol text NOT NULL DEFAULT 'oidc' CHECK (protocol IN ('oidc', 'saml')),
  ADD COLUMN saml_entry_point text CHECK (saml_entry_point IS NULL OR char_length(saml_entry_point) BETWEEN 8 AND 1000),
  ADD COLUMN saml_idp_issuer text CHECK (saml_idp_issuer IS NULL OR char_length(saml_idp_issuer) BETWEEN 1 AND 1000),
  ADD COLUMN saml_idp_cert text CHECK (saml_idp_cert IS NULL OR char_length(saml_idp_cert) BETWEEN 100 AND 20000),
  ALTER COLUMN issuer DROP NOT NULL,
  ALTER COLUMN client_id DROP NOT NULL,
  ALTER COLUMN client_secret DROP NOT NULL,
  ADD CONSTRAINT sso_connections_protocol_fields CHECK (
    (protocol = 'oidc' AND issuer IS NOT NULL AND client_id IS NOT NULL AND client_secret IS NOT NULL)
    OR (protocol = 'saml' AND saml_entry_point IS NOT NULL AND saml_idp_issuer IS NOT NULL AND saml_idp_cert IS NOT NULL)
  );

-- What a SAML sign-in must remember between sending someone to the provider
-- and their coming back: the request it made, so an answer to no request is
-- refused, and the assertions it has already accepted, so none is used twice.
-- Random identifiers only, kept for minutes.
CREATE TABLE saml_cache (
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  key           text NOT NULL,
  value         text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  PRIMARY KEY (workspace_id, key)
);
CREATE INDEX saml_cache_expiry_idx ON saml_cache (expires_at);
GRANT SELECT, INSERT, UPDATE, DELETE ON saml_cache TO logaxp_app;

-- The workspace an address names, for a provider's answer arriving at that
-- workspace's own address. Like sso_workspace_by_slug, but it says the address
-- back in the form the workspace's SAML names are built from.
CREATE FUNCTION saml_workspace_by_slug(p_slug text)
RETURNS TABLE (workspace_id uuid, slug text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT w.id, w.slug::text FROM sso_connections c JOIN workspaces w ON w.id = c.workspace_id
   WHERE c.enabled AND c.protocol = 'saml' AND w.slug = lower(p_slug)
$$;
REVOKE ALL ON FUNCTION saml_workspace_by_slug(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION saml_workspace_by_slug(text) TO logaxp_app;
