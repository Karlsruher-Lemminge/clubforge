"""Google-Kalender-Abgleich (SPEC.md F-CAL-02, § 8.3) als optionales Modul `gcal`: Termine gehen in eine Richtung
(App → Google) in die Kalender des Vereins-Workspace: Vereinstermine in einen gemeinsamen Kalender, Termine offener
Rudel nur in ausdrücklich zugeordnete Kalender je Rudel oder Abteilung. Ohne Konfiguration (oder abgeschaltet) passiert
nichts.

- Was übertragen wird (`resolve_targets`): Termine mit Sichtbarkeit „Verein“ in den gemeinsamen Kalender, Termine
  offener Rudel in den Kalender des Rudels, sonst seiner Abteilung, sonst nirgends (in der App sehen sie nur
  Mitglieder). Rudel „auf Anfrage“, private Rudel und private Termine nie (AK1). Angelegt und geändert wird nur im
  Sync-Fenster (ältere bleiben in Google, wie sie sind); was nicht mehr dazugehört, wird immer gelöscht (`plan`).
- Inhalt (`payload`): Titel (abgesagt mit „ABGESAGT: “ davor), Zeit mit Zeitzone bzw. ganztägig, Ort, gekürzte
  Beschreibung mit Link zur App und dem Hinweis, dass Änderungen in Google überschrieben werden. Keine Namen (AK3).
- Idempotent über `gcal_mapping`: die Google-ID ist die Einzeltermin-ID in Hex (gültige base32hex-Zeichen); Anlegen
  mit dieser ID, bei 409 ersetzen. Unveränderte Inhalte (Hash) werden übersprungen, außer beim täglichen vollen
  Abgleich, der Änderungen in Google zurücksetzt (AK4). Ziele, die wegfallen, werden in Google gelöscht.
- Auslöser: Consumer `gcal` auf die Termin- und Rudel-Ereignisse legt Einzeltermine in `gcal_queue`; `gcal_once` im
  eigenen Faden des Workers (`loop`) arbeitet sie ab (binnen einer Minute, AK2), mit Wiederholung und Fehlertext in der
  Konfiguration. Google wird nie innerhalb einer Datenbank-Transaktion gerufen. Ist Google oder der Zugang gestört
  (`GcalUnavailable`), bricht der Durchlauf ab und die ganze Warteschlange wartet.
- Aufräumen: „Alles aus Google entfernen“ (`request_purge`, `purge_once`) schaltet ab und löscht alle Zuordnungen in
  Google.
- Modul `gcal` (Verwaltung › Module, standardmäßig aus): Aus heißt Verwaltung 403 `module_disabled`, der Consumer merkt
  nichts vor und der Faden gleicht nicht ab (`Config.usable`). Ein schon angefordertes Aufräumen läuft zu Ende;
  Termine, die schon in Google stehen, bleiben dort, bis jemand aufräumt.
- Zugang: ein Service Account mit Schreibrecht auf die Kalender (keine domänenweite Delegation). Sein JSON liegt mit
  CF_SECRET_KEY verschlüsselt in `gcal_config` (wie die iCal-Tokens): Admins richten es in der App ein, ohne Zugang zum
  Server; die API gibt es nie wieder heraus. Eigener schlanker Client: JWT (RS256) gegen den Token-Endpunkt, dann die
  Calendar-API v3 über httpx. Token- und API-Adresse sind fest; nur Tests setzen eigene.
"""

import hashlib
import json
import logging
import time
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any
from urllib.parse import quote
from uuid import UUID

import httpx
import jwt
from cryptography.fernet import Fernet
from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict, StringConstraints, model_validator
from sqlalchemy import Connection, text

from . import audit, authz, club_config, meeting
from .auth import CurrentPrincipal
from .config import settings
from .db import engine, tx
from .errors import Problem, say_group
from .ids import stable
from .recurrence import day_range

log = logging.getLogger("clubforge.gcal")

SCOPE = "https://www.googleapis.com/auth/calendar.events"
TOKEN_URL = "https://oauth2.googleapis.com/token"
API_BASE = "https://www.googleapis.com/calendar/v3"
CONFIG_ID = stable("gcal_config")
NOTICE = "Wird automatisch aus der Vereins-App übertragen; Änderungen hier werden beim nächsten Abgleich überschrieben."
PREFIX_CANCELLED = "ABGESAGT: "
DESCRIPTION_MAX = 1500
BATCH = 50
BACKOFF = (timedelta(minutes=1), timedelta(minutes=5), timedelta(minutes=30), timedelta(hours=2))
FULL_SYNC_EVERY = timedelta(hours=24)
TIMEOUT = httpx.Timeout(15.0, connect=5.0)

