-- Customer organizations.
--
-- The tables have existed since the first migration, unused. A business that
-- sells to companies needs to see a company's requests together: who there
-- has written in, what is open, what keeps coming back.
--
-- A person belongs to at most one organization. They are placed in one
--   * by the connected application, which names the company with its own id;
--   * by their email domain, when the organization lists that domain; or
--   * by an agent.
-- Each request records the organization its sender belonged to when it arrived.

ALTER TABLE customer_organizations
  -- The company's id in the connected application's own system.
  ADD COLUMN external_id text CHECK (external_id IS NULL OR char_length(external_id) BETWEEN 1 AND 255),
  -- Email domains whose senders belong here, lower case, such as acme.com.
  ADD COLUMN domains text[] NOT NULL DEFAULT '{}',
  -- What the team wants to remember about this customer. Never shown outside the team.
  ADD COLUMN notes text CHECK (notes IS NULL OR char_length(notes) <= 5000),
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT customer_organizations_name_check CHECK (char_length(name) BETWEEN 1 AND 200);

CREATE UNIQUE INDEX customer_organizations_external_idx ON customer_organizations (workspace_id, external_id) WHERE external_id IS NOT NULL;
CREATE UNIQUE INDEX customer_organizations_name_idx ON customer_organizations (workspace_id, lower(name));
CREATE INDEX customer_organizations_domains_idx ON customer_organizations USING gin (domains);

-- One organization for each person.
CREATE UNIQUE INDEX organization_memberships_contact_idx ON organization_memberships (workspace_id, contact_id);
CREATE INDEX tickets_organization_idx ON tickets (workspace_id, organization_id) WHERE organization_id IS NOT NULL;

GRANT SELECT, INSERT, UPDATE, DELETE ON customer_organizations, organization_memberships TO logaxp_app;
