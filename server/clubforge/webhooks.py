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
  geprüfte Adresse (`GuardedBackend`), damit ein zweites DNS-Ergebnis (DNS-Rebinding) nicht ins interne Netz führt.
  Weiterleitungen werden nicht verfolgt, sie gelten als Fehler. Übersetzungs- und Tunnel-Präfixe (NAT64, 6to4,
  Teredo) zählen nicht als öffentlich, bei NAT64 zählt die eingebettete IPv4. Tests dürfen über
  `CF_WEBHOOK_EXTRA_HOSTS` einen eigenen Empfänger erlauben (nie in Produktion setzen).
- **Signatur**: `X-Clubforge-Signature: t=<Unix-Zeit>,v1=<hex(HMAC-SHA256(Geheimnis, "<t>.<Body>"))>`, dazu
  `X-Clubforge-Event` und `X-Clubforge-Delivery`. Prüfen: docs/integrationen.md.
"""

import hashlib
import hmac
import ipaddress
import json
import logging
import socket
import threading
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from urllib.parse import urlsplit
from uuid import UUID

import httpcore
import httpx
from cryptography.fernet import Fernet
from sqlalchemy import Connection, text

from .config import settings, webhook_extra_hosts
from .db import engine
from .ids import stable
from .plugins.scopes import ALWAYS_SENT

log = logging.getLogger("clubforge.webhooks")

LEASE = timedelta(minutes=5)
BACKOFF = (timedelta(minutes=1), timedelta(minutes=5), timedelta(minutes=30), timedelta(hours=2), timedelta(hours=6),
           timedelta(hours=12))
MAX_ATTEMPTS = 7
# Ohne diese beiden bliebe beim Dienst stehen, was er löschen muss: rund sieben Tage lang versuchen (danach täglich)
DELETIONS = ("MemberAnonymized", "ConsentRevoked")
LONG_BACKOFF = (*BACKOFF, *[timedelta(days=1)] * 6)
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


# ---------------------------------------------------------------- SSRF


NAT64 = ipaddress.ip_network("64:ff9b::/96")
BLOCKED_V6 = (ipaddress.ip_network("64:ff9b:1::/48"),  # NAT64 für lokale Netze
              ipaddress.ip_network("2002::/16"),  # 6to4
              ipaddress.ip_network("2001::/32"),  # Teredo
              ipaddress.ip_network("::/96"))  # IPv4-kompatibel (veraltet; Python führt sie als global)
DNS_TIMEOUT = 5.0
_dns = ThreadPoolExecutor(max_workers=4, thread_name_prefix="webhook-dns")  # begrenzt hängende Auflösungen


def ip_allowed(ip: str) -> bool:
    a = ipaddress.ip_address(ip)
    if isinstance(a, ipaddress.IPv6Address):
        if a.ipv4_mapped:
            a = a.ipv4_mapped
        elif a in NAT64:  # öffentliches NAT64: es zählt die eingebettete IPv4
            a = ipaddress.IPv4Address(int(a) & 0xFFFFFFFF)
        elif any(a in n for n in BLOCKED_V6):
            return False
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
    extra = webhook_extra_hosts() if extra is None else extra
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


def proxied_url(slug: str) -> str:
    """Basisadresse eines Plugin-Containers neben clubforge (Schnittstellen § 1). Zustellen darf sie erst 2d frei."""
    return f"http://plugin-{slug}:8080"


class Blocked(Exception):
    pass


_deadline = threading.local()  # Gesamtfrist der Zustellung, die dieser Thread gerade sendet


def _remaining(timeout: float | None) -> float | None:
    end = getattr(_deadline, "at", None)
    if end is None:
        return timeout
    left = end - time.monotonic()
    if left <= 0:
        raise httpcore.ReadTimeout("Gesamtfrist überschritten")
    return left if timeout is None else min(timeout, left)


class DeadlineStream(httpcore.NetworkStream):
    """Jede Lese-, Schreib- und TLS-Operation bekommt höchstens die Restzeit der Gesamtfrist (gegen Empfänger, die
    Byte für Byte tröpfeln und so jede einzelne Frist einhalten)."""

    def __init__(self, inner: httpcore.NetworkStream) -> None:
        self.inner = inner

    def read(self, max_bytes: int, timeout: float | None = None) -> bytes:
        return self.inner.read(max_bytes, _remaining(timeout))

    def write(self, buffer: bytes, timeout: float | None = None) -> None:
        self.inner.write(buffer, _remaining(timeout))

    def close(self) -> None:
        self.inner.close()

    def start_tls(self, ssl_context, server_hostname: str | None = None,
                  timeout: float | None = None) -> httpcore.NetworkStream:
        return DeadlineStream(self.inner.start_tls(ssl_context, server_hostname, _remaining(timeout)))

    def get_extra_info(self, info: str):
        return self.inner.get_extra_info(info)


def _resolve(host: str, port: int, timeout: float | None) -> list:
    """getaddrinfo mit Frist: der Resolver selbst kennt keine, und die Gesamtfrist der Zustellung soll gelten."""
    wait = DNS_TIMEOUT if timeout is None else min(timeout, DNS_TIMEOUT)
    future = _dns.submit(socket.getaddrinfo, host, port, type=socket.SOCK_STREAM)
    try:
        return future.result(timeout=wait)
    except TimeoutError:
        future.cancel()
        raise httpcore.ConnectTimeout(f"{host}: Namensauflösung zu langsam") from None
    except OSError as e:
        raise httpcore.ConnectError(f"{host}: {e}") from None


class GuardedBackend(httpcore.SyncBackend):
    """Löst den Namen selbst auf, prüft jede Adresse und verbindet zu einer geprüften (gegen DNS-Rebinding)."""

    def __init__(self, extra: frozenset[str]) -> None:
        self.extra = extra

    def connect_tcp(self, host: str, port: int, timeout: float | None = None, local_address: str | None = None,
                    socket_options=None) -> httpcore.NetworkStream:
        if f"{host.lower()}:{port}" in self.extra:
            return DeadlineStream(super().connect_tcp(host, port, _remaining(timeout), local_address, socket_options))
        infos = _resolve(host, port, _remaining(timeout))
        ips = list(dict.fromkeys(i[4][0] for i in infos))
        if not ips or not all(ip_allowed(ip) for ip in ips):
            raise Blocked(f"{host} löst auf eine nicht öffentliche Adresse auf")
        return DeadlineStream(super().connect_tcp(ips[0], port, _remaining(timeout), local_address, socket_options))


def client(extra: frozenset[str] | None = None) -> httpx.Client:
    transport = httpx.HTTPTransport(retries=0, limits=httpx.Limits(max_connections=POOL * 2))
    transport._pool._network_backend = GuardedBackend(webhook_extra_hosts() if extra is None else extra)  # noqa: SLF001
    return httpx.Client(transport=transport, timeout=TIMEOUT, follow_redirects=False, trust_env=False,
                        headers={"User-Agent": "clubforge-webhooks/1", "Accept-Encoding": "identity"})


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
    plugin_id: UUID | None = None  # Konto eines Plugins: Personen nur als Kennung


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


def _who(conn: Connection, acc: Account, member_id, *, acted: object = None) -> dict:
    """Person in der Nutzlast: für ein Dienstkonto die Mitglieds-ID, für ein Plugin seine Kennung, aber nur
    mit Zustimmung oder wenn sie das Ereignis `acted` selbst an das Plugin geschickt hat (Formular, Knopf) und das
    Kennen seither nicht beendet hat (`records.forget_me`), sonst `null`."""
    if acc.plugin_id is None:
        return {"member_id": member_id}
    return {"person": conn.execute(
        text("""SELECT CASE WHEN cf_plugin_consent(:p, :m, 'identity', false) OR (:acted AND NOT EXISTS (
                         SELECT 1 FROM domain_event r WHERE r.type = 'ConsentRevoked' AND r.aggregate_id = :m
                           AND r.payload->>'plugin_id' = CAST(:p AS text) AND r.payload->>'kind' = 'actions'
                           AND r.seq > (SELECT seq FROM domain_event WHERE id = :e)))
                       THEN cf_plugin_subject(:p, :m, false) END"""),
        {"p": acc.plugin_id, "m": member_id, "acted": acted is not None, "e": acted and acted.id}).scalar()}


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
    if acc.plugin_id is not None and restricted:
        return None  # auch Zahlen verrieten mit dem Zeitpunkt, wer es war (Schnittstellen § 8.1)
    if restricted or acc.plugin_id is not None:  # Personen für Plugins erst mit `commitments:read` (2a)
        # Teilnehmerliste nur für Verantwortliche: keine Person, nur die Zählung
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
    return {"rudel_id": ev.aggregate_id, **_who(conn, acc, ev.payload.get("member_id"))}


def _action(conn: Connection, ev, acc: Account) -> dict | None:
    p = ev.payload
    if str(p.get("account_id")) != str(acc.id):
        return None
    owner = p.get("owner_id")
    if owner and p["owner_type"] == "member" and acc.plugin_id is not None:
        owner = _who(conn, acc, owner, acted=ev if str(owner) == str(p["member_id"]) else None)["person"]
    return {"record_id": ev.aggregate_id, "namespace": p["namespace"], "type": p["type"], "key": p["key"],
            "owner_type": p["owner_type"], "owner_id": owner, "action": p["action"],
            **_who(conn, acc, p["member_id"], acted=ev)}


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


# Sagen dem Dienst, wen er löschen oder nicht mehr benutzen soll: Sie nennen eine schon vergebene Kennung auch ohne
# Zustimmung, vergeben aber nie eine
FAREWELLS = frozenset({"MemberDeactivated", "MemberAnonymized", "ConsentRevoked"})


def _known_person(conn: Connection, acc: Account, member_id) -> dict | None:
    """Kennung nur, wenn es sie schon gibt: Wen der Dienst nicht kennt, muss er auch nicht löschen."""
    s = conn.execute(text("SELECT subject FROM plugin_subject WHERE plugin_id = :p AND member_id = :m"),
                     {"p": acc.plugin_id, "m": member_id}).scalar()
    return None if s is None else {"person": s}


def _member_gone(conn: Connection, ev, acc: Account) -> dict | None:
    return _known_person(conn, acc, ev.aggregate_id)


def _consent(conn: Connection, ev, acc: Account) -> dict | None:
    p = ev.payload
    if str(p.get("plugin_id")) != str(acc.plugin_id):
        return None
    who = _known_person(conn, acc, p["member_id"])
    return None if who is None else {**who, "kind": p.get("kind"), "scope": p.get("scope")}


def _own_plugin(conn: Connection, ev, acc: Account) -> dict | None:
    if str(ev.payload.get("account_id")) != str(acc.id):
        return None
    return {k: ev.payload[k] for k in ("slug",) if k in ev.payload}


def _submitted(conn: Connection, ev, acc: Account) -> dict | None:
    """Datensatz einer Sammlung (0054): Wer ihn geschrieben oder gelöscht hat, erfährt der Dienst nur, wenn er die
    Sammlung liest und die Person ein Formular der App abgeschickt oder der Kennung zugestimmt hat."""
    p = ev.payload
    if str(p["plugin_id"]) != str(acc.plugin_id):
        return None
    reads = conn.execute(text("""SELECT v.manifest->'collections'->:c->'read' ? 'plugin'
                                 FROM plugin p JOIN plugin_version v ON v.id = p.active_version WHERE p.id = :p"""),
                         {"c": p["collection"], "p": acc.plugin_id}).scalar()
    return {"record_id": p["record_id"], "collection": p["collection"],
            **(_who(conn, acc, p["author"], acted=ev if p.get("from_form") else None) if reads else {"person": None})}


# Nur für Plugins mit Manifest, deshalb nicht in der Auswahl der Dienstkonten; `ALWAYS_SENT` ist immer abonniert
PLUGIN_CATALOG: dict[str, Entry] = {
    "MemberDeactivated": Entry(None, "Mitglied ausgetreten", _member_gone),
    "MemberAnonymized": Entry(None, "Mitglied anonymisiert, Daten löschen", _member_gone),
    "ConsentRevoked": Entry(None, "Zustimmung entzogen", _consent),
    "ExtensionSubmitted": Entry(None, "Datensatz angelegt oder geändert", _submitted),
    "ExtensionDeleted": Entry(None, "Datensatz gelöscht, eigene Kopie löschen", _submitted),
    "PluginSettingsChanged": Entry(None, "Einstellungen geändert", _own_plugin),
    "PluginUninstalled": Entry(None, "Plugin entfernt, alle Daten löschen", _own_plugin),
}


def consume(conn: Connection, ev) -> None:
    """Consumer `webhooks`: Aufträge für passende Abos anlegen (im Transaktionsrahmen des Verteilers). `ALWAYS_SENT`
    erreicht den Dienst eines Plugins auch, wenn es, sein Abo oder das Modul abgeschaltet ist: Er behält sonst Daten von
    Ausgetretenen."""
    entry, always = CATALOG.get(ev.type) or PLUGIN_CATALOG.get(ev.type), ev.type in ALWAYS_SENT
    if entry is None or not (always or integrations_on(conn)):
        return
    subs = conn.execute(
        text("""SELECT s.id, s.account_id, a.scopes, a.rudel_id, p.id AS plugin_id FROM webhook_subscription s
                JOIN service_account a ON a.id = s.account_id LEFT JOIN plugin p ON p.account_id = a.id
                WHERE :t = ANY (s.event_types) AND CASE WHEN :always THEN p.id IS NOT NULL
                                                   ELSE s.disabled_at IS NULL AND a.disabled_at IS NULL END
                ORDER BY s.id"""), {"t": ev.type, "always": always}).all()
    for s in subs:
        acc = Account(s.account_id, list(s.scopes), s.rudel_id, s.plugin_id)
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
                extra_hosts: frozenset[str] | None = None, always_only: bool = False) -> int:
    """Fällige Aufträge senden; Rückgabe: Zahl bearbeiteter Aufträge. `always_only`: Modul aus, dann nur `ALWAYS_SENT`.
    `now`, `only`, `extra_hosts`: Tests."""
    now = now or datetime.now(UTC)
    with engine.begin() as conn:
        rows = conn.execute(
            text("""WITH due AS (
                      SELECT id FROM webhook_delivery
                      WHERE status = 'pending' AND not_before <= :now AND (:all OR id = ANY(:only))
                        AND (NOT :always_only OR event_type = ANY(:always))
                      ORDER BY not_before, id LIMIT :n FOR UPDATE SKIP LOCKED)
                    UPDATE webhook_delivery d SET attempts = d.attempts + 1, not_before = :lease, updated_at = now()
                    FROM due WHERE d.id = due.id
                    RETURNING d.*"""),
            {"now": now, "lease": now + LEASE, "n": limit, "all": only is None, "only": only or [],
             "always_only": always_only, "always": sorted(ALWAYS_SENT)}).all()
    if not rows:
        return 0
    extra = webhook_extra_hosts() if extra_hosts is None else extra_hosts
    with client(extra) as http, ThreadPoolExecutor(POOL, thread_name_prefix="webhook") as pool:
        list(pool.map(lambda d: _process_safe(http, d, now, extra), rows))
    return len(rows)


def _process_safe(http: httpx.Client, d, now: datetime, extra: frozenset[str]) -> None:
    _deadline.at = time.monotonic() + TOTAL
    try:
        _process(http, d, now, extra)
    except Exception as e:  # ein Fehler bei einem Auftrag hält die anderen nicht auf
        log.exception("Webhook-Auftrag %s", d.id)
        try:  # im Zustell-Log sichtbar und durch MAX_ATTEMPTS begrenzt, statt still neu beansprucht zu werden
            _finish(d, "retry", now, error=f"{type(e).__name__}: {e}"[:200])
        except Exception:
            log.exception("Webhook-Auftrag %s: Fehler nicht gespeichert", d.id)
    finally:
        _deadline.at = None


def _rebuild(d, entry: Entry, acc: Account) -> dict | None:
    """Nutzdaten vor jedem Versuch neu: Seit dem Anlegen kann die Zustimmung entzogen oder die Gruppe privat sein.
    `None`: Dieses Konto darf das Ereignis nicht mehr sehen, oder es ist schon gelöscht."""
    with engine.begin() as conn:
        ev = conn.execute(text("""SELECT id, type, aggregate_type, aggregate_id, actor_id, payload FROM domain_event
                                  WHERE id = :e"""), {"e": d.event_id}).one_or_none()
        data = entry.build(conn, ev, acc) if ev else None
        if data is None:
            return None
        payload = json.loads(dumps({**d.payload, "data": data}))
        if payload != d.payload:  # das Zustell-Log zeigt, was hinausging
            conn.execute(text("UPDATE webhook_delivery SET payload = CAST(:p AS jsonb) WHERE id = :i"),
                         {"p": dumps(payload), "i": d.id})
    return payload


def _process(http: httpx.Client, d, now: datetime, extra: frozenset[str]) -> None:
    with engine.begin() as conn:
        sub = conn.execute(text("""SELECT s.url, s.secret_enc, s.disabled_at, s.event_types, a.id AS account_id,
                                          a.scopes, a.rudel_id, a.disabled_at AS account_disabled, p.id AS plugin_id
                                   FROM webhook_subscription s JOIN service_account a ON a.id = s.account_id
                                   LEFT JOIN plugin p ON p.account_id = a.id
                                   WHERE s.id = :s"""), {"s": d.subscription_id}).one_or_none()
    # vor jeder Zustellung erneut: Abo und Konto da, Ereignisart noch abonniert, Recht noch vorhanden
    always = sub is not None and sub.plugin_id is not None and d.event_type in ALWAYS_SENT
    if sub is None or (not always and (sub.disabled_at is not None or sub.account_disabled is not None)):
        return _finish(d, "cancelled", now, reason="disabled")
    if not always and d.event_type not in sub.event_types:
        return _finish(d, "cancelled", now, reason="unsubscribed")
    entry = CATALOG.get(d.event_type)
    if entry is None and sub.plugin_id is not None:
        entry = PLUGIN_CATALOG.get(d.event_type)
    if entry is None or (entry.scope is not None and entry.scope not in sub.scopes):
        return _finish(d, "cancelled", now, reason="missing_scope")
    reason = url_problem(sub.url, extra)
    if reason:
        return _finish(d, "failed", now, reason="url_blocked", error=reason)
    payload = d.payload
    if sub.plugin_id is not None and "person" in payload["data"] and d.event_type not in FAREWELLS:
        payload = _rebuild(d, entry, Account(sub.account_id, list(sub.scopes), sub.rudel_id, sub.plugin_id))
        if payload is None:
            return _finish(d, "cancelled", now, reason="no_longer_allowed")
    body = dumps({**payload, "delivery_id": str(d.id), "created_at": d.created_at.astimezone(UTC).isoformat()})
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
                if time.monotonic() >= (_deadline.at or float("inf")):  # Gesamtfrist auch zwischen den Teilen
                    raise httpx.ReadTimeout("Gesamtfrist überschritten")
            code, text_ = r.status_code, got[:200].decode(errors="replace").strip()
    except Blocked as e:
        return _finish(d, "failed", now, reason="url_blocked", error=str(e)[:200])
    except httpx.HTTPError as e:
        if _deadline.at is not None and time.monotonic() >= _deadline.at - 0.1:  # Lese-Frist = Restzeit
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
    long = d.event_type in DELETIONS
    if status == "retry":
        plan, most = (LONG_BACKOFF, len(LONG_BACKOFF) + 1) if long else (BACKOFF, MAX_ATTEMPTS)
        if d.attempts >= most:
            status, reason = "failed", "max_attempts"
        else:
            status, not_before = "pending", now + plan[min(d.attempts - 1, len(plan) - 1)]
    with engine.begin() as conn:
        conn.execute(text("""UPDATE webhook_delivery SET status = :s, reason = :r, last_error = :e, last_status = :c,
                               not_before = :nb, sent_at = CASE WHEN :s = 'sent' THEN :now END, updated_at = now()
                             WHERE id = :id"""),
                     {"s": status, "r": reason, "e": error, "c": status_code, "nb": not_before, "now": now, "id": d.id})
        if status == "sent":
            conn.execute(text("UPDATE webhook_subscription SET failures = 0 WHERE id = :s AND failures > 0"),
                         {"s": d.subscription_id})
        elif status not in ("suppressed", "cancelled") and not long:  # viele Löschungen auf einmal schalten nichts ab
            n = conn.execute(text("""UPDATE webhook_subscription SET failures = failures + 1, updated_at = now()
                                     WHERE id = :s RETURNING failures"""), {"s": d.subscription_id}).scalar()
            if n is not None and n >= DISABLE_AFTER:
                conn.execute(text("""UPDATE webhook_subscription SET disabled_at = now(), updated_at = now(),
                                       disabled_reason = :r WHERE id = :s AND disabled_at IS NULL"""),
                             {"s": d.subscription_id, "r": f"{n} Fehlversuche in Folge"})
                log.warning("Webhook %s nach %d Fehlversuchen abgeschaltet", d.subscription_id, n)


def deliver_once() -> int:
    with engine.connect() as conn:
        on = integrations_on(conn)
    n = deliver_due(always_only=not on)
    if n:
        log.info("%d Webhook-Aufträge bearbeitet", n)
    return n


def housekeeping(conn: Connection, now: datetime) -> None:
    """Zustell-Log 30 Tage aufheben."""
    conn.execute(text("DELETE FROM webhook_delivery WHERE status <> 'pending' AND created_at < :t"),
                 {"t": now - timedelta(days=30)})
