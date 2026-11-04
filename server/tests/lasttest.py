"""Lasttest: viele Geräte gleichzeitig am Sync, dazu schreibende Mitglieder über die API (NF-PERF-01).

Kein Test (wird von pytest nicht gesammelt), sondern ein Messwerkzeug wie `latenz_sonde.py`. Jedes simulierte Gerät hält
eine Verbindung zu `/sync/stream` (wie die App), ein Teil der Mitglieder schreibt nebenbei über Commands. Gemessen wird:

1. Kaltstart: alle Geräte verbinden sich gleichzeitig ohne lokalen Stand (Erstanmeldung, neues Gerät)
2. Dauerbetrieb: `--writers` Personen schreiben Nachrichten, Zusagen, Lesestand, Reaktionen und suchen; Antwortzeit der
   API und Zeit, bis eine Nachricht auf den Geräten aller Mitglieder des Kanals angekommen ist
3. Rundruf: eine Nachricht mit @alle in „Alle Mitglieder“ (erreicht jedes Gerät, Glocke für alle)
4. Wiederverbinden: alle Geräte gleichzeitig mit ihrem Stand (Neustart des Servers, Netzwechsel)

    docker compose --profile tools run --rm -T tests python -m tests.lasttest --clients all --writers 50 --dauer 180

Von einer eigenen Lastmaschine aus (über Caddy/TLS wie echte Geräte): auf dem Server `--prepare plan.json` (Tokens und
Plan aus der Datenbank), auf der Lastmaschine `--from plan.json` mit `CF_API_URL`/`CF_POWERSYNC_URL` auf die Ports von
Caddy und `LASTTEST_INSECURE=1` bei selbstsigniertem Zertifikat. Den Rückstau im Worker misst dann niemand.

Ergebnis als JSON nach `--out`. Schreibt Nachrichten mit dem Text „lasttest <id>“, Zusagen werden umgestellt: nur gegen
einen Wegwerf-Stack laufen lassen, nie gegen den Teststack von pytest/E2E.
"""

import argparse
import asyncio
import json
import multiprocessing as mp
import os
import random
import re
import statistics
import sys
import time
from uuid import UUID

import httpx
from sqlalchemy import create_engine, text

from clubforge.auth import Principal, create_session, issue_access_token
from clubforge.config import settings
from clubforge.ids import uuid7

from .conftest import API, PERSONAS, POWERSYNC

MARK = "lasttest "
MARK_RE = re.compile(MARK + r"([0-9a-f-]{36})")
# Position je Bucket aus den data-Zeilen (Zeilen sind Objekte, unmaskierte Anführungszeichen nur in Schlüsseln)
BUCKET_RE = re.compile(r'"bucket":"([^"]+)"')
NEXT_AFTER_RE = re.compile(r'"next_after":"(\d+)"')
PROCS = 8
VERIFY = os.environ.get("LASTTEST_INSECURE") != "1"


def tokens(members: list[UUID]) -> dict[UUID, str]:
    # Zwei Stunden statt fünf Minuten: Der Lauf soll keine Token-Erneuerung messen, die Geräte würden sonst mitten im
    # Dauerbetrieb neu verbinden (PowerSync beendet den Stream bei Ablauf). Mit --prepare liegt Zeit dazwischen.
    object.__setattr__(settings, "access_token_ttl_s", 7200)
    out = {}
    for m in members:
        sid, _ = create_session(m, "native", device="lasttest", platform="test")
        out[m] = issue_access_token(Principal(m, sid))[0]
    return out


# ---------------------------------------------------------------- Geräte (je Prozess ein asyncio-Loop)

def device_proc(idx: int, items: list[tuple[str, str]], t_start: float, phase, done_cold, done_re, q) -> None:
    asyncio.run(_devices(idx, items, t_start, phase, done_cold, done_re, q))


