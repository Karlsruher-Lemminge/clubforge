#!/usr/bin/env bash
# Ressourcen des Lasttest-Stacks: Cgroup cflast (CPU, Drosselung, RAM) jede Sekunde, docker stats je Dienst
out=$1
docker rm -f cflast-cg >/dev/null 2>&1
docker run -d --name cflast-cg --privileged --cgroupns=host -v /sys/fs/cgroup:/sys/fs/cgroup:ro alpine:3.20 sh -c '
while true; do
  printf "{\"t\":%s,\"cpu\":\"%s\",\"mem\":%s}\n" "$(date +%s)" "$(tr "\n" " " < /sys/fs/cgroup/cflast/cpu.stat)" "$(cat /sys/fs/cgroup/cflast/memory.current)"
  sleep 1
done' >/dev/null
while true; do
  t=$(date +%s)
  docker stats --no-stream --format '{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}\t{{.NetIO}}' $(docker ps -q --filter label=com.docker.compose.project=clubforge-last) | sed "s/^/$t\t/" >> "$out.tsv"
done
