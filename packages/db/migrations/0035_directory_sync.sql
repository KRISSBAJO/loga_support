-- Directory sync (SCIM 2.0).
--
-- A company's identity provider (Okta, Microsoft Entra and others) can keep
-- the workspace's team in step with its own directory: someone assigned the
-- application there is added here as an agent, and someone removed or
-- deactivated there is removed here at once and signed out, without anyone
-- having to remember.
--
--   * One secret token for each workspace, shown once and kept as a hash.
--   * It can add agents, rename them, remove them and restore them. It cannot
--     make an administrator, and it cannot remove the last one.
--   * A person's email address is held outside any workspace, so the few
--     things that need it run with their owner's rights and are confined to
--     the workspace the token belongs to.

CREATE TABLE scim_tokens (
  workspace_id  uuid PRIMARY KEY REFERENCES workspaces (id),
  token_hash    text NOT NULL UNIQUE,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz
);
ALTER TABLE scim_tokens ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON scim_tokens
  USING (workspace_id = current_workspace_id())
  WITH CHECK (workspace_id = current_workspace_id());
ALTER TABLE scim_tokens FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON scim_tokens TO logaxp_app;

ALTER TABLE staff_memberships
  -- The provider's own identifier for this person, which it sends and expects back.
  ADD COLUMN scim_external_id text CHECK (scim_external_id IS NULL OR char_length(scim_external_id) <= 255),
  -- Added by the directory, as against invited by hand.
  ADD COLUMN scim_managed boolean NOT NULL DEFAULT false;

-- Which workspace a token belongs to. Called before a workspace is known.
-- Notes that it was used, at most once a minute.
CREATE FUNCTION resolve_scim_token(p_token_hash text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_workspace uuid;
BEGIN
  SELECT t.workspace_id INTO v_workspace FROM scim_tokens t WHERE t.token_hash = p_token_hash;
  IF v_workspace IS NOT NULL THEN
    UPDATE scim_tokens SET last_used_at = now()
     WHERE workspace_id = v_workspace AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute');
  END IF;
  RETURN v_workspace;
END $$;

-- Everyone on the current workspace's team, as the directory knows them:
-- removed people included, since the directory may restore them.
CREATE FUNCTION scim_members()
RETURNS TABLE (id uuid, email text, display_name text, active boolean, external_id text, role text, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT m.id, u.email::text, m.display_name, m.deactivated_at IS NULL, m.scim_external_id, m.role, m.created_at
    FROM staff_memberships m JOIN staff_users u ON u.id = m.staff_user_id
   WHERE m.workspace_id = current_workspace_id() AND NOT m.demo_visitor
$$;

-- Adds someone to the current workspace as an agent, with the role the
-- workspace gives newcomers through single sign-on if it has said. Says
-- 'exists' when they are already on the team, removed or not: the directory
-- then restores or updates them by their identifier here.
CREATE FUNCTION scim_provision(p_email text, p_display_name text, p_password_hash text, p_external_id text)
RETURNS TABLE (membership_id uuid, outcome text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_workspace uuid := current_workspace_id();
  v_user uuid;
  v_member uuid;
  v_role uuid;
BEGIN
  IF v_workspace IS NULL THEN RAISE EXCEPTION 'scim_provision needs a workspace'; END IF;
  SELECT u.id INTO v_user FROM staff_users u WHERE u.email = p_email;
  IF v_user IS NOT NULL THEN
    SELECT m.id INTO v_member FROM staff_memberships m WHERE m.workspace_id = v_workspace AND m.staff_user_id = v_user;
    IF v_member IS NOT NULL THEN
      RETURN QUERY SELECT v_member, 'exists';
      RETURN;
    END IF;
  ELSE
    -- A password nobody knows: this person signs in through the provider, or by an emailed link.
    INSERT INTO staff_users (email, password_hash) VALUES (p_email, p_password_hash) RETURNING id INTO v_user;
  END IF;
  SELECT c.default_custom_role_id INTO v_role FROM sso_connections c WHERE c.workspace_id = v_workspace;
  INSERT INTO staff_memberships (workspace_id, staff_user_id, display_name, role, custom_role_id, scim_external_id, scim_managed)
  VALUES (v_workspace, v_user, left(p_display_name, 80), 'agent', v_role, p_external_id, true)
  RETURNING id INTO v_member;
  INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data)
  VALUES (v_workspace, 'system', NULL, 'staff.provisioned', 'staff_membership', v_member, jsonb_build_object('by', 'directory sync'));
  RETURN QUERY SELECT v_member, 'created';
END $$;

REVOKE ALL ON FUNCTION resolve_scim_token(text), scim_members(), scim_provision(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_scim_token(text), scim_members(), scim_provision(text, text, text, text) TO logaxp_app;
