-- Self-serve registration: a company signs up, verifies its email, then picks a
-- workspace address and password. See BUILD_SPEC.md 3.3 and section 13, Release 3.

-- A registration that has not become a workspace yet. It exists before any
-- workspace does, so it is not tenant-scoped. Unfinished rows are purged a week
-- after they expire.
CREATE TABLE signups (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email              citext NOT NULL,
  first_name         text NOT NULL CHECK (length(first_name) BETWEEN 1 AND 80),
  last_name          text NOT NULL CHECK (length(last_name) BETWEEN 1 AND 80),
  phone              text CHECK (length(phone) BETWEEN 5 AND 32),
  company_name       text NOT NULL CHECK (length(company_name) BETWEEN 1 AND 120),
  company_size       text NOT NULL CHECK (company_size IN
                       ('1-9', '10-49', '50-99', '100-249', '250-499', '500-999', '1000-4999', '5000+')),
  use_case           text NOT NULL CHECK (use_case IN ('customers', 'employees')),
  -- Which terms the person agreed to, and when. NULL while no terms are published.
  terms_url          text,
  terms_accepted_at  timestamptz,
  -- Hash of the link emailed to them. Set when the email is sent, cleared when used.
  token_hash         text UNIQUE,
  created_at         timestamptz NOT NULL DEFAULT now(),
  expires_at         timestamptz NOT NULL,
  completed_at       timestamptz,
  workspace_id       uuid REFERENCES workspaces (id),
  CHECK ((terms_url IS NULL) = (terms_accepted_at IS NULL))
);

CREATE INDEX signups_email_idx ON signups (email, created_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON signups TO logaxp_app;

-- The application role cannot create workspaces or staff accounts, and must not
-- be able to. This function is the one way a workspace comes from a request:
-- it works only for a registration that exists, is unexpired and unused, and
-- it consumes that registration. It leaves the transaction scoped to the new
-- workspace, so the caller can finish setting it up under row-level security.
CREATE FUNCTION create_workspace_for_signup(
  p_signup_id uuid,
  p_slug text,
  p_name text,
  p_ticket_prefix text,
  p_password_hash text
)
RETURNS TABLE (new_workspace_id uuid, new_staff_user_id uuid, new_membership_id uuid, display_name text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_signup signups%ROWTYPE;
  v_workspace uuid;
  v_user uuid;
  v_member uuid;
  v_name text;
BEGIN
  SELECT * INTO v_signup
    FROM signups
   WHERE id = p_signup_id AND completed_at IS NULL AND expires_at > now()
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'signup_not_pending' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO workspaces (slug, name, ticket_prefix)
  VALUES (p_slug, p_name, p_ticket_prefix)
  RETURNING id INTO v_workspace;
  PERFORM set_config('app.workspace_id', v_workspace::text, true);

  -- Someone who already has an account keeps it, and its password.
  SELECT id INTO v_user FROM staff_users WHERE email = v_signup.email;
  IF v_user IS NULL THEN
    IF p_password_hash IS NULL THEN
      RAISE EXCEPTION 'password_required' USING ERRCODE = 'P0001';
    END IF;
    INSERT INTO staff_users (email, password_hash) VALUES (v_signup.email, p_password_hash) RETURNING id INTO v_user;
  END IF;

  v_name := trim(v_signup.first_name || ' ' || v_signup.last_name);
  INSERT INTO staff_memberships (workspace_id, staff_user_id, display_name, role)
  VALUES (v_workspace, v_user, v_name, 'admin')
  RETURNING id INTO v_member;

  UPDATE signups SET completed_at = now(), workspace_id = v_workspace, token_hash = NULL WHERE id = v_signup.id;

  RETURN QUERY SELECT v_workspace, v_user, v_member, v_name;
END
$$;

-- Whether finishing this registration needs a new password (no existing account).
CREATE FUNCTION signup_needs_password(p_signup_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM signups s JOIN staff_users u ON u.email = s.email WHERE s.id = p_signup_id
  )
$$;

REVOKE ALL ON FUNCTION create_workspace_for_signup(uuid, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION signup_needs_password(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION create_workspace_for_signup(uuid, text, text, text, text) TO logaxp_app;
GRANT EXECUTE ON FUNCTION signup_needs_password(uuid) TO logaxp_app;
