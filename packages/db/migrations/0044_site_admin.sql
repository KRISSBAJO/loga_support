-- The site admin: running the platform, not one workspace.
--
-- Until now an operator was whoever held one shared key, and the console could
-- only watch. From here operators are named people with roles, and they can
-- look after workspaces: see where each stands, extend a trial, suspend one
-- that is abusing the service, end a person's sessions, and, when a workspace
-- has asked for help and said so, look inside it for a short, recorded time.
--
-- Two rules are built into the database, not left to the application:
--   * An operator never reads a workspace's requests through the console. The
--     functions below return counts, names of staff and plan details. Looking
--     at requests needs support access, which the workspace itself must allow.
--   * Support access is read-only and ends by itself. The membership it uses
--     is never an active member of the team: it is in no list, takes no seat,
--     cannot be mentioned or assigned, and can change nothing.

-- ---------------------------------------------------------------------------
-- Operators
-- ---------------------------------------------------------------------------

CREATE TABLE operators (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email            citext NOT NULL UNIQUE,
  display_name     text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 80),
  password_hash    text NOT NULL,
  -- owner: everything, including other operators. admin: workspaces, people, plans.
  -- support: look, un-stick, end sessions, support access. finance: money and trials. readonly: look.
  role             text NOT NULL CHECK (role IN ('owner', 'admin', 'support', 'finance', 'readonly')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid REFERENCES operators (id),
  disabled_at      timestamptz,
  last_sign_in_at  timestamptz
);
GRANT SELECT, INSERT, UPDATE ON operators TO logaxp_app;

-- A session belongs to a named operator, or to nobody: the platform key, kept
-- for setting up the first operator and for getting back in if all are lost.
ALTER TABLE operator_sessions ADD COLUMN operator_id uuid REFERENCES operators (id);

-- ---------------------------------------------------------------------------
-- What an operator can set on a workspace
-- ---------------------------------------------------------------------------

ALTER TABLE workspaces
  -- Suspended: nobody on its team can use it and nothing new is accepted. Nothing is deleted.
  ADD COLUMN suspended_at timestamptz,
  ADD COLUMN suspended_reason text CHECK (suspended_reason IS NULL OR char_length(suspended_reason) BETWEEN 1 AND 500),
  -- Something to keep an eye on. Changes nothing for the workspace.
  ADD COLUMN flagged boolean NOT NULL DEFAULT false,
  -- Operators' own notes about this workspace. Never shown to it.
  ADD COLUMN operator_note text CHECK (operator_note IS NULL OR char_length(operator_note) <= 2000),
  -- Set by the workspace's own administrator: until when the platform's support team may look inside.
  ADD COLUMN support_access_until timestamptz;

