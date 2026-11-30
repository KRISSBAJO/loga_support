-- Connected apps that post into channels, operational alerts, and incidents
-- that are worked together.
--
-- Until now an application could do one thing here: open a request. From here
-- a workspace can connect an application (Grafana, a warehouse system, its own
-- backend) that sends events. An event can become a message in a channel, or
-- an alert that somebody acknowledges, owns, escalates and resolves.
--
-- Two things are kept apart on purpose:
--   * Activity is personal: "Amaka mentioned you".
--   * Alerts are operational: "twenty shipments failed to synchronise".
-- Handing an alert to Amaka puts a line in her Activity that leads to the
-- same alert. The alert is not copied.
--
-- Delivery is recorded. Every request an application sends is kept with what
-- became of it, so an administrator can see why something did not arrive and
-- send it again. Sending it again never makes a second alert: an event is
-- known by its key, and a key is acted on once.

-- ---------------------------------------------------------------------------
-- Connected apps
-- ---------------------------------------------------------------------------

CREATE TABLE integrations (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  -- 'monitoring': alerts in the form Grafana and Alertmanager send them.
  -- 'events': the application's own events, turned into alerts by rules.
  kind          text NOT NULL CHECK (kind IN ('monitoring', 'events')),
  -- The name its messages are sent under, and the picture beside it (one of a fixed set the desk draws).
  name          text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  icon          text NOT NULL DEFAULT 'app' CHECK (icon ~ '^[a-z-]{1,20}$'),
  description   text CHECK (description IS NULL OR char_length(description) <= 300),
  -- The secret the application sends. Only its hash is kept. After a rotation
  -- the old one still works for a while, so the application can be moved over without a gap.
  token_hash                 text NOT NULL,
  token_hint                 text NOT NULL,
  previous_token_hash        text,
  previous_token_expires_at  timestamptz,
  -- Which event names are accepted (none listed: any), and which of an event's fields are kept. Nothing else is stored.
  allowed_events  text[] NOT NULL DEFAULT '{}',
  allowed_fields  text[] NOT NULL DEFAULT '{}',
  -- Where in what the application sends each thing is found, when it is not where it is expected.
  mapping         jsonb NOT NULL DEFAULT '{}',
  -- Where its alerts are posted unless a rule says otherwise.
  default_channel_id  uuid,
  -- An alert nobody has acknowledged after this long is escalated: to this person, or to the channel's queue lead.
  escalate_after_minutes  integer CHECK (escalate_after_minutes IS NULL OR escalate_after_minutes BETWEEN 1 AND 10080),
  escalate_to             uuid,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  disabled_at   timestamptz,
  last_success_at  timestamptz,
  last_failure_at  timestamptz,
  last_failure     text,
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, default_channel_id) REFERENCES channels (workspace_id, id) ON DELETE SET NULL (default_channel_id),
  FOREIGN KEY (workspace_id, escalate_to) REFERENCES staff_memberships (workspace_id, id),
  FOREIGN KEY (workspace_id, created_by) REFERENCES staff_memberships (workspace_id, id)
);
CREATE UNIQUE INDEX integrations_name_idx ON integrations (workspace_id, lower(name));

-- The channels an app may post to. It can post nowhere else.
CREATE TABLE integration_channels (
  workspace_id    uuid NOT NULL REFERENCES workspaces (id),
  integration_id  uuid NOT NULL,
  channel_id      uuid NOT NULL,
  PRIMARY KEY (integration_id, channel_id),
  FOREIGN KEY (workspace_id, integration_id) REFERENCES integrations (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, channel_id) REFERENCES channels (workspace_id, id) ON DELETE CASCADE
);

