#!/usr/bin/env bash
# Erzeugt die Tabelle der Funktionen in docs/programme.md neu (Quelle: server/clubforge/personal/operations.py).
# Läuft im Server-Image mit dem Code aus dem Arbeitsverzeichnis, ohne Datenbank. Ob sie passt, prüft test_personal_api.py.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
exec docker run --rm --user "$(id -u)" -v "$ROOT:/repo" -w /repo/server -e PYTHONPATH=/repo/server --entrypoint python \
  "${CF_IMAGE:-clubforge:dev}" -m clubforge.personal.docs /repo/docs/programme.md
