-- Phone calls with customers, on the workspace's Twilio number (0066).
--
-- When calls are switched on, a call to the number plays the workspace's
-- greeting and rings whoever is on call now on the chosen rotas, at the
-- phone numbers they have proved are theirs. If nobody answers, the caller
-- can leave a voicemail. Every call is written on the caller's request (their
-- open one, or a new one), as a message from them on the "phone" channel, so
-- it counts like any other contact. Recordings stay in Twilio and are played
-- through the API, never kept here.
--
-- Someone on the team can also call a customer back from a request: Twilio
-- rings their own phone first, then connects them to the customer, showing
-- the workspace's number.

ALTER TABLE sms_connections
  ADD COLUMN voice_enabled      boolean NOT NULL DEFAULT false,
  ADD COLUMN voice_greeting     text CHECK (voice_greeting IS NULL OR char_length(voice_greeting) <= 500),
  -- The rotas whose person on call is rung; all of them at once.
  ADD COLUMN voice_schedule_ids uuid[] NOT NULL DEFAULT '{}',
  ADD COLUMN voicemail_enabled  boolean NOT NULL DEFAULT true;

CREATE TABLE phone_calls (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id       uuid NOT NULL REFERENCES workspaces (id),
  call_sid           text NOT NULL CHECK (call_sid ~ '^CA[0-9a-f]{32}$'),
  direction          text NOT NULL CHECK (direction IN ('in', 'out')),
  contact_id         uuid NOT NULL,
  ticket_id          uuid,
  -- The message on the request that says what happened, once it is known.
  message_id         uuid,
  -- ringing: not over yet. answered: someone spoke with them. voicemail: they left one.
  -- missed: nobody answered and no message. failed: the call could not be made.
  status             text NOT NULL DEFAULT 'ringing' CHECK (status IN ('ringing', 'answered', 'voicemail', 'missed', 'failed')),
  -- Who spoke with the customer: who answered, or who called them back.
  membership_id      uuid,
  answered_at        timestamptz,
  ended_at           timestamptz,
  duration_seconds   integer CHECK (duration_seconds IS NULL OR duration_seconds >= 0),
  recording_sid      text CHECK (recording_sid IS NULL OR recording_sid ~ '^RE[0-9a-f]{32}$'),
  recording_seconds  integer,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, call_sid),
  FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts (workspace_id, id),
  FOREIGN KEY (workspace_id, ticket_id) REFERENCES tickets (workspace_id, id),
  FOREIGN KEY (workspace_id, membership_id) REFERENCES staff_memberships (workspace_id, id)
);
CREATE INDEX phone_calls_ticket_idx ON phone_calls (workspace_id, ticket_id, created_at DESC);
CREATE INDEX phone_calls_contact_idx ON phone_calls (workspace_id, contact_id, created_at DESC);

ALTER TABLE phone_calls ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON phone_calls USING (workspace_id = current_workspace_id()) WITH CHECK (workspace_id = current_workspace_id());
ALTER TABLE phone_calls FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON phone_calls TO logaxp_app;

-- A call written on a request is not a question the AI agent can answer by text.
CREATE OR REPLACE FUNCTION queue_ai_agent_turn() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.channel = 'phone' THEN
    RETURN NULL;
  END IF;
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
