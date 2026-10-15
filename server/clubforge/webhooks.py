"""Webhooks aus der Outbox (SPEC-plattform § 4.4): Katalog, Consumer `webhooks`, Zustell-Job, SSRF-Schutz, Signatur.

- **Katalog** (`CATALOG`): nur diese Ereignisarten gehen hinaus, jede mit fester, knapper Nutzlast (IDs und Status,
  keine Texte aus Nachrichten oder Profilen) und dem Recht, das das Dienstkonto dafür braucht. Termine, Zusagen und
  Neuigkeiten nur, wenn das Dienstkonto sie lesen dürfte (nicht privat, bei Beschränkung nur sein Rudel).
  `ExtensionAction` (Knopf in einem Anzeige-Baustein) geht nur an das Dienstkonto, dem der Baustein gehört.
- **Consumer** `webhooks` (eigene Watermark in `event_consumer_offset`): legt je passendem Abo eine Zeile in
  `webhook_delivery` an (ID aus Abo und Ereignis, Wiederholen erzeugt keine Dubletten). Gesendet wird hier nicht.
- **Zustell-Job** (`deliver_due`, wie `delivery.deliver_due`): Beanspruchen mit Lease, POST mit Signatur, bei Fehlern
  Wiederholung mit Backoff (`BACKOFF`), nach `MAX_ATTEMPTS` `failed`. Nach `DISABLE_AFTER` Fehlversuchen in Folge
  schaltet sich das Abo ab (Admin kann es wieder einschalten).
- **SSRF**: Ziele sind beliebige Adressen des Vereins, eine Liste erlaubter Hosts wie bei Push geht also nicht. Erlaubt
  ist nur `https` auf Port 443 ohne Zugangsdaten in der URL; jede aufgelöste Adresse muss öffentlich sein (keine
  privaten, Loopback-, Link-Local-, CGNAT-, Multicast- oder reservierten Netze). Die Verbindung geht an genau die
  geprüfte Adresse (`GuardedBackend`), damit ein zweites DNS-Ergebnis (DNS-Rebinding) nicht ins interne Netz führt.
  Weiterleitungen werden nicht verfolgt, sie gelten als Fehler. Tests dürfen über `CF_PUSH_EXTRA_HOSTS` einen eigenen
  Empfänger erlauben (wie bei Push).
- **Signatur**: `X-Clubforge-Signature: t=<Unix-Zeit>,v1=<hex(HMAC-SHA256(Geheimnis, "<t>.<Body>"))>`, dazu
  `X-Clubforge-Event` und `X-Clubforge-Delivery`. Prüfen: docs/integrationen.md.
"""

import hashlib
import hmac
import ipaddress
import json
import logging
import socket
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from urllib.parse import urlsplit
from uuid import UUID

import httpcore
import httpx
from cryptography.fernet import Fernet
from sqlalchemy import Connection, text

from .config import push_extra_hosts, settings
from .db import engine
from .ids import stable

log = logging.getLogger("clubforge.webhooks")

LEASE = timedelta(minutes=5)
BACKOFF = (timedelta(minutes=1), timedelta(minutes=5), timedelta(minutes=30), timedelta(hours=2), timedelta(hours=6),
           timedelta(hours=12))
MAX_ATTEMPTS = 7
DISABLE_AFTER = 20  # Fehlversuche in Folge, dann wird das Abo abgeschaltet
TIMEOUT = httpx.Timeout(10.0, connect=5.0)
MAX_RESPONSE = 4096  # vom Empfänger nur so viel lesen (für das Zustell-Log)


def dumps(v) -> str:
    return json.dumps(v, default=str, separators=(",", ":"), ensure_ascii=False)


def _fernet() -> Fernet:
    return Fernet(settings.secret_key.encode())


def encrypt(secret: str) -> str:
    return _fernet().encrypt(secret.encode()).decode()


