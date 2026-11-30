-- Notifications that reach people: phase 2.
--
-- Phase 1 could tell a person something on their devices. This adds who is
-- told: an on-call rota, and a chain of people to try when an alert is left
-- unacknowledged. It adds two more ways to reach them (a text message, by SMS
-- or WhatsApp, and a post to Microsoft Teams), what a workspace insists on
-- whatever each person has chosen, and a record an administrator can read.

-- ---------------------------------------------------------------------------
-- A phone number, proved to be theirs
-- ---------------------------------------------------------------------------

ALTER TABLE staff_memberships
  -- In international form: +2348012345678.
  ADD COLUMN phone text CHECK (phone IS NULL OR phone ~ '^\+[1-9][0-9]{7,14}$'),
  -- Nothing is texted to a number until its owner has typed back the code sent to it.
  ADD COLUMN phone_verified_at timestamptz,
  ADD COLUMN phone_code_hash text,
  ADD COLUMN phone_code_expires_at timestamptz,
  ADD COLUMN phone_code_tries integer NOT NULL DEFAULT 0,
  ADD COLUMN phone_code_sent_at timestamptz,
  -- How a text reaches them, and for which kinds. Off until they choose.
  ADD COLUMN text_route text NOT NULL DEFAULT 'off' CHECK (text_route IN ('off', 'sms', 'whatsapp')),
  ADD COLUMN text_kinds text[] NOT NULL DEFAULT ARRAY['escalation'];

-- ---------------------------------------------------------------------------
-- What the workspace insists on
-- ---------------------------------------------------------------------------

CREATE TABLE notification_policies (
  workspace_id            uuid PRIMARY KEY REFERENCES workspaces (id),
  -- Kinds nobody can turn off for themselves.
  mandatory_kinds         text[] NOT NULL DEFAULT '{}',
  -- An escalation gets through a pause or quiet hours, whatever the person chose.
  urgent_always_breaks    boolean NOT NULL DEFAULT false,
  -- Whether text messages may be sent at all. They cost money.
  text_allowed            boolean NOT NULL DEFAULT true,
  -- A Microsoft Teams channel that hears every page. The address is a secret: whoever has it can post.
  teams_webhook_ciphertext text,
  teams_ok_at             timestamptz,
  teams_error             text,
  updated_at              timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE notification_policies ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON notification_policies USING (workspace_id = current_workspace_id()) WITH CHECK (workspace_id = current_workspace_id());
ALTER TABLE notification_policies FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON notification_policies TO logaxp_app;

-- ---------------------------------------------------------------------------
-- On call
-- ---------------------------------------------------------------------------
-- A rota: people in an order, each on for so many days, starting from a
-- moment. Who is on call at any time follows from that, so there is no table
-- of shifts to fall out of date. Someone covering for someone else is an
-- override: a person, from a time to a time.

CREATE TABLE oncall_schedules (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  name          text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  starts_at     timestamptz NOT NULL DEFAULT date_trunc('day', now()),
  shift_days    integer NOT NULL DEFAULT 7 CHECK (shift_days BETWEEN 1 AND 28),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id)
);
CREATE UNIQUE INDEX oncall_schedules_name_idx ON oncall_schedules (workspace_id, lower(name));

CREATE TABLE oncall_members (
  workspace_id   uuid NOT NULL,
  schedule_id    uuid NOT NULL,
  membership_id  uuid NOT NULL,
  position       integer NOT NULL,
  PRIMARY KEY (schedule_id, membership_id),
  FOREIGN KEY (workspace_id, schedule_id) REFERENCES oncall_schedules (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, membership_id) REFERENCES staff_memberships (workspace_id, id)
);

CREATE TABLE oncall_overrides (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id   uuid NOT NULL,
  schedule_id    uuid NOT NULL,
  membership_id  uuid NOT NULL,
  starts_at      timestamptz NOT NULL,
  ends_at        timestamptz NOT NULL,
  reason         text CHECK (reason IS NULL OR char_length(reason) <= 200),
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  FOREIGN KEY (workspace_id, schedule_id) REFERENCES oncall_schedules (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, membership_id) REFERENCES staff_memberships (workspace_id, id)
);
CREATE INDEX oncall_overrides_idx ON oncall_overrides (schedule_id, ends_at);

/** Who is on call for a rota at a moment. Someone covering comes first. Nobody, when the rota is empty. */
CREATE FUNCTION oncall_at(p_schedule_id uuid, p_at timestamptz DEFAULT now()) RETURNS uuid
LANGUAGE sql STABLE
AS $$
  SELECT COALESCE(
    (SELECT o.membership_id FROM oncall_overrides o JOIN staff_memberships m ON m.id = o.membership_id AND m.deactivated_at IS NULL
      WHERE o.schedule_id = p_schedule_id AND p_at >= o.starts_at AND p_at < o.ends_at ORDER BY o.created_at DESC LIMIT 1),
    (WITH people AS (
       SELECT om.membership_id, row_number() OVER (ORDER BY om.position) - 1 AS slot, count(*) OVER () AS total
         FROM oncall_members om JOIN staff_memberships m ON m.id = om.membership_id AND m.deactivated_at IS NULL
        WHERE om.schedule_id = p_schedule_id)
     SELECT p.membership_id FROM people p JOIN oncall_schedules s ON s.id = p_schedule_id
      WHERE p.slot = (floor(GREATEST(extract(epoch FROM p_at - s.starts_at), 0) / (s.shift_days * 86400))::bigint % p.total))
  )
