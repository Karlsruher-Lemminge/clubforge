#!/usr/bin/env bash
# Rollen und Datenbanken (läuft nur beim ersten Start des Postgres-Volumes).
#   cf_owner      besitzt das Schema, führt Migrationen aus
#   cf_api        API, unterliegt RLS (kein BYPASSRLS)
#   cf_worker     Worker, liest über alle Mitglieder (BYPASSRLS)
#   cf_powersync  Replikation für PowerSync (REPLICATION, BYPASSRLS für den Erst-Snapshot)
#   ps_storage    Bucket-Speicher von PowerSync (eigene Datenbank)
#   zitadel       Zitadel (Besitzer der Datenbank zitadel); Passwort, Datenbank und Rechte setzt der Dienst `prepare`
#                 (deploy/postgres/prepare.sh), auch auf bestehenden Installationen. Er entzieht PUBLIC außerdem CONNECT
#                 und TEMPORARY auf allen drei Datenbanken.
# Passwörter gehen als psql-Variablen (:'…') hinein, nie als Text ins SQL.
set -euo pipefail
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
	-v owner_pw="$CF_OWNER_PASSWORD" -v api_pw="$CF_API_PASSWORD" -v worker_pw="$CF_WORKER_PASSWORD" \
	-v powersync_pw="$CF_POWERSYNC_PASSWORD" -v storage_pw="$PS_STORAGE_PASSWORD" <<'SQL'
CREATE ROLE cf_owner LOGIN PASSWORD :'owner_pw';
CREATE ROLE cf_api LOGIN PASSWORD :'api_pw';
CREATE ROLE cf_worker LOGIN BYPASSRLS PASSWORD :'worker_pw';
CREATE ROLE cf_powersync LOGIN REPLICATION BYPASSRLS PASSWORD :'powersync_pw';
CREATE ROLE ps_storage LOGIN PASSWORD :'storage_pw';
-- ohne Passwort (keine Anmeldung möglich), bis prepare.sh es setzt; muss vor dem Einspielen eines Backups existieren
CREATE ROLE zitadel LOGIN;
CREATE DATABASE clubforge OWNER cf_owner;
CREATE DATABASE powersync_storage OWNER ps_storage;
SQL

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname clubforge <<'SQL'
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
