#!/usr/bin/env bash
# Nimmt die Bilder der Webseite und des README neu auf: site/img/*.webp, site/og.png, docs/assets/{banner,screens}.webp.
# Braucht einen eigenen Wegwerf-Stack mit frischem Datensatz, denn e2e/bilder/daten.sql ändert Termine und Chats:
#   docker compose -f deploy/compose.yaml up -d --build
#   CF_SEED_THEME=triathlon docker compose -f deploy/compose.yaml --profile tools run --rm seed
#   deploy/maps.sh --bbox 8.30,48.95,8.50,49.08 --maxzoom 14        (Karten für „termin“ und „strecke“)
#   scripts/site-bilder.sh                                          (alle, rund zehn Minuten)
#   scripts/site-bilder.sh --nur termin,chats                       (einzelne, Namen wie unter site/img ohne -hell/-dunkel)
#   scripts/site-bilder.sh --montage                                (nur Verkleinern und Montage, ohne Stack)
# Mit S3 (Standard im Testmodus) entstehen Strecke und Titelbild. Ein Override gehört in COMPOSE_FILE. Danach jedes Bild ansehen.
set -euo pipefail
cd "$(dirname "$0")/.."
export COMPOSE_FILE="${COMPOSE_FILE:-deploy/compose.yaml}"

only="" montage=0
while [ $# -gt 0 ]; do
  case "$1" in
  --nur) only="${2:?Namen fehlen}"; shift ;;
  --montage) montage=1 ;;
  *) sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
  esac
  shift
done

out="$PWD/e2e/reports/bilder"
mkdir -p "$out"
e2e() { docker compose --profile tools run --rm -T --no-deps -e NUR="$only" -v "$PWD/e2e/bilder:/e2e/bilder:ro" -v "$PWD/e2e/tests:/e2e/tests:ro" \
  -v "$PWD/site:/site" -v "$PWD/docs/assets:/assets" e2e "$@"; }

if [ "$montage" = 0 ]; then
  rm -f "$out"/*.png
  python3 scripts/plugin.py pack --quick plugins/beispiele/materialausleihe/plugin -o "$out/plugin.zip"
  docker compose exec -T postgres psql -U cf_owner -d clubforge -P pager=off <e2e/bilder/daten.sql
  e2e npx playwright test -c bilder/bilder.config.ts
fi
e2e node bilder/montage.mjs