async def _devices(idx, items, t_start, phase, done_cold, done_re, q):
    limits = httpx.Limits(max_connections=None, max_keepalive_connections=0)
    recs = {m: {"member": m, "seen": {}, "cold": {}, "re": {}} for m, _ in items}
    async with httpx.AsyncClient(base_url=POWERSYNC, timeout=httpx.Timeout(None, connect=30), limits=limits,
                                 verify=VERIFY) as c:

        async def stream(m: str, tok: str, kind: str, rec: dict, buckets: list[dict]):
            body = {"buckets": buckets, "include_checksum": True, "raw_data": True, "client_id": f"lt-{m}",
                    "streams": {"include_defaults": True, "subscriptions": []}}
            r = rec[kind]
            r["t0"] = time.time()
            r["attempts"] = 0
            r["bytes"] = 0
            complete = False
            # Wie das SDK: nach Abweisung (429 bei vollem PowerSync) oder Abbruch nach 5 s neu verbinden, je Bucket ab
            # der zuletzt empfangenen Position (PowerSync bricht Verbindungen ab, die 30 s auf einen der
            # max_data_fetch_concurrency Plätze warten; ohne Fortsetzen finge jedes Gerät immer wieder von vorn an)
            while True:
                r["attempts"] += 1
                if rec.get("pos"):
                    known = {b["name"]: b["after"] for b in buckets}
                    known.update(rec["pos"])
                    body["buckets"] = [{"name": n, "after": a} for n, a in known.items()]
                complete = await attempt(r, rec, kind, tok, body, complete)
                await asyncio.sleep(random.uniform(4, 6))

        async def attempt(r, rec, kind, tok, body, complete):
            try:
                headers = {"Authorization": f"Token {tok}", "Accept": "application/x-ndjson"}
                async with c.stream("POST", "/sync/stream", json=body, headers=headers) as resp:
                    r["status"] = resp.status_code
                    if resp.status_code != 200:
                        r["error"] = f"{resp.status_code} " + (await resp.aread())[:200].decode(errors="replace")
                        r.setdefault("rejected", {}).setdefault(str(resp.status_code), 0)
                        r["rejected"][str(resp.status_code)] += 1
                        return complete
                    async for line in resp.aiter_lines():
                        if not line:
                            continue
                        r["bytes"] += len(line)
                        now = time.time()
                        if line.startswith('{"data":'):
                            mb, mn = BUCKET_RE.search(line), NEXT_AFTER_RE.search(line)
                            if mb and mn:
                                rec.setdefault("pos", {})[mb[1]] = mn[1]
                        elif line.startswith('{"checkpoint":'):
                            cp = json.loads(line)["checkpoint"]
                            r["buckets"] = len(cp["buckets"])
                            rec["bucket_names"] = [b["bucket"] for b in cp["buckets"]]
                        elif line.startswith('{"checkpoint_diff":'):
                            d = json.loads(line)["checkpoint_diff"]
                            names = set(rec.get("bucket_names", []))
                            names |= {b["bucket"] for b in d.get("updated_buckets", [])}
                            names -= set(d.get("removed_buckets", []))
                            rec["bucket_names"] = sorted(names)
                        elif line.startswith('{"checkpoint_complete":'):
                            rec["last_op_id"] = json.loads(line)["checkpoint_complete"]["last_op_id"]
                            if not complete:
                                complete = True
                                r["t1"] = now
                                r["bytes_initial"] = r["bytes"]
                                with (done_cold if kind == "cold" else done_re).get_lock():
                                    (done_cold if kind == "cold" else done_re).value += 1
                        if MARK in line:
                            for pid in MARK_RE.findall(line):
                                rec["seen"].setdefault(pid, now)
            except asyncio.CancelledError:
                raise
            except Exception as e:  # noqa: BLE001 - Messwerkzeug: jeder Abbruch zählt als Fehler des Geräts
                r["error"] = f"{type(e).__name__}: {e}"[:300]
            return complete

        await asyncio.sleep(max(0.0, t_start - time.time()))
        tasks = [asyncio.create_task(stream(m, tok, "cold", recs[m], [])) for m, tok in items]
        while phase.value < 2:
            await asyncio.sleep(0.2)
        for t in tasks:
            t.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        # Wiederverbinden mit dem Stand des Geräts: jede Bucket ab dem letzten vollständigen Checkpoint
        tasks = []
        for m, tok in items:
            rec = recs[m]
            after = rec.get("last_op_id", "0")
            b = [{"name": n, "after": after} for n in rec.get("bucket_names", [])]
            tasks.append(asyncio.create_task(stream(m, tok, "re", rec, b)))
        while phase.value < 3:
            await asyncio.sleep(0.2)
        for t in tasks:
            t.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
    for rec in recs.values():
        rec.pop("bucket_names", None)
        rec.pop("pos", None)
    q.put((idx, list(recs.values())))


# ---------------------------------------------------------------- Schreibende Personen