EVENT_TYPES = {"EventCreated", "EventUpdated", "EventSplit", "SeriesEnded", "EventDeleted", "OccurrencesAdded",
               "EventLocationChanged"}
OCCURRENCE_TYPES = {"OccurrenceChanged", "OccurrenceRescheduled", "OccurrenceCancelled", "OccurrenceUncancelled",
                    "OccurrenceDeleted"}
RUDEL_TYPES = {"RudelUpdated", "RudelVisibilityChanged", "RudelArchived"}


class GcalError(Exception):
    """Google hat abgelehnt oder ist nicht erreichbar; der Auftrag wird wiederholt."""


class GcalUnavailable(GcalError):
    """Google oder der Zugang ist gerade nicht nutzbar (Netz, Token, 5xx, 429): betrifft alle Aufträge, deshalb bricht
    der Durchlauf ab und die ganze Warteschlange wartet (statt jeden Termin einzeln scheitern zu lassen)."""


# ---------------------------------------------------------------- Konfiguration


def _fernet() -> Fernet:
    return Fernet(settings.secret_key.encode())


def parse_service_account(raw: str) -> dict:
    """Service-Account-JSON prüfen; zurück nur, was der Client braucht."""
    try:
        sa = json.loads(raw)
    except ValueError:
        raise ValueError("Kein gültiges JSON") from None
    if not isinstance(sa, dict) or sa.get("type") != "service_account":
        raise ValueError("Kein Service-Account-Schlüssel (type = service_account fehlt)")
    email, key = sa.get("client_email"), sa.get("private_key")
    if not isinstance(email, str) or "@" not in email or not isinstance(key, str) or "PRIVATE KEY" not in key:
        raise ValueError("client_email oder private_key fehlt")
    return {"client_email": email, "private_key": key, "private_key_id": sa.get("private_key_id")}


def encrypt_sa(sa: dict) -> str:
    return _fernet().encrypt(json.dumps(sa).encode()).decode()


@dataclass
class Config:
    enabled: bool
    sa: dict | None
    default_calendar_id: str | None
    by_rudel: dict[UUID, str] = field(default_factory=dict)
    by_department: dict[UUID, str] = field(default_factory=dict)
    meeting_links: bool = False
    module: bool = True  # Schalter der Verwaltung (Modul `gcal`)

    @property
    def usable(self) -> bool:
        return self.module and self.enabled and self.sa is not None


def module_on(conn: Connection) -> bool:
    """Modul `gcal` (Verwaltung › Module, `club_config.DEFAULT_OFF`: Standard aus)."""
    return club_config.modules(club_config.load(conn))["gcal"]


def load_config(conn: Connection) -> Config | None:
    row = conn.execute(text("SELECT * FROM gcal_config WHERE id = :i"), {"i": CONFIG_ID}).one_or_none()
    if row is None:
        return None
    sa = json.loads(_fernet().decrypt(row.service_account_enc.encode())) if row.service_account_enc else None
    cfg = Config(row.enabled, sa, row.default_calendar_id, module=module_on(conn), meeting_links=row.meeting_links)
    for t in conn.execute(text("SELECT rudel_id, department_id, calendar_id FROM gcal_target")):
        if t.rudel_id:
            cfg.by_rudel[t.rudel_id] = t.calendar_id
        else:
            cfg.by_department[t.department_id] = t.calendar_id
    return cfg


# ---------------------------------------------------------------- Client