def decrypt(token: str) -> str:
    return _fernet().decrypt(token.encode()).decode()


def sign(secret: str, timestamp: int, body: bytes) -> str:
    mac = hmac.new(secret.encode(), f"{timestamp}.".encode() + body, hashlib.sha256).hexdigest()
    return f"t={timestamp},v1={mac}"


def verify(secret: str, header: str, body: bytes, tolerance: int = 300, now: int | None = None) -> bool:
    """Gegenstück für Empfänger (und Tests): Signatur und Alter prüfen."""
    try:
        parts = dict(p.split("=", 1) for p in header.split(","))
        t = int(parts["t"])
    except (ValueError, KeyError):
        return False
    if abs((now or int(time.time())) - t) > tolerance:
        return False
    return hmac.compare_digest(sign(secret, t, body), f"t={t},v1={parts.get('v1', '')}")


# ---------------------------------------------------------------- SSRF


def ip_allowed(ip: str) -> bool:
    a = ipaddress.ip_address(ip)
    if isinstance(a, ipaddress.IPv6Address) and a.ipv4_mapped:
        a = a.ipv4_mapped
    return a.is_global and not a.is_multicast


def url_problem(url: str, extra: frozenset[str] | None = None) -> str | None:
    """Grund, warum das Ziel nicht erlaubt ist, oder None (nur die Form; die Adressen prüft `GuardedBackend`)."""
    try:
        u = urlsplit(url)
        host, port = (u.hostname or "").lower(), u.port
    except ValueError:
        return "Ungültige Adresse"
    if len(url) > 1000 or not host or u.username or u.password or u.fragment:
        return "Ungültige Adresse"
    extra = push_extra_hosts() if extra is None else extra
    if f"{host}:{port}" in extra:  # nur Tests
        return None if u.scheme in ("http", "https") else "Nur http(s)"
    if u.scheme != "https" or port not in (None, 443):
        return "Nur https auf Port 443"
    try:
        ipaddress.ip_address(host)
        literal = True
    except ValueError:
        literal = False
    if literal and not ip_allowed(host):
        return "Private oder reservierte Adresse"
    if not literal and (host == "localhost" or host.endswith((".localhost", ".local", ".internal")) or "." not in host):
        return "Kein öffentlicher Hostname"
    return None


class Blocked(Exception):
    pass


class GuardedBackend(httpcore.SyncBackend):
    """Löst den Namen selbst auf, prüft jede Adresse und verbindet zu einer geprüften (gegen DNS-Rebinding)."""

    def __init__(self, extra: frozenset[str]) -> None:
        self.extra = extra

    def connect_tcp(self, host: str, port: int, timeout: float | None = None, local_address: str | None = None,
                    socket_options=None) -> httpcore.NetworkStream:
        if f"{host.lower()}:{port}" in self.extra:
            return super().connect_tcp(host, port, timeout, local_address, socket_options)
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
        ips = list(dict.fromkeys(i[4][0] for i in infos))
        if not ips or not all(ip_allowed(ip) for ip in ips):
            raise Blocked(f"{host} löst auf eine nicht öffentliche Adresse auf")
        return super().connect_tcp(ips[0], port, timeout, local_address, socket_options)


def client(extra: frozenset[str] | None = None) -> httpx.Client:
    transport = httpx.HTTPTransport(retries=0)
    transport._pool._network_backend = GuardedBackend(push_extra_hosts() if extra is None else extra)  # noqa: SLF001
    return httpx.Client(transport=transport, timeout=TIMEOUT, follow_redirects=False, trust_env=False,
                        headers={"User-Agent": "clubforge-webhooks/1"})


# ---------------------------------------------------------------- Katalog


@dataclass(frozen=True)
class Account:
    id: UUID
    scopes: list[str]
    rudel_id: UUID | None


@dataclass(frozen=True)
class Entry:
    scope: str | None  # Recht, das das Dienstkonto braucht (None: nur an das besitzende Konto)
    label: str
    build: Callable[[Connection, object, Account], dict | None]  # Nutzlast oder None (nicht für dieses Konto)


