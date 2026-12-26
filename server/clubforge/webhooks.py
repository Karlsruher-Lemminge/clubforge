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
  `X-Clubforge-Event` und `X-Clubforge-Delivery`. Prüfen: docs/api/webhooks.md.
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
from .config import plugin_internal_hosts, settings, webhook_extra_hosts
from .db import engine
from .ids import stable
from .netguard import Blocked
from .plugins.scopes import ALWAYS_SENT

log = logging.getLogger("clubforge.webhooks")

LEASE = timedelta(minutes=5)
BACKOFF = (timedelta(minutes=1), timedelta(minutes=5), timedelta(minutes=30), timedelta(hours=2), timedelta(hours=6),
           timedelta(hours=12))
MAX_ATTEMPTS = 7
TEST = "WebhookTest"  # von Hand ausgelöst, ohne Ereignis und ohne Recht; steht deshalb nicht im Katalog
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


# ---------------------------------------------------------------- SSRF (netguard.py)


def url_problem(url: str, extra: frozenset[str] | None = None) -> str | None:
    """Grund, warum das Ziel nicht erlaubt ist, oder None (`netguard.url_problem` mit den Testzielen der Webhooks)."""
    return netguard.url_problem(url, webhook_extra_hosts() if extra is None else extra)


def proxied_url(slug: str) -> str:
    """Basisadresse eines Plugin-Containers neben clubforge (Schnittstellen § 1). Zugestellt wird nur, wenn
    deploy/plugin.sh ihn eingerichtet hat, und nur für das Abo des Plugins selbst (`_process`)."""
    return f"http://plugin-{slug}:8080"


