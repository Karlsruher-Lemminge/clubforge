#!/usr/bin/env bash
# Erzeugt alles unter docs/plugins/ neu, was aus dem Code stammt: Schemas (Server-Image), SDK als Einzeldatei (Node),
# Tabellen, llms.txt und llms-full.txt (Python). Mit --check nur prüfen. Die Reihenfolge zählt: Jeder Schritt liest den vorigen.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
"$ROOT/scripts/plugin-schema.sh" "$@"
node "$ROOT/packages/plugin-host/scripts/plugin-docs.mjs" "$@"
python3 "$ROOT/scripts/plugin-docs.py" "$@"
