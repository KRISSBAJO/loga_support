-- Inviting a whole team at once.
--
-- A company with hundreds of people pastes or uploads a list instead of
-- typing addresses one at a time. Each invitation may now carry the person's
-- name, so the join page is filled in for them, and the queues they will work
-- in, so they land in the right place the moment they accept.

ALTER TABLE invitations
  ADD COLUMN display_name text CHECK (display_name IS NULL OR char_length(display_name) BETWEEN 1 AND 120),
  ADD COLUMN team_ids uuid[] CHECK (team_ids IS NULL OR cardinality(team_ids) <= 20);

-- What the join page shows: now with the name the person was invited by, when there is one.
DROP FUNCTION staff_invitation_by_token(text);
CREATE FUNCTION staff_invitation_by_token(p_token_hash text)
RETURNS TABLE (workspace_name text, email text, role text, has_account boolean, display_name text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT w.name, i.email::text, i.role,
         EXISTS (SELECT 1 FROM staff_users u WHERE u.email = i.email),
         i.display_name
    FROM invitations i
    JOIN workspaces w ON w.id = i.workspace_id
   WHERE i.token_hash = p_token_hash
     AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
$$;
REVOKE ALL ON FUNCTION staff_invitation_by_token(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff_invitation_by_token(text) TO logaxp_app;

-- As before, and the person also joins the queues they were invited to, where those still exist.
CREATE OR REPLACE FUNCTION accept_staff_invitation(p_token_hash text, p_display_name text, p_password_hash text)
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

  IF v_invitation.team_ids IS NOT NULL THEN
    INSERT INTO team_memberships (workspace_id, team_id, membership_id)
    SELECT v_invitation.workspace_id, t.id, v_member
      FROM teams t
     WHERE t.workspace_id = v_invitation.workspace_id AND t.id = ANY (v_invitation.team_ids)
    ON CONFLICT DO NOTHING;
  END IF;

  UPDATE invitations SET accepted_at = now() WHERE id = v_invitation.id;

  INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data)
  VALUES (v_invitation.workspace_id, 'staff', v_member, 'invitation.accepted', 'invitation', v_invitation.id,
          jsonb_build_object('role', v_invitation.role));

  RETURN QUERY SELECT v_user, v_invitation.workspace_id, v_member;
END;
$$;
