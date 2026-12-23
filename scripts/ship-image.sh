#!/usr/bin/env bash
# Image lokal bauen und per SSH auf einen Docker-Host laden, ohne Registry und ohne GitHub Actions (Testinstanzen
# zwischen zwei Releases). Gebaut wird für die Architektur des Zielhosts; ist sie dieselbe wie hier (z. B. Mac mit Apple
# Silicon und Raspberry Pi), ohne Emulation.
#
#   scripts/ship-image.sh <ssh-ziel> [tag]
#
# Tag ohne Angabe: <VERSION>-<commit>, z. B. 0.4.0-3b62530; das Image heißt wie das veröffentlichte
# (clubforgeapp/clubforge), damit compose.yaml auf dem Host nur den Tag ändert. Dort dann ohne `pull` starten
# (`docker compose up -d`), sonst sucht Compose den Tag bei Docker Hub. Port-Knocking o. Ä. vorher selbst erledigen.
set -euo pipefail
cd "$(dirname "$0")/.."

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

echo "Baue $image für $platform"
docker build --platform "$platform" --build-arg CF_VERSION="$version" --build-arg CF_BUILD="$commit" -t "$image" .
got=$(docker run --rm --platform "$platform" --entrypoint cat "$image" /opt/clubforge/deploy/VERSION)
[ "$got" = "$version" ] || { echo "Image trägt Version $got statt $version" >&2; exit 1; }

echo "Lade $image nach $target"
docker save "$image" | gzip -1 | remote 'gunzip | docker load'
echo "Fertig: auf $target in compose.yaml clubforgeapp/clubforge:$tag eintragen, dann docker compose up -d (ohne pull)"
