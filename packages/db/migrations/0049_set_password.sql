-- Setting a new password.
--
-- Someone who forgot their password could always get back in with a link sent
-- to their email, but once in there was no way to choose a new password, so
-- they needed a link every time. This adds it.
--
-- A new password needs proof of who is asking: the current password, or
-- having just come in through a link sent to their email. A session
-- remembers whether it began with such a link.

ALTER TABLE staff_sessions ADD COLUMN by_link boolean NOT NULL DEFAULT false;

/** The stored hash for one account, to check a current password against. */
CREATE FUNCTION staff_password_hash(p_staff_user_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$ SELECT password_hash FROM staff_users WHERE id = p_staff_user_id $$;
REVOKE ALL ON FUNCTION staff_password_hash(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff_password_hash(uuid) TO logaxp_app;

CREATE FUNCTION set_staff_password(p_staff_user_id uuid, p_password_hash text) RETURNS void
LANGUAGE sql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$ UPDATE staff_users SET password_hash = p_password_hash WHERE id = p_staff_user_id $$;
REVOKE ALL ON FUNCTION set_staff_password(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION set_staff_password(uuid, text) TO logaxp_app;
