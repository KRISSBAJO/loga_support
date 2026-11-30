-- Notifications that reach people: phase 1.
--
-- Until now the desk told its people things in separate ways: an email here,
-- a line in Activity there, each with its own rules. From here everything
-- sent to a member of staff is one record, with one line for each way it was
-- sent (or deliberately not sent) and whether it arrived. That record is what
-- push, quiet hours, digests and, later, on-call and SMS are built on.
--
-- A notification says that something happened and where. It does not carry
-- what a customer wrote: a push message goes through Apple's, Google's or
-- Mozilla's servers on its way to a phone, and the words stay here.

-- ---------------------------------------------------------------------------
-- What each person has chosen
-- ---------------------------------------------------------------------------

ALTER TABLE staff_memberships
  -- Do not disturb, until a time. Nothing is pushed; everything still waits in Activity.
  ADD COLUMN dnd_until timestamptz,
  -- Quiet hours every day, by the workspace's clock. May run past midnight (22:00 to 07:00).
  ADD COLUMN quiet_from time,
  ADD COLUMN quiet_to time,
  -- Whether an escalation breaks through do-not-disturb and quiet hours.
  ADD COLUMN urgent_breaks_quiet boolean NOT NULL DEFAULT true,
  -- Which kinds of activity are pushed to their devices.
  ADD COLUMN push_kinds text[] NOT NULL DEFAULT ARRAY['mention', 'reply', 'assigned', 'escalation', 'reminder'],
  -- A summary of what is still unread, by email, each morning or each Monday.
  ADD COLUMN digest text NOT NULL DEFAULT 'off' CHECK (digest IN ('off', 'daily', 'weekly')),
  ADD COLUMN digest_sent_on date,
  ADD CHECK ((quiet_from IS NULL) = (quiet_to IS NULL));

-- In a channel: told about everything, only when mentioned, or nothing at all.
ALTER TABLE channel_members
  ADD COLUMN notify text NOT NULL DEFAULT 'all' CHECK (notify IN ('all', 'mentions', 'none'));

-- ---------------------------------------------------------------------------
-- Where a person can be reached
-- ---------------------------------------------------------------------------

CREATE TABLE staff_devices (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id   uuid NOT NULL REFERENCES workspaces (id),
  membership_id  uuid NOT NULL,
  -- 'web': a browser, through the browser maker's push service. 'expo': the mobile app.
  kind           text NOT NULL CHECK (kind IN ('web', 'expo')),
  -- A browser's push address, or the mobile app's push token.
  endpoint       text NOT NULL CHECK (char_length(endpoint) BETWEEN 10 AND 2000),
  -- A browser's keys: what is sent to it is encrypted so that only it can read it.
  p256dh         text,
  auth           text,
  label          text CHECK (label IS NULL OR char_length(label) <= 120),
  created_at     timestamptz NOT NULL DEFAULT now(),
  last_sent_at   timestamptz,
  UNIQUE (membership_id, endpoint),
  CHECK (kind <> 'web' OR (p256dh IS NOT NULL AND auth IS NOT NULL)),
  FOREIGN KEY (workspace_id, membership_id) REFERENCES staff_memberships (workspace_id, id)
);
ALTER TABLE staff_devices ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON staff_devices
  USING (workspace_id = current_workspace_id() AND (current_staff_id() IS NULL OR membership_id = current_staff_id()))
  WITH CHECK (workspace_id = current_workspace_id() AND (current_staff_id() IS NULL OR membership_id = current_staff_id()));
ALTER TABLE staff_devices FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON staff_devices TO logaxp_app;

-- ---------------------------------------------------------------------------
-- The record
-- ---------------------------------------------------------------------------