/** Whether a workspace is suspended. Asked before anyone is let in, so it tells only this. */
CREATE FUNCTION workspace_is_suspended(p_workspace_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$ SELECT COALESCE((SELECT w.suspended_at IS NOT NULL FROM workspaces w WHERE w.id = p_workspace_id), false) $$;
REVOKE ALL ON FUNCTION workspace_is_suspended(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION workspace_is_suspended(uuid) TO logaxp_app;

/** Suspends or reinstates, flags, and notes. Returns false for a workspace that does not exist. */
CREATE FUNCTION ops_set_workspace(p_workspace_id uuid, p_suspend boolean, p_reason text, p_flagged boolean, p_set_note boolean, p_note text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE workspaces w
     SET suspended_at = CASE WHEN p_suspend IS NULL THEN w.suspended_at WHEN p_suspend THEN COALESCE(w.suspended_at, now()) ELSE NULL END,
         suspended_reason = CASE WHEN p_suspend IS NULL THEN w.suspended_reason WHEN p_suspend THEN p_reason ELSE NULL END,
         flagged = COALESCE(p_flagged, w.flagged),
         operator_note = CASE WHEN p_set_note THEN NULLIF(p_note, '') ELSE w.operator_note END
   WHERE w.id = p_workspace_id AND NOT w.demo;
  IF NOT FOUND THEN RETURN false; END IF;
  -- Suspending ends every session on the spot.
  IF p_suspend THEN UPDATE staff_sessions SET revoked_at = now() WHERE workspace_id = p_workspace_id AND revoked_at IS NULL; END IF;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION ops_set_workspace(uuid, boolean, text, boolean, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops_set_workspace(uuid, boolean, text, boolean, boolean, text) TO logaxp_app;

/** Moves the end of a workspace's trial, or starts one for a workspace that has no plan record. A workspace that is paying is left alone. */
CREATE FUNCTION ops_set_trial(p_workspace_id uuid, p_ends_at timestamptz) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM workspaces WHERE id = p_workspace_id AND NOT demo) THEN RETURN false; END IF;
  INSERT INTO billing_accounts (workspace_id, trial_ends_at) VALUES (p_workspace_id, p_ends_at)
  ON CONFLICT (workspace_id) DO UPDATE SET trial_ends_at = EXCLUDED.trial_ends_at, updated_at = now()
   WHERE billing_accounts.status = 'trialing';
  RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION ops_set_trial(uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops_set_trial(uuid, timestamptz) TO logaxp_app;

-- The membership support looks through. Never an active member: it is kept
-- deactivated, so it is in no list, takes no seat and cannot be picked for
-- anything. Only a support session, below, can use it.
ALTER TABLE staff_memberships ADD COLUMN support_visitor boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX staff_memberships_support_idx ON staff_memberships (workspace_id) WHERE support_visitor;

-- ---------------------------------------------------------------------------
-- Looking across workspaces: counts and plans, never content
-- ---------------------------------------------------------------------------

CREATE FUNCTION ops_workspace_list()
RETURNS TABLE (
  id uuid, slug text, name text, created_at timestamptz, demo boolean, suspended_at timestamptz, suspended_reason text, flagged boolean,
  operator_note text, support_access_until timestamptz, ai_enabled boolean, employee_desk boolean,
  billing_status text, trial_ends_at timestamptz, cancel_at_period_end boolean, current_period_end timestamptz, provider text, country text,
  currency text, seats integer, unit_amount integer, failed_charges integer,
  staff integer, tickets integer, open_tickets integer, tickets_30d integer, last_activity timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT w.id, w.slug::text, w.name, w.created_at, w.demo, w.suspended_at, w.suspended_reason, w.flagged, w.operator_note, w.support_access_until,
         w.ai_enabled, w.employee_desk,
         b.status, b.trial_ends_at, COALESCE(b.cancel_at_period_end, false), b.current_period_end, b.provider, b.country, b.currency, b.seats, b.unit_amount,
         COALESCE(b.failed_charges, 0),
         (SELECT count(*)::int FROM staff_memberships m WHERE m.workspace_id = w.id AND m.deactivated_at IS NULL AND NOT m.demo_visitor),
         (SELECT count(*)::int FROM tickets t WHERE t.workspace_id = w.id),
         (SELECT count(*)::int FROM tickets t WHERE t.workspace_id = w.id AND t.status = 'open'),
         (SELECT count(*)::int FROM tickets t WHERE t.workspace_id = w.id AND t.created_at > now() - interval '30 days'),
         (SELECT max(t.updated_at) FROM tickets t WHERE t.workspace_id = w.id)
    FROM workspaces w LEFT JOIN billing_accounts b ON b.workspace_id = w.id
   ORDER BY w.created_at DESC
$$;
REVOKE ALL ON FUNCTION ops_workspace_list() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops_workspace_list() TO logaxp_app;

/** People who can sign in, found by part of an email address or a name, with the workspaces each belongs to. */
CREATE FUNCTION ops_find_people(p_query text)
RETURNS TABLE (staff_user_id uuid, email text, created_at timestamptz, memberships jsonb, active_sessions integer, last_session_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT u.id, u.email::text, u.created_at,
         COALESCE((SELECT jsonb_agg(jsonb_build_object('workspace_id', w.id, 'workspace', w.name, 'slug', w.slug, 'name', m.display_name, 'role', m.role,
                                                       'active', m.deactivated_at IS NULL) ORDER BY w.name)
                     FROM staff_memberships m JOIN workspaces w ON w.id = m.workspace_id
                    WHERE m.staff_user_id = u.id AND NOT m.demo_visitor AND NOT m.support_visitor), '[]'::jsonb),
         (SELECT count(*)::int FROM staff_sessions s WHERE s.staff_user_id = u.id AND s.revoked_at IS NULL AND s.expires_at > now()),
         (SELECT max(s.created_at) FROM staff_sessions s WHERE s.staff_user_id = u.id)
    FROM staff_users u
   WHERE (u.email::text ILIKE '%' || p_query || '%'
          OR EXISTS (SELECT 1 FROM staff_memberships m WHERE m.staff_user_id = u.id AND m.display_name ILIKE '%' || p_query || '%'))
     AND EXISTS (SELECT 1 FROM staff_memberships m WHERE m.staff_user_id = u.id AND NOT m.demo_visitor AND NOT m.support_visitor)
   ORDER BY u.email LIMIT 50
$$;

/** Ends every session a person has, in every workspace. Returns how many were ended. */
CREATE FUNCTION ops_end_sessions(p_staff_user_id uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE n integer;
BEGIN
  UPDATE staff_sessions SET revoked_at = now() WHERE staff_user_id = p_staff_user_id AND revoked_at IS NULL AND expires_at > now();
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

/** Subscriptions by currency, and the workspaces whose money needs attention. Amounts are in the currency's smallest unit. */
CREATE FUNCTION ops_money() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'by_currency', COALESCE((
      SELECT jsonb_agg(row_to_json(c)) FROM (
        SELECT b.currency, count(*)::int AS subscriptions, sum(b.seats)::int AS seats, sum(b.seats::bigint * b.unit_amount)::bigint AS monthly,
               count(*) FILTER (WHERE b.cancel_at_period_end)::int AS cancelling
          FROM billing_accounts b JOIN workspaces w ON w.id = b.workspace_id AND NOT w.demo
         WHERE b.status = 'active' AND b.currency IS NOT NULL GROUP BY b.currency ORDER BY b.currency) c), '[]'::jsonb),
    'states', (
      SELECT jsonb_build_object(
        'trialing', count(*) FILTER (WHERE b.status = 'trialing' AND b.trial_ends_at > now()),
        'trial_ended', count(*) FILTER (WHERE b.status = 'trialing' AND b.trial_ends_at <= now()),
        'active', count(*) FILTER (WHERE b.status = 'active'),
        'past_due', count(*) FILTER (WHERE b.status = 'past_due'),
        'cancelled', count(*) FILTER (WHERE b.status = 'cancelled'))
        FROM billing_accounts b JOIN workspaces w ON w.id = b.workspace_id AND NOT w.demo),
    'needs_attention', COALESCE((
      SELECT jsonb_agg(row_to_json(n) ORDER BY n.sort_at) FROM (
        SELECT w.id, w.name, w.slug, 'past_due' AS why, b.failed_charges, b.last_charge_attempt_at AS at, b.currency, b.seats, b.unit_amount, b.last_charge_attempt_at AS sort_at
          FROM billing_accounts b JOIN workspaces w ON w.id = b.workspace_id WHERE b.status = 'past_due'
        UNION ALL
        SELECT w.id, w.name, w.slug, 'cancelling', 0, b.current_period_end, b.currency, b.seats, b.unit_amount, b.current_period_end
          FROM billing_accounts b JOIN workspaces w ON w.id = b.workspace_id WHERE b.status = 'active' AND b.cancel_at_period_end
        UNION ALL
        SELECT w.id, w.name, w.slug, 'trial_ending', 0, b.trial_ends_at, NULL, NULL, NULL, b.trial_ends_at
          FROM billing_accounts b JOIN workspaces w ON w.id = b.workspace_id AND NOT w.demo
         WHERE b.status = 'trialing' AND b.trial_ends_at BETWEEN now() AND now() + interval '7 days') n), '[]'::jsonb),
    'events', COALESCE((
      SELECT jsonb_agg(row_to_json(e)) FROM (SELECT provider, type, received_at FROM billing_events ORDER BY id DESC LIMIT 40) e), '[]'::jsonb)
  )
$$;

/** Registrations and new workspaces by day, what became of trials, and which workspaces are busy or quiet. */
CREATE FUNCTION ops_growth(p_days integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'days', (
      SELECT jsonb_agg(jsonb_build_object(
               'day', d::date,
               'started', (SELECT count(*) FROM signups s WHERE s.created_at::date = d::date),
               'finished', (SELECT count(*) FROM signups s WHERE s.completed_at::date = d::date),
               'workspaces', (SELECT count(*) FROM workspaces w WHERE w.created_at::date = d::date AND NOT w.demo)) ORDER BY d)
        FROM generate_series(current_date - (p_days - 1), current_date, interval '1 day') d),
    'trials', (
      SELECT jsonb_build_object(
        'running', count(*) FILTER (WHERE b.status = 'trialing' AND b.trial_ends_at > now()),
        'converted', count(*) FILTER (WHERE b.status IN ('active', 'past_due')),
        'lapsed', count(*) FILTER (WHERE (b.status = 'trialing' AND b.trial_ends_at <= now()) OR b.status = 'cancelled'))
        FROM billing_accounts b JOIN workspaces w ON w.id = b.workspace_id AND NOT w.demo),
    'busiest', COALESCE((
      SELECT jsonb_agg(row_to_json(x)) FROM (
        SELECT w.id, w.name, w.slug, count(t.id)::int AS requests_7d
          FROM workspaces w JOIN tickets t ON t.workspace_id = w.id AND t.created_at > now() - interval '7 days'
         WHERE NOT w.demo GROUP BY w.id ORDER BY count(t.id) DESC LIMIT 10) x), '[]'::jsonb),
    'quiet', COALESCE((
      SELECT jsonb_agg(row_to_json(x)) FROM (
        SELECT w.id, w.name, w.slug, w.created_at, (SELECT max(t.created_at) FROM tickets t WHERE t.workspace_id = w.id) AS last_request_at
          FROM workspaces w
         WHERE NOT w.demo AND w.suspended_at IS NULL AND w.created_at < now() - interval '7 days'
           AND NOT EXISTS (SELECT 1 FROM tickets t WHERE t.workspace_id = w.id AND t.created_at > now() - interval '30 days')
         ORDER BY w.created_at DESC LIMIT 20) x), '[]'::jsonb)
  )
$$;

/** What each workspace is using of the costly parts: AI, alerts from apps, Slack and stored files. Thirty days. */
CREATE FUNCTION ops_usage()
RETURNS TABLE (id uuid, name text, slug text, ai_calls integer, ai_input_tokens bigint, ai_output_tokens bigint, apps integer, alerts_firing integer,
               app_requests_rejected integer, slack_connected boolean, slack_failed integer, stored_bytes bigint)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT w.id, w.name, w.slug::text,
         (SELECT count(*)::int FROM ai_usage a WHERE a.workspace_id = w.id AND a.created_at > now() - interval '30 days'),
         (SELECT COALESCE(sum(a.input_tokens), 0)::bigint FROM ai_usage a WHERE a.workspace_id = w.id AND a.created_at > now() - interval '30 days'),
         (SELECT COALESCE(sum(a.output_tokens), 0)::bigint FROM ai_usage a WHERE a.workspace_id = w.id AND a.created_at > now() - interval '30 days'),
         (SELECT count(*)::int FROM integrations i WHERE i.workspace_id = w.id),
         (SELECT count(*)::int FROM alerts a WHERE a.workspace_id = w.id AND a.status = 'firing' AND NOT a.suppressed),
         (SELECT count(*)::int FROM integration_deliveries d WHERE d.workspace_id = w.id AND d.outcome = 'rejected' AND d.received_at > now() - interval '7 days'),
         EXISTS (SELECT 1 FROM slack_connections s WHERE s.workspace_id = w.id),
         (SELECT count(*)::int FROM slack_messages s WHERE s.workspace_id = w.id AND s.status = 'failed' AND s.created_at > now() - interval '7 days'),
         (SELECT COALESCE(sum(f.size_bytes), 0)::bigint FROM attachments f WHERE f.workspace_id = w.id)
    FROM workspaces w WHERE NOT w.demo
   ORDER BY 5 DESC, w.name
$$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['ops_find_people(text)', 'ops_end_sessions(uuid)', 'ops_money()', 'ops_growth(integer)', 'ops_usage()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO logaxp_app', f);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- Support access
-- ---------------------------------------------------------------------------

-- (The support membership's own column is added near the top, because the functions above read it.)

-- Each time an operator looked inside a workspace: who, why, from when to when.
CREATE TABLE support_access (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  operator_id   uuid REFERENCES operators (id),
  operator_name text NOT NULL,
  reason        text NOT NULL CHECK (char_length(reason) BETWEEN 5 AND 500),
  started_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  ended_at      timestamptz,
  session_id    uuid
);
CREATE INDEX support_access_workspace_idx ON support_access (workspace_id, started_at DESC);
ALTER TABLE support_access ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON support_access USING (workspace_id = current_workspace_id());
ALTER TABLE support_access FORCE ROW LEVEL SECURITY;
-- The workspace reads its own. Only the functions below write.
GRANT SELECT ON support_access TO logaxp_app;

-- Someone looking through support access sees what an administrator sees, and
-- no more: not a confidential employee request, not a private channel.
CREATE OR REPLACE FUNCTION staff_can_see(p_membership_id uuid, p_desk text, p_service_id uuid, p_confidential boolean)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM staff_memberships m
     WHERE m.id = p_membership_id
       AND m.workspace_id = current_workspace_id()
       AND (m.deactivated_at IS NULL OR m.support_visitor)
       AND p_desk = ANY (m.desks)
       AND (p_desk = 'customer'
            OR (m.role = 'admin' AND NOT p_confidential)
            OR EXISTS (SELECT 1 FROM service_staff s
                        WHERE s.workspace_id = m.workspace_id AND s.service_id = p_service_id AND s.membership_id = m.id))
  )
$$;

/**
 * Starts a look inside a workspace. Refused unless the workspace's own
 * administrator has allowed it and that permission has not run out. Makes a
 * session for the support membership that ends when the permission does or
 * after the minutes asked for, whichever is sooner, and writes it into the
 * workspace's own audit log. Returns when it ends, or nothing if refused.
 */
CREATE FUNCTION ops_start_support_access(p_workspace_id uuid, p_operator_id uuid, p_operator_name text, p_reason text, p_minutes integer, p_token_hash text)
RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_until timestamptz;
  v_ends timestamptz;
  v_user uuid;
  v_member uuid;
  v_session uuid;
  v_desks text[];
BEGIN
  SELECT w.support_access_until, CASE WHEN w.employee_desk THEN ARRAY['customer', 'employee'] ELSE ARRAY['customer'] END
    INTO v_until, v_desks FROM workspaces w WHERE w.id = p_workspace_id AND NOT w.demo;
  IF v_until IS NULL OR v_until <= now() THEN RETURN NULL; END IF;
  v_ends := LEAST(v_until, now() + make_interval(mins => LEAST(GREATEST(p_minutes, 5), 120)));

  SELECT m.id, m.staff_user_id INTO v_member, v_user FROM staff_memberships m WHERE m.workspace_id = p_workspace_id AND m.support_visitor;
  IF v_member IS NULL THEN
    -- An account nobody can sign in to: its password is not the hash of anything.
    INSERT INTO staff_users (email, password_hash) VALUES ('support+' || p_workspace_id || '@support.invalid', 'none') RETURNING id INTO v_user;
    INSERT INTO staff_memberships (workspace_id, staff_user_id, display_name, role, deactivated_at, support_visitor, desks)
    VALUES (p_workspace_id, v_user, 'LogaRelay support', 'admin', now(), true, v_desks) RETURNING id INTO v_member;
  ELSE
    UPDATE staff_memberships SET desks = v_desks WHERE id = v_member;
  END IF;

  INSERT INTO staff_sessions (token_hash, staff_user_id, workspace_id, membership_id, expires_at)
  VALUES (p_token_hash, v_user, p_workspace_id, v_member, v_ends) RETURNING id INTO v_session;
  INSERT INTO support_access (workspace_id, operator_id, operator_name, reason, expires_at, session_id)
  VALUES (p_workspace_id, p_operator_id, p_operator_name, p_reason, v_ends, v_session);
  INSERT INTO audit_log (workspace_id, actor_type, action, data)
  VALUES (p_workspace_id, 'operator', 'support.access_started', jsonb_build_object('by', p_operator_name, 'reason', p_reason, 'until', v_ends));
  RETURN v_ends;
END $$;

/** Ends every look inside a workspace that is still going. Called by an operator, or by the workspace when it withdraws permission. */
CREATE FUNCTION end_support_access(p_workspace_id uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE n integer;
BEGIN
  UPDATE staff_sessions s SET revoked_at = now()
    FROM staff_memberships m
   WHERE m.id = s.membership_id AND m.support_visitor AND s.workspace_id = p_workspace_id AND s.revoked_at IS NULL AND s.expires_at > now();
  GET DIAGNOSTICS n = ROW_COUNT;
  UPDATE support_access SET ended_at = now() WHERE workspace_id = p_workspace_id AND ended_at IS NULL AND expires_at > now();
  IF n > 0 THEN
    INSERT INTO audit_log (workspace_id, actor_type, action, data) VALUES (p_workspace_id, 'system', 'support.access_ended', '{}');
  END IF;
  RETURN n;
END $$;

REVOKE ALL ON FUNCTION ops_start_support_access(uuid, uuid, text, text, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops_start_support_access(uuid, uuid, text, text, integer, text) TO logaxp_app;
REVOKE ALL ON FUNCTION end_support_access(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION end_support_access(uuid) TO logaxp_app;

/** The workspace's administrator allows support to look, until a time, or stops allowing it. Only on the current workspace. */
CREATE FUNCTION set_support_access(p_until timestamptz) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE workspaces SET support_access_until = p_until WHERE id = current_workspace_id();
  IF p_until IS NULL OR p_until <= now() THEN PERFORM end_support_access(current_workspace_id()); END IF;
END $$;
REVOKE ALL ON FUNCTION set_support_access(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION set_support_access(timestamptz) TO logaxp_app;

-- The same for the quicker check the customer desk uses.
CREATE OR REPLACE FUNCTION staff_works_customer_desk() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM staff_memberships m
     WHERE m.id = current_staff_id()
       AND m.workspace_id = current_workspace_id()
       AND (m.deactivated_at IS NULL OR m.support_visitor)
       AND 'customer' = ANY (m.desks)
  )
$$;