class Client:
    """Calendar-API v3 mit Service Account (JWT-Bearer-Grant, RFC 7523). `token_url`/`api_base`: nur Tests."""

    scope = SCOPE  # die Google-Gruppen nehmen denselben Ablauf mit eigenem Recht

    def __init__(self, sa: dict, token_url: str = TOKEN_URL, api_base: str = API_BASE,
                 http: httpx.Client | None = None) -> None:
        self.sa, self.token_url, self.api_base = sa, token_url, api_base.rstrip("/")
        self.http = http or httpx.Client(timeout=TIMEOUT, trust_env=False, follow_redirects=False)
        self._token: tuple[str, float] | None = None

    def close(self) -> None:
        self.http.close()

    def token(self) -> str:
        if self._token and self._token[1] > time.time() + 60:
            return self._token[0]
        now = int(time.time())
        assertion = jwt.encode({"iss": self.sa["client_email"], "scope": self.scope, "aud": self.token_url, "iat": now,
                                "exp": now + 3600}, self.sa["private_key"], algorithm="RS256",
                               headers={"kid": self.sa["private_key_id"]} if self.sa.get("private_key_id") else None)
        try:
            r = self.http.post(self.token_url, data={"grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer",
                                                     "assertion": assertion})
        except httpx.HTTPError as e:
            raise GcalUnavailable(f"Token: {type(e).__name__}") from e
        if r.status_code != 200:
            raise GcalUnavailable(f"Token: HTTP {r.status_code} {r.text[:200]}")
        body = r.json()
        self._token = (body["access_token"], time.time() + int(body.get("expires_in", 3600)))
        return self._token[0]

    def _call(self, method: str, path: str, body: dict | None = None) -> httpx.Response:
        for attempt in (1, 2):
            try:
                r = self.http.request(method, self.api_base + path, json=body,
                                      headers={"Authorization": f"Bearer {self.token()}"})
            except httpx.HTTPError as e:
                raise GcalUnavailable(f"{method} {path}: {type(e).__name__}") from e
            if r.status_code == 401 and attempt == 1:
                self._token = None  # abgelaufen oder widerrufen: einmal neu holen
                continue
            return r
        return r

    @staticmethod
    def _events(calendar_id: str) -> str:
        return f"/calendars/{quote(calendar_id, safe='')}/events"

    def upsert(self, calendar_id: str, event_id: str, body: dict, exists: bool) -> None:
        """Ersetzen, falls bekannt; sonst mit fester ID anlegen (bei 409 gibt es sie schon: ersetzen)."""
        path = self._events(calendar_id)
        if exists:
            r = self._call("PUT", f"{path}/{event_id}", body)
            if r.status_code not in (404, 410):
                return self._check(r, "PUT")
        r = self._call("POST", path, {**body, "id": event_id})
        if r.status_code == 409:
            r = self._call("PUT", f"{path}/{event_id}", body)
        self._check(r, "POST")

    def delete(self, calendar_id: str, event_id: str) -> None:
        r = self._call("DELETE", f"{self._events(calendar_id)}/{event_id}")
        if r.status_code not in (404, 410):
            self._check(r, "DELETE")

    @staticmethod
    def _check(r: httpx.Response, what: str) -> None:
        if not 200 <= r.status_code < 300:
            kind = GcalUnavailable if r.status_code >= 500 or r.status_code == 429 else GcalError
            raise kind(f"{what}: HTTP {r.status_code} {r.text[:200]}")


# ---------------------------------------------------------------- Ziele und Inhalt


def resolve_targets(visibility: str, rudel: list[tuple[UUID, str, UUID | None]], cfg: Config) -> set[str]:
    """Kalender eines Termins: Verein → gemeinsamer; offene Rudel → der zugeordnete Kalender des Rudels, sonst der
    seiner Abteilung, sonst keiner (in der App sehen Rudel-Termine nur Mitglieder; nie automatisch in den gemeinsamen).
    `rudel`: (ID, Sichtbarkeit, Abteilung) der Rudel des Termins. Private Termine und nicht offene Rudel: keiner."""
    if visibility == "club":
        return {cfg.default_calendar_id} if cfg.default_calendar_id else set()
    if visibility != "rudel":
        return set()
    out: set[str] = set()
    for rid, vis, dep in rudel:
        if vis != "open":
            continue
        cal = cfg.by_rudel.get(rid) or (cfg.by_department.get(dep) if dep else None)
        if cal:
            out.add(cal)
    return out


def payload(o: Any, links: bool = False) -> dict:
    """`links`: ob der Link eines Videotreffens in den Kalender darf"""
    title = (PREFIX_CANCELLED if o.cancelled_at else "") + o.title
    desc = (o.description or "").strip()
    if len(desc) > DESCRIPTION_MAX:
        desc = desc[:DESCRIPTION_MAX].rstrip() + " …"
    link = f"{settings.public_url}/events/{o.id}"
    video, place = meeting.split(o.meeting, o.location)
    video_text = None if not video else "\n".join(meeting.lines(video)) if links else "Videotreffen, Link in der App"
    reason = f"Abgesagt: {o.cancel_reason}" if o.cancelled_at and o.cancel_reason else None
    parts = [p for p in (desc, video_text, reason, f"In der App: {link}", NOTICE) if p]
    if o.all_day:
        start, end = ({"date": d.isoformat()} for d in day_range(o.start_at, o.end_at, o.tzid))
    else:
        start = {"dateTime": o.start_at.astimezone(UTC).isoformat(), "timeZone": o.tzid}
        end = {"dateTime": o.end_at.astimezone(UTC).isoformat(), "timeZone": o.tzid}
    body = {"summary": title[:300], "description": "\n\n".join(parts), "start": start, "end": end,
            "status": "confirmed", "source": {"title": "Vereins-App", "url": link},
            "extendedProperties": {"private": {"clubforge_occurrence": str(o.id)}}}
    if place or (video and links):
        body["location"] = (place or video["url"])[:500]
    return body


def google_id(occurrence_id: UUID) -> str:
    return occurrence_id.hex


def _hash(body: dict) -> str:
    return hashlib.sha256(json.dumps(body, sort_keys=True).encode()).hexdigest()


