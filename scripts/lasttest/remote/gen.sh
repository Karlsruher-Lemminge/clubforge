#!/usr/bin/env bash
# Läufe von einer eigenen Lastmaschine: je Konfiguration das Testsystem per SSH vorbereiten, die Geräte über Caddy/TLS
# im privaten Netz anbinden, danach die Werte des Testsystems abholen.
#   SERVER=<IP im privaten Netz> PREFIX=cax11 scripts/lasttest/remote/gen.sh 100-pg 100-mongo 250-mongo-nosearch …
set -uo pipefail
cd "$(dirname "$0")/../../.."
S=${SERVER:?}; P=${PREFIX:?}
mkdir -p .last && chmod 777 .last
for cfg in "$@"; do
  n=${cfg%%-*}; rest=${cfg#*-}; st=${rest%%-*}; args=""; [ "$rest" != "$st" ] && args=--ohne-suche
  tag=$P-n$n-$rest
  echo "=== $(date +%T) $tag"
  ssh -o BatchMode=yes root@$S "/srv/pt/scripts/lasttest/remote/server.sh prep $n $st $tag" || { echo "Vorbereitung fehlgeschlagen"; continue; }
  scp -q root@$S:/srv/pt/.last/plan.json .last/plan.json
  (while :; do echo "$(date +%s) $(head -1 /proc/stat)"; sleep 1; done) > .last/$tag.genhost.txt & H=$!
  docker run --rm --name lasttest --ulimit nofile=65536:65536 -v "$PWD/server/tests:/app/tests:ro" -v "$PWD/.last:/tmp/last" \
    -e CF_API_URL=https://$S:8443 -e CF_POWERSYNC_URL=https://$S:8444 -e LASTTEST_INSECURE=1 \
    --entrypoint python clubforgeapp/clubforge:last-test -m tests.lasttest --from /tmp/last/plan.json \
    --dauer ${DAUER:-180} --cold-timeout ${COLD:-600} $args --out /tmp/last/$tag.json 2>&1 | tee .last/$tag.log | grep -v '^ ' | head -8
  kill $H
  ssh -o BatchMode=yes root@$S "/srv/pt/scripts/lasttest/remote/server.sh finish $tag"
  scp -q "root@$S:/srv/pt/.last/$tag.*" .last/
done
echo "=== $(date +%T) fertig"
