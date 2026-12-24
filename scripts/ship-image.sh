#!/usr/bin/env bash
# Image lokal bauen und per SSH auf einen Docker-Host laden, ohne Registry und ohne GitHub Actions (Testinstanzen
# zwischen zwei Releases). Gebaut wird für die Architektur des Zielhosts; ist sie dieselbe wie hier (z. B. Mac mit Apple
# Silicon und Raspberry Pi), ohne Emulation.
#
#   scripts/ship-image.sh <ssh-ziel> [tag]
#   scripts/ship-image.sh --video <ssh-ziel> [tag]
#
# Hat der Host den Dienst `video` (Videos im Chat), kommt dessen Image (<tag>-video) von selbst mit; `--video` erzwingt es
# vor dem ersten Einrichten.
#
# Tag ohne Angabe: <VERSION>-<commit>, z. B. 0.4.0-3b62530; das Image heißt wie das veröffentlichte
# (clubforgeapp/clubforge), damit compose.yaml auf dem Host nur den Tag ändert. Dort dann ohne `pull` starten
# (`docker compose up -d`), sonst sucht Compose den Tag bei Docker Hub. Port-Knocking o. Ä. vorher selbst erledigen.
set -euo pipefail
cd "$(dirname "$0")/.."

video=0
if [ "${1:-}" = --video ]; then video=1; shift; fi
target=${1:?ssh-Ziel fehlt, z. B. root@host.example.org}
version=$(cat VERSION)
commit=$(git rev-parse --short HEAD)
tag=${2:-$version-$commit}
image=clubforgeapp/clubforge:$tag
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "Achtung: ungespeicherte Änderungen werden mitgebaut ($commit ist nicht der ganze Stand)" >&2
fi

# Eine SSH-Verbindung für alles: Der Bau dauert Minuten, eine zweite Verbindung danach scheitert sonst z. B. an
# einem abgelaufenen Port-Knocking-Fenster
ctl=$(mktemp -d)
trap 'ssh -o ControlPath="$ctl/cm" -O exit "$target" 2>/dev/null; rm -rf "$ctl"' EXIT
remote() { ssh -o ControlMaster=auto -o ControlPath="$ctl/cm" -o ControlPersist=2h "$target" "$@"; }

arch=$(remote uname -m)
case "$arch" in
  aarch64 | arm64) platform=linux/arm64 ;;
  x86_64 | amd64) platform=linux/amd64 ;;
  *) echo "Unbekannte Architektur auf $target: $arch" >&2; exit 1 ;;
esac

# Nicht nur laufende Container: Ein Host, dem genau dieses Image fehlt, hat den Dienst vielleicht gerade gestoppt
services=$(remote docker ps -aq --filter label=com.docker.compose.service=video)
[ -z "$services" ] || video=1

images=("$image")
build() { docker build --platform "$platform" --build-arg CF_VERSION="$version" --build-arg CF_BUILD="$commit" "$@" .; }
echo "Baue $image für $platform"
build -t "$image"
if [ "$video" = 1 ]; then
  echo "Baue $image-video für $platform"
  build --target video -t "$image-video"
  images+=("$image-video")
fi
got=$(docker run --rm --platform "$platform" --entrypoint cat "$image" /opt/clubforge/deploy/VERSION)
[ "$got" = "$version" ] || { echo "Image trägt Version $got statt $version" >&2; exit 1; }

echo "Lade ${images[*]} nach $target"
docker save "${images[@]}" | gzip -1 | remote 'gunzip | docker load'
echo "Fertig: auf $target in compose.yaml clubforgeapp/clubforge:$tag eintragen, dann docker compose up -d (ohne pull)"
