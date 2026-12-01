-- Customer ratings: "How did we do?"
--
-- When a request is resolved, its customer is asked once to rate the help on a
-- five-point scale (1 very bad ... 5 great) with an optional comment. The
-- email carries one link per score; each link holds a token (only its hash is
-- kept here) that opens a page on the help center, with no sign-in. A customer
-- signed in to the help center can rate from the request itself as well.
--
-- The rating is credited to whoever had the request, and the queue it was in,
-- when it was resolved. Only one rating per request: resolving it again later
-- does not ask again, and the customer may change their answer for 30 days.

ALTER TABLE workspaces ADD COLUMN ask_for_ratings boolean NOT NULL DEFAULT true;

CREATE TABLE satisfaction_ratings (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  ticket_id     uuid NOT NULL,
  contact_id    uuid NOT NULL,
  -- Who had the request, and in which queue, when it was resolved.
  assignee_id   uuid,
  team_id       uuid,
  -- Set when the email goes. The token itself is only ever in the email.
  token_hash    text UNIQUE,
  asked_at      timestamptz NOT NULL DEFAULT now(),
  sent_at       timestamptz,
  score         smallint CHECK (score BETWEEN 1 AND 5),
  comment       text CHECK (comment IS NULL OR char_length(comment) <= 2000),
  rated_at      timestamptz,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, ticket_id),
  CHECK ((score IS NULL) = (rated_at IS NULL)),
  FOREIGN KEY (workspace_id, ticket_id) REFERENCES tickets (workspace_id, id),
  FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts (workspace_id, id),
  FOREIGN KEY (workspace_id, assignee_id) REFERENCES staff_memberships (workspace_id, id),
  FOREIGN KEY (workspace_id, team_id) REFERENCES teams (workspace_id, id) ON DELETE SET NULL (team_id)
);
CREATE INDEX satisfaction_ratings_rated_idx ON satisfaction_ratings (workspace_id, rated_at) WHERE rated_at IS NOT NULL;
CREATE INDEX satisfaction_ratings_contact_idx ON satisfaction_ratings (workspace_id, contact_id);

-- Staff see the rating of a request they can see; the help center and the
-- worker (no member of staff) see the workspace's, and pick by token or customer.
ALTER TABLE satisfaction_ratings ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON satisfaction_ratings
  USING (workspace_id = current_workspace_id()
         AND (current_staff_id() IS NULL OR EXISTS (SELECT 1 FROM tickets t WHERE t.id = satisfaction_ratings.ticket_id)))
  WITH CHECK (workspace_id = current_workspace_id());
ALTER TABLE satisfaction_ratings FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON satisfaction_ratings TO logaxp_app;

-- However a request is resolved (an agent, an automation, the API), its
-- customer is asked, half an hour later so a quick "thanks, that worked" or a
-- reopening comes first. The worker checks again before it sends.
CREATE FUNCTION ask_for_rating() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  asked record;
BEGIN
  IF NOT (SELECT ask_for_ratings FROM workspaces WHERE id = NEW.workspace_id) OR workspace_is_demo() THEN
    RETURN NULL;
  END IF;
  INSERT INTO satisfaction_ratings (workspace_id, ticket_id, contact_id, assignee_id, team_id)
  VALUES (NEW.workspace_id, NEW.id, NEW.contact_id, NEW.assignee_id, NEW.team_id)
  ON CONFLICT (workspace_id, ticket_id) DO UPDATE
     SET assignee_id = EXCLUDED.assignee_id, team_id = EXCLUDED.team_id, updated_at = now()
   WHERE satisfaction_ratings.score IS NULL
  RETURNING id, sent_at INTO asked;
  -- Not asked again once the email has gone or the customer has answered.
  IF asked.id IS NOT NULL AND asked.sent_at IS NULL THEN
    PERFORM enqueue_job_at('ask_for_rating',
      json_build_object('workspaceId', NEW.workspace_id, 'ratingId', asked.id::text),
      now() + interval '30 minutes');
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER tickets_ask_for_rating
  AFTER UPDATE OF status ON tickets
  FOR EACH ROW
  WHEN (OLD.status = 'open' AND NEW.status = 'resolved')
  EXECUTE FUNCTION ask_for_rating();
