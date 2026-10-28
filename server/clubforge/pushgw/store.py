"""Speicher des Push-Gateways (SQLite): Geräte, Endpunkte, offene Nachrichten.

Inhalte bleiben verschlüsselt (RFC 8291); das Gateway kennt nur Gerät, Endpunkt, VAPID-Schlüssel der Instanz, Zeitpunkt
und Größe (SPEC-plattform § 7.1 „Was das Gateway sieht“). Geräte-Token stehen nur als SHA-256 in der Datei.
"""

import hashlib
import secrets
import sqlite3
import threading
import time
import uuid
from dataclasses import dataclass

# Obergrenzen (SPEC-desktop § 3.2)
MAX_QUEUE_PER_DEVICE = 200
MAX_ENDPOINTS_PER_DEVICE = 50
MAX_TTL = 7 * 24 * 3600
DEVICE_IDLE = 90 * 24 * 3600

SCHEMA = """
CREATE TABLE IF NOT EXISTS device (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  platform TEXT NOT NULL,
  transport TEXT NOT NULL DEFAULT 'ws',
  created_at REAL NOT NULL,
  last_seen REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS endpoint (
  id TEXT PRIMARY KEY,
  opaque TEXT NOT NULL UNIQUE,
  device_id TEXT NOT NULL REFERENCES device(id) ON DELETE CASCADE,
  vapid_key BLOB NOT NULL,
  created_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS endpoint_device ON endpoint(device_id);
CREATE TABLE IF NOT EXISTS message (
  id TEXT PRIMARY KEY,
  endpoint_id TEXT NOT NULL REFERENCES endpoint(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL REFERENCES device(id) ON DELETE CASCADE,
  payload BLOB NOT NULL,
  topic TEXT,
  urgency TEXT NOT NULL,
  created_at REAL NOT NULL,
  expires_at REAL NOT NULL,
  seq INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS message_device ON message(device_id, seq);
CREATE INDEX IF NOT EXISTS message_topic ON message(endpoint_id, topic);
"""


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


@dataclass(frozen=True)
class Endpoint:
    id: str
    opaque: str
    device_id: str
    vapid_key: bytes


@dataclass(frozen=True)
class Message:
    id: str
    endpoint_id: str
    payload: bytes
    topic: str | None
    urgency: str


