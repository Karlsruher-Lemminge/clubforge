"""Verbundenes Gerät: Änderungen an Gruppen und App-Sperre kommen über die offene Sync-Verbindung an, ohne neuen
Erstsync.

Prüft die Änderungsverfolgung je Checkpoint im PowerSync-Speicher: Fragt PowerSync die Parameter nicht neu ab, bekommt
ein verbundenes Gerät eine neue Gruppe nie (und behält nach einer Sperre alles)."""

import json
import threading
import time
import uuid

import httpx
from sqlalchemy import text

from .conftest import PERSONAS, POWERSYNC, token_for

# Wie cf_set_app_access, das als Eigentümer ohne Admin-Kontext nur false liefert
BLOCK = "UPDATE member SET app_blocked_at = now(), app_blocked_reason = 'live-test' WHERE id = :m"
UNBLOCK = "UPDATE member SET app_blocked_at = NULL, app_blocked_reason = NULL WHERE id = :m"


class LiveStream:
    """Hält /sync/stream offen und führt die Bucket-Liste wie das SDK (checkpoint, checkpoint_diff)."""

    def __init__(self, token: str):
        self.token = token
        self.buckets: set[str] = set()
        self.complete = 0
        self.closed = False
        self.cond = threading.Condition()
        self.thread = threading.Thread(target=self._run, daemon=True)
        self.thread.start()

    def _run(self):
        body = {"buckets": [], "include_checksum": True, "raw_data": True, "client_id": "live-test",
                "streams": {"include_defaults": True, "subscriptions": []}}
        try:
            with httpx.stream("POST", f"{POWERSYNC}/sync/stream", json=body, timeout=httpx.Timeout(10, read=None),
                              headers={"Authorization": f"Token {self.token}"}) as r:
                assert r.status_code == 200, r.read()
                for line in r.iter_lines():
                    if not line:
                        continue
                    msg = json.loads(line)
                    with self.cond:
                        if "checkpoint" in msg:
                            self.buckets = {b["bucket"] for b in msg["checkpoint"]["buckets"]}
                        elif "checkpoint_diff" in msg:
                            d = msg["checkpoint_diff"]
                            self.buckets |= {b["bucket"] for b in d.get("updated_buckets", [])}
                            self.buckets -= set(d.get("removed_buckets", []))
                        elif "checkpoint_complete" in msg:
                            self.complete += 1
                        self.cond.notify_all()
        except httpx.HTTPError:
            pass
        finally:
            with self.cond:
                self.closed = True
                self.cond.notify_all()

    def wait(self, pred, timeout=30.0) -> bool:
        deadline = time.monotonic() + timeout
        with self.cond:
            while not pred(self):
                left = deadline - time.monotonic()
                if left <= 0 or self.closed:
                    return pred(self)
                self.cond.wait(left)
            return True


def _connect(token: str) -> LiveStream:
    """Verbindung mit erstem Checkpoint. Trennt sich ein anderes Gerät mitten im Laden, bricht PowerSync mit
    Postgres-Speicher manchmal die Abfrage einer fremden Verbindung ab (pgwire 0.8.1, PgError 57014) und schließt sie.
    Das SDK verbindet sich dann neu, der Test auch. Ein ausbleibender Checkpoint bleibt ein Fehler."""
    for _ in range(5):
        s = LiveStream(token)
        if s.wait(lambda s: s.complete > 0):
            return s
        assert s.closed, "kein erster Checkpoint"
    raise AssertionError("Verbindung fünfmal vor dem ersten Checkpoint geschlossen")


def _with(s: LiveStream, rid) -> bool:
    return s.complete > 0 and any(str(rid) in b for b in s.buckets)


def test_live_stream_follows_membership_and_block(owner):
    mia = PERSONAS["mia"]
    with owner.begin() as c:
        rid = c.execute(text("""SELECT id FROM rudel r WHERE archived_at IS NULL AND NOT EXISTS
            (SELECT 1 FROM rudel_membership m WHERE m.rudel_id = r.id AND m.member_id = :m) ORDER BY name LIMIT 1"""),
                        {"m": mia}).scalar_one()
    s = _connect(token_for(mia))
    try:
        before = len(s.buckets)
        assert not _with(s, rid)

        mid = uuid.uuid4()
        with owner.begin() as c:
            c.execute(text("INSERT INTO rudel_membership (id, rudel_id, member_id) VALUES (:id, :r, :m)"),
                      {"id": mid, "r": rid, "m": mia})
        assert s.wait(lambda s: _with(s, rid)), f"Gruppe {rid} kam nicht auf dem Gerät an"

        with owner.begin() as c:
            c.execute(text("DELETE FROM rudel_membership WHERE id = :id"), {"id": mid})
        assert s.wait(lambda s: not _with(s, rid)), f"Gruppe {rid} blieb nach dem Austritt"
        assert s.wait(lambda s: len(s.buckets) == before)

        with owner.begin() as c:
            c.execute(text(BLOCK), {"m": mia})
        assert s.wait(lambda s: s.closed or not s.buckets), f"nach der Sperre noch {len(s.buckets)} Buckets"
    finally:
        with owner.begin() as c:
            c.execute(text(UNBLOCK), {"m": mia})
            c.execute(text("DELETE FROM rudel_membership WHERE member_id = :m AND rudel_id = :r"), {"m": mia, "r": rid})


def test_live_stream_returns_after_unblock(owner):
    """Gegenstück: Eine Verbindung, die während der Sperre offen war, bekommt nach dem Entsperren alles zurück."""
    mia = PERSONAS["mia"]
    s0 = _connect(token_for(mia))
    full = len(s0.buckets)
    with owner.begin() as c:
        c.execute(text(BLOCK), {"m": mia})
    try:
        assert s0.wait(lambda s: s.closed or not s.buckets)
    finally:
        with owner.begin() as c:
            c.execute(text(UNBLOCK), {"m": mia})
    if not s0.closed:
        assert s0.wait(lambda s: len(s.buckets) == full), f"nach dem Entsperren {len(s0.buckets)} statt {full} Buckets"
