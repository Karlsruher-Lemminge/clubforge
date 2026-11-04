#!/usr/bin/env bash
# Slices für den Lasttest auf einem Linux-Host (systemd-Cgroup-Treiber): Server 2 CPU / 4 GB wie CAX11, Generator 1,5 CPU.
# Niedriges CPUWeight: bei Konkurrenz haben die anderen Dienste des Hosts (PBX) Vorrang. `slices.sh off` räumt ab.
set -euo pipefail
if [ "${1:-}" = frei ]; then
  # Eigene Maschine (Testsystem in der Cloud): keine Grenzen, nur die Messpunkte für stats.sh
  for sl in cflast cfgen; do printf '[Slice]\nCPUAccounting=yes\nMemoryAccounting=yes\n' >| /etc/systemd/system/$sl.slice; done
  systemctl daemon-reload; systemctl start cflast.slice cfgen.slice; exit 0
fi
if [ "${1:-}" = off ]; then
  rm -f /etc/systemd/system/cflast.slice /etc/systemd/system/cfgen.slice; systemctl daemon-reload; exit 0
fi
printf '[Slice]\nCPUQuota=200%%\nMemoryMax=4G\nMemorySwapMax=0\nCPUWeight=20\n' >| /etc/systemd/system/cflast.slice
printf '[Slice]\nCPUQuota=150%%\nMemoryMax=3G\nMemorySwapMax=0\nCPUWeight=20\n' >| /etc/systemd/system/cfgen.slice
systemctl daemon-reload
systemctl start cflast.slice cfgen.slice
cat /sys/fs/cgroup/cflast.slice/cpu.max /sys/fs/cgroup/cflast.slice/memory.max /sys/fs/cgroup/cfgen.slice/cpu.max
