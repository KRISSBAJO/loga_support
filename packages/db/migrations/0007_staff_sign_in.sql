-- Sign-in without typing a workspace name. A person proves who they are (by
-- password, or by a one-time link sent to their email), and only then is told
-- which workspaces they belong to. Nothing here answers "does this email have
-- an account?" for someone who has not proved it is theirs.

-- A one-time sign-in link. Only the hash is stored.
CREATE TABLE staff_login_tokens (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_user_id  uuid NOT NULL REFERENCES staff_users (id),
  token_hash     text NOT NULL UNIQUE,
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  used_at        timestamptz
);

GRANT SELECT, INSERT, UPDATE, DELETE ON staff_login_tokens TO logaxp_app;

-- The account behind an email address, for checking a password.
CREATE FUNCTION staff_account_by_email(p_email text)
RETURNS TABLE (staff_user_id uuid, password_hash text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$ SELECT u.id, u.password_hash FROM staff_users u WHERE u.email = p_email::citext $$;

-- The workspaces a person can sign in to. Called only after they have proved who they are.
CREATE FUNCTION staff_memberships_for_user(p_staff_user_id uuid)
RETURNS TABLE (workspace_id uuid, workspace_slug text, workspace_name text, membership_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT w.id, w.slug::text, w.name, m.id
    FROM staff_memberships m
    JOIN workspaces w ON w.id = m.workspace_id
   WHERE m.staff_user_id = p_staff_user_id AND m.deactivated_at IS NULL
   ORDER BY w.name, w.slug
$$;

REVOKE ALL ON FUNCTION staff_account_by_email(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION staff_memberships_for_user(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff_account_by_email(text) TO logaxp_app;
GRANT EXECUTE ON FUNCTION staff_memberships_for_user(uuid) TO logaxp_app;
