-- Each person's own time zone.
--
-- A team spread across countries keeps one clock for its work (the
-- workspace's, which decides working hours and reply targets) but each person
-- lives by their own. Set, it is the clock their calendar is shown on, and the
-- one their quiet hours and morning digest follow. Not set, the workspace's
-- clock is used, as before.

ALTER TABLE staff_memberships
  ADD COLUMN timezone text CHECK (timezone IS NULL OR char_length(timezone) BETWEEN 1 AND 64);

/** The clock a person lives by: their own, or else the workspace's. */
CREATE FUNCTION person_timezone(p_membership_id uuid) RETURNS text
LANGUAGE sql STABLE
AS $$
  SELECT COALESCE(m.timezone, w.timezone) FROM staff_memberships m JOIN workspaces w ON w.id = m.workspace_id WHERE m.id = p_membership_id
$$;
GRANT EXECUTE ON FUNCTION person_timezone(uuid) TO logaxp_app;
