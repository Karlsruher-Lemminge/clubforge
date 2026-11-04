#!/usr/bin/env bash
# Alle Läufe auf einem Linux-Host nacheinander (PREFIX=Name des Hosts): Größe und Bucket-Speicher (pg/mongo), je frischer Seed
set -uo pipefail
cd "$(dirname "$0")/../../../deploy"
for cfg in "$@"; do
  # <n>-<pg|mongo>[-nosearch]
  n=${cfg%%-*}; rest=${cfg#*-}; st=${rest%%-*}; args=""; [ "$rest" != "$st" ] && args=--ohne-suche
  docker compose down -v --remove-orphans >/dev/null 2>&1
  f=compose.yaml:compose.last.yaml; [ "$st" = mongo ] && f=$f:compose.mongo.yaml
  sed -i "s#^COMPOSE_FILE=.*#COMPOSE_FILE=$f#" .env
  echo "=== $(date +%T) $n $st"
  ../scripts/lasttest/reseed.sh "$n"
  TAG=${PREFIX:-slice}-n$n-$rest LT_ARGS=$args ../scripts/lasttest/slice/run.sh "$n"
  df -h / | tail -1
done
echo "=== $(date +%T) fertig"
