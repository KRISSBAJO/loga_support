-- Custom roles.
--
-- Until now a person was an administrator or an agent, and each screen
-- decided for itself what that meant. From here, what someone may do is a list
-- of named permissions:
--
--   an administrator holds all of them, always;
--   an agent holds the everyday ones (work on requests, write articles,
--     manage incidents and customers, see reports);
--   an agent given a custom role holds exactly that role's permissions, which
--     may be fewer than an agent's (read-only) or more (an agent who also
--     manages settings, say).
--
-- People and roles themselves stay with administrators, so nobody can use a
-- role to give themselves more than they were given.

CREATE TABLE roles (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  name          text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  description   text CHECK (description IS NULL OR char_length(description) <= 300),
  -- Names from the application's own list. Unknown ones are ignored when read.
  permissions   text[] NOT NULL DEFAULT '{}',
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id)
);
CREATE UNIQUE INDEX roles_name_idx ON roles (workspace_id, lower(name));

ALTER TABLE roles ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON roles
  USING (workspace_id = current_workspace_id())
  WITH CHECK (workspace_id = current_workspace_id());
ALTER TABLE roles FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON roles TO logaxp_app;

-- Set only for an agent. An administrator has no use for one.
ALTER TABLE staff_memberships
  ADD COLUMN custom_role_id uuid,
  ADD CONSTRAINT staff_memberships_custom_role_fkey FOREIGN KEY (workspace_id, custom_role_id) REFERENCES roles (workspace_id, id),
  ADD CONSTRAINT staff_memberships_custom_role_check CHECK (custom_role_id IS NULL OR role = 'agent');
