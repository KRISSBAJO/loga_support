-- Release 3b: two desks in one workspace. Customer Support is everything built
-- so far. Employee Support adds a service catalog, approvals, fulfilment tasks
-- and confidential cases. See BUILD_SPEC.md section 17.
--
-- The separation is enforced here, by row-level security, not left to each
-- query to remember. A transaction can now carry two more facts besides its
-- workspace:
--   app.desk           the desk being worked in ('customer' or 'employee')
--   app.membership_id  the staff member asking, when it is staff
-- With a desk set, only that desk's requests exist. With a staff member set,
-- only the requests that person may see exist. Messages, files, events and
-- everything else that hangs off a request follow from that automatically.
-- The worker and the server API set neither and are bounded by workspace only.

CREATE FUNCTION current_staff_id() RETURNS uuid
LANGUAGE sql STABLE
AS $$ SELECT NULLIF(current_setting('app.membership_id', true), '')::uuid $$;

CREATE FUNCTION current_desk() RETURNS text
LANGUAGE sql STABLE
AS $$ SELECT NULLIF(current_setting('app.desk', true), '') $$;

-- ---------------------------------------------------------------------------
-- Who works where
-- ---------------------------------------------------------------------------

ALTER TABLE workspaces ADD COLUMN employee_desk boolean NOT NULL DEFAULT false;

-- Desk access is granted per person, per desk. Being an employee, or an
-- administrator, does not by itself open the other desk.
ALTER TABLE staff_memberships
  ADD COLUMN desks text[] NOT NULL DEFAULT '{customer}'
  CHECK (desks <@ ARRAY['customer', 'employee']::text[]);

-- Each desk has its own queues, and its own queue that catches everything else.
ALTER TABLE teams
  ADD COLUMN desk text NOT NULL DEFAULT COALESCE(current_desk(), 'customer') CHECK (desk IN ('customer', 'employee'));
DROP INDEX teams_one_fallback_idx;
CREATE UNIQUE INDEX teams_one_fallback_idx ON teams (workspace_id, desk) WHERE is_fallback;
DROP INDEX teams_name_idx;
CREATE UNIQUE INDEX teams_name_idx ON teams (workspace_id, desk, lower(name));

-- ---------------------------------------------------------------------------
-- The employee desk's own things
-- ---------------------------------------------------------------------------

-- The people who can ask for help on the employee desk. Each is also a contact,
-- so conversations, notifications and sign-in work exactly as for a customer.
CREATE TABLE employees (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL REFERENCES workspaces (id),
  contact_id      uuid NOT NULL,
  department      text CHECK (department IS NULL OR char_length(department) <= 80),
  -- Who approves this person's requests.
  manager_id      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  deactivated_at  timestamptz,
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, contact_id),
  FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts (workspace_id, id),
  FOREIGN KEY (workspace_id, manager_id) REFERENCES employees (workspace_id, id),
  CHECK (manager_id IS NULL OR manager_id <> id)
);

-- The catalog: what an employee can ask for or report.
CREATE TABLE services (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id         uuid NOT NULL REFERENCES workspaces (id),
  name                 text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  description          text CHECK (description IS NULL OR char_length(description) <= 300),
  -- "Request a service" or "Report a problem" in the employee portal.
  kind                 text NOT NULL DEFAULT 'service' CHECK (kind IN ('service', 'problem')),
  -- The questions on its form: [{ key, label, type, required, options }].
  fields               jsonb NOT NULL DEFAULT '[]'::jsonb,
  team_id              uuid,
  requires_approval    boolean NOT NULL DEFAULT false,
  -- A confidential service's requests are seen only by the staff named on it.
  confidential         boolean NOT NULL DEFAULT false,
  -- Who decides when the requester has no manager on record.
  default_approver_id  uuid,
  -- The steps to carry out once a request is approved, created as tasks.
  task_templates       text[] NOT NULL DEFAULT '{}',
  position             integer NOT NULL DEFAULT 0,
  created_at           timestamptz NOT NULL DEFAULT now(),
  archived_at          timestamptz,
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, team_id) REFERENCES teams (workspace_id, id),
  FOREIGN KEY (workspace_id, default_approver_id) REFERENCES employees (workspace_id, id)
);
CREATE UNIQUE INDEX services_name_idx ON services (workspace_id, lower(name)) WHERE archived_at IS NULL;

-- The staff who handle a service's requests.
CREATE TABLE service_staff (
  workspace_id   uuid NOT NULL REFERENCES workspaces (id),
  service_id     uuid NOT NULL,
  membership_id  uuid NOT NULL,
  PRIMARY KEY (workspace_id, service_id, membership_id),
  FOREIGN KEY (workspace_id, service_id) REFERENCES services (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, membership_id) REFERENCES staff_memberships (workspace_id, id)
);

-- Every request belongs to a desk from the moment it exists, and never changes.
-- Everything created before this is Customer Support.
ALTER TABLE tickets
  ADD COLUMN desk text NOT NULL DEFAULT COALESCE(current_desk(), 'customer') CHECK (desk IN ('customer', 'employee')),
  ADD COLUMN service_id uuid,
  ADD COLUMN confidential boolean NOT NULL DEFAULT false,
  -- The form's answers as they were given: [{ label, value }].
  ADD COLUMN form_values jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD FOREIGN KEY (workspace_id, service_id) REFERENCES services (workspace_id, id);

CREATE INDEX tickets_desk_idx ON tickets (workspace_id, desk) WHERE status = 'open';

