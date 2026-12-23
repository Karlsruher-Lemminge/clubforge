#!/usr/bin/env bash
# Images für den Lasttest (Laufzeit + Test, Tag `last`) für die Architektur des Zielhosts bauen und per SSH laden:
#   scripts/lasttest/slice/build.sh root@host.example.org
# Port-Knocking o. Ä. vorher selbst erledigen.
set -euo pipefail
cd "$(dirname "$0")/../../.."
target=${1:?ssh-Ziel fehlt}
case "$(ssh "$target" uname -m)" in
  aarch64 | arm64) platform=linux/arm64 ;;
  *) platform=linux/amd64 ;;
esac
v=$(cat VERSION); c=$(git rev-parse --short HEAD)
for t in runtime test; do
  tag=last; [ $t = test ] && tag=last-test
  docker build --platform "$platform" --build-arg CF_VERSION="$v" --build-arg CF_BUILD="$c" --target $t -t clubforgeapp/clubforge:$tag .
done
docker save clubforgeapp/clubforge:last clubforgeapp/clubforge:last-test | gzip -1 | ssh "$target" 'gunzip | docker load'
