-- The demo now has channels, a connected app and alerts. Like its requests,
-- they are moved forward each day, so an alert that has been "firing for nine
-- minutes" does not become one that has been firing for a month.

CREATE OR REPLACE FUNCTION refresh_demo_workspace() RETURNS integer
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

  -- Channels, what was said in them, and what the demo's connected app reported.
  UPDATE channel_posts SET created_at = created_at + step, edited_at = edited_at + step, pinned_at = pinned_at + step WHERE workspace_id = demo_id;
  UPDATE alerts SET
    first_fired_at = first_fired_at + step, fired_at = fired_at + step, resolved_at = resolved_at + step, last_event_at = last_event_at + step,
    acknowledged_at = acknowledged_at + step, escalated_at = escalated_at + step, created_at = created_at + step, updated_at = updated_at + step
   WHERE workspace_id = demo_id;
  UPDATE alert_events SET occurred_at = occurred_at + step, created_at = created_at + step WHERE workspace_id = demo_id;
  UPDATE app_events SET occurred_at = occurred_at + step, received_at = received_at + step WHERE workspace_id = demo_id;
  UPDATE integration_deliveries SET received_at = received_at + step WHERE workspace_id = demo_id;
  UPDATE integrations SET last_success_at = last_success_at + step, last_failure_at = last_failure_at + step WHERE workspace_id = demo_id;
  UPDATE activity_items SET created_at = created_at + step, updated_at = updated_at + step WHERE workspace_id = demo_id;

  UPDATE workspaces SET demo_refreshed_at = demo_refreshed_at + step WHERE id = demo_id;
  RETURN days;
END $$;
