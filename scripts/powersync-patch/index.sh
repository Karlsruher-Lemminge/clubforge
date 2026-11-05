#!/usr/bin/env bash
# Legt den optionalen Index für den gepatchten PowerSync-Speicher an (docs/betrieb/powersync-patch.md). Ohne ihn verfolgt
# der Patch nur Parameter, nicht die geänderten Daten-Buckets. Erst aufrufen, wenn PowerSync sein Schema angelegt hat.
# Idempotent; CONCURRENTLY sperrt keine Schreibvorgänge. Mit MongoDB als Speicher gibt es nichts zu tun.
# Läuft im Verzeichnis deploy/ mit dessen .env (bei Overrides COMPOSE_FILE wie dort gesetzt).
set -euo pipefail
cd "$(dirname "$0")/../../deploy"

psql() { docker compose exec -T postgres psql -U postgres -d powersync_storage -v ON_ERROR_STOP=1 -tA "$@"; }

if [ "$(psql -c "SELECT to_regclass('powersync.bucket_data') IS NOT NULL" 2>/dev/null)" != "t" ]; then
  echo "powersync.bucket_data fehlt (MongoDB als Speicher oder PowerSync noch nicht gestartet) – nichts zu tun" >&2
  exit 0
fi
# Ein abgebrochenes CONCURRENTLY hinterlässt einen ungültigen Index, den IF NOT EXISTS stehen ließe
if [ "$(psql -c "SELECT NOT indisvalid FROM pg_index WHERE indexrelid = to_regclass('powersync.bucket_data_op_id_index')")" = "t" ]; then
  psql -c "DROP INDEX CONCURRENTLY powersync.bucket_data_op_id_index"
fi
psql -c "CREATE INDEX CONCURRENTLY IF NOT EXISTS bucket_data_op_id_index ON powersync.bucket_data (group_id, op_id)"
psql -c "SELECT indexrelid::regclass, indisvalid, pg_size_pretty(pg_relation_size(indexrelid)) FROM pg_index
         WHERE indexrelid = to_regclass('powersync.bucket_data_op_id_index')"
