"""Kennzahlen mehrerer Läufe als Tabelle (Markdown) und JSON, für Doku und Berichtsseite.

    python3 scripts/lasttest/table.py cax11-n100-pg cax11-n100-mongo … [--json datei]

Liest `.last/<tag>.json` (Lastgenerator), `.cg.ndjson`/`.stats.tsv` (Testsystem) und, falls vorhanden,
`.genhost.txt` (CPU der Lastmaschine).
"""
import json
import re
import sys
from pathlib import Path

D = Path(".last")


def phase_cores(tag: str, t0: float, t1: float):
    p = D / f"{tag}.cg.ndjson"
    if not p.exists():
        return None
    xs = []
    for line in p.open():
        try:
            r = json.loads(line)
        except ValueError:
            continue
        kv = dict(zip(*[iter(r["cpu"].split())] * 2, strict=False))
        if t0 <= r["t"] <= t1:
            xs.append((r["t"], int(kv["usage_usec"])))
    if len(xs) < 2:
        return None
    return round((xs[-1][1] - xs[0][1]) / 1e6 / (xs[-1][0] - xs[0][0]), 2)


def services(tag: str, t0: float, t1: float) -> dict:
    p = D / f"{tag}.stats.tsv"
    out: dict = {}
    if not p.exists():
        return out
    for line in p.open():
        f = line.rstrip("\n").split("\t")
        if len(f) < 4 or not (t0 <= int(f[0]) <= t1):
            continue
        svc = re.sub(r"^clubforge-last-|-1$", "", f[1])
        m = re.match(r"([\d.]+)(\w+)", f[3])
        mb = float(m[1]) * {"KiB": 1 / 1024, "MiB": 1, "GiB": 1024, "B": 1 / 2**20}.get(m[2], 1) if m else 0
        o = out.setdefault(svc, {"cpu": [], "mb": 0})
        o["cpu"].append(float(f[2].rstrip("%")))
        o["mb"] = max(o["mb"], mb)
    return {k: {"cpu": round(sum(v["cpu"]) / len(v["cpu"])), "mb": round(v["mb"])} for k, v in out.items()}


def gen_max(tag: str):
    """Höchste Auslastung der Lastmaschine in 10-s-Fenstern (Anteil aller Kerne)."""
    p = D / f"{tag}.genhost.txt"
    if not p.exists():
        return None
    xs = []
    for line in p.open():
        f = line.split()
        if len(f) < 6:
            continue
        vals = list(map(int, f[2:]))
        xs.append((sum(vals), vals[3] + vals[4]))  # gesamt, idle + iowait
    best = 0.0
    for a, b in zip(xs, xs[10:], strict=False):
        tot, idle = b[0] - a[0], b[1] - a[1]
        if tot > 0:
            best = max(best, 1 - idle / tot)
    return round(best, 2)


def row(tag: str) -> dict:
    d = json.loads((D / f"{tag}.json").read_text())
    s = d["summary"]
    ph = d["phases"]
    st = ph["steady"]
    md = s["msg_deliveries"]
    b = s["broadcast"]
    return {
        "tag": tag, "members": d["members_total"], "clients": d["clients"],
        "cold_done": ph["cold"].get("complete"), "cold_max_s": s["cold_s"].get("max"),
        "cold_mb_p50": s["cold_mb"].get("p50"),
        "msg_p50_s": round(s["msg_to_device_ms"]["p50"] / 1000, 1) if s["msg_to_device_ms"].get("n") else None,
        "msg_p95_s": round(s["msg_to_device_ms"]["p95"] / 1000, 1) if s["msg_to_device_ms"].get("n") else None,
        "msg_missing_pct": round(100 * md["missing"] / md["expected"]) if md["expected"] else None,
        "bc_reached": b["reached"], "bc_of": b["of"],
        "bc_p50_s": round(b["to_device_ms"]["p50"] / 1000, 1) if b["to_device_ms"].get("n") else None,
        "api_p50_ms": s["api_all"].get("p50"), "api_p95_ms": s["api_all"].get("p95"),
        "api_p99_ms": s["api_all"].get("p99"),
        "search_p50_ms": s["search_took_ms"].get("p50"), "search_p95_ms": s["search_took_ms"].get("p95"),
        "re_done": ph["reconnect"].get("complete"), "re_p50_s": s["reconnect_s"].get("p50"),
        "rate": s["rate_per_s"],
        "steady_cores": phase_cores(tag, st["t0"], st["t1"]),
        "svc": services(tag, st["t0"], st["t1"]),
        "gen_max": gen_max(tag),
    }


def main() -> None:
    args = sys.argv[1:]
    out = None
    if "--json" in args:
        i = args.index("--json")
        out = args[i + 1]
        args = args[:i] + args[i + 2:]
    rows = [row(t) for t in args if (D / f"{t}.json").exists()]
    print("| Lauf | Erstsync fertig (max) | Nachricht p50 / p95 | fehlt | Rundruf | API p50 / p95 | Suche p50 | Kerne "
          "| Last-CPU |")
    print("|---|---|---|---|---|---|---|---|---|")
    for r in rows:
        cold = f"{r['cold_done']}/{r['clients']} ({r['cold_max_s']} s)"
        msg = f"{r['msg_p50_s']} / {r['msg_p95_s']} s"
        bc = f"{r['bc_reached']}/{r['bc_of']}" + (f", {r['bc_p50_s']} s" if r["bc_p50_s"] is not None else "")
        api = f"{r['api_p50_ms']} / {r['api_p95_ms']} ms"
        print(f"| {r['tag']} | {cold} | {msg} | {r['msg_missing_pct']} % | {bc} | {api} | {r['search_p50_ms']} ms "
              f"| {r['steady_cores']} | {r['gen_max']} |")
    if out:
        Path(out).write_text(json.dumps(rows, indent=1, ensure_ascii=False))


if __name__ == "__main__":
    main()
