-- Runs once on first container start. Creates least-privilege roles and the test database.
-- Local-only passwords; production roles are created by the owner (docs/AWS_DEPLOYMENT.md).
CREATE ROLE roamtwice_app LOGIN PASSWORD 'roamtwice_app_local';
CREATE ROLE roamtwice_worker LOGIN PASSWORD 'roamtwice_worker_local';
CREATE DATABASE roamtwice_test OWNER roamtwice;

\connect roamtwice
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
GRANT CONNECT ON DATABASE roamtwice TO roamtwice_app, roamtwice_worker;
GRANT USAGE ON SCHEMA public TO roamtwice_app, roamtwice_worker;
ALTER DEFAULT PRIVILEGES FOR ROLE roamtwice IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO roamtwice_app, roamtwice_worker;
ALTER DEFAULT PRIVILEGES FOR ROLE roamtwice IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO roamtwice_app, roamtwice_worker;

\connect roamtwice_test
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