def _event_allowed(conn: Connection, event_id, acc: Account) -> bool:
    ev = conn.execute(text("SELECT visibility FROM event WHERE id = :e"), {"e": event_id}).one_or_none()
    if ev is None or ev.visibility == "private":
        return False
    if ev.visibility == "club":
        return True
    rudel = {r for (r,) in conn.execute(text("SELECT rudel_id FROM event_rudel WHERE event_id = :e"), {"e": event_id})}
    return bool(rudel) if acc.rudel_id is None else acc.rudel_id in rudel


def _occurrence_event(conn: Connection, ev) -> str | None:
    if ev.payload.get("event_id"):
        return ev.payload["event_id"]
    return conn.execute(text("SELECT event_id FROM occurrence WHERE id = :o"), {"o": ev.aggregate_id}).scalar()


def _event(conn: Connection, ev, acc: Account) -> dict | None:
    return {"event_id": ev.aggregate_id} if _event_allowed(conn, ev.aggregate_id, acc) else None


def _occurrence(conn: Connection, ev, acc: Account) -> dict | None:
    eid = _occurrence_event(conn, ev)
    if eid is None or not _event_allowed(conn, eid, acc):
        return None
    return {"occurrence_id": ev.aggregate_id, "event_id": eid}


def _commitment(conn: Connection, ev, acc: Account) -> dict | None:
    base = _occurrence(conn, ev, acc)
    if base is None:
        return None
    p = ev.payload
    return {**base, "member_id": p.get("member_id"), "status": p.get("status"), "previous": p.get("previous"),
            "guests": p.get("guests", 0)}


def _news(conn: Connection, ev, acc: Account) -> dict | None:
    n = conn.execute(text("SELECT audience, published FROM news_post WHERE id = :n"),
                     {"n": ev.aggregate_id}).one_or_none()
    if n is None or not n.published:
        return None
    rudel = {r for (r,) in conn.execute(text("SELECT rudel_id FROM news_post_rudel WHERE news_post_id = :n"),
                                        {"n": ev.aggregate_id})}
    if n.audience == "rudel" and acc.rudel_id is not None and acc.rudel_id not in rudel:
        return None
    return {"news_post_id": ev.aggregate_id, "audience": n.audience, "rudel_ids": sorted(str(r) for r in rudel)}


def _rudel_member(conn: Connection, ev, acc: Account) -> dict | None:
    r = conn.execute(text("SELECT visibility FROM rudel WHERE id = :r"), {"r": ev.aggregate_id}).one_or_none()
    if r is None or (acc.rudel_id is not None and acc.rudel_id != ev.aggregate_id):
        return None
    if r.visibility == "private" and acc.rudel_id != ev.aggregate_id:
        return None  # Mitgliedschaft in privaten Rudeln ist nicht öffentlich
    return {"rudel_id": ev.aggregate_id, "member_id": ev.payload.get("member_id")}


def _action(conn: Connection, ev, acc: Account) -> dict | None:
    p = ev.payload
    if str(p.get("account_id")) != str(acc.id):
        return None
    return {"record_id": ev.aggregate_id, "namespace": p["namespace"], "type": p["type"], "key": p["key"],
            "owner_type": p["owner_type"], "owner_id": p.get("owner_id"), "action": p["action"],
            "member_id": p["member_id"]}


