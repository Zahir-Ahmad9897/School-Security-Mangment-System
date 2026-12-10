-- Local development only. Run as the control role (schoolsms_control) after the
-- first start has applied the migrations.
--
-- Migrations run as the control role, so it owns every table. The services
-- connect as the runtime role (schoolsms), which owns nothing and is bound by
-- row-level security. These statements give it ordinary read/write access, now
-- and for tables that later migrations create.
GRANT USAGE ON SCHEMA public TO schoolsms;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO schoolsms;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO schoolsms;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO schoolsms;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO schoolsms;