async def writers(plan: dict, toks: dict[UUID, str], until: float, seed: int, search: bool = True) -> list[dict]:
    rnd = random.Random(seed)
    log: list[dict] = []
    limits = httpx.Limits(max_connections=200, max_keepalive_connections=100)
    async with httpx.AsyncClient(base_url=API, timeout=30, limits=limits, verify=VERIFY) as c:

        async def cmd(m, name, payload, kind, **extra):
            t0 = time.time()
            try:
                r = await c.post(f"/api/v1/commands/{name}", json=payload,
                                 headers={"Authorization": f"Bearer {toks[m]}", "Idempotency-Key": str(uuid7())})
                status = r.status_code
                code = r.json().get("code") if status >= 400 and r.headers.get("content-type", "").endswith("json") \
                    else None
            except Exception as e:  # noqa: BLE001
                status, code = 0, type(e).__name__
            log.append({"kind": kind, "t0": t0, "ms": (time.time() - t0) * 1000, "status": status, "code": code,
                        **extra})

        async def one(m: UUID):
            p = plan[m]
            last_read: dict[str, str] = dict(p["latest"])
            await asyncio.sleep(rnd.uniform(0, 5))
            while time.time() < until:
                a = rnd.random()
                if a < 0.40 and p["channels"]:
                    conv, rudel = rnd.choice(p["channels"])
                    mid = str(uuid7())
                    await cmd(m, "message.send", {"id": mid, "conversation_id": conv, "body": f"{MARK}{mid}"},
                              "message.send", probe=mid, rudel=rudel)
                    last_read[conv] = mid
                elif a < 0.65 and p["occurrences"]:
                    occ = rnd.choice(p["occurrences"])
                    await cmd(m, "commitment.set", {"occurrence_id": occ, "status": rnd.choice(["going", "maybe"])},
                              "commitment.set")
                elif a < 0.80 and last_read:
                    conv = rnd.choice(list(last_read))
                    await cmd(m, "conversation.mark_read", {"conversation_id": conv,
                                                            "last_read_message_id": last_read[conv]},
                              "conversation.mark_read")
                elif a < 0.90 and last_read:
                    await cmd(m, "reaction.set", {"message_id": rnd.choice(list(last_read.values())),
                                                  "emoji": rnd.choice(["👍", "❤️", "😂"]), "on": rnd.random() < 0.7},
                              "reaction.set")
                elif search:
                    t0 = time.time()
                    try:
                        r = await c.get("/api/v1/search", params={"q": rnd.choice(["training", "treffpunkt", "runde",
                                                                                     "wetter", "intervalle"])},
                                        headers={"Authorization": f"Bearer {toks[m]}"})
                        status = r.status_code
                        took = r.json().get("took_ms") if status == 200 else None
                    except Exception as e:  # noqa: BLE001
                        status, took = 0, type(e).__name__
                    log.append({"kind": "search", "t0": t0, "ms": (time.time() - t0) * 1000, "status": status,
                                "took_ms": took})
                # Denkpause: eine aktive Person tut im Mittel alle 6 s etwas
                await asyncio.sleep(rnd.expovariate(1 / 6))

        await asyncio.gather(*(one(m) for m in plan))
    return log


async def broadcast(ada: UUID, conv: str, tok: str) -> dict:
    mid = str(uuid7())
    async with httpx.AsyncClient(base_url=API, timeout=60, verify=VERIFY) as c:
        t0 = time.time()
        try:
            body = {"id": mid, "conversation_id": conv, "body": f"{MARK}{mid} @alle", "mention_all": True}
            r = await c.post("/api/v1/commands/message.send", json=body,
                             headers={"Authorization": f"Bearer {tok}", "Idempotency-Key": str(uuid7())})
        except httpx.HTTPError as e:  # überlasteter Server: festhalten statt den Lauf abzubrechen
            return {"probe": mid, "t0": t0, "ms": (time.time() - t0) * 1000, "status": 0, "body": type(e).__name__}
        return {"probe": mid, "t0": t0, "ms": (time.time() - t0) * 1000, "status": r.status_code,
                "body": r.text[:200] if r.status_code >= 400 else None}


# ---------------------------------------------------------------- Server-Seite: Rückstau im Worker

def backlog(eng) -> dict:
    with eng.connect() as c:
        rows = c.execute(text("""
            SELECT o.consumer, (SELECT count(*) FROM domain_event e WHERE e.seq > o.last_seq) AS lag
            FROM event_consumer_offset o""")).all()
        pending = c.execute(text("SELECT count(*) FROM notification_delivery WHERE status = 'pending'")).scalar()
    return {"t": time.time(), "lag": {r.consumer: r.lag for r in rows}, "deliveries_pending": pending}