CREATE TABLE staff_notifications (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id   uuid NOT NULL REFERENCES workspaces (id),
  membership_id  uuid NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('mention', 'reply', 'assigned', 'escalation', 'reminder', 'customer_reply', 'due_soon', 'digest', 'test')),
  -- One line saying what happened and where. Written by the system: no customer's words.
  title          text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 300),
  -- Where it leads when opened.
  url            text NOT NULL,
  -- Something that must reach the person even when they have asked for quiet.
  urgent         boolean NOT NULL DEFAULT false,
  activity_id    bigint,
  ticket_id      uuid,
  channel_id     uuid,
  alert_id       uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  -- When the person opened it, on whichever device. Being handed to a push service is not being seen.
  opened_at      timestamptz,
  FOREIGN KEY (workspace_id, membership_id) REFERENCES staff_memberships (workspace_id, id),
  FOREIGN KEY (workspace_id, ticket_id) REFERENCES tickets (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, channel_id) REFERENCES channels (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, alert_id) REFERENCES alerts (workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX staff_notifications_mine_idx ON staff_notifications (membership_id, id DESC);
CREATE UNIQUE INDEX staff_notifications_activity_idx ON staff_notifications (activity_id, created_at) WHERE activity_id IS NOT NULL;

-- One line for each way a notification went, or was kept from going.
CREATE TABLE notification_deliveries (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id     uuid NOT NULL REFERENCES workspaces (id),
  notification_id  bigint NOT NULL REFERENCES staff_notifications (id) ON DELETE CASCADE,
  route            text NOT NULL CHECK (route IN ('push_web', 'push_mobile', 'email', 'sms', 'whatsapp', 'teams')),
  -- 'sent': handed over. 'failed': refused. 'held': not sent because the person asked for quiet.
  -- 'skipped': not sent because of a setting, or because there was nowhere to send it.
  status           text NOT NULL CHECK (status IN ('sent', 'failed', 'held', 'skipped')),
  -- Why, in words an administrator can act on.
  reason           text CHECK (reason IS NULL OR char_length(reason) <= 300),
  device_label     text,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notification_deliveries_idx ON notification_deliveries (notification_id);

ALTER TABLE staff_notifications ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON staff_notifications
  USING (workspace_id = current_workspace_id() AND (current_staff_id() IS NULL OR membership_id = current_staff_id()))
  WITH CHECK (workspace_id = current_workspace_id());
ALTER TABLE staff_notifications FORCE ROW LEVEL SECURITY;
ALTER TABLE notification_deliveries ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON notification_deliveries
  USING (workspace_id = current_workspace_id() AND (current_staff_id() IS NULL OR EXISTS (SELECT 1 FROM staff_notifications n WHERE n.id = notification_deliveries.notification_id)))
  WITH CHECK (workspace_id = current_workspace_id());
ALTER TABLE notification_deliveries FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON staff_notifications, notification_deliveries TO logaxp_app;

-- ---------------------------------------------------------------------------
-- Telling the desk, and the worker, that something has happened
-- ---------------------------------------------------------------------------
-- Two things follow a new line in someone's Activity. Their open desk is told
-- at once, so it need not ask every few seconds; and a job is queued to push
-- it to their devices. The signal carries no content: only whose it is.

CREATE FUNCTION activity_was_added() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM pg_notify('desk_signals', NEW.workspace_id::text || ':activity:' || NEW.membership_id::text);
  -- A new line, or more added to one still unread. Marking something read is not news.
  IF NEW.read_at IS NULL AND (TG_OP = 'INSERT' OR NEW.events > OLD.events OR (NEW.kind = 'reminder' AND NEW.updated_at > OLD.updated_at)) THEN
    PERFORM enqueue_job('notify_person', json_build_object('workspaceId', NEW.workspace_id, 'activityId', NEW.id::text));
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER activity_was_added AFTER INSERT OR UPDATE ON activity_items FOR EACH ROW EXECUTE FUNCTION activity_was_added();

CREATE FUNCTION desk_signal() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM pg_notify('desk_signals', NEW.workspace_id::text || ':' || TG_ARGV[0]);
  RETURN NULL;
END $$;
CREATE TRIGGER channel_post_signal AFTER INSERT OR UPDATE ON channel_posts FOR EACH ROW EXECUTE FUNCTION desk_signal('channels');
CREATE TRIGGER alert_signal AFTER INSERT OR UPDATE ON alerts FOR EACH ROW EXECUTE FUNCTION desk_signal('alerts');

/** Workspaces with someone who wants a digest, so the worker visits only those. */
CREATE FUNCTION list_workspaces_with_digests() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT DISTINCT workspace_id FROM staff_memberships WHERE digest <> 'off' AND deactivated_at IS NULL
$$;
REVOKE ALL ON FUNCTION list_workspaces_with_digests() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION list_workspaces_with_digests() TO logaxp_app;
