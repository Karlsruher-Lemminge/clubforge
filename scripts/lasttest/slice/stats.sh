#!/usr/bin/env bash
# Ressourcen auf einem Linux-Host: Cgroups cflast.slice (Server) und cfgen.slice (Generator) plus Host gesamt jede Sekunde,
# docker stats je Dienst. Format von .cg.ndjson wie lokal (analyse.py), Generator und Host in .gen.ndjson.
out=$1
while true; do
  printf '{"t":%s,"cpu":"%s","mem":%s}\n' "$(date +%s)" "$(tr '\n' ' ' < /sys/fs/cgroup/cflast.slice/cpu.stat)" "$(cat /sys/fs/cgroup/cflast.slice/memory.current)" >> "$out.cg.ndjson"
  printf '{"t":%s,"gen":"%s","genmem":%s,"host":"%s","disk_free_kb":%s}\n' "$(date +%s)" "$(tr '\n' ' ' < /sys/fs/cgroup/cfgen.slice/cpu.stat)" "$(cat /sys/fs/cgroup/cfgen.slice/memory.current)" "$(head -1 /proc/stat)" "$(df -k --output=avail / | tail -1)" >> "$out.gen.ndjson"
  sleep 1
done &
L=$!; trap 'kill $L' EXIT
while true; do
  t=$(date +%s)
  docker stats --no-stream --format '{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}\t{{.NetIO}}' $(docker ps -q --filter label=com.docker.compose.project=clubforge-last) | sed "s/^/$t\t/" >> "$out.stats.tsv"
done