async def sample_backlog(eng, stop: asyncio.Event, out: list):
    while not stop.is_set():
        out.append(await asyncio.to_thread(backlog, eng))
        try:
            await asyncio.wait_for(stop.wait(), 2)
        except TimeoutError:
            pass


# ---------------------------------------------------------------- Auswertung

def pct(xs: list[float]) -> dict:
    xs = sorted(x for x in xs if x is not None)
    if not xs:
        return {"n": 0}
    q = lambda p: xs[min(len(xs) - 1, int(len(xs) * p))]  # noqa: E731
    return {"n": len(xs), "p50": round(statistics.median(xs), 1), "p95": round(q(0.95), 1), "p99": round(q(0.99), 1),
            "max": round(xs[-1], 1)}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--clients", default="all", help="Zahl der Geräte oder all (alle aktiven Mitglieder)")
    ap.add_argument("--writers", type=int, default=50)
    ap.add_argument("--dauer", type=int, default=180, help="Sekunden Dauerbetrieb")
    ap.add_argument("--cold-timeout", type=int, default=600)
    ap.add_argument("--out", default="/tmp/last/result.json")
    ap.add_argument("--ohne-suche", action="store_true", help="die 10 %% Suchanfragen entfallen (Abgrenzung der Suche)")
    ap.add_argument("--prepare", metavar="DATEI", help="nur Tokens und Plan aus der Datenbank schreiben")
    ap.add_argument("--from", dest="plan_file", metavar="DATEI", help="Tokens und Plan aus --prepare, ohne Datenbank")
    a = ap.parse_args()

    if a.plan_file:
        eng = None
        with open(a.plan_file) as f:
            pf = json.load(f)
        total_members, n_active, alle = pf["total_members"], pf["active"], pf["alle"]
        members_of = {k: set(v) for k, v in pf["members_of"].items()}
        clients = [UUID(m) for m in pf["clients"]]
        writer_ids = [UUID(m) for m in pf["writers"]]
        plan = {UUID(m): v for m, v in pf["plan"].items()}
        toks = {UUID(m): t for m, t in pf["tokens"].items()}
        ada = UUID(pf["ada"])
        print(f"Plan aus {a.plan_file}: {total_members} Mitglieder, Geräte: {len(clients)}, Schreibende: "
              f"{len(writer_ids)}", flush=True)
    else:
        eng = create_engine(settings.db_url)
        total_members, n_active, clients, writer_ids, plan, members_of, alle = load_plan(eng, a)
        print(f"Verein: {total_members} Mitglieder, {n_active} aktiv; Geräte: {len(clients)}, Schreibende: "
              f"{len(writer_ids)}", flush=True)
        t = time.time()
        toks = tokens(clients)
        ada = PERSONAS["ada"]
        print(f"Tokens: {time.time() - t:.1f} s", flush=True)
        if a.prepare:
            with open(a.prepare, "w") as f:
                json.dump({"total_members": total_members, "active": n_active, "alle": str(alle),
                           "members_of": {k: sorted(v) for k, v in members_of.items()},
                           "clients": [str(m) for m in clients], "writers": [str(m) for m in writer_ids],
                           "plan": {str(m): v for m, v in plan.items()},
                           "tokens": {str(m): t for m, t in toks.items()}, "ada": str(ada)}, f)
            print(f"Plan geschrieben: {a.prepare}", flush=True)
            return
    run(a, eng, total_members, n_active, clients, writer_ids, plan, members_of, alle, toks, ada)