@dataclass
class Plan:
    """Was für einen Einzeltermin in Google zu tun ist (aus der Datenbank gelesen, noch nichts gesendet)."""

    occurrence_id: UUID
    event_id: UUID | None = None
    body: dict | None = None
    digest: str | None = None
    delete: list[tuple[UUID, str, str]] = field(default_factory=list)  # (Zuordnung, Kalender, Google-ID)
    upsert: list[tuple[str, str, bool]] = field(default_factory=list)  # (Kalender, Google-ID, schon da)


def plan(conn: Connection, cfg: Config, occurrence_id: UUID, force: bool = False) -> Plan:
    """Erst das Ziel bestimmen; was nicht mehr dazugehört, wird immer gelöscht (auch außerhalb des Sync-Fensters),
    angelegt und geändert nur im Fenster (ältere bleiben in Google, wie sie sind)."""
    o = conn.execute(text("""
        SELECT o.id, o.event_id, o.start_at, o.end_at, o.cancelled_at, o.cancel_reason, o.in_window,
               coalesce(o.title_override, e.title) AS title, coalesce(o.description_override, e.description)
                 AS description, coalesce(o.location_override, e.location) AS location,
               coalesce(o.meeting_override, e.meeting) AS meeting, e.all_day, e.tzid,
               e.visibility, e.deleted_at
        FROM occurrence o JOIN event e ON e.id = o.event_id WHERE o.id = :o"""), {"o": occurrence_id}).one_or_none()
    desired: set[str] = set()
    if o is not None and o.deleted_at is None:
        rudel = conn.execute(text("""SELECT r.id, r.visibility, r.department_id FROM event_rudel er
                                     JOIN rudel r ON r.id = er.rudel_id
                                     WHERE er.event_id = :e AND r.archived_at IS NULL"""), {"e": o.event_id}).all()
        desired = resolve_targets(o.visibility, [(r.id, r.visibility, r.department_id) for r in rudel], cfg)
    existing = {m.calendar_id: m for m in conn.execute(
        text("SELECT * FROM gcal_mapping WHERE occurrence_id = :o"), {"o": occurrence_id})}
    p = Plan(occurrence_id, delete=[(existing[c].id, c, existing[c].google_event_id)
                                    for c in sorted(set(existing) - desired)])
    if not desired or not o.in_window:
        return p
    p.event_id, p.body = o.event_id, payload(o, cfg.meeting_links)
    p.digest = _hash(p.body)
    for cal in sorted(desired):
        m = existing.get(cal)
        if m is None or m.content_hash != p.digest or force:
            p.upsert.append((cal, m.google_event_id if m else google_id(o.id), m is not None))
    return p


def sync_occurrence(client: Client, cfg: Config, occurrence_id: UUID, force: bool = False) -> int:
    """Einen Einzeltermin abgleichen; Rückgabe: Zahl der Aufrufe bei Google. Google wird nie innerhalb einer
    Datenbank-Transaktion gerufen: lesen, Transaktion schließen, senden, Ergebnis je Aufruf in einer neuen schreiben."""
    with engine.begin() as conn:
        p = plan(conn, cfg, occurrence_id, force)
    for mid, cal, gid in p.delete:
        client.delete(cal, gid)
        with engine.begin() as conn:
            conn.execute(text("DELETE FROM gcal_mapping WHERE id = :i"), {"i": mid})
    for cal, gid, exists in p.upsert:
        if not exists:
            # Vor dem Senden: Geht die Antwort verloren und wird der Termin dann privat, muss er sich löschen lassen
            with engine.begin() as conn:
                conn.execute(text("""
                    INSERT INTO gcal_mapping (id, occurrence_id, event_id, calendar_id, google_event_id)
                    VALUES (:id, :o, :e, :c, :g) ON CONFLICT (occurrence_id, calendar_id) DO NOTHING"""),
                    {"id": stable("gcal_mapping", p.occurrence_id, cal), "o": p.occurrence_id, "e": p.event_id,
                     "c": cal, "g": gid})
        try:
            client.upsert(cal, gid, p.body, exists=exists)
        except GcalUnavailable:
            raise  # vielleicht angekommen: Zuordnung behalten
        except GcalError:
            if not exists:  # abgelehnt, dort steht nichts: sonst hinge ein Kalenderwechsel am Löschen im alten Kalender
                with engine.begin() as conn:
                    conn.execute(text("DELETE FROM gcal_mapping WHERE id = :i AND synced_at IS NULL"),
                                 {"i": stable("gcal_mapping", p.occurrence_id, cal)})
            raise
        with engine.begin() as conn:
            conn.execute(text("""
                INSERT INTO gcal_mapping (id, occurrence_id, event_id, calendar_id, google_event_id, content_hash,
                                          synced_at)
                VALUES (:id, :o, :e, :c, :g, :h, now())
                ON CONFLICT (occurrence_id, calendar_id) DO UPDATE SET content_hash = excluded.content_hash,
                  event_id = excluded.event_id, synced_at = now(), updated_at = now()"""),
                {"id": stable("gcal_mapping", p.occurrence_id, cal), "o": p.occurrence_id, "e": p.event_id,
                 "c": cal, "g": gid, "h": p.digest})
    return len(p.delete) + len(p.upsert)


