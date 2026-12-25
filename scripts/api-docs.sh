#!/usr/bin/env bash
# Erzeugt die Teile von docs/api/ und docs/mcp/ neu, die aus dem Code stammen (server/clubforge/api_docs.py).
# Läuft im Server-Image mit dem Code aus dem Arbeitsverzeichnis, ohne Datenbank. `--check` ändert nichts und meldet
# nur, ob die Seiten passen. Beispielantworten nimmt server/tests/test_api_examples.py auf (Kopf der Datei).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
exec docker run --rm --user "$(id -u)" -v "$ROOT:/repo" -w /repo/server -e PYTHONPATH=/repo/server --entrypoint python \
  "${CF_IMAGE:-clubforge:dev}" -m clubforge.api_docs "$@" /repo/docs
