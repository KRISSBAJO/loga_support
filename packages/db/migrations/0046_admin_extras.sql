-- The site admin, finished off: two-step sign-in for operators, a record of
-- registrations turned away as scripts, and deleting a workspace.
--
-- Deleting is the one thing here that cannot be undone, so it is slow on
-- purpose. A workspace must already be suspended and must not be paying; an
-- owner asks for it with a reason; nothing happens for a week, during which
-- anyone who can manage workspaces can call it off; and only then does the
-- worker remove it, all of it, in one transaction.

-- ---------------------------------------------------------------------------
-- Two-step sign-in for operators
-- ---------------------------------------------------------------------------

ALTER TABLE operators
  -- The shared secret of an authenticator app, encrypted. Pending until a first code proves the app has it.
  ADD COLUMN totp_secret_ciphertext text,
  ADD COLUMN totp_pending_ciphertext text,
  ADD COLUMN totp_enabled_at timestamptz,
  -- The last 30-second step a code was accepted for, so a code seen over a shoulder cannot be used again.
  ADD COLUMN totp_last_step bigint,
  -- One-time codes for when the phone is lost. Hashes only; each is removed when used.
  ADD COLUMN recovery_code_hashes text[] NOT NULL DEFAULT '{}';

-- ---------------------------------------------------------------------------
-- Registrations turned away
-- ---------------------------------------------------------------------------
-- A script that fills the hidden field, or sends the form faster than a person
-- could, is told what a person would be told and nothing is created. This
-- keeps count of them. It holds no name and no address: only why, when, and
-- the part of the email after the @.

CREATE TABLE signup_blocks (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reason        text NOT NULL CHECK (reason IN ('hidden_field', 'too_fast')),
  email_domain  text CHECK (email_domain IS NULL OR char_length(email_domain) <= 255),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX signup_blocks_when_idx ON signup_blocks (created_at DESC);
GRANT SELECT, INSERT, DELETE ON signup_blocks TO logaxp_app;

-- ---------------------------------------------------------------------------
-- Deleting a workspace
-- ---------------------------------------------------------------------------

ALTER TABLE workspaces
  ADD COLUMN delete_after timestamptz,
  ADD COLUMN delete_requested_at timestamptz,
  ADD COLUMN delete_reason text CHECK (delete_reason IS NULL OR char_length(delete_reason) BETWEEN 5 AND 500);

/**
 * Asks for a workspace to be deleted after a date. Refused unless it is
 * suspended and not paying. Says which: 'ok', 'not_found', 'not_suspended', 'paying'.
 */
CREATE FUNCTION ops_schedule_deletion(p_workspace_id uuid, p_after timestamptz, p_reason text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_suspended boolean;
  v_status text;
BEGIN
  SELECT w.suspended_at IS NOT NULL, b.status INTO v_suspended, v_status
    FROM workspaces w LEFT JOIN billing_accounts b ON b.workspace_id = w.id
   WHERE w.id = p_workspace_id AND NOT w.demo FOR UPDATE OF w;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF NOT v_suspended THEN RETURN 'not_suspended'; END IF;
  IF v_status IN ('active', 'past_due') THEN RETURN 'paying'; END IF;
  UPDATE workspaces SET delete_after = p_after, delete_requested_at = now(), delete_reason = p_reason WHERE id = p_workspace_id;
  RETURN 'ok';
END $$;

/** Calls a deletion off. Reinstating a workspace does the same. */
CREATE FUNCTION ops_cancel_deletion(p_workspace_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE workspaces SET delete_after = NULL, delete_requested_at = NULL, delete_reason = NULL
   WHERE id = p_workspace_id AND delete_after IS NOT NULL;
  RETURN FOUND;
END $$;

/** Workspaces waiting to be deleted, and those whose wait is over. */
CREATE FUNCTION ops_deletions()
RETURNS TABLE (id uuid, name text, slug text, delete_after timestamptz, delete_requested_at timestamptz, delete_reason text, due boolean)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT w.id, w.name, w.slug::text, w.delete_after, w.delete_requested_at, w.delete_reason,
         (w.delete_after <= now() AND w.suspended_at IS NOT NULL)
    FROM workspaces w WHERE w.delete_after IS NOT NULL ORDER BY w.delete_after
$$;

/**
 * Removes a workspace and everything in it. Only one that is suspended, is
 * not the demo, and whose wait is over; anything else returns -1 and nothing
 * is touched. Tables are emptied in whatever order their links to one another
 * allow, found by trying. If something cannot be removed the whole thing is
 * undone. Returns how many rows went.
 */
CREATE FUNCTION ops_purge_workspace(p_workspace_id uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  pending text[];
  later text[];
  t text;
  n integer;
  total integer := 0;
  pass integer := 0;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM workspaces w WHERE w.id = p_workspace_id AND NOT w.demo AND w.suspended_at IS NOT NULL AND w.delete_after <= now()) THEN
    RETURN -1;
  END IF;
  -- Row-level security is in force here as everywhere: this confines the function to the one workspace.
  PERFORM set_config('app.workspace_id', p_workspace_id::text, true);
  PERFORM set_config('app.desk', '', true);
  PERFORM set_config('app.membership_id', '', true);

  -- What operators did stays on record, without pointing at a workspace that is gone.
  UPDATE operator_audit SET workspace_id = NULL WHERE workspace_id = p_workspace_id;
  UPDATE signups SET workspace_id = NULL WHERE workspace_id = p_workspace_id;

  SELECT array_agg(c.table_name::text ORDER BY c.table_name) INTO pending
    FROM information_schema.columns c
    JOIN information_schema.tables b ON b.table_schema = c.table_schema AND b.table_name = c.table_name AND b.table_type = 'BASE TABLE'
   WHERE c.table_schema = 'public' AND c.column_name = 'workspace_id' AND c.table_name NOT IN ('operator_audit', 'signups');

  WHILE COALESCE(array_length(pending, 1), 0) > 0 AND pass < 30 LOOP
    pass := pass + 1;
    later := '{}';
    FOREACH t IN ARRAY pending LOOP
      BEGIN
        EXECUTE format('DELETE FROM %I WHERE workspace_id = $1', t) USING p_workspace_id;
        GET DIAGNOSTICS n = ROW_COUNT;
        total := total + n;
      EXCEPTION WHEN foreign_key_violation THEN
        -- Something else still points at these rows. It will be gone by the next pass.
        later := later || t;
      END;
    END LOOP;
    pending := later;
  END LOOP;
  IF COALESCE(array_length(pending, 1), 0) > 0 THEN
    RAISE EXCEPTION 'workspace % could not be deleted: rows remain in %', p_workspace_id, pending;
  END IF;

  DELETE FROM workspaces WHERE id = p_workspace_id;
  -- People who belonged only to that workspace no longer have an account.
  DELETE FROM staff_login_tokens k WHERE NOT EXISTS (SELECT 1 FROM staff_memberships m WHERE m.staff_user_id = k.staff_user_id);
  DELETE FROM staff_users u WHERE NOT EXISTS (SELECT 1 FROM staff_memberships m WHERE m.staff_user_id = u.id);
  RETURN total + 1;
END $$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['ops_schedule_deletion(uuid, timestamptz, text)', 'ops_cancel_deletion(uuid)', 'ops_deletions()', 'ops_purge_workspace(uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO logaxp_app', f);
  END LOOP;
END $$;