# ---------------------------------------------------------------- Warteschlange


def enqueue(conn: Connection, occurrence_ids: list[UUID]) -> None:
    if occurrence_ids:
        conn.execute(text("""INSERT INTO gcal_queue (id) SELECT unnest(CAST(:i AS uuid[]))
                             ON CONFLICT (id) DO UPDATE SET not_before = now(), attempts = 0, updated_at = now()"""),
                     {"i": occurrence_ids})


def _event_occurrences(conn: Connection, event_ids: list) -> list[UUID]:
    return list(conn.execute(text("""SELECT id FROM occurrence WHERE event_id = ANY(:e) AND in_window
                                     UNION SELECT occurrence_id FROM gcal_mapping WHERE event_id = ANY(:e)"""),
                             {"e": event_ids}).scalars())


def enabled(conn: Connection) -> bool:
    return bool(conn.execute(text("""SELECT enabled AND service_account_enc IS NOT NULL FROM gcal_config
                                     WHERE id = :i"""), {"i": CONFIG_ID}).scalar()) and module_on(conn)


def consume(conn: Connection, ev) -> None:
    """Consumer `gcal`: betroffene Einzeltermine vormerken. Ohne eingeschaltete Konfiguration nichts."""
    if ev.type not in EVENT_TYPES | OCCURRENCE_TYPES | RUDEL_TYPES or not enabled(conn):
        return
    if ev.type in OCCURRENCE_TYPES:
        enqueue(conn, [ev.aggregate_id])
    elif ev.type in RUDEL_TYPES:
        events = list(conn.execute(text("SELECT event_id FROM event_rudel WHERE rudel_id = :r"),
                                   {"r": ev.aggregate_id}).scalars())
        enqueue(conn, _event_occurrences(conn, events))
    else:
        events = [ev.aggregate_id]
        if ev.type == "EventSplit" and ev.payload.get("new_event_id"):
            events.append(UUID(ev.payload["new_event_id"]))
        enqueue(conn, _event_occurrences(conn, events))


def resync_all(conn: Connection, rewrite: bool = False) -> int:
    """Alles im Fenster und alles bereits Übertragene neu vormerken (Konfiguration geändert, „Jetzt abgleichen“).
    `rewrite`: auch Unverändertes neu schreiben (Änderungen in Google zurücksetzen, AK4)."""
    if rewrite:
        conn.execute(text("UPDATE gcal_mapping SET content_hash = NULL"))
    ids = list(conn.execute(text("""SELECT id FROM occurrence WHERE in_window
                                    UNION SELECT occurrence_id FROM gcal_mapping""")).scalars())
    enqueue(conn, ids)
    return len(ids)