class Store:
    """Eine Verbindung für den ganzen Prozess, geschützt durch eine Sperre: Das Gateway läuft als ein Prozess, die
    Abfragen sind klein."""

    def __init__(self, path: str, clock=time.time) -> None:
        self._db = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        self._db.execute("PRAGMA journal_mode=WAL")
        self._db.execute("PRAGMA foreign_keys=ON")
        self._db.executescript(SCHEMA)
        self._lock = threading.Lock()
        self._clock = clock
        self._seq = (self._db.execute("SELECT max(seq) FROM message").fetchone()[0] or 0)

    def close(self) -> None:
        self._db.close()

    def _tx(self):
        return _Tx(self._db, self._lock)

    # ------------------------------------------------------------ Geräte

    def create_device(self, platform: str) -> tuple[str, str]:
        device_id, token = uuid.uuid4().hex, secrets.token_urlsafe(32)
        now = self._clock()
        with self._tx() as db:
            db.execute("INSERT INTO device (id, token_hash, platform, created_at, last_seen) VALUES (?, ?, ?, ?, ?)",
                       (device_id, token_hash(token), platform, now, now))
        return device_id, token

    def device_for(self, token: str) -> str | None:
        with self._tx() as db:
            row = db.execute("SELECT id FROM device WHERE token_hash = ?", (token_hash(token),)).fetchone()
        return row[0] if row else None

    def touch(self, device_id: str) -> None:
        with self._tx() as db:
            db.execute("UPDATE device SET last_seen = ? WHERE id = ?", (self._clock(), device_id))

    def delete_device(self, device_id: str) -> None:
        with self._tx() as db:
            db.execute("DELETE FROM device WHERE id = ?", (device_id,))

    # ------------------------------------------------------------ Endpunkte

    def create_endpoint(self, device_id: str, vapid_key: bytes) -> Endpoint | None:
        """`None`, wenn das Gerät schon zu viele Endpunkte hat."""
        ep = Endpoint(uuid.uuid4().hex, secrets.token_urlsafe(32), device_id, vapid_key)
        with self._tx() as db:
            n = db.execute("SELECT count(*) FROM endpoint WHERE device_id = ?", (device_id,)).fetchone()[0]
            if n >= MAX_ENDPOINTS_PER_DEVICE:
                return None
            db.execute("INSERT INTO endpoint (id, opaque, device_id, vapid_key, created_at) VALUES (?, ?, ?, ?, ?)",
                       (ep.id, ep.opaque, device_id, vapid_key, self._clock()))
        return ep

    def endpoint_by_opaque(self, opaque: str) -> Endpoint | None:
        with self._tx() as db:
            row = db.execute("SELECT id, opaque, device_id, vapid_key FROM endpoint WHERE opaque = ?",
                             (opaque,)).fetchone()
        return Endpoint(*row) if row else None

    def delete_endpoint(self, device_id: str, endpoint_id: str) -> bool:
        with self._tx() as db:
            return db.execute("DELETE FROM endpoint WHERE id = ? AND device_id = ?",
                              (endpoint_id, device_id)).rowcount > 0

    # ------------------------------------------------------------ Nachrichten

    def put(self, ep: Endpoint, payload: bytes, ttl: int, topic: str | None, urgency: str) -> str:
        """Nachricht ablegen. Gleiches `Topic` ersetzt eine noch nicht abgeholte (RFC 8030 § 5.4); über der Obergrenze
        fällt die älteste Nachricht des Geräts weg."""
        now = self._clock()
        msg_id = uuid.uuid4().hex
        with self._tx() as db:
            if topic:
                db.execute("DELETE FROM message WHERE endpoint_id = ? AND topic = ?", (ep.id, topic))
            self._seq += 1
            db.execute("""INSERT INTO message (id, endpoint_id, device_id, payload, topic, urgency, created_at,
                          expires_at, seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                       (msg_id, ep.id, ep.device_id, payload, topic, urgency, now, now + min(ttl, MAX_TTL),
                        self._seq))
            db.execute("""DELETE FROM message WHERE id IN (SELECT id FROM message WHERE device_id = ?
                          ORDER BY seq DESC LIMIT -1 OFFSET ?)""", (ep.device_id, MAX_QUEUE_PER_DEVICE))
        return msg_id

    def pending(self, device_id: str, skip: set[str] | frozenset[str] = frozenset()) -> list[Message]:
        now = self._clock()
        with self._tx() as db:
            rows = db.execute("""SELECT id, endpoint_id, payload, topic, urgency FROM message
                                 WHERE device_id = ? AND expires_at > ? ORDER BY seq""", (device_id, now)).fetchall()
        return [Message(*r) for r in rows if r[0] not in skip]

    def ack(self, device_id: str, msg_id: str) -> None:
        with self._tx() as db:
            db.execute("DELETE FROM message WHERE id = ? AND device_id = ?", (msg_id, device_id))

    def queued(self, device_id: str) -> int:
        with self._tx() as db:
            return db.execute("SELECT count(*) FROM message WHERE device_id = ?", (device_id,)).fetchone()[0]

    def housekeeping(self) -> tuple[int, int]:
        """Abgelaufene Nachrichten und lange nicht verbundene Geräte (samt Endpunkten) löschen."""
        now = self._clock()
        with self._tx() as db:
            msgs = db.execute("DELETE FROM message WHERE expires_at <= ?", (now,)).rowcount
            devices = db.execute("DELETE FROM device WHERE last_seen < ?", (now - DEVICE_IDLE,)).rowcount
        return msgs, devices


class _Tx:
    def __init__(self, db: sqlite3.Connection, lock: threading.Lock) -> None:
        self.db, self.lock = db, lock

    def __enter__(self) -> sqlite3.Connection:
        self.lock.acquire()
        self.db.execute("BEGIN IMMEDIATE")
        return self.db

    def __exit__(self, exc_type, exc, tb) -> None:
        try:
            self.db.execute("ROLLBACK" if exc_type else "COMMIT")
        finally:
            self.lock.release()
