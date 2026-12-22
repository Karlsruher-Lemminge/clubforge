#!/usr/bin/env bash
# Welche teuren CI-Jobs ein Push braucht (Ausgabe für $GITHUB_OUTPUT). Spart Actions-Minuten: Der Server-Job läuft
# nur bei Änderungen an Server, Betrieb oder Image, der App-Job nur bei App und Paketen. Ohne verwertbaren Vorgänger
# (neuer Branch, Force-Push, erster Lauf) läuft alles.
set -euo pipefail
base=${1:-}
if [[ -z "$base" || "$base" =~ ^0+$ ]] || ! git cat-file -e "${base}^{commit}" 2>/dev/null; then
  echo server=true
  echo app=true
  exit 0
fi
files=$(git diff --name-only "$base" HEAD)
has() { if grep -qE "$1" <<<"$files"; then echo true; else echo false; fi; }
# Das Server-Image kopiert das Markenzeichen aus apps/mobile/assets/brand (test_webapp)
echo "server=$(has '^(server/|deploy/|scripts/|Dockerfile|\.dockerignore|VERSION|\.github/|apps/mobile/assets/brand/)')"
# Die Tests der Plugin-Pakete vergleichen mit der erzeugten Rechteliste und der Kopfzeilen-Vorlage
echo "app=$(has '^(apps/|packages/|docs/plugins/schema/|server/clubforge/plugins/|pnpm-lock\.yaml|pnpm-workspace\.yaml|package\.json|Dockerfile|\.dockerignore|\.github/)')"
