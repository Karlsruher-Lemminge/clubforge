"""Speicher des Push-Gateways (SQLite): Geräte, Endpunkte, offene Nachrichten.

Inhalte bleiben verschlüsselt (RFC 8291); das Gateway kennt nur Gerät, Endpunkt, VAPID-Schlüssel der Instanz, Zeitpunkt
und Größe (SPEC-plattform § 7.1 „Was das Gateway sieht“). Geräte-Token stehen nur als SHA-256 in der Datei. Handys
haben zusätzlich ein Ziel (Token bei Apple oder Google); ihre Nachrichten werden nie abgelegt.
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
# Handys halten keine Verbindung, ihr Lebenszeichen ist die Token-Meldung beim Start der App. Wer Mitteilungen liest,
# ohne die App zu öffnen, soll sie behalten; ungültige Ziele melden Apple und Google selbst.
MOBILE_IDLE = 270 * 24 * 3600
# Dasselbe Ziel in mehreren Geräten: kommt vor, wenn die App ihr Geräte-Token verliert, würde aber unbegrenzt die Grenze
# je Gerät aushebeln. Benutzte Geräte weichen nie, sonst könnte ein fremdes Token das echte Gerät verdrängen.
MAX_DEVICES_PER_TARGET = 3
UNUSED_AFTER = 3600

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

# Änderungen am Schema der Reihe nach; `PRAGMA user_version` zählt, wie viele schon gelaufen sind. SCHEMA bleibt der
# Stand von 0.7.0, damit neue und bestehende Dateien denselben Weg gehen. Die Desktop-App braucht keine der Spalten.
MIGRATIONS = (
    ("ALTER TABLE device ADD COLUMN target TEXT",
     "ALTER TABLE device ADD COLUMN target_kind TEXT",
     "ALTER TABLE device ADD COLUMN environment TEXT",
     "ALTER TABLE device ADD COLUMN app_id TEXT",
     "ALTER TABLE device ADD COLUMN target_at REAL",
     "ALTER TABLE device ADD COLUMN confirmed_at REAL",
     "CREATE INDEX device_target ON device(target)"),
)


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


@dataclass(frozen=True)
class Target:
    """Wohin Apple (`apns`) oder Google (`fcm`) zustellt."""

    transport: str
    target: str
    target_kind: str
    environment: str
    app_id: str


@dataclass(frozen=True)
class Device:
    id: str
    transport: str
    target: Target | None  # nur Handys
    target_at: float  # letzte Meldung des Ziels durch die App
    confirmed: bool  # der Anbieter hat dieses Ziel schon einmal angenommen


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
        self._migrate()
        self._lock = threading.Lock()
        self._clock = clock
        self._seq = (self._db.execute("SELECT max(seq) FROM message").fetchone()[0] or 0)

    def close(self) -> None:
        self._db.close()

    def _migrate(self) -> None:
        done = self._db.execute("PRAGMA user_version").fetchone()[0]
        for version, statements in enumerate(MIGRATIONS[done:], start=done + 1):
            self._db.execute("BEGIN IMMEDIATE")
            try:
                for sql in statements:
                    self._db.execute(sql)
                self._db.execute(f"PRAGMA user_version = {version}")
            except BaseException:
                self._db.execute("ROLLBACK")
                raise
            self._db.execute("COMMIT")

    def _tx(self):
        return _Tx(self._db, self._lock)

    # ------------------------------------------------------------ Geräte

    def create_device(self, platform: str, target: Target | None = None) -> tuple[str, str] | None:
        """ID und Token; `None`, wenn das Ziel schon zu viele Geräte hat (nur Handys)."""
        device_id, token = uuid.uuid4().hex, secrets.token_urlsafe(32)
        now = self._clock()
        with self._tx() as db:
            if target and not self._room(db, target, device_id):
                return None
            db.execute("""INSERT INTO device (id, token_hash, platform, transport, created_at, last_seen, target,
                          target_kind, environment, app_id, target_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                       (device_id, token_hash(token), platform, target.transport if target else "ws", now, now,
                        *((target.target, target.target_kind, target.environment, target.app_id, now) if target
                          else (None,) * 5)))
        return device_id, token

    def device_for(self, token: str) -> str | None:
        with self._tx() as db:
            row = db.execute("SELECT id FROM device WHERE token_hash = ?", (token_hash(token),)).fetchone()
        return row[0] if row else None

    def device(self, device_id: str) -> Device | None:
        with self._tx() as db:
            row = db.execute("""SELECT transport, target, target_kind, environment, app_id, target_at, confirmed_at
                                FROM device WHERE id = ?""", (device_id,)).fetchone()
        if row is None:
            return None
        target = Target(*row[:5]) if row[1] is not None else None
        return Device(device_id, row[0], target, row[5] or 0.0, row[6] is not None)

    def _room(self, db: sqlite3.Connection, target: Target, device_id: str) -> bool:
        """Platz für ein weiteres Gerät mit diesem Ziel; dafür weichen nur ältere ohne Endpunkt."""
        def count() -> int:
            return db.execute("SELECT count(*) FROM device WHERE target = ? AND id <> ?",
                              (target.target, device_id)).fetchone()[0]

        if count() < MAX_DEVICES_PER_TARGET:
            return True
        db.execute("""DELETE FROM device WHERE target = ? AND id <> ? AND created_at < ?
                      AND NOT EXISTS (SELECT 1 FROM endpoint e WHERE e.device_id = device.id)""",
                   (target.target, device_id, self._clock() - UNUSED_AFTER))
        return count() < MAX_DEVICES_PER_TARGET

    def set_target(self, device_id: str, target: Target) -> bool:
        """Meldung der App bei jedem Start. Ein anderes Ziel muss sich neu bestätigen. `False`, wenn das Ziel schon zu
        viele andere Geräte hat; dann bleibt das alte."""
        now = self._clock()
        with self._tx() as db:
            # Bei einem bestätigten Ziel zählt die Umgebung nicht als Änderung: Meldet die App sie falsch, hat das
            # Gateway sie schon berichtigt (relay.py)
            if db.execute("""UPDATE device SET target_at = ?, last_seen = ?
                             WHERE id = ? AND target = ? AND app_id = ? AND confirmed_at IS NOT NULL""",
                          (now, now, device_id, target.target, target.app_id)).rowcount:
                return True
            if not self._room(db, target, device_id):
                return False
            db.execute("""UPDATE device SET transport = ?, target = ?, target_kind = ?, environment = ?, app_id = ?,
                          target_at = ?, last_seen = ?, confirmed_at = NULL WHERE id = ?""",
                       (target.transport, target.target, target.target_kind, target.environment, target.app_id, now,
                        now, device_id))
        return True

    def confirm(self, device_id: str, target: str, environment: str) -> None:
        """Der Anbieter hat das Ziel in dieser Umgebung angenommen."""
        with self._tx() as db:
            db.execute("UPDATE device SET confirmed_at = ?, environment = ? WHERE id = ? AND target = ?",
                       (self._clock(), environment, device_id, target))

    def drop_target(self, device_id: str, target: str) -> bool:
        """Erloschenes Ziel: Gerät samt Endpunkten löschen, damit auch die anderen Vereine `404` bekommen. Hat die App
        inzwischen ein neues Ziel gemeldet, bleibt es."""
        with self._tx() as db:
            return db.execute("DELETE FROM device WHERE id = ? AND target = ?", (device_id, target)).rowcount > 0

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
        """Abgelaufene Nachrichten und lange nicht gesehene Geräte (samt Endpunkten) löschen."""
        now = self._clock()
        with self._tx() as db:
            msgs = db.execute("DELETE FROM message WHERE expires_at <= ?", (now,)).rowcount
            devices = db.execute("""DELETE FROM device
                                    WHERE last_seen < CASE transport WHEN 'ws' THEN ? ELSE ? END""",
                                 (now - DEVICE_IDLE, now - MOBILE_IDLE)).rowcount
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
