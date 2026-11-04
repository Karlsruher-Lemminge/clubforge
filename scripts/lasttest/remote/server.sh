#!/usr/bin/env bash
# Serverseite eines Laufs mit eigener Lastmaschine (aufgerufen von gen.sh per SSH):
#   server.sh prep <n> <pg|mongo> <tag>   frischer Stack, Seed, Messung starten, Plan nach .last/plan.json
#   server.sh finish <tag>                Messung beenden, pg_stat_statements und Logs sichern
set -uo pipefail
cd "$(dirname "$0")/../../../deploy"
case "$1" in
prep)
  n=$2; st=$3; tag=$4
  pkill -f "[s]lice/stats.sh" 2>/dev/null
  docker compose down -v --remove-orphans >/dev/null 2>&1
  # pg, mongo oder mongops (MongoDB, PowerSync aufgeteilt, compose.psscale.yaml)
  f=compose.yaml:compose.last.yaml
  case "$st" in mongo) f=$f:compose.mongo.yaml ;; mongops) f=$f:compose.mongo.yaml:compose.psscale.yaml ;; esac
  sed -i "s#^COMPOSE_FILE=.*#COMPOSE_FILE=$f#" .env
  ../scripts/lasttest/reseed.sh "$n" || exit 1
  for db in clubforge powersync_storage; do
    docker compose exec -T postgres psql -U postgres -d $db -qtAc \
      "create extension if not exists pg_stat_statements; select pg_stat_statements_reset()" >/dev/null 2>&1
  done
  rm -f ../.last/$tag.*
  nohup ../scripts/lasttest/slice/stats.sh ../.last/$tag >/dev/null 2>&1 < /dev/null &
  rm -f ../.last/plan.json
  docker compose --profile tools run --rm -T tests python -m tests.lasttest --clients all --writers 50 \
    --prepare /tmp/last/plan.json 2>&1 | grep -E "^(Verein|Tokens|Plan)"
  [ -s ../.last/plan.json ]
  ;;
finish)
  tag=$2
  pkill -f "[s]lice/stats.sh" 2>/dev/null
  for db in clubforge powersync_storage; do
    echo "== $db" >> ../.last/$tag.pgss.txt
    docker compose exec -T postgres psql -U postgres -d $db -c "select calls, round(total_exec_time) total_ms, round(mean_exec_time::numeric,2) mean_ms, rows, shared_blks_hit+shared_blks_read blks, left(regexp_replace(query, '\s+', ' ', 'g'), 200) q from pg_stat_statements where dbid=(select oid from pg_database where datname=current_database()) order by total_exec_time desc limit 25" >> ../.last/$tag.pgss.txt
  done
  docker compose logs --since 60m powersync 2>&1 | grep -iE '"level":"(error|warn)"' | sed -E 's/.*"message":"([^"]{0,100}).*/\1/' | sort | uniq -c | sort -rn | head >> ../.last/$tag.server.txt
  docker compose ps -a --format '{{.Service}} {{.Status}}' >> ../.last/$tag.server.txt
  for c in $(docker compose ps -q); do docker inspect -f '{{.Name}} restarts={{.RestartCount}} oom={{.State.OOMKilled}}' $c; done >> ../.last/$tag.server.txt
  ;;
esac
