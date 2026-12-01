-- The AI agent: answers customers from the workspace's own help articles.
--
-- When a customer writes (help center, widget, email, the API), and the
-- workspace has its agent switched on, a turn is queued. The API works the
-- queue: it reads the request, the closest published articles and the
-- verified facts, and asks the model for one of three things:
--   answer    reply to the customer, grounded in at least one article
--   resolve   the customer says it is sorted: a short closing reply, and the request is resolved
--   handover  pass it to the team, with a summary only the team sees
-- The agent never acts on an account and never answers once a person has
-- replied, taken the request, or it has handed over. Every reply it sends is
-- marked as the AI agent's, to the customer and to the team.

CREATE TABLE ai_agents (
  workspace_id  uuid PRIMARY KEY REFERENCES workspaces (id),
  enabled       boolean NOT NULL DEFAULT false,
  -- The name customers see beside its replies.
  name          text NOT NULL DEFAULT 'Assistant' CHECK (char_length(btrim(name)) BETWEEN 1 AND 40),
  -- The company's own instructions: tone, topics to always hand over. Cannot override the built-in rules.
  instructions  text CHECK (instructions IS NULL OR char_length(instructions) <= 2000),
  -- The queues it answers in; null for every queue.
  team_ids      uuid[] CHECK (team_ids IS NULL OR cardinality(team_ids) <= 50),
  -- Replies it may send on one request before it hands over.
  max_replies   smallint NOT NULL DEFAULT 3 CHECK (max_replies BETWEEN 1 AND 10),
  updated_by    uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, updated_by) REFERENCES staff_memberships (workspace_id, id)
);
ALTER TABLE ai_agents ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ai_agents
  USING (workspace_id = current_workspace_id())
  WITH CHECK (workspace_id = current_workspace_id());
ALTER TABLE ai_agents FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON ai_agents TO logaxp_app;

-- Once the agent hands a request over, it stays out of it.
ALTER TABLE tickets ADD COLUMN ai_handed_over_at timestamptz;

CREATE TABLE ai_agent_turns (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id      uuid NOT NULL REFERENCES workspaces (id),
  ticket_id         uuid NOT NULL,
  -- The customer's message it answers (the latest, when several came close together).
  message_id        uuid NOT NULL,
  status            text NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'working', 'answered', 'resolved', 'handed_over', 'skipped', 'failed')),
  run_after         timestamptz NOT NULL DEFAULT now() + interval '3 seconds',
  attempts          smallint NOT NULL DEFAULT 0,
  started_at        timestamptz,
  finished_at       timestamptz,
  reply_message_id  uuid,
  -- The articles an answer was built on: [{ "title", "url" }].
  sources           jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- Why it handed over or stayed out, in a few words, for the team.
  reason            text CHECK (reason IS NULL OR char_length(reason) <= 300),
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, ticket_id) REFERENCES tickets (workspace_id, id),
  FOREIGN KEY (workspace_id, message_id) REFERENCES messages (workspace_id, id),
  FOREIGN KEY (workspace_id, reply_message_id) REFERENCES messages (workspace_id, id)
);
-- One turn waiting or in hand per request: a second message joins it.
CREATE UNIQUE INDEX ai_agent_turns_open_idx ON ai_agent_turns (ticket_id) WHERE status IN ('pending', 'working');
CREATE INDEX ai_agent_turns_due_idx ON ai_agent_turns (run_after) WHERE status IN ('pending', 'working');
CREATE INDEX ai_agent_turns_finished_idx ON ai_agent_turns (workspace_id, finished_at) WHERE finished_at IS NOT NULL;
ALTER TABLE ai_agent_turns ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ai_agent_turns
  USING (workspace_id = current_workspace_id()
         AND (current_staff_id() IS NULL OR EXISTS (SELECT 1 FROM tickets t WHERE t.id = ai_agent_turns.ticket_id)))
  WITH CHECK (workspace_id = current_workspace_id());
-- Not forced: the owner's claim_ai_agent_turns() below must see every
-- workspace's due turns. The application role is still filtered.
GRANT SELECT, INSERT, UPDATE ON ai_agent_turns TO logaxp_app;

-- The agent's model calls are metered with everyone else's; no member of staff made them.
ALTER TABLE ai_usage ALTER COLUMN membership_id DROP NOT NULL;
ALTER TABLE ai_usage DROP CONSTRAINT ai_usage_kind_check;
ALTER TABLE ai_usage ADD CONSTRAINT ai_usage_kind_check CHECK (kind IN ('summary', 'draft', 'catch_up', 'agent'));

-- A customer wrote: queue a turn when the agent is on. Whether it may answer
-- this request is decided when the turn runs, after routing has placed it.
CREATE FUNCTION queue_ai_agent_turn() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM ai_agents a JOIN workspaces w ON w.id = a.workspace_id
                  WHERE a.workspace_id = NEW.workspace_id AND a.enabled AND w.ai_enabled) THEN
    RETURN NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM tickets t WHERE t.id = NEW.ticket_id AND t.desk = 'customer' AND t.ai_handed_over_at IS NULL) THEN
    RETURN NULL;
  END IF;
  INSERT INTO ai_agent_turns (workspace_id, ticket_id, message_id)
  VALUES (NEW.workspace_id, NEW.ticket_id, NEW.id)
  ON CONFLICT (ticket_id) WHERE status IN ('pending', 'working') DO UPDATE
     SET message_id = EXCLUDED.message_id, run_after = EXCLUDED.run_after
   WHERE ai_agent_turns.status = 'pending';
  PERFORM pg_notify('ai_agent', NEW.workspace_id::text);
  RETURN NULL;
END
$$;

CREATE TRIGGER messages_queue_ai_agent_turn
  AFTER INSERT ON messages
  FOR EACH ROW
  WHEN (NEW.author_type = 'contact' AND NEW.visibility = 'public')
  EXECUTE FUNCTION queue_ai_agent_turn();

-- The API's worker loop: takes turns that are due, across workspaces, and
-- says which workspace each is in. Each is then read and written inside that
-- workspace's own scope. A turn left "working" by a process that died is taken
-- again after five minutes, at most three times in all.
CREATE FUNCTION claim_ai_agent_turns(p_limit integer) RETURNS TABLE (workspace_id uuid, id uuid)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE ai_agent_turns t SET status = 'failed', finished_at = now(), reason = 'The AI service did not answer.'
   WHERE t.status = 'working' AND t.started_at < now() - interval '5 minutes' AND t.attempts >= 3;
  RETURN QUERY
  UPDATE ai_agent_turns t
     SET status = 'working', started_at = now(), attempts = t.attempts + 1
   WHERE t.id IN (
     SELECT d.id FROM ai_agent_turns d
      WHERE (d.status = 'pending' AND d.run_after <= now())
         OR (d.status = 'working' AND d.started_at < now() - interval '5 minutes')
      ORDER BY d.run_after
      LIMIT LEAST(GREATEST(p_limit, 1), 20)
        FOR UPDATE SKIP LOCKED)
  RETURNING t.workspace_id, t.id;
END
$$;
REVOKE ALL ON FUNCTION claim_ai_agent_turns(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION claim_ai_agent_turns(integer) TO logaxp_app;
