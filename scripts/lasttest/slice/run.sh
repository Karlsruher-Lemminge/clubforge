#!/usr/bin/env bash
# Ein Lauf auf einem Linux-Host mit systemd-Slices (wie ../run.sh, Grenzen kommen aus den Slices): Statistiken leeren, Sampler, Lasttest, Auswertung
set -uo pipefail
N=$1; TAG=${TAG:-${PREFIX:-slice}-n$N}
cd "$(dirname "$0")/../../../deploy"
grep -q '^CF_CG=cflast.slice' .env || { echo "CF_CG fehlt in .env"; exit 1; }
[ "$(cat /sys/fs/cgroup/cflast.slice/cpu.max)" = "200000 100000" ] || { echo "Slice ohne Grenze"; exit 1; }
[ "$(df -k --output=avail / | tail -1)" -gt 2000000 ] || { echo "weniger als 2 GB frei"; exit 1; }
docker compose exec -T postgres psql -U postgres -d clubforge -qtAc "select pg_stat_statements_reset()" >/dev/null
docker compose exec -T postgres psql -U postgres -d powersync_storage -qtAc "create extension if not exists pg_stat_statements; select pg_stat_statements_reset()" >/dev/null 2>&1
rm -f ../.last/$TAG.stats.tsv ../.last/$TAG.cg.ndjson ../.last/$TAG.gen.ndjson
../scripts/lasttest/slice/stats.sh ../.last/$TAG & SP=$!
sleep 3
docker compose --profile tools run --rm -T tests python -m tests.lasttest --clients all --writers 50 --dauer ${DAUER:-180} --cold-timeout ${COLD:-600} ${LT_ARGS:-} \
  --out /tmp/last/$TAG.json 2>&1 | tee ../.last/$TAG.log | grep -v '^ ' | head -20
kill $SP; sleep 1; pkill -f "slice/stats.sh ../.last/$TAG" 2>/dev/null
for db in clubforge powersync_storage; do
  echo "== $db" >> ../.last/$TAG.pgss.txt
  docker compose exec -T postgres psql -U postgres -d $db -c "select calls, round(total_exec_time) total_ms, round(mean_exec_time::numeric,2) mean_ms, rows, shared_blks_hit+shared_blks_read blks, left(regexp_replace(query, '\s+', ' ', 'g'), 200) q from pg_stat_statements where dbid=(select oid from pg_database where datname=current_database()) order by total_exec_time desc limit 25" >> ../.last/$TAG.pgss.txt
done
docker compose exec -T postgres psql -U postgres -d postgres -c "select datname, numbackends, xact_commit, blks_read, blks_hit, tup_returned, tup_fetched, tup_inserted, tup_updated from pg_stat_database where datname in ('clubforge','powersync_storage')" >> ../.last/$TAG.pgss.txt
docker compose logs --since 20m powersync 2>&1 | grep -ci "error\|warn" | sed 's/^/powersync warn+error lines: /'
docker compose logs --since 20m api 2>&1 | grep -c " 5[0-9][0-9] " | sed 's/^/api 5xx lines: /'
