"""Webhooks aus der Outbox (SPEC-plattform § 4.4): Katalog, Consumer `webhooks`, Zustell-Job, SSRF-Schutz, Signatur.

- **Katalog** (`CATALOG`): nur diese Ereignisarten gehen hinaus, jede mit fester, knapper Nutzlast (IDs und Status,
  keine Texte aus Nachrichten oder Profilen) und dem Recht, das das Dienstkonto dafür braucht. Termine, Zusagen und
  Neuigkeiten nur, wenn das Dienstkonto sie lesen dürfte (nicht privat, nicht nur an private Rudel, bei Beschränkung nur
  sein Rudel); private Rudel bleiben ganz unsichtbar (SPEC.md § 4.1 Regel 2), auch ihre Beitritte. Zusagen zu Terminen
  mit eingeschränkter Teilnehmerliste gehen ohne Person hinaus, nur mit der Zählung.
  `ExtensionAction` (Knopf in einem Anzeige-Baustein) geht nur an das Dienstkonto, dem der Baustein gehört.
- **Consumer** `webhooks` (eigene Watermark in `event_consumer_offset`): legt je passendem Abo eine Zeile in
  `webhook_delivery` an (ID aus Abo und Ereignis, Wiederholen erzeugt keine Dubletten). Gesendet wird hier nicht.
- **Zustell-Job** (`deliver_due`, wie `delivery.deliver_due`): Beanspruchen mit Lease, vor dem Senden erneut prüfen
  (Abo, Konto, Recht, Ereignisart noch abonniert; sonst `cancelled`), POST mit Signatur, bei Fehlern Wiederholung mit
  Backoff (`BACKOFF`), nach `MAX_ATTEMPTS` `failed`. Nach `DISABLE_AFTER` Fehlversuchen in Folge schaltet sich das Abo
  ab (Admin kann es wieder einschalten). Jede Zustellung hat eine Gesamtfrist (`TOTAL`, über Verbinden, TLS, Senden und
  Lesen); bis zu `POOL` Zustellungen laufen parallel, ein langsamer Empfänger hält die anderen nicht auf.
- **SSRF**: Ziele sind beliebige Adressen des Vereins, eine Liste erlaubter Hosts wie bei Push geht also nicht. Erlaubt
  ist nur `https` auf Port 443 ohne Zugangsdaten in der URL; jede aufgelöste Adresse muss öffentlich sein (keine
  privaten, Loopback-, Link-Local-, CGNAT-, Multicast- oder reservierten Netze). Die Verbindung geht an genau die
  geprüfte Adresse (`netguard.GuardedBackend`), damit ein zweites DNS-Ergebnis (DNS-Rebinding) nicht ins interne Netz
  führt.
  Weiterleitungen werden nicht verfolgt, sie gelten als Fehler. Übersetzungs- und Tunnel-Präfixe (NAT64, 6to4,
  Teredo) zählen nicht als öffentlich, bei NAT64 zählt die eingebettete IPv4. Tests dürfen über
  `CF_WEBHOOK_EXTRA_HOSTS` einen eigenen Empfänger erlauben (nie in Produktion setzen).
- **Signatur**: `X-Clubforge-Signature: t=<Unix-Zeit>,v1=<hex(HMAC-SHA256(Geheimnis, "<t>.<Body>"))>`, dazu
  `X-Clubforge-Event` und `X-Clubforge-Delivery`. Prüfen: docs/integrationen.md.
"""

import hashlib
import hmac
import json
import logging
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from uuid import UUID

import httpx
from cryptography.fernet import Fernet
from sqlalchemy import Connection, text

from . import netguard
from .config import settings, webhook_extra_hosts
from .db import engine
from .ids import stable
from .netguard import Blocked

log = logging.getLogger("clubforge.webhooks")

LEASE = timedelta(minutes=5)
BACKOFF = (timedelta(minutes=1), timedelta(minutes=5), timedelta(minutes=30), timedelta(hours=2), timedelta(hours=6),
           timedelta(hours=12))
MAX_ATTEMPTS = 7
DISABLE_AFTER = 20  # Fehlversuche in Folge, dann wird das Abo abgeschaltet
TIMEOUT = httpx.Timeout(10.0, connect=5.0)
TOTAL = 15.0  # Sekunden je Zustellung über alles (Verbinden, TLS, Senden, Lesen)
POOL = 4  # Zustellungen gleichzeitig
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