CATALOG: dict[str, Entry] = {
    "EventCreated": Entry("events:read", "Termin angelegt", _event),
    "EventUpdated": Entry("events:read", "Termin geändert", _event),
    "EventDeleted": Entry("events:read", "Termin gelöscht", _event),
    "OccurrenceChanged": Entry("events:read", "Einzeltermin geändert", _occurrence),
    "OccurrenceRescheduled": Entry("events:read", "Einzeltermin verschoben", _occurrence),
    "OccurrenceCancelled": Entry("events:read", "Einzeltermin abgesagt", _occurrence),
    "OccurrenceUncancelled": Entry("events:read", "Absage zurückgenommen", _occurrence),
    "OccurrenceDeleted": Entry("events:read", "Einzeltermin gelöscht", _occurrence),
    "CommitmentChanged": Entry("events:read", "Zusage geändert (Person, Status, Zahl der Gäste)", _commitment),
    "NewsPublished": Entry("news:read", "Neuigkeit veröffentlicht", _news),
    "RudelMemberJoined": Entry("members:read", "Mitglied einem Rudel beigetreten", _rudel_member),
    "RudelMemberAdded": Entry("members:read", "Mitglied zu einem Rudel hinzugefügt", _rudel_member),
    "RudelMemberLeft": Entry("members:read", "Mitglied hat ein Rudel verlassen", _rudel_member),
    "ExtensionAction": Entry(None, "Knopf in einem eigenen Anzeige-Baustein gedrückt", _action),
}


def consume(conn: Connection, ev) -> None:
    """Consumer `webhooks`: Aufträge für passende Abos anlegen (im Transaktionsrahmen des Verteilers)."""
    entry = CATALOG.get(ev.type)
    if entry is None:
        return
    subs = conn.execute(
        text("""SELECT s.id, s.account_id, a.scopes, a.rudel_id FROM webhook_subscription s
                JOIN service_account a ON a.id = s.account_id
                WHERE s.disabled_at IS NULL AND a.disabled_at IS NULL AND :t = ANY (s.event_types)
                ORDER BY s.id"""), {"t": ev.type}).all()
    for s in subs:
        acc = Account(s.account_id, list(s.scopes), s.rudel_id)
        if entry.scope is not None and entry.scope not in acc.scopes:
            continue
        data = entry.build(conn, ev, acc)
        if data is None:
            continue
        conn.execute(
            text("""INSERT INTO webhook_delivery (id, subscription_id, account_id, event_id, event_type, payload)
                    VALUES (:id, :s, :a, :e, :t, CAST(:p AS jsonb))
                    ON CONFLICT (subscription_id, event_id) DO NOTHING"""),
            {"id": stable("webhook_delivery", s.id, ev.id), "s": s.id, "a": s.account_id, "e": ev.id, "t": ev.type,
             "p": dumps({"id": str(ev.id), "type": ev.type, "data": data})})


# ---------------------------------------------------------------- Zustellung


def deliver_due(now: datetime | None = None, *, only: list[UUID] | None = None, limit: int = 20,
                extra_hosts: frozenset[str] | None = None) -> int:
    """Fällige Aufträge senden; Rückgabe: Zahl bearbeiteter Aufträge. `now`, `only`, `extra_hosts`: Tests."""
    now = now or datetime.now(UTC)
    with engine.begin() as conn:
        rows = conn.execute(
            text("""WITH due AS (
                      SELECT id FROM webhook_delivery
                      WHERE status = 'pending' AND not_before <= :now AND (:all OR id = ANY(:only))
                      ORDER BY not_before, id LIMIT :n FOR UPDATE SKIP LOCKED)
                    UPDATE webhook_delivery d SET attempts = d.attempts + 1, not_before = :lease, updated_at = now()
                    FROM due WHERE d.id = due.id
                    RETURNING d.*"""),
            {"now": now, "lease": now + LEASE, "n": limit, "all": only is None, "only": only or []}).all()
    if not rows:
        return 0
    extra = push_extra_hosts() if extra_hosts is None else extra_hosts
    with client(extra) as http:
        for d in rows:
            _process(http, d, now, extra)
    return len(rows)


