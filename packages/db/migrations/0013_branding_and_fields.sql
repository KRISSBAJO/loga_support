-- Release 3: a workspace makes the product its own.

-- ---------------------------------------------------------------------------
-- Branding: what the workspace's customers see in the help center and widget.
-- ---------------------------------------------------------------------------

ALTER TABLE workspaces
  -- The accent for buttons and highlights, as #rrggbb. NULL uses the product's own.
  ADD COLUMN brand_color text CHECK (brand_color ~ '^#[0-9a-f]{6}$'),
  -- The line that opens the help center, in place of "How can we help?".
  ADD COLUMN brand_greeting text CHECK (brand_greeting IS NULL OR char_length(brand_greeting) BETWEEN 1 AND 80),
  -- Where the logo's bytes are in the object store, and what kind of image it is.
  ADD COLUMN brand_logo_key text,
  ADD COLUMN brand_logo_type text;

-- ---------------------------------------------------------------------------
-- Custom fields: facts about a request that the team records itself, such as
-- a priority or an order number. Verified context is what the application
-- vouches for; these are what an agent or the application sets, and can change.
-- ---------------------------------------------------------------------------

CREATE TABLE ticket_field_definitions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  -- Used by the API. Fixed once created, so integrations do not break.
  key           text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,62}$'),
  label         text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 60),
  field_type    text NOT NULL CHECK (field_type IN ('text', 'number', 'select', 'checkbox', 'date')),
  -- The choices of a select field, in display order.
  options       text[] NOT NULL DEFAULT '{}',
  position      integer NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  -- An archived field is hidden; requests keep the values they had.
  archived_at   timestamptz,
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, key),
  CHECK (field_type <> 'select' OR cardinality(options) > 0)
);

-- Values live on the request, keyed by the field's key.
ALTER TABLE tickets ADD COLUMN custom_fields jsonb NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
  ALTER TABLE ticket_field_definitions ENABLE ROW LEVEL SECURITY;
  CREATE POLICY tenant_isolation ON ticket_field_definitions
    USING (workspace_id = current_workspace_id())
    WITH CHECK (workspace_id = current_workspace_id());
  ALTER TABLE ticket_field_definitions FORCE ROW LEVEL SECURITY;
  GRANT SELECT, INSERT, UPDATE, DELETE ON ticket_field_definitions TO logaxp_app;
END $$;