def load_plan(eng, a):
    with eng.connect() as c:
        ids = [r.id for r in c.execute(text("""
            SELECT m.id FROM member m WHERE m.status = 'active' AND m.app_blocked_at IS NULL ORDER BY m.id"""))]
        total_members = c.execute(text("SELECT count(*) FROM member")).scalar()
        rnd = random.Random(11)
        others = [i for i in ids if i not in PERSONAS.values()]
        n = len(ids) if a.clients == "all" else int(a.clients)
        clients = (list(PERSONAS.values()) + rnd.sample(others, len(others)))[:n]
        writer_ids = rnd.sample(clients, min(a.writers, len(clients)))
        # Kanäle der Rudel, in denen die Person Mitglied ist (wie sie die App anbietet)
        chan = c.execute(text("""
            SELECT rm.member_id, c.id AS conv, r.id AS rudel FROM rudel_membership rm
            JOIN rudel r ON r.id = rm.rudel_id AND r.archived_at IS NULL
            JOIN conversation c ON c.rudel_id = r.id AND c.kind = 'channel'
            WHERE rm.member_id = ANY(:m) AND r.kind = 'normal'"""), {"m": clients}).all()
        members_of: dict[str, set[str]] = {}
        for row in c.execute(text("SELECT rudel_id, member_id FROM rudel_membership WHERE member_id = ANY(:m)"),
                             {"m": clients}):
            members_of.setdefault(str(row.rudel_id), set()).add(str(row.member_id))
        latest = {str(r.conversation_id): str(r.id) for r in c.execute(text("""
            SELECT DISTINCT ON (conversation_id) conversation_id, id FROM message
            WHERE deleted_at IS NULL ORDER BY conversation_id, created_at DESC"""))}
        plan = {}
        for w in writer_ids:
            mine = [(str(r.conv), str(r.rudel)) for r in chan if r.member_id == w]
            rudels = [rd for _, rd in mine]
            occ = [str(r.id) for r in c.execute(text("""
                SELECT o.id FROM occurrence o JOIN event e ON e.id = o.event_id
                WHERE o.in_window AND o.start_at > now() + interval '1 day' AND o.cancelled_at IS NULL
                  AND (o.aud_club OR o.aud_rudel ?| CAST(:r AS text[]) OR o.aud_members ? CAST(:m AS text))
                ORDER BY o.start_at LIMIT 20"""), {"r": rudels, "m": str(w)})]
            plan[w] = {"channels": mine, "occurrences": occ,
                       "latest": {cv: latest[cv] for cv, _ in mine if cv in latest}}
        alle = c.execute(text("""SELECT c.id FROM conversation c JOIN rudel r ON r.id = c.rudel_id
                                 WHERE r.kind = 'all_members' AND c.kind = 'channel'""")).scalar()
    return total_members, len(ids), clients, writer_ids, plan, members_of, alle


