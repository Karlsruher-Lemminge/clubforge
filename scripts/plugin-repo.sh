#!/usr/bin/env bash
# Inhalt des öffentlichen Repos für Plugin-Autor:innen erzeugen und prüfen: scripts/plugin-repo.sh <Zielordner>
# Veröffentlicht nichts. Einzelheiten und Optionen: scripts/plugin-repo.py
set -euo pipefail
exec python3 "$(dirname "$0")/plugin-repo.py" "$@"
