"""Latenz-Sonde für die Server-Seite der Kette Command → Postgres → PowerSync (ADR 0001, Befund 5).

Kein Test (wird von pytest nicht gesammelt), sondern ein Messwerkzeug: Ein Streaming-Client (wie ein Gerät von Mia)
hängt am Sync, die Sonde schreibt Nachrichten und Zusagen direkt in Postgres bzw. über die API und stoppt, wann die
Zeile beim Client ankommt. Die Strecke im Browser (Klick bis Anzeige) misst e2e/tests/13-latenz-kette.spec.ts.

    docker compose --profile tools run --rm -T tests python -m tests.latenz_sonde 20

Schreibt Testnachrichten ("probe") in den Kanal von „Schwimmen Frühgruppe“ und räumt sie am Ende wieder auf; die
neueste Zusage von Mia wird zwischendurch umgestellt und am Ende auf den Ausgangswert zurückgesetzt.
"""

import json
import statistics
import sys
import threading
import time

import httpx
from sqlalchemy import create_engine, text

from clubforge.config import settings
from clubforge.ids import uuid7

from .conftest import API, PERSONAS, POWERSYNC, token_for


def main() -> None:
    MIA, TOM = PERSONAS["mia"], PERSONAS["tom"]
    eng = create_engine(settings.db_url)
    seen: dict[str, float] = {}
    ready = threading.Event()
    stop = threading.Event()
    cp: list[tuple[str, float]] = []

    def reader():
        body = {"buckets": [], "include_checksum": True, "raw_data": True, "client_id": "probe", "streams": {"include_defaults": True, "subscriptions": []}}
        with httpx.stream("POST", f"{POWERSYNC}/sync/stream", json=body, timeout=None,
                          headers={"Authorization": f"Token {token_for(MIA)}", "Accept": "application/x-ndjson"}) as r:
            for line in r.iter_lines():
                if stop.is_set():
                    return
                if not line:
                    continue
                t = time.time()
                if '"checkpoint_complete"' in line:
                    ready.set()
                m = json.loads(line)
                if "data" in m:
                    for op in m["data"]["data"]:
                        if op.get("object_id"):
                            seen.setdefault(op["object_id"], t)
                elif "checkpoint_diff" in m or "checkpoint" in m:
                    cp.append(("cp", t))

    th = threading.Thread(target=reader, daemon=True)
    th.start()
    assert ready.wait(120)
    time.sleep(2)

    def wait(oid, t0, timeout=10):
        while oid not in seen:
            if time.time() - t0 > timeout:
                return None
            time.sleep(0.001)
        return (seen[oid] - t0) * 1000

    def pct(xs):
        xs = sorted(x for x in xs if x is not None)
        return f"n={len(xs)} min={xs[0]:.0f} p50={statistics.median(xs):.0f} p95={xs[min(len(xs)-1, int(len(xs)*0.95))]:.0f} max={xs[-1]:.0f}"

    conv = None
    with eng.connect() as c:
        conv = c.execute(text("select c.id from conversation c join rudel r on r.id=c.rudel_id where r.slug='schwimmen' and c.kind='channel'")).scalar_one()
        comm = c.execute(text("select id, occurrence_id, status from commitment where member_id=:m and status in ('going','maybe','declined') order by updated_at desc limit 1"), {"m": MIA}).one()
    N = int(sys.argv[1]) if len(sys.argv) > 1 else 20

    # A: direkt in Postgres schreiben (ohne API): Commit -> PowerSync liefert
    res = {"insert_msg": [], "insert_msg_commit_ms": [], "upd_commitment": [], "upd_commitment_commit_ms": [], "msg_only_no_conv_update": []}
    for _ in range(N):
        mid = uuid7()
        t_a = time.time()
        with eng.begin() as c:
            c.execute(text("insert into message (id, conversation_id, author_id, body) values (:i,:c,:a,'probe')"), {"i": mid, "c": conv, "a": TOM})
            c.execute(text("update conversation set last_message_at=now(), updated_at=now() where id=:c"), {"c": conv})
        t0 = time.time()
        res["insert_msg_commit_ms"].append((t0 - t_a) * 1000)
        res["insert_msg"].append(wait(str(mid), t0))
        time.sleep(0.3)
    for i in range(N):
        t_a = time.time()
        with eng.begin() as c:
            c.execute(text("update commitment set status=:s, updated_at=now() where id=:i"), {"s": "maybe" if i % 2 else "going", "i": comm.id})
        t0 = time.time()
        res["upd_commitment_commit_ms"].append((t0 - t_a) * 1000)
        # Zeile erscheint als PUT mit gleicher id; erst nach dem Zeitpunkt t0 zählt
        seen.pop(str(comm.id), None)
        res["upd_commitment"].append(wait(str(comm.id), t0))
        time.sleep(0.3)
    for _ in range(N):
        mid = uuid7()
        t_a = time.time()
        with eng.begin() as c:
            c.execute(text("insert into message (id, conversation_id, author_id, body) values (:i,:c,:a,'probe')"), {"i": mid, "c": conv, "a": TOM})
        t0 = time.time()
        res["msg_only_no_conv_update"].append(wait(str(mid), t0))
        time.sleep(0.3)

    # B: über die API (Command), Zeit bis zur Antwort und bis PowerSync liefert
    api = httpx.Client(base_url=API, timeout=30)
    tok = token_for(TOM)
    res_api = {"post_total": [], "post_to_seen": []}
    res_api_c = {"post_total": [], "post_to_seen": []}
    for _ in range(N):
        mid = uuid7()
        t0 = time.time()
        r = api.post("/api/v1/commands/message.send", json={"id": str(mid), "conversation_id": str(conv), "body": "probe api"},
                     headers={"Authorization": f"Bearer {tok}", "Idempotency-Key": str(uuid7())})
        t1 = time.time()
        assert r.status_code == 202, r.text
        res_api["post_total"].append((t1 - t0) * 1000)
        res_api["post_to_seen"].append(wait(str(mid), t0))
        time.sleep(0.3)
    for i in range(N):
        t0 = time.time()
        seen.pop(str(comm.id), None)
        r = api.post("/api/v1/commands/commitment.set", json={"occurrence_id": str(comm.occurrence_id), "status": "going" if i % 2 else "maybe"},
                     headers={"Authorization": f"Bearer {token_for(MIA)}", "Idempotency-Key": str(uuid7())})
        t1 = time.time()
        res_api_c["post_total"].append((t1 - t0) * 1000)
        res_api_c["post_to_seen"].append(wait(str(comm.id), t0))
        time.sleep(0.3)
    stop.set()
    # Zusage von Mia auf den Ausgangswert zurück (über den Command: Belegung und Zähler werden neu berechnet)
    api.post("/api/v1/commands/commitment.set", json={"occurrence_id": str(comm.occurrence_id), "status": comm.status},
             headers={"Authorization": f"Bearer {token_for(MIA)}", "Idempotency-Key": str(uuid7())})
    for k, v in res.items():
        print(f"{k:28s}", pct(v))
    for k, v in res_api.items():
        print(f"api message.send {k:14s}", pct(v))
    for k, v in res_api_c.items():
        print(f"api commitment.set {k:12s}", pct(v))
    with eng.begin() as c:
        c.execute(text("delete from message where body in ('probe','probe api') and author_id=:a"), {"a": TOM})


if __name__ == "__main__":
    main()