def gcal_once(now: datetime | None = None, *, client: Client | None = None, cfg: Config | None = None,
              only: list[UUID] | None = None) -> int:
    """Fällige Einzeltermine abgleichen. `client`, `cfg`, `only`: Tests (der Worker nimmt die gespeicherte
    Konfiguration und nur, wenn sie eingeschaltet ist). Einmal am Tag wird alles neu geschrieben."""
    now = now or datetime.now(UTC)
    with engine.begin() as conn:
        if cfg is None:
            cfg = load_config(conn)
            if cfg is None or not cfg.usable:
                return 0
            if _full_sync_due(conn, now):
                resync_all(conn, rewrite=True)
        rows = conn.execute(text("""
            WITH due AS (SELECT id FROM gcal_queue WHERE not_before <= :now AND (:all OR id = ANY(:only))
                         ORDER BY not_before LIMIT :n FOR UPDATE SKIP LOCKED)
            UPDATE gcal_queue q SET attempts = q.attempts + 1, not_before = :lease, updated_at = now()
            FROM due WHERE q.id = due.id RETURNING q.id, q.attempts"""),
            {"now": now, "lease": now + timedelta(minutes=5), "n": BATCH, "all": only is None,
             "only": only or []}).all()
    if not rows:
        return 0
    own = client is None
    client = client or Client(cfg.sa or {})
    error = None
    try:
        for i, r in enumerate(rows):
            nb = now + BACKOFF[min(r.attempts - 1, len(BACKOFF) - 1)]
            try:
                sync_occurrence(client, cfg, r.id)
                # `enqueue` setzt attempts auf 0: Was während der Übertragung neu vorgemerkt wurde, bleibt stehen
                with engine.begin() as conn:
                    conn.execute(text("DELETE FROM gcal_queue WHERE id = :i AND attempts = :a"),
                                 {"i": r.id, "a": r.attempts})
            except GcalUnavailable as e:  # Google oder Zugang gestört: abbrechen, die ganze Warteschlange wartet
                error = f"{type(e).__name__}: {e}"[:300]
                log.warning("Google-Kalender nicht erreichbar, Pause bis %s: %s", nb, error)
                rest = [x.id for x in rows[i + 1:]]
                with engine.begin() as conn:
                    conn.execute(text("""UPDATE gcal_queue SET not_before = greatest(not_before, :nb),
                                           updated_at = now(),
                                           last_error = CASE WHEN id = :i THEN :e ELSE last_error END,
                                           attempts = CASE WHEN id = ANY(:rest) THEN greatest(attempts - 1, 0)
                                                           ELSE attempts END"""),
                                 {"nb": nb, "e": error, "i": r.id, "rest": rest})
                break
            except Exception as e:  # ein kaputter Termin hält die anderen nicht auf
                error = f"{type(e).__name__}: {e}"[:300]
                log.warning("Google-Kalender, Termin %s: %s", r.id, error)
                with engine.begin() as conn:
                    conn.execute(text("UPDATE gcal_queue SET not_before = :nb, last_error = :e, updated_at = now() "
                                      "WHERE id = :i AND attempts = :a"),
                                 {"nb": nb, "e": error, "i": r.id, "a": r.attempts})
    finally:
        if own:
            client.close()
    with engine.begin() as conn:
        conn.execute(text("""UPDATE gcal_config SET last_sync_at = :now, last_error = :e, updated_at = now()
                             WHERE id = :i"""), {"now": now, "e": error, "i": CONFIG_ID})
    return len(rows)


def _full_sync_due(conn: Connection, now: datetime) -> bool:
    last = conn.execute(text("SELECT last_full_sync_at FROM gcal_config WHERE id = :i"), {"i": CONFIG_ID}).scalar()
    if last is not None and now - last < FULL_SYNC_EVERY:
        return False
    conn.execute(text("UPDATE gcal_config SET last_full_sync_at = :now WHERE id = :i"), {"now": now, "i": CONFIG_ID})
    return True


def purge_once(*, client: Client | None = None, cfg: Config | None = None) -> int:
    """„Alles aus Google entfernen“: alle Zuordnungen in Google löschen, dann den Merker zurücksetzen. Braucht den
    Schlüssel (auch abgeschaltet). Bei Störung bei Google endet der Lauf, der nächste macht weiter."""
    with engine.begin() as conn:
        if conn.execute(text("SELECT purge_requested_at FROM gcal_config WHERE id = :i"),
                        {"i": CONFIG_ID}).scalar() is None:
            return 0
        cfg = cfg or load_config(conn)
    if cfg is None or cfg.sa is None:
        return 0
    own = client is None
    client = client or Client(cfg.sa)
    done = 0
    try:
        while True:
            with engine.begin() as conn:
                rows = conn.execute(text("SELECT id, calendar_id, google_event_id FROM gcal_mapping ORDER BY id "
                                         "LIMIT :n"), {"n": BATCH}).all()
                if not rows:
                    conn.execute(text("UPDATE gcal_config SET purge_requested_at = NULL, last_error = NULL, "
                                      "updated_at = now() WHERE id = :i"), {"i": CONFIG_ID})
                    break
            for m in rows:
                client.delete(m.calendar_id, m.google_event_id)
                with engine.begin() as conn:
                    conn.execute(text("DELETE FROM gcal_mapping WHERE id = :i"), {"i": m.id})
                done += 1
    except GcalError as e:
        log.warning("Google-Kalender aufräumen: %s", e)
        with engine.begin() as conn:
            conn.execute(text("UPDATE gcal_config SET last_error = :e, updated_at = now() WHERE id = :i"),
                         {"e": f"Aufräumen: {e}"[:300], "i": CONFIG_ID})
    finally:
        if own:
            client.close()
    if done:
        log.info("Google-Kalender: %d Termine entfernt", done)
    return done


def loop(stop) -> None:
    """Eigener Faden im Worker: Google kann langsam oder weg sein, ohne Benachrichtigungen und Digest aufzuhalten."""
    while not stop():
        busy = 0
        try:
            busy = purge_once() + gcal_once()
        except Exception:
            log.exception("Fehler beim Google-Kalender-Abgleich")
        time.sleep(1 if busy else 10)


# ---------------------------------------------------------------- Verwaltung (Vereins-Admins, REST)
# Neu abgleichen macht der Worker (er sieht alle Termine, die API nur, was die Person sieht): die Verwaltung setzt
# dafür `last_full_sync_at` zurück, der nächste Lauf schreibt alles neu.