-- Turning an application's own events into alerts: "five payment.failed for
-- the same provider within ten minutes is one high alert".
CREATE TABLE alert_rules (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL REFERENCES workspaces (id),
  integration_id  uuid NOT NULL,
  name            text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  -- The event counted, by the name the application gives it.
  event           text NOT NULL CHECK (char_length(event) BETWEEN 1 AND 100),
  -- Events are counted together when these fields match. None: all of them together.
  group_by        text[] NOT NULL DEFAULT '{}',
  threshold       integer NOT NULL DEFAULT 1 CHECK (threshold BETWEEN 1 AND 10000),
  window_minutes  integer NOT NULL DEFAULT 10 CHECK (window_minutes BETWEEN 1 AND 1440),
  severity        text NOT NULL DEFAULT 'warning' CHECK (severity IN ('critical', 'high', 'warning', 'info')),
  -- What the alert is called. {count} and any grouped field in braces are filled in.
  title           text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  -- An event that says the trouble is over, and how long without the counted event means the same.
  resolve_event   text CHECK (resolve_event IS NULL OR char_length(resolve_event) BETWEEN 1 AND 100),
  quiet_minutes   integer CHECK (quiet_minutes IS NULL OR quiet_minutes BETWEEN 1 AND 10080),
  channel_id      uuid,
  enabled         boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, integration_id) REFERENCES integrations (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, channel_id) REFERENCES channels (workspace_id, id) ON DELETE SET NULL (channel_id)
);

-- Planned work. An alert that fires inside a window is kept but nobody is told.
CREATE TABLE maintenance_windows (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL REFERENCES workspaces (id),
  integration_id  uuid NOT NULL,
  -- Only alerts about this service, when one is named.
  service         text CHECK (service IS NULL OR char_length(service) BETWEEN 1 AND 100),
  starts_at       timestamptz NOT NULL,
  ends_at         timestamptz NOT NULL,
  reason          text CHECK (reason IS NULL OR char_length(reason) <= 200),
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  FOREIGN KEY (workspace_id, integration_id) REFERENCES integrations (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, created_by) REFERENCES staff_memberships (workspace_id, id)
);
CREATE INDEX maintenance_windows_idx ON maintenance_windows (integration_id, ends_at);

-- ---------------------------------------------------------------------------
-- Alerts
-- ---------------------------------------------------------------------------

CREATE TABLE alerts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL REFERENCES workspaces (id),
  integration_id  uuid NOT NULL,
  rule_id         uuid,
  -- What makes two events the same trouble. One alert for each, for good: when it comes back, it is the same alert, reopened.
  fingerprint     text NOT NULL CHECK (char_length(fingerprint) BETWEEN 1 AND 300),
  status          text NOT NULL CHECK (status IN ('firing', 'resolved')),
  title           text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 300),
  severity        text NOT NULL DEFAULT 'warning' CHECK (severity IN ('critical', 'high', 'warning', 'info')),
  service         text,
  environment     text,
  -- The technical labels and values, shown behind "Show details".
  labels          jsonb NOT NULL DEFAULT '{}',
  source_url      text,
  first_fired_at  timestamptz NOT NULL,
  fired_at        timestamptz NOT NULL,
  resolved_at     timestamptz,
  -- The time, by the sender's clock, of the newest event that changed this alert.
  -- An event older than this arrived late and changes nothing.
  last_event_at   timestamptz NOT NULL,
  acknowledged_at timestamptz,
  acknowledged_by uuid,
  owner_id        uuid,
  -- Fired during planned work: kept, and nobody was told.
  suppressed      boolean NOT NULL DEFAULT false,
  escalated_at    timestamptz,
  -- How many events it has gathered, and how many times it came back.
  events          integer NOT NULL DEFAULT 1,
  reopened        integer NOT NULL DEFAULT 0,
  channel_id      uuid,
  post_id         bigint REFERENCES channel_posts (id) ON DELETE SET NULL,
  incident_id     uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (integration_id, fingerprint),
  FOREIGN KEY (workspace_id, integration_id) REFERENCES integrations (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, rule_id) REFERENCES alert_rules (workspace_id, id) ON DELETE SET NULL (rule_id),
  FOREIGN KEY (workspace_id, acknowledged_by) REFERENCES staff_memberships (workspace_id, id),
  FOREIGN KEY (workspace_id, owner_id) REFERENCES staff_memberships (workspace_id, id),
  FOREIGN KEY (workspace_id, channel_id) REFERENCES channels (workspace_id, id) ON DELETE SET NULL (channel_id),
  FOREIGN KEY (workspace_id, incident_id) REFERENCES incidents (workspace_id, id) ON DELETE SET NULL (incident_id)
);
CREATE INDEX alerts_open_idx ON alerts (workspace_id, fired_at DESC) WHERE status = 'firing';
CREATE INDEX alerts_incident_idx ON alerts (incident_id) WHERE incident_id IS NOT NULL;

