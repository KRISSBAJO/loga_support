-- Incidents.
--
-- One fault, many requests. When something breaks for many people at once the
-- team opens an incident, links each request about it, and writes an update
-- once: it is posted to every linked request, so each customer is told in
-- their own conversation and nobody is answered by hand forty times.
--
-- An incident belongs to one desk. A request is linked to at most one
-- incident, and a link is seen only by someone who can see the request.

CREATE TABLE incidents (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  desk          text NOT NULL DEFAULT COALESCE(current_desk(), 'customer') CHECK (desk IN ('customer', 'employee')),
  title         text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  -- What the team knows, for the team. Customers are told through updates.
  summary       text CHECK (summary IS NULL OR char_length(summary) <= 5000),
  status        text NOT NULL DEFAULT 'investigating' CHECK (status IN ('investigating', 'identified', 'monitoring', 'resolved')),
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  resolved_at   timestamptz,
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, created_by) REFERENCES staff_memberships (workspace_id, id)
);
CREATE INDEX incidents_open_idx ON incidents (workspace_id, desk) WHERE status <> 'resolved';

ALTER TABLE incidents ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON incidents
  USING (workspace_id = current_workspace_id() AND (current_desk() IS NULL OR desk = current_desk()))
  WITH CHECK (workspace_id = current_workspace_id() AND (current_desk() IS NULL OR desk = current_desk()));
ALTER TABLE incidents FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON incidents TO logaxp_app;

CREATE TABLE incident_tickets (
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  incident_id   uuid NOT NULL,
  ticket_id     uuid NOT NULL,
  linked_by     uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  -- A request is about one incident at a time.
  PRIMARY KEY (workspace_id, ticket_id),
  FOREIGN KEY (workspace_id, incident_id) REFERENCES incidents (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, ticket_id) REFERENCES tickets (workspace_id, id),
  FOREIGN KEY (workspace_id, linked_by) REFERENCES staff_memberships (workspace_id, id)
);
CREATE INDEX incident_tickets_incident_idx ON incident_tickets (workspace_id, incident_id);

ALTER TABLE incident_tickets ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON incident_tickets
  USING (workspace_id = current_workspace_id() AND ticket_id IN (SELECT id FROM tickets))
  WITH CHECK (workspace_id = current_workspace_id() AND ticket_id IN (SELECT id FROM tickets));
ALTER TABLE incident_tickets FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON incident_tickets TO logaxp_app;

-- What was said about the incident, in order. A customer update is also
-- posted to each linked request; a team update stays here.
CREATE TABLE incident_updates (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  incident_id   uuid NOT NULL,
  audience      text NOT NULL CHECK (audience IN ('customers', 'team')),
  body          text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 5000),
  -- The incident's status once this update was posted.
  status        text NOT NULL CHECK (status IN ('investigating', 'identified', 'monitoring', 'resolved')),
  -- How many requests it was posted to, and how many it resolved.
  sent_to       integer NOT NULL DEFAULT 0,
  resolved      integer NOT NULL DEFAULT 0,
  author_id     uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, incident_id) REFERENCES incidents (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, author_id) REFERENCES staff_memberships (workspace_id, id)
);
CREATE INDEX incident_updates_incident_idx ON incident_updates (workspace_id, incident_id, created_at);

ALTER TABLE incident_updates ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON incident_updates
  USING (workspace_id = current_workspace_id() AND incident_id IN (SELECT id FROM incidents))
  WITH CHECK (workspace_id = current_workspace_id() AND incident_id IN (SELECT id FROM incidents));
ALTER TABLE incident_updates FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON incident_updates TO logaxp_app;
