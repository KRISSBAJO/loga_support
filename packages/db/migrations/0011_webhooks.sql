-- Release 3: outbound webhooks. A workspace registers an HTTPS address and the
-- events it wants; each event becomes a signed delivery sent by the worker.

CREATE TABLE webhook_endpoints (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id              uuid NOT NULL REFERENCES workspaces (id),
  url                       text NOT NULL CHECK (char_length(url) BETWEEN 1 AND 2000),
  description               text CHECK (description IS NULL OR char_length(description) <= 200),
  events                    text[] NOT NULL CHECK (cardinality(events) > 0),
  -- Needed in the clear to sign each delivery, so it is encrypted, not hashed.
  secret_ciphertext         text NOT NULL,
  created_by_membership_id  uuid NOT NULL,
  created_at                timestamptz NOT NULL DEFAULT now(),
  disabled_at               timestamptz,
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, created_by_membership_id) REFERENCES staff_memberships (workspace_id, id)
);

-- One event for one endpoint. It holds no customer text: the body is built
-- from the ticket when it is sent, so erased or redacted text never survives
-- here, and a retry sends what is true at that moment.
CREATE TABLE webhook_deliveries (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id      uuid NOT NULL REFERENCES workspaces (id),
  endpoint_id       uuid NOT NULL,
  event_type        text NOT NULL,
  ticket_id         uuid,
  message_id        uuid,
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed')),
  attempts          integer NOT NULL DEFAULT 0,
  last_status_code  integer,
  last_error        text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  delivered_at      timestamptz,
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, endpoint_id) REFERENCES webhook_endpoints (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, ticket_id) REFERENCES tickets (workspace_id, id)
);

CREATE INDEX webhook_deliveries_endpoint_idx ON webhook_deliveries (workspace_id, endpoint_id, created_at DESC);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['webhook_endpoints', 'webhook_deliveries'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
         USING (workspace_id = current_workspace_id())
         WITH CHECK (workspace_id = current_workspace_id())', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO logaxp_app', t);
  END LOOP;
END $$;