# ---------------------------------------------------------------- SSRF (netguard.py)


def url_problem(url: str, extra: frozenset[str] | None = None) -> str | None:
    """Grund, warum das Ziel nicht erlaubt ist, oder None (`netguard.url_problem` mit den Testzielen der Webhooks)."""
    return netguard.url_problem(url, webhook_extra_hosts() if extra is None else extra)


def client(extra: frozenset[str] | None = None) -> httpx.Client:
    return netguard.client("clubforge-webhooks/1", TIMEOUT, webhook_extra_hosts() if extra is None else extra,
                           max_connections=POOL * 2)


def integrations_on(conn: Connection | None = None) -> bool:
    """Modulschalter `integrations` (siehe `integrations.module_on`); hier spät importiert gegen den Kreisimport."""
    from . import integrations

    return integrations.module_on(conn)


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


def _public_rudel(conn: Connection, sql: str, p: dict) -> set:
    """Rudel-IDs aus `sql` ohne private Rudel (die sieht kein Dienstkonto)."""
    return {r for (r,) in conn.execute(text(f"""SELECT x.rudel_id FROM ({sql}) x JOIN rudel r ON r.id = x.rudel_id
                                                 WHERE r.visibility <> 'private'"""), p)}


def _event_allowed(conn: Connection, event_id, acc: Account) -> bool:
    ev = conn.execute(text("SELECT visibility FROM event WHERE id = :e"), {"e": event_id}).one_or_none()
    if ev is None or ev.visibility == "private":
        return False
    if ev.visibility == "club":
        return True
    rudel = _public_rudel(conn, "SELECT rudel_id FROM event_rudel WHERE event_id = :e", {"e": event_id})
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
    restricted = conn.execute(text("SELECT participants_visibility = 'responsible' FROM event WHERE id = :e"),
                              {"e": base["event_id"]}).scalar()
    if restricted:  # Teilnehmerliste nur für Verantwortliche: keine Person, nur die Zählung
        s = conn.execute(text("SELECT going, maybe, waitlist, guests FROM occurrence_stats WHERE id = :o"),
                         {"o": ev.aggregate_id}).one_or_none()
        return {**base, "counts": {k: getattr(s, k, 0) if s else 0 for k in ("going", "maybe", "waitlist", "guests")}}
    p = ev.payload
    return {**base, "member_id": p.get("member_id"), "status": p.get("status"), "previous": p.get("previous"),
            "guests": p.get("guests", 0)}


def _news(conn: Connection, ev, acc: Account) -> dict | None:
    n = conn.execute(text("SELECT audience, published FROM news_post WHERE id = :n"),
                     {"n": ev.aggregate_id}).one_or_none()
    if n is None or not n.published:
        return None
    rudel = _public_rudel(conn, "SELECT rudel_id FROM news_post_rudel WHERE news_post_id = :n", {"n": ev.aggregate_id})
    if n.audience == "rudel" and (not rudel or (acc.rudel_id is not None and acc.rudel_id not in rudel)):
        return None
    return {"news_post_id": ev.aggregate_id, "audience": n.audience, "rudel_ids": sorted(str(r) for r in rudel)}


def _rudel_member(conn: Connection, ev, acc: Account) -> dict | None:
    r = conn.execute(text("SELECT visibility FROM rudel WHERE id = :r"), {"r": ev.aggregate_id}).one_or_none()
    if r is None or r.visibility == "private" or (acc.rudel_id is not None and acc.rudel_id != ev.aggregate_id):
        return None  # private Rudel sieht kein Dienstkonto, auch keine Beitritte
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
    "RudelMemberJoined": Entry("members:read", "Mitglied {a.dat} beigetreten", _rudel_member),
    "RudelMemberAdded": Entry("members:read", "Mitglied zu {a.dat} hinzugefügt", _rudel_member),
    "RudelMemberLeft": Entry("members:read", "Mitglied hat {a.acc} verlassen", _rudel_member),
    "ExtensionAction": Entry(None, "Knopf in einem eigenen Anzeige-Baustein gedrückt", _action),
}


