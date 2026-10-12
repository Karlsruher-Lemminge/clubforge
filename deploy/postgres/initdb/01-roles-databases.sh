#!/usr/bin/env bash
# Rollen und Datenbanken (läuft nur beim ersten Start des Postgres-Volumes).
#   cf_owner      besitzt das Schema, führt Migrationen aus
#   cf_api        API, unterliegt RLS (kein BYPASSRLS)
#   cf_worker     Worker, liest über alle Mitglieder (BYPASSRLS)
#   cf_powersync  Replikation für PowerSync (REPLICATION, BYPASSRLS für den Erst-Snapshot)
#   ps_storage    Bucket-Speicher von PowerSync (eigene Datenbank)
set -euo pipefail
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres <<SQL
CREATE ROLE cf_owner LOGIN PASSWORD '${CF_OWNER_PASSWORD}';
CREATE ROLE cf_api LOGIN PASSWORD '${CF_API_PASSWORD}';
CREATE ROLE cf_worker LOGIN BYPASSRLS PASSWORD '${CF_WORKER_PASSWORD}';
CREATE ROLE cf_powersync LOGIN REPLICATION BYPASSRLS PASSWORD '${CF_POWERSYNC_PASSWORD}';
CREATE ROLE ps_storage LOGIN PASSWORD '${PS_STORAGE_PASSWORD}';
CREATE DATABASE clubforge OWNER cf_owner;
CREATE DATABASE powersync_storage OWNER ps_storage;
CREATE DATABASE zitadel;
SQL

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname clubforge <<SQL
CREATE EXTENSION IF NOT EXISTS pg_search;
GRANT CONNECT ON DATABASE clubforge TO cf_api, cf_worker, cf_powersync;
GRANT USAGE ON SCHEMA public TO cf_api, cf_worker, cf_powersync;
ALTER DEFAULT PRIVILEGES FOR ROLE cf_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO cf_api, cf_worker;
ALTER DEFAULT PRIVILEGES FOR ROLE cf_owner IN SCHEMA public
  GRANT SELECT ON TABLES TO cf_powersync;
ALTER DEFAULT PRIVILEGES FOR ROLE cf_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO cf_api, cf_worker;
ALTER DEFAULT PRIVILEGES FOR ROLE cf_owner IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO cf_api, cf_worker;
-- Hinweise des BM25-Planers bei normalen Abfragen sind Rauschen im Log
ALTER DATABASE clubforge SET paradedb.planner_warnings = off;
SQL