def run(a, eng, total_members, n_active, clients, writer_ids, plan, members_of, alle, toks, ada) -> None:

    # Geräte auf Prozesse verteilen
    phase, done_cold, done_re = mp.Value("i", 1), mp.Value("i", 0), mp.Value("i", 0)
    q: mp.Queue = mp.Queue()
    items = [(str(m), toks[m]) for m in clients]
    t_start = time.time() + 3
    # daemon: bricht der Hauptprozess ab, enden die Geräte mit ihm
    procs = [mp.Process(target=device_proc, args=(i, items[i::PROCS], t_start, phase, done_cold, done_re, q),
                        daemon=True) for i in range(PROCS)]
    for p in procs:
        p.start()

    res: dict = {"members_total": total_members, "members_active": n_active, "clients": len(clients),
                 "writers": len(writer_ids), "dauer": a.dauer, "phases": {}}
    bl: list = []

    async def orchestrate():
        stop = asyncio.Event()
        sampler = asyncio.create_task(sample_backlog(eng, stop, bl)) if eng is not None else None
        # 1. Kaltstart
        res["phases"]["cold"] = {"t0": t_start}
        while done_cold.value < len(clients) and time.time() < t_start + a.cold_timeout:
            await asyncio.sleep(0.5)
        res["phases"]["cold"]["t1"] = time.time()
        res["phases"]["cold"]["complete"] = done_cold.value
        print(f"Kaltstart: {done_cold.value}/{len(clients)} in {time.time() - t_start:.1f} s", flush=True)
        await asyncio.sleep(10)
        # 2. Dauerbetrieb
        t0 = time.time()
        res["phases"]["steady"] = {"t0": t0}
        res["writes"] = await writers(plan, toks, t0 + a.dauer, 5, search=not a.ohne_suche)
        await asyncio.sleep(15)  # Nachzügler im Sync
        res["phases"]["steady"]["t1"] = time.time()
        print(f"Dauerbetrieb: {len(res['writes'])} Anfragen", flush=True)
        # 3. Rundruf
        res["phases"]["broadcast"] = {"t0": time.time()}
        res["broadcast"] = await broadcast(ada, str(alle), toks[ada])
        await asyncio.sleep(45)
        res["phases"]["broadcast"]["t1"] = time.time()
        # 4. Wiederverbinden
        res["phases"]["reconnect"] = {"t0": time.time()}
        phase.value = 2
        t_re = time.time()
        while done_re.value < len(clients) and time.time() < t_re + a.cold_timeout:
            await asyncio.sleep(0.5)
        res["phases"]["reconnect"]["t1"] = time.time()
        res["phases"]["reconnect"]["complete"] = done_re.value
        print(f"Wiederverbinden: {done_re.value}/{len(clients)} in {time.time() - t_re:.1f} s", flush=True)
        await asyncio.sleep(5)
        phase.value = 3
        stop.set()
        if sampler:
            await sampler

    asyncio.run(orchestrate())
    devices = []
    for _ in procs:
        devices += q.get()[1]
    for p in procs:
        p.join()
    res["backlog"] = bl

    # Auswertung
    cold = [d["cold"] for d in devices]
    re_ = [d["re"] for d in devices]
    summary: dict = {
        "cold_s": pct([r["t1"] - r["t0"] for r in cold if "t1" in r]),
        "cold_mb": pct([r["bytes_initial"] / 1e6 for r in cold if "bytes_initial" in r]),
        "cold_buckets": pct([r.get("buckets") for r in cold]),
        "cold_errors": sorted({r["error"] for r in cold if r.get("error")})[:5],
        "cold_failed": sum(1 for r in cold if "t1" not in r),
        "reconnect_s": pct([r["t1"] - r["t0"] for r in re_ if "t1" in r]),
        "reconnect_kb": pct([r["bytes_initial"] / 1e3 for r in re_ if "bytes_initial" in r]),
        "reconnect_failed": sum(1 for r in re_ if "t1" not in r),
        "reconnect_errors": sorted({r["error"] for r in re_ if r.get("error")})[:5],
        "cold_rejected": sum(sum(r.get("rejected", {}).values()) for r in cold),
        "cold_attempts_max": max((r.get("attempts", 0) for r in cold), default=0),
        "reconnect_rejected": sum(sum(r.get("rejected", {}).values()) for r in re_),
    }
    kinds = sorted({w["kind"] for w in res["writes"]})
    summary["api"] = {k: {**pct([w["ms"] for w in res["writes"] if w["kind"] == k]),
                          "status": dict(sorted({str(s): sum(1 for w in res["writes"] if w["kind"] == k
                                                              and w["status"] == s)
                                                 for s in {w["status"] for w in res["writes"] if w["kind"] == k}}
                                                .items()))}
                      for k in kinds}
    summary["api_all"] = pct([w["ms"] for w in res["writes"]])
    summary["rate_per_s"] = round(len(res["writes"]) / a.dauer, 1)
    summary["search_took_ms"] = pct([w["took_ms"] for w in res["writes"] if w["kind"] == "search"
                                     and isinstance(w.get("took_ms"), (int, float))])
    # Nachricht bis Gerät: je Probe alle verbundenen Mitglieder des Kanals
    seen = {d["member"]: d["seen"] for d in devices}
    lat, last, missing, expected = [], [], 0, 0
    for w in res["writes"]:
        if w["kind"] != "message.send" or w["status"] != 202:
            continue
        rec = members_of.get(w["rudel"], set()) & seen.keys()
        ts = []
        for m in rec:
            expected += 1
            t = seen[m].get(w["probe"])
            if t is None:
                missing += 1
            else:
                ts.append((t - w["t0"]) * 1000)
        lat += ts
        if ts:
            last.append(max(ts))
    summary["msg_to_device_ms"] = pct(lat)
    summary["msg_to_last_device_ms"] = pct(last)
    summary["msg_deliveries"] = {"expected": expected, "missing": missing}
    b = res["broadcast"]
    bts = [(d["seen"][b["probe"]] - b["t0"]) * 1000 for d in devices if b["probe"] in d["seen"]]
    summary["broadcast"] = {"status": b["status"], "api_ms": round(b["ms"], 1), "to_device_ms": pct(bts),
                            "reached": len(bts), "of": len(devices), "body": b["body"]}
    summary["backlog_max"] = {k: max((s["lag"].get(k, 0) for s in bl), default=0)
                              for k in sorted({k for s in bl for k in s["lag"]})}
    summary["deliveries_pending_max"] = max((s["deliveries_pending"] for s in bl), default=0)
    res["summary"] = summary
    with open(a.out, "w") as f:
        json.dump({**res, "devices": [{k: v for k, v in d.items() if k != "seen"} for d in devices]}, f)
    print(json.dumps(summary, indent=1, ensure_ascii=False))


if __name__ == "__main__":
    sys.exit(main())
