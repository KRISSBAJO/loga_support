-- The public demo.
--
-- One workspace can be marked as the demo. Anyone may walk into it from the
-- "View demo" page, with no account: they are signed in as its visitor, a
-- member of staff who can open everything an agent sees and change nothing,
-- or as its visiting customer in the help center, who likewise cannot write.
--
-- The demo's content is put there by its own administrator (pnpm demo:setup)
-- and stays as it was left: nothing a visitor does reaches the database. So
-- that it does not grow old, its dates are moved forward once a day.

ALTER TABLE workspaces
  ADD COLUMN demo boolean NOT NULL DEFAULT false,
  ADD COLUMN demo_refreshed_at timestamptz;
-- There is one demo.
CREATE UNIQUE INDEX workspaces_one_demo_idx ON workspaces ((true)) WHERE demo;

-- The member of staff, and the customer, that visitors are signed in as.
ALTER TABLE staff_memberships ADD COLUMN demo_visitor boolean NOT NULL DEFAULT false;
ALTER TABLE contacts ADD COLUMN demo_visitor boolean NOT NULL DEFAULT false;

-- Where a visitor is to be signed in. Called before anyone is signed in, so
-- it runs with its owner's rights and tells only this.
CREATE FUNCTION demo_entry()
RETURNS TABLE (workspace_id uuid, slug text, staff_user_id uuid, membership_id uuid, desks text[], contact_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT w.id, w.slug::text, m.staff_user_id, m.id, m.desks::text[],
         (SELECT c.id FROM contacts c WHERE c.workspace_id = w.id AND c.demo_visitor AND c.erased_at IS NULL LIMIT 1)
    FROM workspaces w
    JOIN staff_memberships m ON m.workspace_id = w.id AND m.demo_visitor AND m.deactivated_at IS NULL
   WHERE w.demo
   LIMIT 1
$$;
REVOKE ALL ON FUNCTION demo_entry() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION demo_entry() TO logaxp_app;

/** Whether the current workspace is the demo. */
CREATE FUNCTION workspace_is_demo() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$ SELECT COALESCE((SELECT w.demo FROM workspaces w WHERE w.id = current_workspace_id()), false) $$;
REVOKE ALL ON FUNCTION workspace_is_demo() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION workspace_is_demo() TO logaxp_app;

/**
 * Moves the demo's dates forward by however long it is since they were last
 * moved, so a request that was "due in two hours" yesterday is due in two
 * hours today. Whole days only, so working hours still fall where they did.
 * The history of a request is append-only for the application, which is why
 * this runs with its owner's rights. Returns the days moved.
 */
CREATE FUNCTION refresh_demo_workspace() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  demo_id uuid;
  days integer;
  step interval;
BEGIN
  SELECT w.id, floor(extract(epoch FROM now() - COALESCE(w.demo_refreshed_at, now())) / 86400)::int
    INTO demo_id, days
    FROM workspaces w WHERE w.demo FOR UPDATE;
  IF demo_id IS NULL THEN RETURN 0; END IF;
  IF days IS NULL OR days < 1 THEN
    UPDATE workspaces SET demo_refreshed_at = COALESCE(demo_refreshed_at, now()) WHERE id = demo_id;
    RETURN 0;
  END IF;
  step := make_interval(days => days);
  PERFORM set_config('app.workspace_id', demo_id::text, true);

  UPDATE tickets SET
    created_at = created_at + step, updated_at = updated_at + step,
    next_response_due_at = next_response_due_at + step, resolution_due_at = resolution_due_at + step,
    first_response_at = first_response_at + step, resolved_at = resolved_at + step, reopen_until = reopen_until + step,
    response_breached_at = response_breached_at + step, resolution_breached_at = resolution_breached_at + step,
    response_warned_for = response_warned_for + step
   WHERE workspace_id = demo_id;
  UPDATE messages SET created_at = created_at + step WHERE workspace_id = demo_id;
  UPDATE ticket_events SET created_at = created_at + step WHERE workspace_id = demo_id;
  UPDATE incidents SET created_at = created_at + step, updated_at = updated_at + step, resolved_at = resolved_at + step WHERE workspace_id = demo_id;
  UPDATE incident_updates SET created_at = created_at + step WHERE workspace_id = demo_id;
  UPDATE workspaces SET demo_refreshed_at = demo_refreshed_at + step WHERE id = demo_id;
  RETURN days;
END $$;
REVOKE ALL ON FUNCTION refresh_demo_workspace() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION refresh_demo_workspace() TO logaxp_app;
