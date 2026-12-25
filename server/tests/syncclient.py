"""Minimaler Client für das PowerSync-Protokoll (POST /sync/stream, NDJSON). Lädt bis zum ersten vollständigen
Checkpoint und liefert, welche Zeilen auf dem Gerät landen würden. Nur für Tests."""

import json
import time
from collections import defaultdict
from collections.abc import Callable

import httpx


def initial_sync(base_url: str, token: str, timeout: float = 120,
                 data: dict[str, dict[str, dict]] | None = None) -> tuple[dict[str, set[str]], dict]:
    # Mit `data` zusätzlich der Inhalt: data[tabelle][id] = Spalten (jsonb-Spalten als Text, wie auf dem Gerät)
    body = {"buckets": [], "include_checksum": True, "raw_data": True, "client_id": "contract-test",
            "streams": {"include_defaults": True, "subscriptions": []}}
    # (bucket, table, id) -> letzte Operation
    state: dict[tuple[str, str, str], str] = {}
    stats = {"lines": 0, "bytes": 0, "buckets": 0}
    t0 = time.perf_counter()
    with httpx.stream("POST", f"{base_url}/sync/stream", json=body, timeout=timeout,
                      headers={"Authorization": f"Token {token}", "Accept": "application/x-ndjson"}) as r:
        if r.status_code != 200:
            raise RuntimeError(f"sync/stream {r.status_code}: {r.read()[:500]!r}")
        for line in r.iter_lines():
            if not line:
                continue
            stats["lines"] += 1
            stats["bytes"] += len(line)
            msg = json.loads(line)
            if "checkpoint" in msg:
                stats["buckets"] = len(msg["checkpoint"]["buckets"])
                stats["bucket_names"] = [b["bucket"] for b in msg["checkpoint"]["buckets"]]
                errors = [e for s in msg["checkpoint"].get("streams", []) for e in s.get("errors", [])]
                if errors:
                    raise RuntimeError(f"Stream-Fehler: {errors}")
            elif "data" in msg:
                d = msg["data"]
                for op in d["data"]:
                    if op["op"] in ("PUT", "REMOVE") and op.get("object_type"):
                        state[(d["bucket"], op["object_type"], op["object_id"])] = op["op"]
                        if data is not None and op["op"] == "PUT":
                            row = op["data"]
                            data.setdefault(op["object_type"], {})[op["object_id"]] = (
                                json.loads(row) if isinstance(row, str) else row)
            elif "checkpoint_complete" in msg:
                break
    stats["seconds"] = round(time.perf_counter() - t0, 2)
    rows: dict[str, set[str]] = defaultdict(set)
    for (_, table, oid), op in state.items():
        if op == "PUT":
            rows[table].add(oid)
    # Erst jetzt aufräumen: Eine Zeile, die den Bucket gewechselt hat, ist im alten entfernt und im neuen da
    for table, found in (data or {}).items():
        for oid in set(found) - rows[table]:
            del found[oid]
    return rows, stats


def sync_until(base_url: str, token: str, ready: Callable[[dict[str, set[str]], dict], bool], timeout: float = 60,
               ) -> tuple[dict[str, set[str]], dict]:
    """PowerSync repliziert asynchron: Direkt nach einem Schreiben, und nach einem Neustart erst recht, fehlt die
    Änderung im Sync noch. Deshalb neu synchronisieren, bis `ready(rows, data)` gilt; Verbindungsfehler und
    Nicht-200 (PowerSync startet noch) zählen als „noch nicht“. Nach der Frist kommt das letzte Ergebnis zurück, damit
    die Assertion des Tests zeigt, was fehlt; gab es bis zuletzt nur Fehler, wird der letzte geworfen."""
    deadline = time.monotonic() + timeout
    while True:
        data: dict = {}
        try:
            rows, _ = initial_sync(base_url, token, timeout=max(10.0, deadline - time.monotonic()), data=data)
            error = None
        except (httpx.HTTPError, RuntimeError) as e:
            rows, error = defaultdict(set), e
        if error is None and ready(rows, data):
            return rows, data
        if time.monotonic() >= deadline:
            if error is not None:
                raise error
            return rows, data
        time.sleep(1)