-- Everything that happened to an alert, in order. Nothing here is rewritten.
CREATE TABLE alert_events (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  alert_id      uuid NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('fired', 'refired', 'resolved', 'reopened', 'late', 'acknowledged', 'unacknowledged',
                                            'assigned', 'escalated', 'incident', 'announced', 'closed')),
  actor_id      uuid,
  -- When it happened by the sender's clock, and when it was written down here.
  occurred_at   timestamptz NOT NULL DEFAULT now(),
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- What identifies the sender's event. The same event sent twice is written once.
  event_key     text,
  data          jsonb NOT NULL DEFAULT '{}',
  FOREIGN KEY (workspace_id, alert_id) REFERENCES alerts (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, actor_id) REFERENCES staff_memberships (workspace_id, id)
);
CREATE UNIQUE INDEX alert_events_key_idx ON alert_events (alert_id, event_key) WHERE event_key IS NOT NULL;
CREATE INDEX alert_events_alert_idx ON alert_events (alert_id, id);

-- An application's own events, kept for as long as a rule could still count them.
CREATE TABLE app_events (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id    uuid NOT NULL REFERENCES workspaces (id),
  integration_id  uuid NOT NULL,
  event           text NOT NULL,
  event_key       text NOT NULL,
  occurred_at     timestamptz NOT NULL,
  received_at     timestamptz NOT NULL DEFAULT now(),
  -- Only the fields the workspace said it wanted kept.
  fields          jsonb NOT NULL DEFAULT '{}',
  alert_id        uuid,
  UNIQUE (integration_id, event_key),
  FOREIGN KEY (workspace_id, integration_id) REFERENCES integrations (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, alert_id) REFERENCES alerts (workspace_id, id) ON DELETE SET NULL (alert_id)
);
CREATE INDEX app_events_count_idx ON app_events (integration_id, event, occurred_at DESC);
CREATE INDEX app_events_alert_idx ON app_events (alert_id) WHERE alert_id IS NOT NULL;

