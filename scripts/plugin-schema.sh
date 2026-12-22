#!/usr/bin/env bash
# Erzeugt die Schemas der Plugin-Verträge neu: im Server-Paket und als Kopie unter docs/plugins/schema/. Mit --check nur prüfen.
# Läuft im Server-Image mit dem Code aus dem Arbeitsverzeichnis, ohne Datenbank.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
exec docker run --rm --user "$(id -u)" -v "$ROOT:/repo" -w /repo/server -e PYTHONPATH=/repo/server --entrypoint python \
  "${CF_IMAGE:-clubforge:dev}" -m clubforge.plugins.generate "$@" /repo/server/clubforge/plugins/schema /repo/docs/plugins/schema