router = APIRouter(prefix="/api/v1/admin/gcal")


class ConfigIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool | None = None
    service_account: Annotated[str, StringConstraints(max_length=20_000)] | None = None
    remove_service_account: bool = False
    meeting_links: bool | None = None
    default_calendar_id: Annotated[str, StringConstraints(strip_whitespace=True, max_length=300)] | None = None


class TargetIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    department_id: UUID | None = None
    rudel_id: UUID | None = None
    calendar_id: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=300)]

    @model_validator(mode="after")
    def _one(self) -> "TargetIn":
        if (self.department_id is None) == (self.rudel_id is None):
            raise ValueError("Entweder department_id oder rudel_id")
        return self


@contextmanager
def _admin(p) -> Iterator[Connection]:
    with tx(p.member_id) as conn:
        if not authz.db_is_club_admin(conn, p.member_id):
            raise Problem(403, "forbidden", "Das dürfen nur Vereins-Admins")
        yield conn


def _iso(v: datetime | None) -> str | None:
    return None if v is None else v.astimezone(UTC).isoformat()


def _resync_soon(conn: Connection) -> None:
    conn.execute(text("UPDATE gcal_config SET last_full_sync_at = NULL WHERE id = :i"), {"i": CONFIG_ID})


@router.get("")
def status(p: CurrentPrincipal) -> dict:
    """Stand für die Admin-Seite; den Schlüssel des Service Accounts gibt es nie zurück."""
    with _admin(p) as conn:
        c = conn.execute(text("SELECT * FROM gcal_config WHERE id = :i"), {"i": CONFIG_ID}).one_or_none()
        targets = conn.execute(text("""
            SELECT t.id, t.rudel_id, t.department_id, t.calendar_id, coalesce(r.name, d.name) AS name
            FROM gcal_target t LEFT JOIN rudel r ON r.id = t.rudel_id LEFT JOIN department d ON d.id = t.department_id
            ORDER BY t.department_id IS NULL, name""")).all()
        counts = conn.execute(text("SELECT (SELECT count(*) FROM gcal_queue) AS queue, "
                                   "(SELECT count(*) FROM gcal_mapping WHERE synced_at IS NOT NULL) "
                                   "AS mapped")).one()
        departments = conn.execute(text("SELECT id, name FROM department ORDER BY sort, name")).all()
        rudel = conn.execute(text("""SELECT id, name FROM rudel WHERE visibility = 'open' AND kind = 'normal'
                                     AND archived_at IS NULL ORDER BY name""")).all()
    return {
        "configured": bool(c and c.service_account_enc), "enabled": bool(c and c.enabled),
        "client_email": c.client_email if c else None, "default_calendar_id": c.default_calendar_id if c else None,
        "meeting_links": bool(c and c.meeting_links),
        "last_sync_at": _iso(c.last_sync_at) if c else None, "last_error": c.last_error if c else None,
        "queue": counts.queue, "mapped": counts.mapped,
        "purge_pending": bool(c and c.purge_requested_at),
        "targets": [{"id": str(t.id), "kind": "rudel" if t.rudel_id else "department",
                     "ref_id": str(t.rudel_id or t.department_id), "name": t.name, "calendar_id": t.calendar_id}
                    for t in targets],
        "departments": [{"id": str(d.id), "name": d.name} for d in departments],
        "rudel": [{"id": str(r.id), "name": r.name} for r in rudel],
    }


@router.put("")
def put_config(body: ConfigIn, p: CurrentPrincipal) -> dict:
    sa = None
    if body.service_account:
        try:
            sa = parse_service_account(body.service_account)
        except ValueError as e:
            raise Problem(422, "invalid_service_account", str(e)) from None
    with _admin(p) as conn:
        conn.execute(text("INSERT INTO gcal_config (id, updated_by) VALUES (:i, :m) ON CONFLICT (id) DO NOTHING"),
                     {"i": CONFIG_ID, "m": p.member_id})
        before = conn.execute(text("""SELECT enabled, client_email, default_calendar_id, meeting_links
                                      FROM gcal_config WHERE id = :i"""), {"i": CONFIG_ID}).one()
        sets, params = ["updated_by = :m", "updated_at = now()", "last_error = NULL"], {"i": CONFIG_ID,
                                                                                         "m": p.member_id}
        if body.enabled is not None:
            sets.append("enabled = :en")
            params["en"] = body.enabled
        if sa is not None:
            sets += ["service_account_enc = :sa", "client_email = :ce"]
            params |= {"sa": encrypt_sa(sa), "ce": sa["client_email"]}
        elif body.remove_service_account:
            sets += ["service_account_enc = NULL", "client_email = NULL", "enabled = false"]
        if body.default_calendar_id is not None:
            sets.append("default_calendar_id = :dc")
            params["dc"] = body.default_calendar_id or None
        if body.meeting_links is not None:
            sets.append("meeting_links = :ml")
            params["ml"] = body.meeting_links
        conn.execute(text(f"UPDATE gcal_config SET {', '.join(sets)} WHERE id = :i"), params)
        after = conn.execute(text("""SELECT enabled, client_email, default_calendar_id, meeting_links,
                                            service_account_enc IS NOT NULL
                                       AS configured FROM gcal_config WHERE id = :i"""), {"i": CONFIG_ID}).one()
        if after.enabled and not after.configured:
            raise Problem(422, "invalid_service_account", "Zum Einschalten fehlt der Service-Account-Schlüssel")
        _resync_soon(conn)
        audit.write(conn, p.member_id, "gcal.config", "gcal_config", CONFIG_ID, before=dict(before._mapping),
                    after={**dict(after._mapping), "key_replaced": sa is not None})
    return {"enabled": after.enabled, "client_email": after.client_email}