def client(extra: frozenset[str] | None = None) -> httpx.Client:
    return netguard.client("clubforge-webhooks/1", TIMEOUT,
                           (webhook_extra_hosts() if extra is None else extra) | plugin_internal_hosts(),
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
    mit Zustimmung oder wenn sie das Ereignis `acted` selbst an das Plugin geschickt hat (Formular, Knopf) und seither
    nichts davon zurückgenommen hat, sonst `null`. Zurückgenommen heißt `records.forget_me`, `identity` entzogen oder
    alles entzogen: Daraufhin löscht der Dienst sie und legte sie mit einer Wiederholung sonst neu an. Ohne Freigabe
    für das Plugin immer `null`, auch bei einer App-Sperre und in der Bedenkzeit (`cf_may_use`)."""
    if acc.plugin_id is None:
        return {"member_id": member_id}
    return {"person": conn.execute(
        text("""SELECT CASE WHEN cf_plugin_consent(:p, :m, 'identity', false) OR (:acted
                         AND cf_may_use('plugin', :p, :m) AND NOT EXISTS (
                         SELECT 1 FROM domain_event r WHERE r.type = 'ConsentRevoked' AND r.aggregate_id = :m
                           AND r.payload->>'plugin_id' = CAST(:p AS text) AND (r.payload->>'kind' = 'actions'
                             OR (r.payload->>'scope' IS NULL AND r.payload->>'kind' IS DISTINCT FROM 'act'))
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


def _build(entry: "Entry", conn: Connection, ev, acc: Account) -> dict | None:
    """Nutzdaten; `by_self` an Folgen eines eigenen Schreibzugriffs (`events:write`), sonst antwortete der Dienst
    endlos auf sich selbst."""
    data = entry.build(conn, ev, acc)
    own = ev.payload.get("via") or {}
    if data is not None and own.get("kind") == "service" and own.get("id") == str(acc.id):
        return {**data, "by_self": True}
    return data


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


def _member_listed(conn: Connection, ev, acc: Account) -> dict | None:
    """Wie `cf_integration_members`: Ein auf eine Gruppe beschränktes Konto erfährt nur von deren Mitgliedern."""
    ok = conn.execute(
        text("""SELECT 1 FROM member m WHERE m.id = :m AND (m.listed OR :gone) AND (CAST(:r AS uuid) IS NULL OR EXISTS (
                  SELECT 1 FROM rudel_membership rm JOIN rudel r ON r.id = rm.rudel_id
                  WHERE rm.member_id = m.id AND r.id = :r AND r.visibility <> 'private'))"""),
        {"m": ev.aggregate_id, "r": acc.rudel_id, "gone": ev.type == "MemberUnlisted"}).first()
    return {"member_id": ev.aggregate_id} if ok else None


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
# Was ein Dienstkonto abonniert. Die Mitgliederliste nicht für Plugins: Sie kennen Personen erst mit deren Zustimmung,
# und vom Austritt erfahren sie über `MemberDeactivated`
ACCOUNT_CATALOG: dict[str, Entry] = {
    **CATALOG,
    "MemberListed": Entry("members:read", "Mitglied neu in der Mitgliederliste", _member_listed),
    "MemberUnlisted": Entry("members:read", "Mitglied nicht mehr in der Mitgliederliste", _member_listed),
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


def _scheduled(conn: Connection, ev, acc: Account) -> dict | None:
    if str(ev.payload.get("account_id")) != str(acc.id):
        return None
    return {k: ev.payload[k] for k in ("slug", "schedule", "due_at")}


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


def _mentioned(conn: Connection, ev, acc: Account) -> dict | None:
    """Nur IDs: Den Text holt der Dienst ab (`GET /plugin/messages/{id}`), solange die Nachricht noch dasteht."""
    if str(ev.payload["plugin_id"]) != str(acc.plugin_id):
        return None
    m = conn.execute(text("""SELECT m.id, m.conversation_id, c.rudel_id FROM message m
                             JOIN conversation c ON c.id = m.conversation_id
                             WHERE m.id = :m AND m.deleted_at IS NULL AND m.moderation_state = 'none'
                               AND (m.expires_at IS NULL OR m.expires_at > now())
                               AND c.rudel_id = ANY (cf_plugin_groups(:p))"""),
                     {"m": ev.aggregate_id, "p": acc.plugin_id}).one_or_none()
    return None if m is None else {"message_id": m.id, "conversation_id": m.conversation_id, "rudel_id": m.rudel_id,
                                   **_who(conn, acc, ev.actor_id, acted=ev)}


# Nur für Plugins mit Manifest, deshalb nicht in der Auswahl der Dienstkonten; `ALWAYS_SENT` ist immer abonniert
PLUGIN_CATALOG: dict[str, Entry] = {
    "MemberDeactivated": Entry(None, "Mitglied ausgetreten", _member_gone),
    "MemberAnonymized": Entry(None, "Mitglied anonymisiert, Daten löschen", _member_gone),
    "ConsentRevoked": Entry(None, "Zustimmung entzogen", _consent),
    "ExtensionSubmitted": Entry(None, "Datensatz angelegt oder geändert", _submitted),
    "ExtensionDeleted": Entry(None, "Datensatz gelöscht, eigene Kopie löschen", _submitted),
    "BotMentioned": Entry("chat:mentions", "Plugin im Chat angesprochen", _mentioned),
    "PluginSettingsChanged": Entry(None, "Einstellungen geändert", _own_plugin),
    "PluginScheduled": Entry(None, "Feste Zeit aus dem Zeitplan", _scheduled),
    "PluginUninstalled": Entry(None, "Plugin entfernt, alle Daten löschen", _own_plugin),
}


def _message(ev, data: dict) -> str:
    # Millisekunden wie in `id` (UUIDv7): Der Zeitpunkt verrät nichts, was nicht schon dort steht
    return dumps({"id": str(ev.id), "type": ev.type, "data": data,
                  "occurred_at": ev.occurred_at.astimezone(UTC).isoformat(timespec="milliseconds")})


def _drop_changes(conn: Connection, where: str, p: dict | None = None) -> None:
    """Änderungslisten der Konten `where` abbrechen: Wer danach mit seinem alten Cursor kommt, erfährt von der Lücke."""
    conn.execute(text(f"""WITH a AS (SELECT id FROM service_account WHERE changes_at IS NOT NULL AND {where}),
                               d AS (DELETE FROM service_change c USING a WHERE c.account_id = a.id
                                     RETURNING c.account_id, c.seq)
                          UPDATE service_account s SET changes_at = NULL, changes_dropped = greatest(
                            s.changes_dropped, coalesce((SELECT max(seq) FROM d WHERE d.account_id = s.id), 0))
                          FROM a WHERE s.id = a.id"""), p or {})


def _record_changes(conn: Connection, ev) -> None:
    """Für `GET /changes` mitschreiben, was ein Webhook gemeldet hätte. Auch für abgeschaltete Konten, damit nach dem
    Einschalten nichts fehlt; nicht für Plugins, deren Personen von der Zustimmung beim Senden abhängen."""
    entry = ACCOUNT_CATALOG.get(ev.type)
    if entry is None:
        return
    for a in conn.execute(text("""SELECT id, scopes, rudel_id FROM service_account a WHERE changes_at IS NOT NULL
                                    AND NOT EXISTS (SELECT 1 FROM plugin p WHERE p.account_id = a.id)
                                  ORDER BY id""")).all():
        if entry.scope is not None and entry.scope not in a.scopes:
            continue
        data = _build(entry, conn, ev, Account(a.id, list(a.scopes), a.rudel_id))
        if data is not None:
            conn.execute(text("""INSERT INTO service_change (account_id, event_id, event_type, payload)
                                 VALUES (:a, :e, :t, CAST(:p AS jsonb))
                                 ON CONFLICT (account_id, event_id) DO NOTHING"""),
                         {"a": a.id, "e": ev.id, "t": ev.type, "p": _message(ev, data)})


def consume(conn: Connection, ev) -> None:
    """Consumer `webhooks`: Aufträge für passende Abos anlegen (im Transaktionsrahmen des Verteilers). `ALWAYS_SENT`
    erreicht den Dienst eines Plugins auch, wenn es, sein Abo oder das Modul abgeschaltet ist: Er behält sonst Daten von
    Ausgetretenen."""
    on = integrations_on(conn)
    if on:
        _record_changes(conn, ev)
    else:
        _drop_changes(conn, "true")
    entry, always = ACCOUNT_CATALOG.get(ev.type) or PLUGIN_CATALOG.get(ev.type), ev.type in ALWAYS_SENT
    if entry is None or not (always or on):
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
        data = _build(entry, conn, ev, acc)
        if data is None:
            continue
        conn.execute(
            text("""INSERT INTO webhook_delivery (id, subscription_id, account_id, event_id, event_type, payload)
                    VALUES (:id, :s, :a, :e, :t, CAST(:p AS jsonb))
                    ON CONFLICT (subscription_id, event_id) DO NOTHING"""),
            {"id": stable("webhook_delivery", s.id, ev.id), "s": s.id, "a": s.account_id, "e": ev.id, "t": ev.type,
             "p": _message(ev, data)})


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


def _rebuild(d, entry: Entry, acc: Account) -> dict | None:
    """Nutzdaten vor jedem Versuch neu: Seit dem Anlegen kann die Zustimmung entzogen oder die Gruppe privat sein.
    `None`: Dieses Konto darf das Ereignis nicht mehr sehen, oder es ist schon gelöscht."""
    with engine.begin() as conn:
        ev = conn.execute(text("""SELECT id, type, aggregate_type, aggregate_id, actor_id, payload FROM domain_event
                                  WHERE id = :e"""), {"e": d.event_id}).one_or_none()
        data = _build(entry, conn, ev, acc) if ev else None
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
    test = d.event_type == TEST
    if not always and not test and d.event_type not in sub.event_types:
        return _finish(d, "cancelled", now, reason="unsubscribed")
    entry = ACCOUNT_CATALOG.get(d.event_type)
    if entry is None and sub.plugin_id is not None:
        entry = PLUGIN_CATALOG.get(d.event_type)
    if not test and (entry is None or (entry.scope is not None and entry.scope not in sub.scopes)):
        return _finish(d, "cancelled", now, reason="missing_scope")
    # Nur das Abo eines Plugins darf zu seinem Container; ein Abo von Hand (integrations.create_webhook) nie
    inside = plugin_internal_hosts() if sub.plugin_id is not None else frozenset()
    reason = url_problem(sub.url, extra | inside)
    if reason:
        return _finish(d, "failed", now, reason="url_blocked", error=reason)
    payload = d.payload
    if entry is not None and (d.again or (sub.plugin_id is not None and "person" in payload["data"]
                                          and d.event_type not in FAREWELLS)):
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
    """Ergebnis eines Versuchs. Ist der Auftrag inzwischen entschieden (Dienst gewechselt, Plugin entfernt, nach dem
    Lease anderswo zugestellt), bleibt es dabei, und das Abo zählt keinen Fehler."""
    not_before = d.not_before
    long = d.event_type in DELETIONS
    if status == "retry":
        plan, most = (LONG_BACKOFF, len(LONG_BACKOFF) + 1) if long else (BACKOFF, MAX_ATTEMPTS)
        if d.attempts >= most:
            status, reason = "failed", "max_attempts"
        else:
            status, not_before = "pending", now + plan[min(d.attempts - 1, len(plan) - 1)]
    with engine.begin() as conn:
        if not conn.execute(
                text("""UPDATE webhook_delivery SET status = :s, reason = :r, last_error = :e, last_status = :c,
                          not_before = :nb, sent_at = CASE WHEN :s = 'sent' THEN :now END, updated_at = now()
                        WHERE id = :id AND status = 'pending'"""),
                {"s": status, "r": reason, "e": error, "c": status_code, "nb": not_before, "now": now,
                 "id": d.id}).rowcount:
            return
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
    """Zustell-Log und Änderungslisten 30 Tage aufheben; wer so lange nicht abruft, bekommt keine Liste mehr."""
    old = now - timedelta(days=30)
    _drop_changes(conn, "changes_at < :t", {"t": old})
    conn.execute(text("""WITH d AS (DELETE FROM service_change WHERE created_at < :t RETURNING account_id, seq),
                              m AS (SELECT account_id, max(seq) AS seq FROM d GROUP BY account_id)
                         UPDATE service_account s SET changes_dropped = greatest(s.changes_dropped, m.seq)
                         FROM m WHERE m.account_id = s.id"""), {"t": old})
    conn.execute(text("DELETE FROM webhook_delivery WHERE status <> 'pending' AND created_at < :t"),
                 {"t": now - timedelta(days=30)})
