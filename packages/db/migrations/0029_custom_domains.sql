-- Custom domains.
--
-- A workspace can serve its customer help center on an address of its own,
-- such as help.acme.com, beside the one it is given (<slug>.help.<domain>).
--
--   * One domain for each workspace.
--   * A domain does nothing until the workspace has shown it controls it, by
--     publishing a TXT record holding a value only this workspace was given.
--     Until then it is a claim, and two workspaces may claim the same name.
--   * Only one workspace can hold a name once it is shown: the second to try
--     is refused.
--
-- Sending the name's traffic here, and its certificate, are the host's work
-- and are not recorded in this table.

CREATE TABLE custom_domains (
  workspace_id        uuid PRIMARY KEY REFERENCES workspaces (id),
  hostname            citext NOT NULL CHECK (char_length(hostname::text) BETWEEN 4 AND 253),
  -- Published in the domain's DNS by its owner. Not a secret.
  verification_token  text NOT NULL,
  verified_at         timestamptz,
  last_checked_at     timestamptz,
  -- What the last check found, in words an administrator can act on.
  last_check_error    text,
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX custom_domains_verified_idx ON custom_domains (hostname) WHERE verified_at IS NOT NULL;

ALTER TABLE custom_domains ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON custom_domains
  USING (workspace_id = current_workspace_id())
  WITH CHECK (workspace_id = current_workspace_id());
ALTER TABLE custom_domains FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON custom_domains TO logaxp_app;

-- Which workspace a hostname serves. Called before a workspace is known, so it
-- runs with its owner's rights and tells only this. A claim that has not been
-- shown serves nobody.
CREATE FUNCTION resolve_workspace_by_domain(p_hostname text)
RETURNS TABLE (workspace_id uuid, slug text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT w.id, w.slug::text
    FROM custom_domains d JOIN workspaces w ON w.id = d.workspace_id
   WHERE d.hostname = p_hostname::citext AND d.verified_at IS NOT NULL
$$;
REVOKE ALL ON FUNCTION resolve_workspace_by_domain(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_workspace_by_domain(text) TO logaxp_app;