@router.post("/targets", status_code=201)
def add_target(body: TargetIn, p: CurrentPrincipal) -> dict:
    with _admin(p) as conn:
        if body.rudel_id and not conn.execute(text("SELECT 1 FROM rudel WHERE id = :r"), {"r": body.rudel_id}).first():
            raise Problem(422, "invalid_target", say_group("detail.group_unknown", "{one} unbekannt"))
        if body.department_id and not conn.execute(text("SELECT 1 FROM department WHERE id = :d"),
                                                   {"d": body.department_id}).first():
            raise Problem(422, "invalid_target", "Unbekannte Abteilung")
        col, ref = ("rudel_id", body.rudel_id) if body.rudel_id else ("department_id", body.department_id)
        tid = stable("gcal_target", col, ref)
        conn.execute(text(f"""INSERT INTO gcal_target (id, {col}, calendar_id) VALUES (:id, :r, :c)
                              ON CONFLICT ({col}) DO UPDATE SET calendar_id = excluded.calendar_id,
                                updated_at = now()"""), {"id": tid, "r": ref, "c": body.calendar_id})
        _resync_soon(conn)
        audit.write(conn, p.member_id, "gcal.target.set", "gcal_target", tid,
                    after={col: ref, "calendar_id": body.calendar_id})
    return {"id": str(tid)}


@router.delete("/targets/{tid}")
def delete_target(tid: UUID, p: CurrentPrincipal) -> dict:
    with _admin(p) as conn:
        n = conn.execute(text("DELETE FROM gcal_target WHERE id = :i"), {"i": tid}).rowcount
        if not n:
            raise Problem(404, "not_found", "Zuordnung nicht gefunden")
        _resync_soon(conn)
        audit.write(conn, p.member_id, "gcal.target.delete", "gcal_target", tid)
    return {"id": str(tid), "deleted": True}


@router.post("/resync", status_code=202)
def resync(p: CurrentPrincipal) -> dict:
    """„Jetzt abgleichen“: der Worker schreibt beim nächsten Lauf alles neu."""
    with _admin(p) as conn:
        if not conn.execute(text("SELECT 1 FROM gcal_config WHERE id = :i"), {"i": CONFIG_ID}).first():
            raise Problem(409, "not_configured", "Google-Kalender ist nicht eingerichtet")
        _resync_soon(conn)
        audit.write(conn, p.member_id, "gcal.resync", "gcal_config", CONFIG_ID)
    return {"queued": True}


def request_purge(conn: Connection, member: UUID) -> None:
    """Abschalten und alles Übertragene zum Löschen vormerken (der Worker sieht alle Zuordnungen, die API nicht)."""
    row = conn.execute(text("SELECT service_account_enc FROM gcal_config WHERE id = :i"),
                       {"i": CONFIG_ID}).one_or_none()
    if row is None or row.service_account_enc is None:
        raise Problem(409, "not_configured", "Ohne Service-Account-Schlüssel lässt sich in Google nichts löschen")
    conn.execute(text("""UPDATE gcal_config SET enabled = false, purge_requested_at = now(), updated_by = :m,
                           updated_at = now() WHERE id = :i"""), {"m": member, "i": CONFIG_ID})
    conn.execute(text("DELETE FROM gcal_queue"))
    audit.write(conn, member, "gcal.purge", "gcal_config", CONFIG_ID)


@router.post("/purge", status_code=202)
def purge(p: CurrentPrincipal) -> dict:
    """„Alles aus Google entfernen“: schaltet ab; der Worker löscht danach alle übertragenen Termine in Google."""
    with _admin(p) as conn:
        request_purge(conn, p.member_id)
    return {"queued": True}