def _process(http: httpx.Client, d, now: datetime, extra: frozenset[str]) -> None:
    with engine.begin() as conn:
        sub = conn.execute(text("""SELECT s.url, s.secret_enc, s.disabled_at, a.disabled_at AS account_disabled
                                   FROM webhook_subscription s JOIN service_account a ON a.id = s.account_id
                                   WHERE s.id = :s"""), {"s": d.subscription_id}).one_or_none()
    if sub is None or sub.disabled_at is not None or sub.account_disabled is not None:
        return _finish(d, "suppressed", now, reason="disabled")
    reason = url_problem(sub.url, extra)
    if reason:
        return _finish(d, "failed", now, reason="url_blocked", error=reason)
    body = dumps({**d.payload, "delivery_id": str(d.id), "created_at": d.created_at.astimezone(UTC).isoformat()})
    raw = body.encode()
    headers = {"Content-Type": "application/json", "X-Clubforge-Event": d.event_type,
               "X-Clubforge-Delivery": str(d.id), "X-Clubforge-Signature": sign(decrypt(sub.secret_enc),
                                                                                int(time.time()), raw)}
    try:
        with http.stream("POST", sub.url, content=raw, headers=headers) as r:
            got = b""
            for part in r.iter_bytes():
                got += part
                if len(got) >= MAX_RESPONSE:
                    break
            code, text_ = r.status_code, got[:200].decode(errors="replace").strip()
    except Blocked as e:
        return _finish(d, "failed", now, reason="url_blocked", error=str(e)[:200])
    except httpx.HTTPError as e:
        return _finish(d, "retry", now, error=f"{type(e).__name__}: {e}"[:200])
    if 200 <= code < 300:
        return _finish(d, "sent", now, status_code=code)
    if 300 <= code < 400:
        return _finish(d, "retry", now, status_code=code, error="Weiterleitung nicht erlaubt")
    return _finish(d, "retry", now, status_code=code, error=text_ or f"HTTP {code}")


def _finish(d, status: str, now: datetime, *, reason: str | None = None, error: str | None = None,
            status_code: int | None = None) -> None:
    not_before = d.not_before
    if status == "retry":
        if d.attempts >= MAX_ATTEMPTS:
            status, reason = "failed", "max_attempts"
        else:
            status, not_before = "pending", now + BACKOFF[min(d.attempts - 1, len(BACKOFF) - 1)]
    with engine.begin() as conn:
        conn.execute(text("""UPDATE webhook_delivery SET status = :s, reason = :r, last_error = :e, last_status = :c,
                               not_before = :nb, sent_at = CASE WHEN :s = 'sent' THEN :now END, updated_at = now()
                             WHERE id = :id"""),
                     {"s": status, "r": reason, "e": error, "c": status_code, "nb": not_before, "now": now, "id": d.id})
        if status == "sent":
            conn.execute(text("UPDATE webhook_subscription SET failures = 0 WHERE id = :s AND failures > 0"),
                         {"s": d.subscription_id})
        elif status != "suppressed":
            n = conn.execute(text("""UPDATE webhook_subscription SET failures = failures + 1, updated_at = now()
                                     WHERE id = :s RETURNING failures"""), {"s": d.subscription_id}).scalar()
            if n is not None and n >= DISABLE_AFTER:
                conn.execute(text("""UPDATE webhook_subscription SET disabled_at = now(), updated_at = now(),
                                       disabled_reason = :r WHERE id = :s AND disabled_at IS NULL"""),
                             {"s": d.subscription_id, "r": f"{n} Fehlversuche in Folge"})
                log.warning("Webhook %s nach %d Fehlversuchen abgeschaltet", d.subscription_id, n)


def deliver_once() -> int:
    n = deliver_due()
    if n:
        log.info("%d Webhook-Aufträge bearbeitet", n)
    return n


def housekeeping(conn: Connection, now: datetime) -> None:
    """Zustell-Log 30 Tage aufheben."""
    conn.execute(text("DELETE FROM webhook_delivery WHERE status <> 'pending' AND created_at < :t"),
                 {"t": now - timedelta(days=30)})
