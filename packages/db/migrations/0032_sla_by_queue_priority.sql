-- Service targets by queue and by priority, and a warning before one is missed.
--
-- Until now a workspace had one response target and one resolution target for
-- everything. From here:
--
--   * A request has a priority: low, normal, high or urgent. Normal unless
--     someone says otherwise.
--   * A workspace can set different targets for a priority, or for a queue.
--     The rule for a request is the first that exists of: its priority's, its
--     queue's, the workspace's own.
--   * Raising a request's priority, or moving it to a queue with a shorter
--     target, brings its due times forward, counted from that moment. Nothing
--     ever pushes a due time back: a deadline someone is working to does not
--     move away under them.
--   * A workspace can ask to be warned a set time before a response is due.

ALTER TABLE tickets
  ADD COLUMN priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  -- The due time a warning has been given for. A new due time can be warned about again.
  ADD COLUMN response_warned_for timestamptz;

ALTER TABLE workspaces
  -- Warn this long before a response is due. Null: no warnings.
  ADD COLUMN sla_warning_minutes integer CHECK (sla_warning_minutes IS NULL OR sla_warning_minutes BETWEEN 5 AND 1440);

ALTER TABLE staff_memberships
  ADD COLUMN notify_due_soon boolean NOT NULL DEFAULT true;

CREATE TABLE sla_targets (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id               uuid NOT NULL REFERENCES workspaces (id),
  -- Exactly one of these says what the rule is for.
  team_id                    uuid,
  priority                   text CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  response_target_minutes    integer NOT NULL CHECK (response_target_minutes > 0),
  resolution_target_minutes  integer CHECK (resolution_target_minutes IS NULL OR resolution_target_minutes > 0),
  created_at                 timestamptz NOT NULL DEFAULT now(),
  CHECK ((team_id IS NULL) <> (priority IS NULL)),
  FOREIGN KEY (workspace_id, team_id) REFERENCES teams (workspace_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX sla_targets_team_idx ON sla_targets (workspace_id, team_id) WHERE team_id IS NOT NULL;
CREATE UNIQUE INDEX sla_targets_priority_idx ON sla_targets (workspace_id, priority) WHERE priority IS NOT NULL;

ALTER TABLE sla_targets ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sla_targets
  USING (workspace_id = current_workspace_id())
  WITH CHECK (workspace_id = current_workspace_id());
ALTER TABLE sla_targets FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON sla_targets TO logaxp_app;

/**
 * The targets for a request in this queue with this priority, for the current
 * workspace: the priority's rule if there is one, else the queue's, else the
 * workspace's own. A rule with no resolution target means none, not "inherit".
 */
CREATE FUNCTION sla_target_for(p_team_id uuid, p_priority text)
RETURNS TABLE (response_minutes integer, resolution_minutes integer)
LANGUAGE sql STABLE
AS $$
  SELECT rule.response_minutes, rule.resolution_minutes
    FROM (
      SELECT s.response_target_minutes AS response_minutes, s.resolution_target_minutes AS resolution_minutes, 1 AS rank
        FROM sla_targets s WHERE s.workspace_id = current_workspace_id() AND s.priority = p_priority
      UNION ALL
      SELECT s.response_target_minutes, s.resolution_target_minutes, 2
        FROM sla_targets s WHERE s.workspace_id = current_workspace_id() AND s.team_id = p_team_id
      UNION ALL
      SELECT w.response_target_minutes, w.resolution_target_minutes, 3
        FROM workspaces w WHERE w.id = current_workspace_id()
    ) AS rule
   ORDER BY rule.rank
   LIMIT 1
$$;
GRANT EXECUTE ON FUNCTION sla_target_for(uuid, text) TO logaxp_app;

/**
 * Keeps a request's due times in step with its queue and priority, whichever
 * part of the application changed them.
 *
 * In the moment a request is created its queue is still being settled (an
 * employee request is moved to its service's queue straight after), so there
 * the due times are simply set by the rule that now applies. After that a
 * change can only bring a due time forward.
 */
CREATE FUNCTION tickets_follow_sla_target() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  target record;
  response_due timestamptz;
  resolution_due timestamptz;
BEGIN
  IF NEW.status <> 'open' THEN RETURN NEW; END IF;
  SELECT * INTO target FROM sla_target_for(NEW.team_id, NEW.priority);
  IF target IS NULL THEN RETURN NEW; END IF;
  response_due := add_business_minutes(now(), target.response_minutes);
  resolution_due := add_business_minutes(now(), target.resolution_minutes);

  IF OLD.created_at = now() THEN
    IF NEW.next_response_due_at IS NOT NULL THEN NEW.next_response_due_at := response_due; END IF;
    IF NEW.resolution_remaining_minutes IS NULL THEN NEW.resolution_due_at := resolution_due; END IF;
  ELSE
    IF NEW.next_response_due_at IS NOT NULL AND response_due < NEW.next_response_due_at THEN
      NEW.next_response_due_at := response_due;
    END IF;
    -- Only a clock that is running: one stopped while waiting on the customer keeps what it had left.
    IF NEW.resolution_due_at IS NOT NULL AND resolution_due IS NOT NULL AND resolution_due < NEW.resolution_due_at THEN
      NEW.resolution_due_at := resolution_due;
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER tickets_follow_sla_target
  BEFORE UPDATE OF team_id, priority ON tickets
  FOR EACH ROW
  WHEN (OLD.team_id IS DISTINCT FROM NEW.team_id OR OLD.priority IS DISTINCT FROM NEW.priority)
  EXECUTE FUNCTION tickets_follow_sla_target();

CREATE INDEX tickets_response_due_idx ON tickets (workspace_id, next_response_due_at) WHERE status = 'open' AND next_response_due_at IS NOT NULL;
