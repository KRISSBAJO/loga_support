-- Configurable retention.
--
-- A workspace says how long it keeps what its customers and employees wrote.
-- Once a request has been closed for that many months, its content is removed
-- for good: every message, file and verified detail, and the subject line.
-- The request's row and history stay, so counts and reports remain correct,
-- exactly as when a single customer is erased.
--
-- No period set means nothing is removed, which is how every workspace has
-- behaved until now.

ALTER TABLE workspaces
  ADD COLUMN retention_months integer CHECK (retention_months BETWEEN 1 AND 120),
  -- When the period was last set. A change takes effect a day later, so a
  -- mistake can be put right before anything is removed.
  ADD COLUMN retention_updated_at timestamptz;

ALTER TABLE tickets
  -- Set when retention removed this request's content.
  ADD COLUMN purged_at timestamptz;

CREATE INDEX tickets_retention_idx ON tickets (workspace_id, updated_at) WHERE status = 'closed' AND purged_at IS NULL;
