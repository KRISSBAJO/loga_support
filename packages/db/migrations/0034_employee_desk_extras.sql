-- Employee desk: approvals that do not get stuck.
--
--   * Someone who approves requests can hand their approvals to a colleague
--     while they are away, until a date. New requests go to the colleague, and
--     so do the ones already waiting. Each records whose decision it was, so
--     the colleague sees they are deciding on someone's behalf.
--   * An approval nobody has answered is chased: a reminder a day, three at
--     most.

ALTER TABLE employees
  ADD COLUMN approvals_delegate_id uuid,
  -- The last day the colleague decides for them. After it, requests come to them again.
  ADD COLUMN approvals_delegate_until date,
  ADD FOREIGN KEY (workspace_id, approvals_delegate_id) REFERENCES employees (workspace_id, id),
  ADD CHECK (approvals_delegate_id IS NULL OR approvals_delegate_id <> id),
  ADD CHECK ((approvals_delegate_id IS NULL) = (approvals_delegate_until IS NULL));

ALTER TABLE approvals
  -- Whose decision this was to make, when someone else is making it for them.
  ADD COLUMN delegated_from_employee_id uuid,
  ADD COLUMN reminded_at timestamptz,
  ADD COLUMN reminders integer NOT NULL DEFAULT 0,
  ADD FOREIGN KEY (workspace_id, delegated_from_employee_id) REFERENCES employees (workspace_id, id);

CREATE INDEX approvals_pending_idx ON approvals (workspace_id, created_at) WHERE status = 'pending';