def consume(conn: Connection, ev) -> None:
    """Consumer `webhooks`: Aufträge für passende Abos anlegen (im Transaktionsrahmen des Verteilers)."""
    entry = CATALOG.get(ev.type)
    if entry is None or not integrations_on(conn):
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
    extra = webhook_extra_hosts() if extra_hosts is None else extra_hosts
    with client(extra) as http, ThreadPoolExecutor(POOL, thread_name_prefix="webhook") as pool:
        list(pool.map(lambda d: _process_safe(http, d, now, extra), rows))
    return len(rows)


def _process_safe(http: httpx.Client, d, now: datetime, extra: frozenset[str]) -> None:
    netguard.deadline.at = time.monotonic() + TOTAL
    try:
        _process(http, d, now, extra)
    except Exception as e:  # ein Fehler bei einem Auftrag hält die anderen nicht auf
        log.exception("Webhook-Auftrag %s", d.id)
        try:  # im Zustell-Log sichtbar und durch MAX_ATTEMPTS begrenzt, statt still neu beansprucht zu werden
            _finish(d, "retry", now, error=f"{type(e).__name__}: {e}"[:200])
        except Exception:
            log.exception("Webhook-Auftrag %s: Fehler nicht gespeichert", d.id)
    finally:
        netguard.deadline.at = None


def _process(http: httpx.Client, d, now: datetime, extra: frozenset[str]) -> None:
    with engine.begin() as conn:
        sub = conn.execute(text("""SELECT s.url, s.secret_enc, s.disabled_at, s.event_types, a.scopes,
                                          a.disabled_at AS account_disabled
                                   FROM webhook_subscription s JOIN service_account a ON a.id = s.account_id
                                   WHERE s.id = :s"""), {"s": d.subscription_id}).one_or_none()
    # vor jeder Zustellung erneut: Abo und Konto da, Ereignisart noch abonniert, Recht noch vorhanden
    if sub is None or sub.disabled_at is not None or sub.account_disabled is not None:
        return _finish(d, "cancelled", now, reason="disabled")
    if d.event_type not in sub.event_types:
        return _finish(d, "cancelled", now, reason="unsubscribed")
    entry = CATALOG.get(d.event_type)
    if entry is None or (entry.scope is not None and entry.scope not in sub.scopes):
        return _finish(d, "cancelled", now, reason="missing_scope")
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
            for part in r.iter_raw():  # roh: eine komprimierte Antwort bläht sich nicht vor der Grenze auf
                got += part
                if len(got) >= MAX_RESPONSE:
                    break
                if time.monotonic() >= (netguard.deadline.at or float("inf")):  # Gesamtfrist auch zwischen den Teilen
                    raise httpx.ReadTimeout("Gesamtfrist überschritten")
            code, text_ = r.status_code, got[:200].decode(errors="replace").strip()
    except Blocked as e:
        return _finish(d, "failed", now, reason="url_blocked", error=str(e)[:200])
    except httpx.HTTPError as e:
        if netguard.deadline.at is not None and time.monotonic() >= netguard.deadline.at - 0.1:  # Lese-Frist = Restzeit
            return _finish(d, "retry", now, error=f"Gesamtfrist von {TOTAL:g} s überschritten")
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
        elif status not in ("suppressed", "cancelled"):
            n = conn.execute(text("""UPDATE webhook_subscription SET failures = failures + 1, updated_at = now()
                                     WHERE id = :s RETURNING failures"""), {"s": d.subscription_id}).scalar()
            if n is not None and n >= DISABLE_AFTER:
                conn.execute(text("""UPDATE webhook_subscription SET disabled_at = now(), updated_at = now(),
                                       disabled_reason = :r WHERE id = :s AND disabled_at IS NULL"""),
                             {"s": d.subscription_id, "r": f"{n} Fehlversuche in Folge"})
                log.warning("Webhook %s nach %d Fehlversuchen abgeschaltet", d.subscription_id, n)


def deliver_once() -> int:
    with engine.connect() as conn:
        if not integrations_on(conn):
            return 0
    n = deliver_due()
    if n:
        log.info("%d Webhook-Aufträge bearbeitet", n)
    return n


def housekeeping(conn: Connection, now: datetime) -> None:
    """Zustell-Log 30 Tage aufheben."""
    conn.execute(text("DELETE FROM webhook_delivery WHERE status <> 'pending' AND created_at < :t"),
                 {"t": now - timedelta(days=30)})
