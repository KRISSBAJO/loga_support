-- Reading the audit log.
--
-- Every administrative change has been written to audit_log since the first
-- migration, and the application's database role can add to it but not change
-- or remove what is there. Release 5 lets a workspace's administrators read
-- and export it, which is read by time: hence this index.

CREATE INDEX audit_log_time_idx ON audit_log (workspace_id, created_at DESC, id DESC);
