#!/usr/bin/env bash
# Frischer Stack mit N Mitgliedern (nur Projekt clubforge-last)
set -euo pipefail
N=$1
cd "$(dirname "$0")/../../deploy"
[ "$(grep ^COMPOSE_PROJECT_NAME .env)" = "COMPOSE_PROJECT_NAME=clubforge-last" ] || exit 1
docker compose down -v --remove-orphans 2>&1 | tail -1
# Auf langsamen Hosts meldet pg_isready (Unix-Socket) schon den Init-Server als gesund; prepare scheitert dann per TCP
docker compose up -d >/dev/null 2>&1 || { sleep 15; docker compose up -d 2>&1 | tail -1; }
for i in $(seq 1 60); do
  [ -z "$(docker compose ps --format '{{.Service}} {{.Health}}' | grep -E 'starting|unhealthy')" ] && \
  # jwks im API-Container abrufen (legt den Signierschlüssel an); auf manchen Hosts sperrt die Firewall Host → Stack-Netz
  docker compose exec -T api python -c "import urllib.request as u; u.urlopen('http://localhost:8000/api/v1/auth/jwks.json', timeout=5)" 2>/dev/null && break
  sleep 5
done
CF_SEED_MEMBERS=$N docker compose --profile tools run --rm seed 2>&1 | tail -1
docker compose exec -T postgres psql -U postgres -d clubforge -tAc "create extension if not exists pg_stat_statements; select (select count(*) from member),(select count(*) from rudel),(select count(*) from message)"
# Warten, bis PowerSync den Seed übernommen hat: Slot holt das WAL ein (dreimal hintereinander < 1 MB Rückstand).
# Feste 30 s reichen auf langsamen Kernen nicht; Geräte bekämen sonst leere Checkpoints.
t0=$(date +%s); ok=0
for i in $(seq 1 360); do
  lag=$(docker compose exec -T postgres psql -U postgres -d clubforge -tAc "select coalesce(max(pg_wal_lsn_diff(pg_current_wal_lsn(), confirmed_flush_lsn)), -1)::bigint from pg_replication_slots where slot_name like 'powersync%'")
  if [ "${lag:--1}" -ge 0 ] && [ "$lag" -lt 1000000 ]; then ok=$((ok+1)); else ok=0; fi
  [ $ok -ge 3 ] && break
  sleep 10
done
echo "Replikation nach $(( $(date +%s) - t0 )) s eingeholt (Rückstand $lag B)"
sleep 10
