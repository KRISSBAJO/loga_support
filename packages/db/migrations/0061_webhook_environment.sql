ALTER TABLE webhook_endpoints ADD COLUMN environment_id uuid;
ALTER TABLE webhook_endpoints ADD FOREIGN KEY (workspace_id, environment_id) REFERENCES environments (workspace_id, id);
