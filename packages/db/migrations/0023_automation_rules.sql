-- Automation rules.
--
-- "When this happens, if these are true, do that." A rule belongs to one desk.
-- It has one trigger, optional conditions that must all hold, and up to five
-- actions carried out in order.
--
-- Two safeguards are part of the design, not added on:
--   Test mode. A rule in test records what it would have done to each request
--     and changes nothing, so it can be watched before it is trusted.
--   Loop protection. Every run is recorded. A rule acts on the same request at
--     most once an hour, and a request is acted on by automation at most ten
--     times a day; a run refused for either reason is recorded as such. An
--     automatic reply answered by a customer's own auto-responder therefore
--     stops after one exchange instead of going round for ever.

CREATE TABLE automation_rules (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  desk          text NOT NULL DEFAULT COALESCE(current_desk(), 'customer') CHECK (desk IN ('customer', 'employee')),
  name          text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  enabled       boolean NOT NULL DEFAULT true,
  mode          text NOT NULL DEFAULT 'test' CHECK (mode IN ('test', 'live')),
  trigger       text NOT NULL CHECK (trigger IN ('request_created', 'customer_replied', 'waiting_on_customer')),
  -- For waiting_on_customer: how long the team has waited for an answer.
  wait_hours    integer CHECK (wait_hours BETWEEN 1 AND 2160),
  conditions    jsonb NOT NULL DEFAULT '{}'::jsonb,
  actions       jsonb NOT NULL DEFAULT '[]'::jsonb,
  position      integer NOT NULL DEFAULT 0,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  CHECK ((trigger = 'waiting_on_customer') = (wait_hours IS NOT NULL)),
  FOREIGN KEY (workspace_id, created_by) REFERENCES staff_memberships (workspace_id, id)
);
CREATE INDEX automation_rules_trigger_idx ON automation_rules (workspace_id, desk, trigger) WHERE enabled;

ALTER TABLE automation_rules ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON automation_rules
  USING (workspace_id = current_workspace_id() AND (current_desk() IS NULL OR desk = current_desk()))
  WITH CHECK (workspace_id = current_workspace_id() AND (current_desk() IS NULL OR desk = current_desk()));
ALTER TABLE automation_rules FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON automation_rules TO logaxp_app;

-- What each rule did, would have done, or was stopped from doing.
CREATE TABLE automation_runs (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  rule_id       uuid NOT NULL,
  ticket_id     uuid NOT NULL,
  trigger       text NOT NULL,
  outcome       text NOT NULL CHECK (outcome IN ('applied', 'would_apply', 'skipped_loop')),
  -- The actions, each with whether it was done and, if not, why.
  actions       jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, rule_id) REFERENCES automation_rules (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, ticket_id) REFERENCES tickets (workspace_id, id)
);
CREATE INDEX automation_runs_ticket_idx ON automation_runs (workspace_id, ticket_id, created_at);
CREATE INDEX automation_runs_rule_idx ON automation_runs (workspace_id, rule_id, id DESC);

ALTER TABLE automation_runs ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON automation_runs
  USING (workspace_id = current_workspace_id())
  WITH CHECK (workspace_id = current_workspace_id());
ALTER TABLE automation_runs FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON automation_runs TO logaxp_app;
