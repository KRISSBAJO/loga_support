-- Writing to someone else's Activity inbox.
--
-- An inbox can be read by its owner alone, and the database holds everyone to
-- that. But activity is written by other people: Amaka mentions Tunde, and a
-- line goes into Tunde's inbox, or joins the unread line he already has for
-- that thread. Joining it means reading his line, which Amaka may not do.
--
-- So the two functions that write to another person's inbox step outside the
-- person for the length of that one statement and step back in afterwards.
-- They can do nothing else: they take no text, and touch only this table.

CREATE OR REPLACE FUNCTION add_activity(
  p_membership_id uuid, p_kind text, p_actor_id uuid, p_group_key text,
  p_ticket_id uuid, p_message_id uuid, p_channel_id uuid, p_post_id bigint, p_incident_id uuid
) RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  v_person text := COALESCE(current_setting('app.membership_id', true), '');
BEGIN
  IF p_membership_id IS NULL OR p_membership_id = p_actor_id THEN RETURN; END IF;
  PERFORM set_config('app.membership_id', '', true);
  INSERT INTO activity_items (workspace_id, membership_id, kind, actor_id, group_key, ticket_id, message_id, channel_id, post_id, incident_id, actors)
  VALUES (current_workspace_id(), p_membership_id, p_kind, p_actor_id, p_group_key, p_ticket_id, p_message_id, p_channel_id, p_post_id, p_incident_id,
          CASE WHEN p_actor_id IS NULL THEN '{}'::uuid[] ELSE ARRAY[p_actor_id] END)
  ON CONFLICT (membership_id, group_key) WHERE read_at IS NULL DO UPDATE
    SET events = activity_items.events + 1,
        -- A mention outranks a reply: a line that holds one says so.
        kind = CASE WHEN activity_items.kind = 'mention' OR EXCLUDED.kind = 'mention' THEN 'mention' ELSE EXCLUDED.kind END,
        actor_id = EXCLUDED.actor_id,
        actors = CASE WHEN p_actor_id IS NULL THEN activity_items.actors
                      ELSE array_remove(activity_items.actors, p_actor_id) || p_actor_id END,
        ticket_id = EXCLUDED.ticket_id, message_id = EXCLUDED.message_id, channel_id = EXCLUDED.channel_id,
        post_id = EXCLUDED.post_id, incident_id = EXCLUDED.incident_id,
        updated_at = now();
  PERFORM set_config('app.membership_id', v_person, true);
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('app.membership_id', v_person, true);
  RAISE;
END $$;

/** Takes a removed post, or a removed note, out of every inbox, so nobody is left with a line that leads to nothing. */
CREATE FUNCTION clear_activity(p_post_id bigint, p_message_id uuid) RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  v_person text := COALESCE(current_setting('app.membership_id', true), '');
BEGIN
  PERFORM set_config('app.membership_id', '', true);
  DELETE FROM activity_items
   WHERE workspace_id = current_workspace_id()
     AND ((p_post_id IS NOT NULL AND post_id = p_post_id) OR (p_message_id IS NOT NULL AND message_id = p_message_id));
  PERFORM set_config('app.membership_id', v_person, true);
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('app.membership_id', v_person, true);
  RAISE;
END $$;
GRANT EXECUTE ON FUNCTION clear_activity(bigint, uuid) TO logaxp_app;
