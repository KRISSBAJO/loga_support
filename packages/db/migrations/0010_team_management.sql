-- Release 3, self-service: a company builds its own team. Administrators
-- invite teammates, change roles, remove people, and create the queues their
-- own kind of business needs.

-- ---------------------------------------------------------------------------
-- Invitations
-- ---------------------------------------------------------------------------

-- An invitation is found by its token before the workspace is known, so the
-- owner (through the functions below) must not be filtered. The application
-- role still is, exactly as for staff_memberships and app_credentials.
ALTER TABLE invitations NO FORCE ROW LEVEL SECURITY;

ALTER TABLE invitations ADD COLUMN revoked_at timestamptz;

-- One open invitation per address per workspace; inviting again replaces it.
CREATE UNIQUE INDEX invitations_open_idx ON invitations (workspace_id, email)
  WHERE accepted_at IS NULL AND revoked_at IS NULL;

-- What the person holding an invitation link is being invited to. Answers only
-- for a link that still works.
CREATE FUNCTION staff_invitation_by_token(p_token_hash text)
RETURNS TABLE (workspace_name text, email text, role text, has_account boolean)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT w.name, i.email::text, i.role,
         EXISTS (SELECT 1 FROM staff_users u WHERE u.email = i.email)
    FROM invitations i
    JOIN workspaces w ON w.id = i.workspace_id
   WHERE i.token_hash = p_token_hash
     AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
$$;

-- Accepting is the only way, besides registering a company, that a staff
-- account or membership comes to exist. It needs a working invitation, uses it
-- up, and gives the person exactly the role they were invited with.
CREATE FUNCTION accept_staff_invitation(p_token_hash text, p_display_name text, p_password_hash text)
RETURNS TABLE (staff_user_id uuid, workspace_id uuid, membership_id uuid)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_invitation invitations%ROWTYPE;
  v_user uuid;
  v_member uuid;
BEGIN
  SELECT * INTO v_invitation
    FROM invitations i
   WHERE i.token_hash = p_token_hash
     AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invitation_not_open' USING ERRCODE = 'P0001';
  END IF;

  -- Someone who already has an account keeps it, and its password.
  SELECT u.id INTO v_user FROM staff_users u WHERE u.email = v_invitation.email;
  IF v_user IS NULL THEN
    IF p_password_hash IS NULL THEN
      RAISE EXCEPTION 'password_required' USING ERRCODE = 'P0001';
    END IF;
    INSERT INTO staff_users (email, password_hash) VALUES (v_invitation.email, p_password_hash) RETURNING id INTO v_user;
  END IF;

  PERFORM set_config('app.workspace_id', v_invitation.workspace_id::text, true);

  -- Someone who was removed and is invited back gets their old membership, so
  -- their past replies still carry their name.
  INSERT INTO staff_memberships AS m (workspace_id, staff_user_id, display_name, role)
  VALUES (v_invitation.workspace_id, v_user, p_display_name, v_invitation.role)
  ON CONFLICT ON CONSTRAINT staff_memberships_workspace_id_staff_user_id_key
  DO UPDATE SET deactivated_at = NULL, role = EXCLUDED.role, display_name = EXCLUDED.display_name
  RETURNING m.id INTO v_member;

  UPDATE invitations SET accepted_at = now() WHERE id = v_invitation.id;

  INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data)
  VALUES (v_invitation.workspace_id, 'staff', v_member, 'invitation.accepted', 'invitation', v_invitation.id,
          jsonb_build_object('role', v_invitation.role));

  RETURN QUERY SELECT v_user, v_invitation.workspace_id, v_member;
END;
$$;

-- Email addresses of the staff of the workspace the transaction is scoped to,
-- removed members included, for the administrator's People screen.
CREATE FUNCTION workspace_staff_emails()
RETURNS TABLE (membership_id uuid, email text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT m.id, u.email::text
    FROM staff_memberships m
    JOIN staff_users u ON u.id = m.staff_user_id
   WHERE m.workspace_id = current_workspace_id()
$$;

REVOKE ALL ON FUNCTION staff_invitation_by_token(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION accept_staff_invitation(text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION workspace_staff_emails() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff_invitation_by_token(text) TO logaxp_app;
GRANT EXECUTE ON FUNCTION accept_staff_invitation(text, text, text) TO logaxp_app;
GRANT EXECUTE ON FUNCTION workspace_staff_emails() TO logaxp_app;

-- ---------------------------------------------------------------------------
-- Queues
-- ---------------------------------------------------------------------------

-- A line under the queue's name saying what belongs in it.
ALTER TABLE teams
  ADD COLUMN description text CHECK (description IS NULL OR char_length(description) <= 200);

-- Two queues with the same name cannot be told apart in the sidebar.
CREATE UNIQUE INDEX teams_name_idx ON teams (workspace_id, lower(name));
