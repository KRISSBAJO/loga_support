-- Reporting.
--
-- Reports are counted from ticket_events, the append-only history, so every
-- number can be traced back to the requests behind it. Two things are added:
-- an index to read that history by time, and somewhere for a connected
-- application to say how busy it was, so support volume can be read against
-- product volume (requests per 1,000 transactions).

CREATE INDEX ticket_events_time_idx ON ticket_events (workspace_id, created_at);

-- How many transactions an application handled on a day, as its own backend
-- reports it. What a "transaction" is belongs to the application: an order, a
-- booking, a payment. Sending a day again replaces it.
CREATE TABLE app_transaction_counts (
  workspace_id    uuid NOT NULL REFERENCES workspaces (id),
  application_id  uuid NOT NULL,
  environment_id  uuid NOT NULL,
  day             date NOT NULL,
  count           bigint NOT NULL CHECK (count >= 0),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, environment_id, day),
  FOREIGN KEY (workspace_id, application_id) REFERENCES applications (workspace_id, id),
  FOREIGN KEY (workspace_id, environment_id) REFERENCES environments (workspace_id, id)
);
ALTER TABLE app_transaction_counts ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON app_transaction_counts
  USING (workspace_id = current_workspace_id())
  WITH CHECK (workspace_id = current_workspace_id());
ALTER TABLE app_transaction_counts FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON app_transaction_counts TO logaxp_app;
