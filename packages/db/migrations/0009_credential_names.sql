-- A credential is named when an administrator creates it, so the list says
-- what each one is for and which one is safe to revoke. Credentials made with
-- the workspace itself have no name.
ALTER TABLE app_credentials
  ADD COLUMN name text CHECK (name IS NULL OR char_length(name) BETWEEN 1 AND 60);
