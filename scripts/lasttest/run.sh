#!/usr/bin/env bash
# Ein Lauf: Grenzen setzen, Statistiken leeren, Sampler starten, Lasttest, Auswertung der Datenbank
set -uo pipefail
N=$1; CPU=${CPU:-2}; TAG=${TAG:-n$N-cpu$CPU}
cd "$(dirname "$0")/../../deploy"
docker run --rm --privileged --cgroupns=host -v /sys/fs/cgroup:/sys/fs/cgroup alpine:3.20 sh -c \
  "echo '$((CPU*100000)) 100000' > /sys/fs/cgroup/cflast/cpu.max; echo 4294967296 > /sys/fs/cgroup/cflast/memory.max; cat /sys/fs/cgroup/cflast/cpu.max"
docker compose exec -T postgres psql -U postgres -d clubforge -qtAc "select pg_stat_statements_reset()" >/dev/null
rm -f ../.last/$TAG.stats.tsv
../scripts/lasttest/stats.sh ../.last/$TAG.stats & SP=$!
sleep 3
docker logs cflast-cg >/dev/null 2>&1
docker compose --profile tools run --rm -T tests python -m tests.lasttest --clients all --writers 50 --dauer ${DAUER:-180} --cold-timeout 300 \
  --out /tmp/last/$TAG.json 2>&1 | tee ../.last/$TAG.log | grep -v '^ ' | head -20
kill $SP; docker logs cflast-cg > ../.last/$TAG.cg.ndjson 2>&1; docker rm -f cflast-cg >/dev/null
docker compose exec -T postgres psql -U postgres -d clubforge -c "select calls, round(total_exec_time) total_ms, round(mean_exec_time::numeric,2) mean_ms, rows, left(regexp_replace(query, '\s+', ' ', 'g'), 160) q from pg_stat_statements order by total_exec_time desc limit 25" > ../.last/$TAG.pgss.txt
docker compose exec -T postgres psql -U postgres -d postgres -c "select datname, numbackends, xact_commit, blks_read, blks_hit, tup_inserted, tup_updated from pg_stat_database where datname in ('clubforge','powersync_storage')" >> ../.last/$TAG.pgss.txt
docker compose logs --since 15m powersync 2>&1 | grep -ci "error\|warn" | sed 's/^/powersync warn+error lines: /'
docker compose logs --since 15m api 2>&1 | grep -c " 5[0-9][0-9] " | sed 's/^/api 5xx lines: /'
