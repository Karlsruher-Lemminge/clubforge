#!/usr/bin/env bash
# Baut das PowerSync-Image mit Änderungsverfolgung je Checkpoint im Postgres-Speicher (docs/betrieb/powersync-patch.md):
# offizieller Quellstand des Tags plus die Patches dieses Verzeichnisses. Lizenz: v1.27.2 steht unter FSL-1.1-ALv2 (nur
# `main` schon unter Apache-2.0), die Patches und das gebaute Image also auch.
#
#   scripts/powersync-patch/build.sh                       # v1.27.2 → clubforge/powersync-service:1.27.2-pgcp3
#   PS_TAG=v1.28.0 scripts/powersync-patch/build.sh        # anderer Stand (Patches müssen sauber passen)
#   PLATFORM=linux/amd64 scripts/powersync-patch/build.sh  # für x86-Server (Hetzner CPX); Standard ist die eigene Plattform
set -euo pipefail

PS_TAG=${PS_TAG:-v1.27.2}
IMAGE=${IMAGE:-clubforge/powersync-service:${PS_TAG#v}-pgcp3}
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

git -c advice.detachedHead=false clone -q --depth 1 --branch "$PS_TAG" https://github.com/powersync-ja/powersync-service.git "$work/src"
# git am bricht ab, wenn ein Patch nicht sauber passt: dann erst im Fork anpassen, nicht hier mit --3way raten
git -C "$work/src" -c user.name=build -c user.email=build@example.org am -q "$here"/*.patch
git -C "$work/src" log --oneline -3

docker build ${PLATFORM:+--platform "$PLATFORM"} -f "$work/src/service/Dockerfile" -t "$IMAGE" "$work/src"
echo "$IMAGE"
