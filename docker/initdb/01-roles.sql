-- Development only. In a real environment this role is created by infrastructure
-- with a managed secret.
--
-- logaxp_app is the role the API and worker use for tenant data. It owns nothing,
-- is not a superuser and cannot bypass row-level security.
CREATE ROLE logaxp_app LOGIN PASSWORD 'dev_app_password' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