-- One decision per request that needs one.
CREATE TABLE approvals (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id          uuid NOT NULL REFERENCES workspaces (id),
  ticket_id             uuid NOT NULL,
  approver_employee_id  uuid NOT NULL,
  status                text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined')),
  note                  text CHECK (note IS NULL OR char_length(note) <= 500),
  created_at            timestamptz NOT NULL DEFAULT now(),
  decided_at            timestamptz,
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, ticket_id),
  FOREIGN KEY (workspace_id, ticket_id) REFERENCES tickets (workspace_id, id),
  FOREIGN KEY (workspace_id, approver_employee_id) REFERENCES employees (workspace_id, id)
);

-- The steps of carrying a request out.
CREATE TABLE fulfilment_tasks (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id           uuid NOT NULL REFERENCES workspaces (id),
  ticket_id              uuid NOT NULL,
  title                  text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  assignee_id            uuid,
  due_on                 date,
  done_at                timestamptz,
  done_by_membership_id  uuid,
  position               integer NOT NULL DEFAULT 0,
  created_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, ticket_id) REFERENCES tickets (workspace_id, id),
  FOREIGN KEY (workspace_id, assignee_id) REFERENCES staff_memberships (workspace_id, id),
  FOREIGN KEY (workspace_id, done_by_membership_id) REFERENCES staff_memberships (workspace_id, id)
);
CREATE INDEX fulfilment_tasks_ticket_idx ON fulfilment_tasks (workspace_id, ticket_id, position);

-- A help center session belongs to one desk.
ALTER TABLE portal_sessions
  ADD COLUMN desk text NOT NULL DEFAULT COALESCE(current_desk(), 'customer') CHECK (desk IN ('customer', 'employee'));

-- ---------------------------------------------------------------------------
-- Who may see a request
-- ---------------------------------------------------------------------------

-- The whole rule, in one place.
--   Customer Support: anyone granted that desk.
--   Employee Support: the staff named on the request's service. An
--   administrator granted the desk also sees it, unless it is confidential:
--   a confidential case is for the named staff only, whatever else someone is.
CREATE FUNCTION staff_can_see(p_membership_id uuid, p_desk text, p_service_id uuid, p_confidential boolean) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM staff_memberships m
     WHERE m.id = p_membership_id
       AND m.workspace_id = current_workspace_id()
       AND m.deactivated_at IS NULL
       AND p_desk = ANY (m.desks)
       AND (p_desk = 'customer'
            OR (m.role = 'admin' AND NOT p_confidential)
            OR EXISTS (SELECT 1 FROM service_staff s
                        WHERE s.workspace_id = m.workspace_id AND s.service_id = p_service_id AND s.membership_id = m.id))
  )
$$;

REVOKE ALL ON FUNCTION staff_can_see(uuid, text, uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff_can_see(uuid, text, uuid, boolean) TO logaxp_app;

ALTER POLICY tenant_isolation ON tickets
  USING (workspace_id = current_workspace_id()
         AND (current_desk() IS NULL OR desk = current_desk())
         AND (current_staff_id() IS NULL OR staff_can_see(current_staff_id(), desk, service_id, confidential)))
  WITH CHECK (workspace_id = current_workspace_id()
              AND (current_desk() IS NULL OR desk = current_desk())
              AND (current_staff_id() IS NULL OR staff_can_see(current_staff_id(), desk, service_id, confidential)));

ALTER POLICY tenant_isolation ON teams
  USING (workspace_id = current_workspace_id() AND (current_desk() IS NULL OR desk = current_desk()))
  WITH CHECK (workspace_id = current_workspace_id() AND (current_desk() IS NULL OR desk = current_desk()));

ALTER POLICY tenant_isolation ON portal_sessions
  USING (workspace_id = current_workspace_id() AND (current_desk() IS NULL OR desk = current_desk()))
  WITH CHECK (workspace_id = current_workspace_id() AND (current_desk() IS NULL OR desk = current_desk()));

DO $$
DECLARE
  t text;
  -- What belongs to a request is visible exactly when the request is.
  follows text := '(workspace_id = current_workspace_id()
                    AND ((current_desk() IS NULL AND current_staff_id() IS NULL) OR ticket_id IN (SELECT id FROM tickets)))';
BEGIN
  FOREACH t IN ARRAY ARRAY['approvals', 'fulfilment_tasks'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (workspace_id = current_workspace_id())', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO logaxp_app', t);
  END LOOP;

  FOREACH t IN ARRAY ARRAY['messages', 'ticket_events', 'ticket_context_snapshots', 'notifications', 'ai_usage',
                           'ticket_participants', 'approvals', 'fulfilment_tasks'] LOOP
    EXECUTE format('ALTER POLICY tenant_isolation ON %I USING %s WITH CHECK %s', t, follows, follows);
  END LOOP;

  -- A file not yet attached to a message has no request; it is still bounded by workspace.
  EXECUTE 'ALTER POLICY tenant_isolation ON attachments
             USING (workspace_id = current_workspace_id()
                    AND ((current_desk() IS NULL AND current_staff_id() IS NULL) OR ticket_id IS NULL OR ticket_id IN (SELECT id FROM tickets)))
             WITH CHECK (workspace_id = current_workspace_id()
                    AND ((current_desk() IS NULL AND current_staff_id() IS NULL) OR ticket_id IS NULL OR ticket_id IN (SELECT id FROM tickets)))';

  FOREACH t IN ARRAY ARRAY['employees', 'services', 'service_staff'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
         USING (workspace_id = current_workspace_id())
         WITH CHECK (workspace_id = current_workspace_id())', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO logaxp_app', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- Registration: "Who will your team support?" has two independent answers.
-- ---------------------------------------------------------------------------

ALTER TABLE signups DROP CONSTRAINT signups_use_case_check;
ALTER TABLE signups ADD CONSTRAINT signups_use_case_check CHECK (use_case IN ('customers', 'employees', 'both'));
