#!/usr/bin/env bash
# Läuft vor Zitadel bei jedem Start (Compose-Dienst `prepare`, idempotent), neue wie bestehende Installationen:
#   - Postgres-Rolle `zitadel` (ohne Superuser) und Datenbank `zitadel` in ihrem Besitz. Bis 0.5.2 lief Zitadel als
#     Superuser `postgres`; die Objekte, die so entstanden sind, gehen hier an `zitadel` über. REASSIGN OWNED BY postgres
#     lehnt Postgres ab (die Rolle besitzt Systemobjekte), deshalb einzeln.
#   - Passwort und Zugang für Zitadel liegen nur im Volume zitadel-db (config.yaml, lesbar für uid/gid 1000 von Zitadel),
#     nicht in .env und nicht in der Umgebung eines Containers.
#   - PUBLIC verliert CONNECT und TEMPORARY auf allen Datenbanken; die Rollen des Stacks haben ihre Rechte ausdrücklich.
#   - Das Volume zitadel-bootstrap wird für Zitadel (uid 1000) beschreibbar: Zitadel läuft ohne root und legt dort beim
#     ersten Start die PATs ab.
set -euo pipefail
export PGHOST=postgres PGUSER=postgres PGPASSWORD="$POSTGRES_PASSWORD"
zitadel_uid=1000

install -d -o 0 -g "$zitadel_uid" -m 0750 /zitadel/db
pwfile=/zitadel/db/password
if [ ! -s "$pwfile" ]; then
	(umask 077 && head -c 48 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 40 >"$pwfile.tmp")
	mv "$pwfile.tmp" "$pwfile"
fi
chown "0:$zitadel_uid" "$pwfile" && chmod 0440 "$pwfile"
pw="$(cat "$pwfile")"

psql -v ON_ERROR_STOP=1 -q -d postgres -v pw="$pw" <<'SQL'
SELECT format('CREATE ROLE zitadel LOGIN PASSWORD %L', :'pw')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'zitadel') \gexec
ALTER ROLE zitadel WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
SELECT 'CREATE DATABASE zitadel OWNER zitadel'
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'zitadel') \gexec
ALTER DATABASE zitadel OWNER TO zitadel;
REVOKE CONNECT, TEMPORARY ON DATABASE zitadel FROM PUBLIC;
REVOKE CONNECT, TEMPORARY ON DATABASE powersync_storage FROM PUBLIC;
REVOKE CONNECT, TEMPORARY ON DATABASE clubforge FROM PUBLIC;
SQL

# Passwort nur setzen, wenn die Anmeldung damit nicht klappt (neue Rolle, wiederhergestelltes Backup): ALTER ROLE …
# PASSWORD stünde sonst bei jedem Start im Statement-Log, falls es eingeschaltet ist
if ! PGUSER=zitadel PGPASSWORD="$pw" psql -q -d zitadel -tAc 'SELECT 1' >/dev/null 2>&1; then
	psql -v ON_ERROR_STOP=1 -q -d postgres -v pw="$pw" <<'SQL'
ALTER ROLE zitadel PASSWORD :'pw';
SQL
fi

psql -v ON_ERROR_STOP=1 -q -d zitadel <<'SQL'
DO $$
DECLARE
  r record;
  sys CONSTANT text := '^(pg_.*|information_schema)$';
BEGIN
  -- ohne Schemas von Erweiterungen (das Postgres-Image bringt PostGIS, pg_search … in jede Datenbank mit)
  FOR r IN SELECT n.nspname FROM pg_namespace n
           WHERE n.nspowner = 'postgres'::regrole AND n.nspname !~ sys AND n.nspname <> 'public'
             AND n.oid NOT IN (SELECT extnamespace FROM pg_extension)
             AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_namespace'::regclass AND d.objid = n.oid
                             AND d.deptype = 'e') LOOP
    EXECUTE format('ALTER SCHEMA %I OWNER TO zitadel', r.nspname);
  END LOOP;
  -- Objekte in den Schemas von Zitadel und in public: Tabellen, Views, Sequenzen; Sequenzen einer Spalte (serial,
  -- identity) ziehen mit ihrer Tabelle um
  FOR r IN SELECT c.oid::regclass AS obj, c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE c.relowner = 'postgres'::regrole AND (n.nspowner = 'zitadel'::regrole OR n.nspname = 'public')
             AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
             AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid
                             AND (d.deptype = 'e' OR (c.relkind = 'S' AND d.deptype IN ('a', 'i'))))
           ORDER BY c.relkind = 'S' LOOP
    EXECUTE format('ALTER %s %s OWNER TO zitadel',
                   CASE r.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW' WHEN 'f' THEN 'FOREIGN TABLE'
                                  WHEN 'S' THEN 'SEQUENCE' ELSE 'TABLE' END, r.obj);
  END LOOP;
  FOR r IN SELECT p.oid::regprocedure AS obj FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE p.proowner = 'postgres'::regrole AND (n.nspowner = 'zitadel'::regrole OR n.nspname = 'public')
             AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid
                             AND d.deptype = 'e') LOOP
    EXECUTE format('ALTER ROUTINE %s OWNER TO zitadel', r.obj);
  END LOOP;
  -- eigenständige Typen (Enums, Domains, Bereiche, Verbundtypen ohne Tabelle); Array- und Zeilentypen folgen ihrem Typ
  FOR r IN SELECT t.oid::regtype AS obj, t.typtype FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
           LEFT JOIN pg_class c ON c.oid = t.typrelid
           WHERE t.typowner = 'postgres'::regrole AND (n.nspowner = 'zitadel'::regrole OR n.nspname = 'public')
             AND t.typelem = 0
             AND (t.typtype IN ('e', 'd', 'r') OR (t.typtype = 'c' AND c.relkind = 'c'))
             AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_type'::regclass AND d.objid = t.oid
                             AND d.deptype IN ('e', 'i')) LOOP
    EXECUTE format('ALTER %s %s OWNER TO zitadel', CASE r.typtype WHEN 'd' THEN 'DOMAIN' ELSE 'TYPE' END, r.obj);
  END LOOP;
END $$;
SQL

umask 027
cat >/zitadel/db/config.yaml.tmp <<YAML
# Erzeugt von deploy/postgres/prepare.sh bei jedem Start; nicht von Hand ändern
Database:
  postgres:
    DSN: postgresql://zitadel:${pw}@postgres:5432/zitadel?sslmode=disable
YAML
chown "0:$zitadel_uid" /zitadel/db/config.yaml.tmp && chmod 0440 /zitadel/db/config.yaml.tmp
mv /zitadel/db/config.yaml.tmp /zitadel/db/config.yaml

# PATs von Zitadel (erster Start); bootstrap (root) schreibt über die Gruppe 0 weiter hinein
chown "$zitadel_uid:0" /zitadel/bootstrap && chmod 0775 /zitadel/bootstrap
echo "Zitadel-Datenbank vorbereitet"
