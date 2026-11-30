-- A private calendar feed for each person.
--
-- Google Calendar, Outlook and Apple Calendar can subscribe to an address
-- and read it every few hours. That address cannot sign in, so it carries a
-- long secret of its own instead: only its hash is kept here. The feed holds
-- the person's own on-call turns and reminders, named by reference, never
-- with a customer's words. Making a new address ends the old one.

ALTER TABLE staff_memberships
  ADD COLUMN calendar_feed_hash text UNIQUE,
  ADD COLUMN calendar_feed_created_at timestamptz;

/** Whose feed an address is, found before the workspace is known. Only an active person's. */
CREATE FUNCTION resolve_calendar_feed(p_hash text)
RETURNS TABLE (workspace_id uuid, membership_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT m.workspace_id, m.id FROM staff_memberships m
   WHERE m.calendar_feed_hash = p_hash AND m.deactivated_at IS NULL AND NOT m.demo_visitor AND NOT m.support_visitor
     AND NOT workspace_is_suspended(m.workspace_id)
$$;
REVOKE ALL ON FUNCTION resolve_calendar_feed(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_calendar_feed(text) TO logaxp_app;