$$;
GRANT EXECUTE ON FUNCTION oncall_at(uuid, timestamptz) TO logaxp_app;

-- ---------------------------------------------------------------------------
-- Who to try, and when
-- ---------------------------------------------------------------------------
-- A chain: page whoever is on call at once; if nobody has acknowledged in ten
-- minutes, page the next; and so on. Acknowledging stops it.

CREATE TABLE escalation_policies (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  name          text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id)
);
CREATE UNIQUE INDEX escalation_policies_name_idx ON escalation_policies (workspace_id, lower(name));

CREATE TABLE escalation_steps (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id   uuid NOT NULL,
  policy_id      uuid NOT NULL,
  position       integer NOT NULL CHECK (position BETWEEN 1 AND 10),
  -- Minutes after the alert fired. 0: at once.
  after_minutes  integer NOT NULL CHECK (after_minutes BETWEEN 0 AND 10080),
  -- Whoever is on call for a rota, or one named person.
  schedule_id    uuid,
  membership_id  uuid,
  UNIQUE (policy_id, position),
  CHECK ((schedule_id IS NULL) <> (membership_id IS NULL)),
  FOREIGN KEY (workspace_id, policy_id) REFERENCES escalation_policies (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, schedule_id) REFERENCES oncall_schedules (workspace_id, id),
  FOREIGN KEY (workspace_id, membership_id) REFERENCES staff_memberships (workspace_id, id)
);

-- A connected app's alerts follow a chain, in place of the single "escalate to" it had.
ALTER TABLE integrations
  ADD COLUMN escalation_policy_id uuid,
  ADD FOREIGN KEY (workspace_id, escalation_policy_id) REFERENCES escalation_policies (workspace_id, id);

-- Each time someone was paged about an alert. One line for each step of each firing, so a step is never taken twice.
CREATE TABLE alert_pages (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id   uuid NOT NULL,
  alert_id       uuid NOT NULL,
  -- The firing it belongs to: an alert that comes back starts its chain again.
  fired_at       timestamptz NOT NULL,
  position       integer NOT NULL,
  -- Null when the step had nobody to page: an empty rota.
  membership_id  uuid,
  schedule_id    uuid,
  paged_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (alert_id, fired_at, position),
  FOREIGN KEY (workspace_id, alert_id) REFERENCES alerts (workspace_id, id) ON DELETE CASCADE
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['oncall_schedules', 'oncall_members', 'oncall_overrides', 'escalation_policies', 'escalation_steps', 'alert_pages'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (workspace_id = current_workspace_id()) WITH CHECK (workspace_id = current_workspace_id())', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO logaxp_app', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- The record, for an administrator
-- ---------------------------------------------------------------------------
-- A person's notifications are theirs alone (migration 0047). An
-- administrator answering "why was nobody told?" needs the workspace's. This
-- reads them for the workspace in hand and nothing else; the API lets only an
-- administrator call it. A title says what happened and where, never what was
-- written, so there is nothing here an administrator could not already know.

CREATE FUNCTION workspace_delivery_log(p_before bigint, p_status text, p_route text, p_member uuid, p_limit integer)
RETURNS TABLE (id bigint, notification_id bigint, membership_id uuid, person text, kind text, title text, urgent boolean, route text, status text, reason text,
               device_label text, created_at timestamptz, opened_at timestamptz)
LANGUAGE plpgsql
AS $$
DECLARE
  v_person text := COALESCE(current_setting('app.membership_id', true), '');
BEGIN
  PERFORM set_config('app.membership_id', '', true);
  RETURN QUERY
    SELECT d.id, n.id, n.membership_id, m.display_name, n.kind, n.title, n.urgent, d.route, d.status, d.reason, d.device_label, d.created_at, n.opened_at
      FROM notification_deliveries d
      JOIN staff_notifications n ON n.id = d.notification_id
      JOIN staff_memberships m ON m.id = n.membership_id
     WHERE d.workspace_id = current_workspace_id()
       AND (p_before IS NULL OR d.id < p_before)
       AND (p_status IS NULL OR d.status = p_status)
       AND (p_route IS NULL OR d.route = p_route)
       AND (p_member IS NULL OR n.membership_id = p_member)
     ORDER BY d.id DESC
     LIMIT LEAST(GREATEST(p_limit, 1), 200);
  PERFORM set_config('app.membership_id', v_person, true);
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('app.membership_id', v_person, true);
  RAISE;
END $$;
GRANT EXECUTE ON FUNCTION workspace_delivery_log(bigint, text, text, uuid, integer) TO logaxp_app;

/** How the last seven days went, by route and outcome. */
CREATE FUNCTION workspace_delivery_summary()
RETURNS TABLE (route text, status text, total integer)
LANGUAGE plpgsql
AS $$
DECLARE
  v_person text := COALESCE(current_setting('app.membership_id', true), '');
BEGIN
  PERFORM set_config('app.membership_id', '', true);
  RETURN QUERY
    SELECT d.route, d.status, count(*)::int FROM notification_deliveries d
     WHERE d.workspace_id = current_workspace_id() AND d.created_at > now() - interval '7 days'
     GROUP BY d.route, d.status ORDER BY d.route, d.status;
  PERFORM set_config('app.membership_id', v_person, true);
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('app.membership_id', v_person, true);
  RAISE;
END $$;
GRANT EXECUTE ON FUNCTION workspace_delivery_summary() TO logaxp_app;

-- The worker visits workspaces that have a chain as well as those with connected apps: both are found the same way already,
-- since a chain only acts through a connected app's alerts.