-- What each request from an application was and what became of it.
CREATE TABLE integration_deliveries (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id    uuid NOT NULL REFERENCES workspaces (id),
  integration_id  uuid NOT NULL,
  received_at     timestamptz NOT NULL DEFAULT now(),
  -- 'accepted': it changed something. 'duplicate': already had it. 'late': older than what is known.
  -- 'ignored': nothing here wanted it. 'suppressed': planned work. 'rejected': it could not be read.
  outcome         text NOT NULL CHECK (outcome IN ('accepted', 'duplicate', 'late', 'ignored', 'suppressed', 'rejected', 'test')),
  detail          text CHECK (detail IS NULL OR char_length(detail) <= 500),
  -- One line for each thing the request held.
  results         jsonb NOT NULL DEFAULT '[]',
  -- What was sent, kept so it can be sent again. Cleared after thirty days.
  payload         jsonb,
  replay_of       bigint,
  replayed_by     uuid,
  FOREIGN KEY (workspace_id, integration_id) REFERENCES integrations (workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX integration_deliveries_idx ON integration_deliveries (integration_id, id DESC);

-- ---------------------------------------------------------------------------
-- Messages from apps
-- ---------------------------------------------------------------------------

ALTER TABLE channel_posts
  -- Sent by a connected app, not a person. Shown with an App badge.
  ADD COLUMN integration_id uuid,
  -- The alert this post is the conversation about (its first post), or an update to (a reply).
  ADD COLUMN alert_id uuid,
  -- For an update written by the system: what happened.
  ADD COLUMN app_event text CHECK (app_event IS NULL OR app_event IN ('fired', 'resolved', 'reopened', 'acknowledged', 'assigned', 'escalated', 'incident', 'message', 'test')),
  -- Came in from a Slack thread. Never sent back there.
  ADD COLUMN via_slack boolean NOT NULL DEFAULT false,
  ADD FOREIGN KEY (workspace_id, integration_id) REFERENCES integrations (workspace_id, id) ON DELETE SET NULL (integration_id),
  ADD FOREIGN KEY (workspace_id, alert_id) REFERENCES alerts (workspace_id, id) ON DELETE SET NULL (alert_id);

-- ---------------------------------------------------------------------------
-- Incidents worked together
-- ---------------------------------------------------------------------------

ALTER TABLE incidents
  -- Who is leading. They publish what customers are told.
  ADD COLUMN lead_id uuid,
  ADD FOREIGN KEY (workspace_id, lead_id) REFERENCES staff_memberships (workspace_id, id);

ALTER TABLE incident_updates
  -- 'update': something said. 'decision': something decided. 'system': something that happened (a lead named, a channel opened).
  ADD COLUMN kind text NOT NULL DEFAULT 'update' CHECK (kind IN ('update', 'decision', 'system'));

-- ---------------------------------------------------------------------------
-- Activity about an alert
-- ---------------------------------------------------------------------------

ALTER TABLE activity_items
  ADD COLUMN alert_id uuid,
  ADD FOREIGN KEY (workspace_id, alert_id) REFERENCES alerts (workspace_id, id) ON DELETE CASCADE;

/** Tells one person about an alert: it is theirs now, or nobody has picked it up. The line leads to the alert itself. */
CREATE FUNCTION add_alert_activity(p_membership_id uuid, p_kind text, p_actor_id uuid, p_alert_id uuid) RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  v_person text := COALESCE(current_setting('app.membership_id', true), '');
BEGIN
  IF p_membership_id IS NULL OR p_membership_id = p_actor_id THEN RETURN; END IF;
  PERFORM set_config('app.membership_id', '', true);
  INSERT INTO activity_items (workspace_id, membership_id, kind, actor_id, group_key, alert_id, actors)
  VALUES (current_workspace_id(), p_membership_id, p_kind, p_actor_id, 'alert:' || p_alert_id, p_alert_id,
          CASE WHEN p_actor_id IS NULL THEN '{}'::uuid[] ELSE ARRAY[p_actor_id] END)
  ON CONFLICT (membership_id, group_key) WHERE read_at IS NULL DO UPDATE
    SET events = activity_items.events + 1, kind = EXCLUDED.kind, actor_id = EXCLUDED.actor_id,
        actors = CASE WHEN p_actor_id IS NULL THEN activity_items.actors ELSE array_remove(activity_items.actors, p_actor_id) || p_actor_id END,
        updated_at = now();
  PERFORM set_config('app.membership_id', v_person, true);
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('app.membership_id', v_person, true);
  RAISE;
END $$;
GRANT EXECUTE ON FUNCTION add_alert_activity(uuid, text, uuid, uuid) TO logaxp_app;

-- ---------------------------------------------------------------------------
-- Slack
-- ---------------------------------------------------------------------------

-- One Slack workspace for each workspace here. The company makes its own Slack
-- app and gives us its bot token and signing secret; both are kept encrypted.
CREATE TABLE slack_connections (
  workspace_id               uuid PRIMARY KEY REFERENCES workspaces (id),
  team_id                    text,
  team_name                  text,
  bot_user_id                text,
  bot_token_ciphertext       text NOT NULL,
  signing_secret_ciphertext  text NOT NULL,
  connected_by               uuid,
  connected_at               timestamptz NOT NULL DEFAULT now(),
  last_ok_at                 timestamptz,
  last_error                 text,
  last_error_at              timestamptz
);

-- Which things are sent to which Slack channel.
CREATE TABLE slack_routes (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id        uuid NOT NULL REFERENCES workspaces (id),
  event               text NOT NULL CHECK (event IN ('alert', 'incident')),
  -- Only alerts from this app, or at least this serious, when set.
  integration_id      uuid,
  min_severity        text CHECK (min_severity IS NULL OR min_severity IN ('critical', 'high', 'warning', 'info')),
  slack_channel_id    text NOT NULL CHECK (char_length(slack_channel_id) BETWEEN 1 AND 40),
  slack_channel_name  text CHECK (slack_channel_name IS NULL OR char_length(slack_channel_name) <= 100),
  enabled             boolean NOT NULL DEFAULT true,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, integration_id) REFERENCES integrations (workspace_id, id) ON DELETE CASCADE
);

-- One line for each message meant for Slack. The key says what it is about:
-- the same thing is never queued twice, so a retry sends once.
CREATE TABLE slack_messages (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id      uuid NOT NULL REFERENCES workspaces (id),
  dedupe_key        text NOT NULL,
  kind              text NOT NULL,
  alert_id          uuid,
  incident_id       uuid,
  slack_channel_id  text NOT NULL,
  -- For an update: the message it is a reply under.
  root_id           bigint REFERENCES slack_messages (id) ON DELETE CASCADE,
  text              text NOT NULL,
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  attempts          integer NOT NULL DEFAULT 0,
  last_error        text,
  -- Slack's own name for the message once it is sent.
  slack_ts          text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  sent_at           timestamptz,
  UNIQUE (workspace_id, dedupe_key),
  FOREIGN KEY (workspace_id, alert_id) REFERENCES alerts (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, incident_id) REFERENCES incidents (workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX slack_messages_thread_idx ON slack_messages (workspace_id, slack_channel_id, slack_ts) WHERE slack_ts IS NOT NULL;
CREATE INDEX slack_messages_recent_idx ON slack_messages (workspace_id, id DESC);

-- What Slack has already told us, so the same event delivered twice is acted on once.
CREATE TABLE slack_inbound (
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  event_id      text NOT NULL,
  received_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, event_id)
);

-- ---------------------------------------------------------------------------
-- Who may read what
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['integrations', 'integration_channels', 'alert_rules', 'maintenance_windows', 'app_events',
                           'integration_deliveries', 'slack_connections', 'slack_routes', 'slack_messages', 'slack_inbound'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
         USING (workspace_id = current_workspace_id())
         WITH CHECK (workspace_id = current_workspace_id())', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO logaxp_app', t);
  END LOOP;
END $$;

-- An alert posted to a private channel is read by that channel's members. One posted nowhere, by everyone on the team.
ALTER TABLE alerts ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON alerts
  USING (workspace_id = current_workspace_id()
         AND (current_staff_id() IS NULL OR channel_id IS NULL OR EXISTS (SELECT 1 FROM channels c WHERE c.id = alerts.channel_id)))
  WITH CHECK (workspace_id = current_workspace_id());
ALTER TABLE alerts FORCE ROW LEVEL SECURITY;

ALTER TABLE alert_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON alert_events
  USING (workspace_id = current_workspace_id() AND (current_staff_id() IS NULL OR EXISTS (SELECT 1 FROM alerts a WHERE a.id = alert_events.alert_id)))
  WITH CHECK (workspace_id = current_workspace_id());
ALTER TABLE alert_events FORCE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON alerts, alert_events TO logaxp_app;

-- An app's request names itself by its secret alone, before the workspace is
-- known. This finds it, and nothing else about it.
CREATE FUNCTION resolve_integration_token(p_token_hash text)
RETURNS TABLE (workspace_id uuid, integration_id uuid, disabled boolean)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT i.workspace_id, i.id, i.disabled_at IS NOT NULL
    FROM integrations i
   WHERE i.token_hash = p_token_hash
      OR (i.previous_token_hash = p_token_hash AND i.previous_token_expires_at > now())
$$;
REVOKE ALL ON FUNCTION resolve_integration_token(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_integration_token(text) TO logaxp_app;
CREATE UNIQUE INDEX integrations_token_idx ON integrations (token_hash);
