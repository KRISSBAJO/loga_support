-- Single sign-on.
--
-- A workspace can have its staff sign in through its own identity provider
-- (Google Workspace, Microsoft Entra, Okta or any other that speaks OpenID
-- Connect) instead of with a password kept here.
--
--   * One connection for each workspace: the provider's address, the client
--     this application is registered as there, and the email domains whose
--     people may come in through it.
--   * Someone the provider vouches for, at one of those domains, who is not on
--     the team yet can be added as they arrive ("just-in-time"), as an agent
--     with the desks and role the connection says.
--   * A workspace can require it. Then agents cannot use a password or an
--     emailed link. Administrators still can, so a broken connection cannot
--     lock a workspace out of its own settings.

CREATE TABLE sso_connections (
  workspace_id            uuid PRIMARY KEY REFERENCES workspaces (id),
  -- The provider's issuer address, exactly as it names itself.
  issuer                  text NOT NULL CHECK (char_length(issuer) BETWEEN 8 AND 500),
  client_id               text NOT NULL CHECK (char_length(client_id) BETWEEN 1 AND 300),
  -- Encrypted with the application's secrets key. Never returned by the API.
  client_secret           text NOT NULL,
  email_domains           text[] NOT NULL CHECK (cardinality(email_domains) BETWEEN 1 AND 20),
  enabled                 boolean NOT NULL DEFAULT true,
  -- Add people the provider vouches for who are not on the team yet.
  auto_provision          boolean NOT NULL DEFAULT true,
  default_desks           text[] NOT NULL DEFAULT '{customer}' CHECK (default_desks <@ ARRAY['customer', 'employee'] AND cardinality(default_desks) >= 1),
  default_custom_role_id  uuid,
  -- Agents must use it. Administrators may still use a password.
  enforced                boolean NOT NULL DEFAULT false,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  last_sign_in_at         timestamptz,
  FOREIGN KEY (workspace_id, default_custom_role_id) REFERENCES roles (workspace_id, id)
);
CREATE INDEX sso_connections_domains_idx ON sso_connections USING gin (email_domains);

ALTER TABLE sso_connections ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sso_connections
  USING (workspace_id = current_workspace_id())
  WITH CHECK (workspace_id = current_workspace_id());
ALTER TABLE sso_connections FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON sso_connections TO logaxp_app;

-- A sign-in that has gone to the provider and not yet come back. Holds only
-- random values, kept for ten minutes, each usable once.
CREATE TABLE sso_states (
  state_hash     text PRIMARY KEY,
  workspace_id   uuid NOT NULL REFERENCES workspaces (id),
  nonce          text NOT NULL,
  code_verifier  text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL
);
GRANT SELECT, INSERT, DELETE ON sso_states TO logaxp_app;

-- Which workspaces take sign-ins for an email domain. Called before anyone has
-- signed in, so it runs with its owner's rights and tells only this.
CREATE FUNCTION sso_workspaces_for_domain(p_domain text)
RETURNS TABLE (workspace_id uuid, slug text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT w.id, w.slug::text
    FROM sso_connections c JOIN workspaces w ON w.id = c.workspace_id
   WHERE c.enabled AND lower(p_domain) = ANY (c.email_domains)
$$;

CREATE FUNCTION sso_workspace_by_slug(p_slug text)
RETURNS TABLE (workspace_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT w.id FROM sso_connections c JOIN workspaces w ON w.id = c.workspace_id
   WHERE c.enabled AND w.slug = lower(p_slug)
$$;

-- The provider has vouched for this email address. Finds the person's
-- membership of this workspace, or adds them if the connection says to, and
-- says which happened. Nothing here trusts the caller to have checked the
-- domain: it is checked again against the connection.
CREATE FUNCTION sso_enter(p_workspace_id uuid, p_email text, p_display_name text, p_password_hash text)
RETURNS TABLE (staff_user_id uuid, membership_id uuid, outcome text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_connection sso_connections%ROWTYPE;
  v_user uuid;
  v_member uuid;
  v_deactivated timestamptz;
  v_desks text[];
BEGIN
  PERFORM set_config('app.workspace_id', p_workspace_id::text, true);
  PERFORM set_config('app.desk', '', true);
  PERFORM set_config('app.membership_id', '', true);

  SELECT * INTO v_connection FROM sso_connections c WHERE c.workspace_id = p_workspace_id AND c.enabled;
  IF NOT FOUND THEN
    RETURN QUERY SELECT NULL::uuid, NULL::uuid, 'not_configured';
    RETURN;
  END IF;
  IF NOT (split_part(lower(p_email), '@', 2) = ANY (v_connection.email_domains)) THEN
    RETURN QUERY SELECT NULL::uuid, NULL::uuid, 'domain_not_allowed';
    RETURN;
  END IF;

  SELECT u.id INTO v_user FROM staff_users u WHERE u.email = p_email;
  IF v_user IS NOT NULL THEN
    SELECT m.id, m.deactivated_at INTO v_member, v_deactivated
      FROM staff_memberships m WHERE m.workspace_id = p_workspace_id AND m.staff_user_id = v_user;
  END IF;

  IF v_member IS NOT NULL THEN
    IF v_deactivated IS NOT NULL THEN
      -- Removed from the team here. The provider vouching for them does not undo that.
      RETURN QUERY SELECT v_user, v_member, 'removed';
      RETURN;
    END IF;
  ELSE
    IF NOT v_connection.auto_provision THEN
      RETURN QUERY SELECT NULL::uuid, NULL::uuid, 'not_a_member';
      RETURN;
    END IF;
    IF v_user IS NULL THEN
      -- The password is one nobody knows: this person signs in through the provider.
      INSERT INTO staff_users (email, password_hash) VALUES (p_email, p_password_hash) RETURNING id INTO v_user;
    END IF;
    -- Only desks the workspace actually has.
    SELECT array_agg(d) INTO v_desks FROM unnest(v_connection.default_desks) d
     WHERE d = 'customer' OR (SELECT employee_desk FROM workspaces w WHERE w.id = p_workspace_id);
    INSERT INTO staff_memberships (workspace_id, staff_user_id, display_name, role, desks, custom_role_id)
    VALUES (p_workspace_id, v_user, left(p_display_name, 80), 'agent', COALESCE(v_desks, '{customer}'), v_connection.default_custom_role_id)
    RETURNING id INTO v_member;
    INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data)
    VALUES (p_workspace_id, 'system', NULL, 'staff.provisioned', 'staff_membership', v_member, jsonb_build_object('by', 'single sign-on'));
    UPDATE sso_connections SET last_sign_in_at = now() WHERE workspace_id = p_workspace_id;
    INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, data)
    VALUES (p_workspace_id, 'staff', v_member, 'staff.signed_in', jsonb_build_object('method', 'single sign-on'));
    RETURN QUERY SELECT v_user, v_member, 'provisioned';
    RETURN;
  END IF;

  UPDATE sso_connections SET last_sign_in_at = now() WHERE workspace_id = p_workspace_id;
  INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, data)
  VALUES (p_workspace_id, 'staff', v_member, 'staff.signed_in', jsonb_build_object('method', 'single sign-on'));
  RETURN QUERY SELECT v_user, v_member, 'signed_in';
END;
$$;

REVOKE ALL ON FUNCTION sso_workspaces_for_domain(text), sso_workspace_by_slug(text), sso_enter(uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sso_workspaces_for_domain(text), sso_workspace_by_slug(text), sso_enter(uuid, text, text, text) TO logaxp_app;
