-- The worker looks after alerts every minute. Most workspaces have no
-- connected app, so it asks which ones do and visits only those.
CREATE FUNCTION list_workspaces_with_integrations() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT DISTINCT workspace_id FROM integrations
$$;
REVOKE ALL ON FUNCTION list_workspaces_with_integrations() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION list_workspaces_with_integrations() TO logaxp_app;
