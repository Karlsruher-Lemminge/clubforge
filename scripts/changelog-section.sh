#!/usr/bin/env bash
# Gibt den CHANGELOG-Abschnitt einer Version aus (ohne Überschrift). Fehler, wenn er fehlt oder leer ist.
# Aufruf: scripts/changelog-section.sh <x.y.z>
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
V="${1:?Aufruf: $0 <x.y.z>}"
OUT="$(awk -v v="$V" '
  $0 ~ "^## \\[" v "\\]" { found = 1; next }
  found && /^## \[/ { exit }
  found && /^\[[^]]+\]: / { exit }
  found { print }
' "$ROOT/CHANGELOG.md")"
if [[ -z "$(printf '%s' "$OUT" | tr -d '[:space:]')" ]]; then
  echo "CHANGELOG.md hat keinen Abschnitt für $V." >&2
  exit 1
fi
printf '%s\n' "$OUT"
