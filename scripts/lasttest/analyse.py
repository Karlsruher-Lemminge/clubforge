"""Fasst einen Lauf zusammen: Kennzahlen des Lasttests plus Ressourcen je Phase (Cgroup und docker stats)."""

import json
import re
import sys
from collections import defaultdict

tag = sys.argv[1]
d = json.load(open(f".last/{tag}.json"))
s = d["summary"]


def f(p):
    return "–" if not p.get("n") else f"p50 {p['p50']} · p95 {p['p95']} · p99 {p['p99']} · max {p['max']} (n={p['n']})"


print(
    f"## {tag}: {d['members_total']} Mitglieder, {d['clients']} Geräte, {d['writers']} Schreibende, "
    f"{s['rate_per_s']} Anfragen/s"
)
print(
    "Kaltstart s       ",
    f(s["cold_s"]),
    "fehlgeschlagen",
    s["cold_failed"],
    "abgewiesen",
    s.get("cold_rejected"),
    "Versuche max",
    s.get("cold_attempts_max"),
    s["cold_errors"][:2],
)
print("Kaltstart MB      ", f(s["cold_mb"]), "Buckets", f(s["cold_buckets"]))
print(
    "Wiederverbinden s ",
    f(s["reconnect_s"]),
    "kB",
    f(s["reconnect_kb"]),
    "fehlgeschlagen",
    s["reconnect_failed"],
    s["reconnect_errors"],
)
print("API alle ms       ", f(s["api_all"]))
for k, v in s["api"].items():
    print(f"  {k:24s}", f(v), v["status"])
print("Suche took_ms     ", f(s["search_took_ms"]))
print("Nachricht→Gerät ms", f(s["msg_to_device_ms"]), s["msg_deliveries"])
print("…→letztes Gerät ms", f(s["msg_to_last_device_ms"]))
b = s["broadcast"]
print(
    "Rundruf           ",
    b["status"],
    "API",
    b["api_ms"],
    "ms; Geräte",
    b["reached"],
    "/",
    b["of"],
    f(b["to_device_ms"]),
)
print("Rückstau max      ", s["backlog_max"], "Zustellungen offen max", s["deliveries_pending_max"])
ph = {k: (v["t0"], v["t1"]) for k, v in d["phases"].items()}
cg = []
for line in open(f".last/{tag}.cg.ndjson"):
    try:
        r = json.loads(line)
    except Exception:
        continue
    kv = dict(zip(*[iter(r["cpu"].split())] * 2, strict=False))
    cg.append((r["t"], int(kv["usage_usec"]), int(kv.get("throttled_usec", 0)), r["mem"]))
print("\nPhase       Kerne Ø  Kerne max  gedrosselt  RAM max GB")
for name, (t0, t1) in ph.items():
    xs = [c for c in cg if t0 - 1 <= c[0] <= t1 + 1]
    if len(xs) < 2:
        continue
    dt = xs[-1][0] - xs[0][0] or 1
    avg = (xs[-1][1] - xs[0][1]) / 1e6 / dt
    mx = max((b[1] - a[1]) / 1e6 / max(1, b[0] - a[0]) for a, b in zip(xs, xs[1:], strict=False))
    thr = (xs[-1][2] - xs[0][2]) / 1e6 / dt
    print(f"{name:11s} {avg:7.2f}  {mx:9.2f}  {thr:10.2f}  {max(c[3] for c in xs) / 1e9:9.2f}")
st = defaultdict(lambda: defaultdict(list))
for line in open(f".last/{tag}.stats.tsv"):
    t, name, cpu, mem, *_ = line.rstrip("\n").split("\t")
    svc = re.sub(r"^clubforge-last-|-1$", "", name)
    m = re.match(r"([\d.]+)(\w+)", mem)
    mb = float(m[1]) * {"KiB": 1 / 1024, "MiB": 1, "GiB": 1024, "B": 1 / 2**20}[m[2]]
    for pn, (t0, t1) in ph.items():
        if t0 <= int(t) <= t1:
            st[pn][svc].append((float(cpu.rstrip("%")), mb))
print("\nCPU % je Dienst (Ø/max, 100 % = 1 Kern) und RAM max MB")
svcs = ["postgres", "mongo", "powersync", "api", "worker", "zitadel-api", "caddy"]
print("Phase       " + "".join(f"{x:>22s}" for x in svcs))
for pn in ph:
    row = []
    for sv in svcs:
        v = st[pn].get(sv, [])
        row.append(
            f"{sum(c for c, _ in v) / len(v):5.0f}/{max(c for c, _ in v):4.0f} {max(m for _, m in v):6.0f}MB"
            if v
            else "–"
        )
    print(f"{pn:11s} " + "".join(f"{x:>22s}" for x in row))
