"""Integrationen von außen (SPEC-plattform § 4.4): Dienstkonten, Integrations-API, Erweiterungsdaten, Verwaltung.

Fremder Code läuft nur außerhalb der Instanz und spricht über diese Schnittstellen mit ihr:

- **Integrations-API** unter `/api/v1/integration` (eigene FastAPI-Anwendung mit eigener OpenAPI-Beschreibung,
  `docs/api/integration.md`). Anmeldung mit `Authorization: Bearer cfi_…`; gespeichert ist nur der SHA-256 des Tokens.
  Ein Dienstkonto ist kein Mitglied: Die Mitglieder-API und ihre RLS (`cf_member()`) passen nicht, weil jede Regel dort
  von einer Person ausgeht (eigene Zusagen, eigene Rudel). Deshalb ein eigener Kontext `app.integration_id`; RLS lässt
  damit nur das Schreiben in die eigenen Namespaces zu, gelesen wird über DEFINER-Funktionen, die Recht und Rudel prüfen
  (Migration 0026). Rate-Limit je Token auf der Token-Zeile (gilt über alle API-Prozesse).
- **Erweiterungsdaten** (`extension_record`): je Namespace, Typ und Schlüssel eine Zeile an einem Besitzer. Die Typen
  `ui.card`, `ui.section`, `ui.menu` zeigt die App an festen Stellen (Startseite, Termin, Menü); ihr Schema ist fest
  und versioniert (`UI_SCHEMAS`, Spiegel in `packages/core/src/extensions.ts`). Andere Typen sind reine Daten.
- **Verwaltung** unter `/api/v1/admin/integrations` (nur Vereins-Admins, nur online): Konten, Tokens (werden genau
  einmal angezeigt), Webhook-Abos (Geheimnis ebenso), Zustell-Log, Namespaces löschen. Tokens und Geheimnisse gehen nie
  über Commands, weil `command_log` die Antworten speichert.
- **Command `ext.action`** (offline): Knopf in einem Anzeige-Baustein; der Server prüft und schickt das Ereignis
  `ExtensionAction` als Webhook an das Dienstkonto (`webhooks.py`).

Audit: jede schreibende Nutzung (Erweiterungsdaten, Benachrichtigung) und jede Verwaltungsaktion; lesende Abrufe
zählen nur `last_used_at`/`use_count` hoch, sonst würde eine Integration, die minütlich abfragt, das Audit-Log füllen.

Grenzen: Benachrichtigungen haben ein eigenes Kontingent je Konto (`NOTIFY_PER_HOUR`, an den ganzen Verein
`NOTIFY_CLUB_PER_DAY`; gleicher Titel und Text binnen einer Stunde ist eine Dublette). Erweiterungsdaten je Namespace
höchstens `NS_MAX_ROWS` Zeilen und `NS_MAX_BYTES`; weich gelöschte Zeilen löscht `housekeeping` nach `PURGE_AFTER`.
`ext.action` je Person und Baustein höchstens `ACTION_PER_MINUTE`. Gezählt wird jeweils unter einem Advisory-Lock.

Private Rudel sieht kein Dienstkonto (SPEC.md § 4.1 Regel 2): keine Termine, Mitglieder, Bausteine, Beitritte und
Benachrichtigungen dorthin, keine Beschränkung eines Kontos auf ein privates Rudel.

Modul `integrations` (Verwaltung › Module, `club_config.DEFAULT_OFF`: Standard aus). Aus heißt: Integrations-API und
Verwaltung antworten 404, `ext.action` 403 `module_disabled`, der Webhook-Consumer legt nichts an und der Webhook-Faden
stellt nichts zu; die App blendet Bausteine und Verwaltung aus. Erweiterungsdaten bleiben und werden weiter
synchronisiert.
"""

import base64
import hashlib
import json
import re
import secrets
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal
from urllib.parse import urlsplit
from uuid import UUID

from fastapi import APIRouter, Depends, FastAPI, Header, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError, model_validator
from sqlalchemy import Connection, text
from sqlalchemy.exc import DataError, IntegrityError

from . import audit, authz, club_config, webhooks
from .auth import CurrentPrincipal
from .config import settings
from .db import engine, tx
from .errors import INVALID, Problem, issues, problem_handler, readable, say, say_group
from .ids import stable, uuid7
from .member_source import ServiceMembers
from .outbox import emit
from .plugins import consent, notices, records, registry
from .plugins import files as plugin_files
from .plugins.bridge import make_cursor, parse_cursor
from .plugins.manifest import Id
from .plugins.notices import Limited as NotifyLimited
from .plugins.record_schema import json_bytes
from .plugins.records import CollectionId, RecordId
from .terms import fmt

TOKEN_PREFIX = "cfi_"
NAMESPACE = r"^[a-z][a-z0-9-]{1,39}$"
TYPE = r"^[a-z][a-z0-9_.-]{0,39}$"
FIXED_SCOPES = ("events:read", "members:read", "groups:read", "news:read", "news:read:text", "notify:send",
                "events:write", "events:write:club", "members:sync")
# Mit Platzhaltern für den Begriff des Vereins (terms.fmt), eingesetzt in der Übersicht
SCOPE_LABEL = {
    "events:read": "Termine lesen (an den Verein und an nicht private {other}; keine privaten Termine und {other})",
    "members:read": "Mitglieder lesen (nur Felder mit Freigabe „alle Mitglieder“, ohne App-gesperrte Personen)",
    "groups:read": "Namen und IDs der nicht privaten {other} lesen; mit „Mitglieder lesen“ auch, wer dazugehört",
    "news:read": "Ereignisse zu Neuigkeiten empfangen",
    "news:read:text": "Veröffentlichte Neuigkeiten mit Text lesen (an den Verein und an nicht private {other})",
    "notify:send": "Benachrichtigungen an Mitglieder senden (Glocke und Push, Absender „Integration …“; höchstens 6 je "
                   "Stunde, an den ganzen Verein 2 je Tag)",
    "events:write": "Eigene Termine anlegen und ändern, in allen nicht privaten {other} oder nur in der gewählten; "
                    "mit „Mitglieder lesen“ auch Verantwortliche eintragen, die den Termin bearbeiten dürfen und "
                    "Teilnehmende sehen",
    "events:write:club": "Eigene Termine auch für den ganzen Verein anlegen",
    "members:sync": "Mitgliederliste liefern (Name, Status, Mailadressen, Abteilungen); wirkt erst, wenn ihr das "
                    "Konto als Mitgliederquelle auswählt",
}
MAX_PER_OWNER = 50  # Zeilen je Namespace und Besitzer
NS_MAX_ROWS = 5000  # Zeilen je Namespace
NS_MAX_BYTES = 2_000_000  # Daten je Namespace (JSON-Text)
PURGE_AFTER = timedelta(days=30)  # weich gelöschte Erweiterungsdaten danach endgültig löschen
NOTIFY_PER_HOUR = 6
NOTIFY_CLUB_PER_DAY = 2
ACTION_PER_MINUTE = 10  # ext.action je Person und Baustein
MAX_TOKEN_DAYS = 730
OWNER_TYPES = ("club", "rudel", "event", "occurrence", "member")
UI_PLACEMENT = {  # Typ → erlaubte Besitzer (wo die App den Baustein zeigt)
    "ui.card": ("club", "rudel", "member"),  # Startseite
    "ui.section": ("event", "occurrence"),  # Termin
    "ui.menu": ("club", "rudel", "member"),  # Menü
}


def valid_scope(s: str) -> bool:
    return s in FIXED_SCOPES or bool(re.fullmatch(r"ext:write:[a-z][a-z0-9-]{1,39}", s))


def token_hash(raw: str) -> str:
    return hashlib.sha256(raw.encode()).hexdigest()


def new_token() -> tuple[str, str, str]:
    """Neues Token: Klartext (nur einmal angezeigt), Hash (gespeichert), Präfix (zur Anzeige im Admin)."""
    raw = TOKEN_PREFIX + secrets.token_urlsafe(32)
    return raw, token_hash(raw), raw[:12]


# ---------------------------------------------------------------- Anzeige-Bausteine (festes Schema, Version 1)

Short = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)]
Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]


def https_url(v: str) -> str:
    u = urlsplit(v)
    if u.scheme != "https" or not u.hostname or u.username or u.password or len(v) > 500:
        raise ValueError("nur https-Links")
    return v


class Metric(BaseModel):
    model_config = ConfigDict(extra="forbid")
    label: Short
    value: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=20)]


class Item(BaseModel):
    model_config = ConfigDict(extra="forbid")
    label: Label
    value: Annotated[str, StringConstraints(strip_whitespace=True, max_length=40)] | None = None


class Link(BaseModel):
    model_config = ConfigDict(extra="forbid")
    label: Short
    url: str

    @model_validator(mode="after")
    def _url(self) -> "Link":
        https_url(self.url)
        return self


class Button(BaseModel):
    model_config = ConfigDict(extra="forbid")
    label: Short
    action: Annotated[str, StringConstraints(pattern=r"^[a-z0-9_-]{1,40}$")]


class UiBlock(BaseModel):
    """`ui.card` (Startseite) und `ui.section` (Termin): Titel, Markdown-light, Kennzahlen, Liste, Link, Knopf."""

    model_config = ConfigDict(extra="forbid")
    v: Literal[1]
    title: Label
    text: Annotated[str, StringConstraints(max_length=2000)] | None = None
    metrics: list[Metric] = Field(default_factory=list, max_length=4)
    items: list[Item] = Field(default_factory=list, max_length=10)
    link: Link | None = None
    button: Button | None = None
    order: int = Field(default=100, ge=0, le=1000)


class UiMenu(BaseModel):
    """`ui.menu`: Menüeintrag, öffnet einen https-Link im System-Browser."""

    model_config = ConfigDict(extra="forbid")
    v: Literal[1]
    title: Short
    url: str
    order: int = Field(default=100, ge=0, le=1000)

    @model_validator(mode="after")
    def _url(self) -> "UiMenu":
        https_url(self.url)
        return self


UI_SCHEMAS: dict[str, type[BaseModel]] = {"ui.card": UiBlock, "ui.section": UiBlock, "ui.menu": UiMenu}


def validate_record(type_: str, owner_type: str, data: dict) -> dict:
    """Anzeige-Bausteine gegen ihr Schema prüfen (unbekannte Felder abgelehnt); andere Typen nur in der Größe."""
    if json_bytes(data) is None:  # NaN und halbe Unicode-Zeichen
        raise Problem(422, "invalid_record", "Der Datensatz ist kein gültiges JSON")
    if type_.startswith("ui.") and type_ not in UI_SCHEMAS:
        raise Problem(422, "invalid_record",
                      say("detail.unknown_block", "Unbekannter Anzeige-Baustein {type}", type=type_))
    if type_ in UI_SCHEMAS:
        if owner_type not in UI_PLACEMENT[type_]:
            raise Problem(422, "invalid_record",
                          say("detail.block_owner", "{type} passt nicht zu Besitzer {owner}",
                              type=type_, owner=owner_type))
        try:
            return UI_SCHEMAS[type_].model_validate(data).model_dump(exclude_none=True, exclude_defaults=False)
        except ValidationError as e:
            raise Problem(422, "invalid_record", "Der Baustein passt nicht zu seinem Schema",
                          issues=issues(list(e.errors(include_url=False)))) from None
    return data


# ---------------------------------------------------------------- Modulschalter


def module_on(conn: Connection | None = None) -> bool:
    """Ist das Modul `integrations` an (Schalter der Verwaltung vor `CF_MODULES`, Standard aus)?"""
    if conn is None:
        with engine.connect() as c:
            return module_on(c)
    return club_config.modules(club_config.load(conn))["integrations"]


def require_module() -> None:
    """Abhängigkeit für Integrations-API und Verwaltung: ist das Modul aus, gibt es diese Endpunkte nicht."""
    if not module_on():
        raise Problem(404, "not_found", "Integrationen sind nicht eingeschaltet")


# ---------------------------------------------------------------- Anmeldung und Kontext


@dataclass(frozen=True)
class Integration:
    account_id: UUID
    token_id: UUID
    name: str
    scopes: tuple[str, ...]
    rudel_id: UUID | None

    def need(self, scope: str) -> None:
        if scope not in self.scopes:
            raise Problem(403, "missing_scope",
                          say("detail.missing_scope", "Dem Dienstkonto fehlt das Recht {scope}",
                              scope=scope), scope=scope)

    @property
    def label(self) -> str:
        return f"Integration {self.name}"


def current_integration(authorization: Annotated[str | None, Header()] = None) -> Integration:
    if not authorization or not authorization.lower().startswith("bearer ") or \
            not authorization[7:].startswith(TOKEN_PREFIX):
        raise Problem(401, "unauthenticated", "Token fehlt (Authorization: Bearer cfi_…)")
    with tx() as conn:
        row = conn.execute(text("SELECT * FROM cf_integration_login(:h)"),
                           {"h": token_hash(authorization[7:].strip())}).one_or_none()
    if row is None:
        raise Problem(401, "invalid_token", "Unbekanntes Token")
    if row.state != "ok":
        raise Problem(401, f"token_{row.state}", "Token abgelaufen" if row.state == "expired" else "Token widerrufen")
    if row.used > settings.integration_rate_limit:
        raise RateLimited()
    return Integration(row.account_id, row.token_id, row.name, tuple(row.scopes), row.rudel_id)


class RateLimited(Problem):
    def __init__(self) -> None:
        super().__init__(429, "rate_limited", f"Höchstens {settings.integration_rate_limit} Anfragen pro Minute")


CurrentIntegration = Annotated[Integration, Depends(current_integration)]


@contextmanager
def itx(i: Integration) -> Iterator[Connection]:
    """Transaktion im Kontext des Dienstkontos (RLS: `cf_integration()`)."""
    with engine.begin() as conn:
        conn.execute(text("SELECT set_config('app.integration_id', :a, true)"), {"a": str(i.account_id)})
        yield conn


# ---------------------------------------------------------------- Integrations-API

api = FastAPI(title="Clubforge Integrations-API", version="1", docs_url="/docs", openapi_url="/openapi.json",
              responses={422: INVALID},
              description="Schnittstelle für Integrationen von außen (SPEC-plattform § 4.4). Siehe "
                          "docs/api/integration.md.", dependencies=[Depends(require_module)])
api.add_exception_handler(Problem, problem_handler)


@api.exception_handler(RequestValidationError)
async def _invalid_input(request: Request, exc: RequestValidationError) -> JSONResponse:
    """Wie in der Haupt-API, dazu die Stellen: Hier liest ein Programm mit, das den Fehler finden muss."""
    errors = list(exc.errors())
    return await problem_handler(request, Problem(422, "invalid_input", readable(errors),
                                                  issues=issues(errors, skip=1)))


async def _rate_limited(_, exc: Exception) -> JSONResponse:
    assert isinstance(exc, Problem)
    return JSONResponse(exc.body(), status_code=429, media_type="application/problem+json",
                        headers={"Retry-After": "60"})


api.add_exception_handler(RateLimited, _rate_limited)


async def notify_limited(_, exc: Exception) -> JSONResponse:
    assert isinstance(exc, NotifyLimited)
    return JSONResponse(exc.body(), status_code=429, media_type="application/problem+json",
                        headers={"Retry-After": str(exc.retry_after)})


api.add_exception_handler(NotifyLimited, notify_limited)


class AccountOut(BaseModel):
    id: UUID
    name: str
    scopes: list[str]
    rudel_id: UUID | None


@api.get("/me", summary="Eigenes Dienstkonto")
def me(i: CurrentIntegration) -> AccountOut:
    return AccountOut(id=i.account_id, name=i.name, scopes=list(i.scopes), rudel_id=i.rudel_id)


class ResponsibleOut(BaseModel):
    id: UUID
    display_name: str
    person: UUID | None


class OccurrenceOut(BaseModel):
    id: UUID
    event_id: UUID
    title: str
    start_at: datetime
    end_at: datetime
    all_day: bool
    location: str | None
    cancelled_at: datetime | None
    rudel_ids: list[UUID]
    capacity: int | None
    going: int
    maybe: int
    waitlist: int
    updated_at: datetime
    cancel_reason: str | None
    # nur mit `members:read`, sonst null; `person` ist die Kennung für das Plugin, wenn die Person zugestimmt hat
    responsibles: list[ResponsibleOut] | None


@api.get("/events", summary="Termine in einem Zeitraum (events:read)")
def events(i: CurrentIntegration, from_: Annotated[datetime | None, Query(alias="from")] = None,
           to: datetime | None = None) -> dict[str, list[OccurrenceOut]]:
    i.need("events:read")
    start = from_ or datetime.now(UTC)
    end = to or start + timedelta(days=30)
    if start.tzinfo is None or end.tzinfo is None:
        raise Problem(422, "invalid_query", "from und to brauchen eine Zeitzone")
    if not timedelta(0) < end - start <= timedelta(days=400):
        raise Problem(422, "invalid_query", "Zeitraum zwischen 0 und 400 Tagen")
    with itx(i) as conn:
        return {"occurrences": _occurrences(conn, i, start, end)}


@api.get("/occurrences/{occurrence_id}", summary="Ein einzelner Termin (events:read)")
def occurrence(occurrence_id: UUID, i: CurrentIntegration) -> OccurrenceOut:
    """Dieselben Felder wie in der Liste, zum Nachlesen nach einem Webhook."""
    i.need("events:read")
    with itx(i) as conn:
        start = conn.execute(text("SELECT cf_integration_occurrence_start(:o)"), {"o": occurrence_id}).scalar_one()
        found = [] if start is None else _occurrences(conn, i, start, start + timedelta(microseconds=1))
    for o in found:
        if o.id == occurrence_id:
            return o
    raise Problem(404, "not_found", "Termin nicht gefunden")


def _occurrences(conn: Connection, i: Integration, start: datetime, end: datetime) -> list[OccurrenceOut]:
    p = {"f": start, "t": end}
    rows = conn.execute(text("SELECT * FROM cf_integration_occurrences(:f, :t)"), p).mappings().all()
    details = {r.id: r for r in conn.execute(text("SELECT * FROM cf_integration_occurrence_details(:f, :t)"), p)}
    plugin = registry.by_account(conn, i.account_id)
    named: dict[str, str] = {}
    if plugin is not None and plugin.manifest.identity != "none":
        people = {x["id"] for d in details.values() for x in d.responsibles or ()}
        named = {m: str(registry.subject(conn, plugin.id, UUID(m))) for m in sorted(people)
                 if consent.granted(conn, plugin.id, UUID(m), consent.IDENTITY)}
    out = []
    for r in rows:
        d = details.get(r["id"])
        if d is None:  # zwischen beiden Abfragen verschwunden
            continue
        who = None if d.responsibles is None else [{**x, "person": named.get(x["id"])} for x in d.responsibles]
        out.append(OccurrenceOut.model_validate({**r, "cancel_reason": d.cancel_reason, "responsibles": who}))
    return out


COMMITMENTS_DAYS = 62
COMMITMENTS_LIMIT = 500


class CommitmentOut(BaseModel):
    occurrence_id: UUID
    event_id: UUID
    person: UUID
    status: Literal["going", "maybe", "declined", "waitlist"]
    updated_at: datetime


class CommitmentPage(BaseModel):
    commitments: list[CommitmentOut]
    restricted: list[UUID]
    next_cursor: str | None


@api.get("/commitments", summary="Zu- und Absagen von Personen, die zugestimmt haben (commitments:read)")
def commitments(i: CurrentIntegration, from_: Annotated[datetime | None, Query(alias="from")] = None,
                to: Annotated[datetime | None, Query()] = None, occurrence_id: UUID | None = None,
                cursor: Annotated[str | None, Query(max_length=500)] = None) -> CommitmentPage:
    """Der heutige Stand, nie nur das Neue: Wer widerruft, die Gruppe verlässt oder gesperrt wird, fehlt einfach. Wessen
    Zusagen fehlen, sagt die Antwort nicht."""
    i.need("commitments:read")
    i.need("events:read")
    start = from_ or datetime.now(UTC)
    end = to or start + timedelta(days=30)
    if start.tzinfo is None or end.tzinfo is None:
        raise Problem(422, "invalid_query", "from und to brauchen eine Zeitzone")
    if not timedelta(0) < end - start <= timedelta(days=COMMITMENTS_DAYS):
        raise Problem(422, "invalid_query", say("detail.query_days", "Zeitraum zwischen 0 und {n} Tagen",
                                                n=COMMITMENTS_DAYS))
    after = parse_cursor(cursor) if cursor else (start, UUID(int=0))
    with itx(i) as conn:
        plugin = registry.by_account(conn, i.account_id)
        if plugin is None:
            raise Problem(404, "plugin_not_found", "Dieses Dienstkonto gehört zu keinem Plugin")
        p = {"f": start, "t": end, "o": occurrence_id}
        rows = conn.execute(text("""
            SELECT * FROM cf_integration_commitments(:f, :t)
            WHERE (start_at, id) > (:a, :i) AND (CAST(:o AS uuid) IS NULL OR occurrence_id = :o)
            ORDER BY start_at, id LIMIT :n"""),
            {**p, "a": after[0], "i": after[1], "n": COMMITMENTS_LIMIT + 1}).all()
        restricted = conn.execute(text("""
            SELECT id FROM cf_integration_occurrence_details(:f, :t)
            WHERE restricted AND (CAST(:o AS uuid) IS NULL OR id = :o) ORDER BY id"""), p).scalars().all()
        more = len(rows) > COMMITMENTS_LIMIT
        rows = rows[:COMMITMENTS_LIMIT]
        person = {m: registry.subject(conn, plugin.id, m) for m in sorted({r.member_id for r in rows}, key=str)}
        if not conn.execute(text("SELECT cf_integration_logged('integration.commitments_read')")).scalar():
            audit.write(conn, None, "integration.commitments_read", "service_account", i.account_id,
                        after={"from": start, "to": end}, note=i.label)
    return CommitmentPage(commitments=[CommitmentOut(**{**r._mapping, "person": person[r.member_id]}) for r in rows],
                          restricted=list(restricted),
                          next_cursor=make_cursor(rows[-1].start_at, rows[-1].id) if more else None)


class AttendanceOut(BaseModel):
    occurrence_id: UUID
    event_id: UUID
    person: UUID
    present: bool
    updated_at: datetime


class AttendancePage(BaseModel):
    attendance: list[AttendanceOut]
    next_cursor: str | None


@api.get("/attendance", summary="Anwesenheit von Personen, die zugestimmt haben (attendance:read)")
def attendance(i: CurrentIntegration, from_: Annotated[datetime | None, Query(alias="from")] = None,
               to: Annotated[datetime | None, Query()] = None, occurrence_id: UUID | None = None,
               cursor: Annotated[str | None, Query(max_length=500)] = None) -> AttendancePage:
    """Der heutige Stand wie bei `/commitments`; ohne `from` die letzten 30 Tage. Wer fehlt, ist nicht eingetragen oder
    hat nicht zugestimmt: Die Antwort unterscheidet das nicht."""
    i.need("attendance:read")
    i.need("events:read")
    start = from_ or datetime.now(UTC) - timedelta(days=30)
    end = to or start + timedelta(days=30)
    if start.tzinfo is None or end.tzinfo is None:
        raise Problem(422, "invalid_query", "from und to brauchen eine Zeitzone")
    if not timedelta(0) < end - start <= timedelta(days=COMMITMENTS_DAYS):
        raise Problem(422, "invalid_query", say("detail.query_days", "Zeitraum zwischen 0 und {n} Tagen",
                                                n=COMMITMENTS_DAYS))
    after = parse_cursor(cursor) if cursor else (start, UUID(int=0))
    with itx(i) as conn:
        club_config.require_module(conn, "attendance")
        plugin = registry.by_account(conn, i.account_id)
        if plugin is None:
            raise Problem(404, "plugin_not_found", "Dieses Dienstkonto gehört zu keinem Plugin")
        rows = conn.execute(text("""
            SELECT * FROM cf_integration_attendance(:f, :t)
            WHERE (start_at, id) > (:a, :i) AND (CAST(:o AS uuid) IS NULL OR occurrence_id = :o)
            ORDER BY start_at, id LIMIT :n"""),
            {"f": start, "t": end, "o": occurrence_id, "a": after[0], "i": after[1], "n": COMMITMENTS_LIMIT + 1}).all()
        more = len(rows) > COMMITMENTS_LIMIT
        rows = rows[:COMMITMENTS_LIMIT]
        person = {m: registry.subject(conn, plugin.id, m) for m in sorted({r.member_id for r in rows}, key=str)}
        if not conn.execute(text("SELECT cf_integration_logged('integration.attendance_read')")).scalar():
            audit.write(conn, None, "integration.attendance_read", "service_account", i.account_id,
                        after={"from": start, "to": end}, note=i.label)
    return AttendancePage(attendance=[AttendanceOut(**{**r._mapping, "person": person[r.member_id]}) for r in rows],
                          next_cursor=make_cursor(rows[-1].start_at, rows[-1].id) if more else None)


class MemberOut(BaseModel):
    id: UUID
    display_name: str
    first_name: str | None
    last_name: str | None
    joined_year: int | None
    fields: dict


@api.get("/members", summary="Mitglieder mit den Feldern für alle Mitglieder (members:read)")
def members(i: CurrentIntegration) -> dict[str, list[MemberOut]]:
    i.need("members:read")
    with itx(i) as conn:
        rows = conn.execute(text("SELECT * FROM cf_integration_members()")).mappings()
        return {"members": [MemberOut.model_validate({**r, "fields": r["fields"] or {}}) for r in rows]}


class DeliveryOut(BaseModel):
    id: UUID = Field(description="Kennung des Laufs, für die Abfrage des Stands")
    dry_run: bool = Field(description="`true`: nur gerechnet, der Verein hat die Quelle noch nicht eingeschaltet")


class DeliveryStateOut(DeliveryOut):
    status: Literal["queued", "running", "ok", "aborted", "failed"] = Field(
        description="`aborted`: Es würden zu viele austreten, ein Admin entscheidet")
    stats: dict[str, int] = Field(description="Zahlen des Laufs, sobald er fertig ist")
    error: str | None = Field(description="Warum der Lauf abbrach oder scheiterte")
    created_at: datetime = Field(description="Eingang der Lieferung")
    finished_at: datetime | None = Field(description="Ende des Laufs, `null` solange er wartet oder läuft")


DELIVERY_STATS = ("records", "new", "updated", "deactivated", "reactivated", "unchanged", "conflicts",
                  "deactivate_limit")


@api.put("/member-source", summary="Ganze Mitgliederliste liefern (members:sync)", status_code=202)
def deliver_members(body: ServiceMembers, i: CurrentIntegration) -> DeliveryOut:
    """Legt einen Abgleich an; ohne Freigabe in der Verwaltung nur als Probelauf."""
    i.need("members:sync")
    if i.rudel_id is not None:
        raise Problem(409, "source_not_chosen", "Dieses Konto ist nicht als Mitgliederquelle ausgewählt")
    content = body.model_dump_json()
    rid = uuid7()
    with itx(i) as conn:
        row = conn.execute(text("SELECT * FROM cf_integration_deliver_members(:id, :i, :h)"),
                           {"id": rid, "i": content, "h": hashlib.sha256(content.encode()).hexdigest()}).one()
        if row.state == "not_chosen":
            raise Problem(409, "source_not_chosen", "Dieses Konto ist nicht als Mitgliederquelle ausgewählt")
        if row.state == "pending":
            raise Problem(409, "run_pending", "Es läuft schon ein Abgleich")
    return DeliveryOut(id=rid, dry_run=row.dry_run)


@api.get("/member-source/{run_id}", summary="Stand einer eigenen Lieferung (members:sync)")
def delivery(run_id: UUID, i: CurrentIntegration) -> DeliveryStateOut:
    i.need("members:sync")
    with itx(i) as conn:
        r = conn.execute(text("SELECT * FROM cf_integration_member_run(:id)"), {"id": run_id}).one_or_none()
    if r is None:
        raise Problem(404, "not_found", "Lieferung nicht gefunden")
    return DeliveryStateOut(id=r.id, dry_run=r.dry_run, status=r.status, error=r.error, created_at=r.created_at,
                            finished_at=r.finished_at, stats={k: r.stats[k] for k in DELIVERY_STATS if k in r.stats})


class RecordIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    owner_type: Literal["club", "rudel", "event", "occurrence", "member"]
    owner_id: UUID | None = None
    data: dict

    @model_validator(mode="after")
    def _owner(self) -> "RecordIn":
        if (self.owner_type == "club") != (self.owner_id is None):
            raise ValueError("owner_id genau dann, wenn owner_type nicht club ist")
        return self


class RecordOut(BaseModel):
    id: UUID
    namespace: str
    type: str
    key: str
    owner_type: str
    owner_id: UUID | None
    data: dict
    updated_at: datetime


class RecordsOut(BaseModel):
    records: list[RecordOut]
    next_cursor: str | None


# 100 Zeichen Schlüssel sind bis zu 400 Byte, als JSON mit Maskierung mehr
ExtCursor = Annotated[str | None, Query(max_length=1000, pattern=r"^[A-Za-z0-9_-]+$")]


def _ext_cursor(type_: str, key: str) -> str:
    raw = json.dumps([type_, key], ensure_ascii=False).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _read_ext_cursor(raw: str) -> tuple[str, str]:
    try:
        type_, key = json.loads(base64.urlsafe_b64decode(raw + "=" * (-len(raw) % 4)))
        if not isinstance(type_, str) or not isinstance(key, str) or "\x00" in type_ + key:
            raise ValueError
        (type_ + key).encode()
        return type_, key
    except (ValueError, TypeError, RecursionError):  # auch binascii.Error, JSONDecodeError und Unicode-Fehler
        raise Problem(422, "invalid_cursor", "Diese Fortsetzung gilt hier nicht") from None


def _plugin(conn: Connection, i: Integration) -> registry.Plugin | None:
    """Plugin zu diesem Dienstkonto oder None (Konto ohne Manifest)"""
    return registry.by_account(conn, i.account_id)


def _check_type(plugin: registry.Plugin | None, namespace: str, type_: str) -> None:
    """Datensätze einer Sammlung haben eigene Endpunkte mit deren Rechten und Schema; hier kämen beide abhanden."""
    if plugin is not None and plugin.slug == namespace and type_ in plugin.manifest.collections:
        raise Problem(422, "use_records", "Für eine Sammlung gibt es /plugin/records")


def _record_out(conn: Connection, plugin: registry.Plugin | None, rows: list[dict]) -> list[RecordOut]:
    """Ein Plugin kennt Personen nur als Kennung und mit deren Zustimmung, auch die, an der etwas hängt"""
    if plugin is not None:
        rows = records.hide_members(conn, plugin.id, rows)
    return [RecordOut.model_validate(r) for r in rows]


def record_id(namespace: str, type_: str, key: str) -> UUID:
    return stable("extension_record", namespace, type_, key)


def _own_namespace(conn: Connection, namespace: str, *, claim: bool = False) -> None:
    """Jeder Namespace gehört genau einem Dienstkonto oder Plugin (Migration 0052). `claim`: einen freien belegen."""
    if conn.execute(text("SELECT cf_integration_namespace(:ns, :c)"),
                    {"ns": namespace, "c": claim}).scalar_one() == "taken":
        raise Problem(403, "namespace_taken", "Dieser Namespace gehört einem anderen Dienstkonto oder Plugin")


def _check_names(namespace: str, type_: str, key: str | None = None) -> None:
    if not re.fullmatch(NAMESPACE, namespace) or not re.fullmatch(TYPE, type_) or \
            (key is not None and not 1 <= len(key) <= 100):
        raise Problem(422, "invalid_record", "Namespace, Typ oder Schlüssel ungültig")


@api.put("/ext/{namespace}/{type_}/{key}", summary="Erweiterungsdaten anlegen oder ersetzen (ext:write:<namespace>)")
def put_record(namespace: str, type_: str, key: str, body: RecordIn, i: CurrentIntegration) -> RecordOut:
    _check_names(namespace, type_, key)
    i.need(f"ext:write:{namespace}")
    data = validate_record(type_, body.owner_type, body.data)
    rid = record_id(namespace, type_, key)
    with itx(i) as conn:
        plugin = _plugin(conn, i)
        _check_type(plugin, namespace, type_)
        if plugin is not None and body.owner_type == "member":
            body.owner_id = registry.known_member(conn, plugin.id, body.owner_id)
        # für ein Plugin dazu die Freigabe des Vereins-Admins, wie bei Datensätzen
        if not conn.execute(text("""SELECT cf_integration_owner_ok(:t, :o)
                                      AND (CAST(:p AS uuid) IS NULL OR cf_plugin_service_owner(:p, :t, :o))"""),
                            {"t": body.owner_type, "o": body.owner_id, "p": plugin and plugin.id}).scalar_one():
            raise Problem(422, "invalid_owner", "Besitzer unbekannt oder für dieses Dienstkonto nicht erlaubt")
        # lesen darf ein auf eine Gruppe beschränktes Konto auch Vereinstermine, beschriften nicht: Das sähen alle
        if i.rudel_id is not None and body.owner_type in ("event", "occurrence") and conn.execute(
                text("SELECT cf_integration_club_wide(:t, :o)"), {"t": body.owner_type, "o": body.owner_id}).scalar():
            raise Problem(422, "invalid_owner", "Besitzer unbekannt oder für dieses Dienstkonto nicht erlaubt")
        _own_namespace(conn, namespace, claim=True)
        # Zählen und Einfügen unter einem Lock je Namespace, damit gleichzeitige Anfragen die Grenzen nicht überholen
        conn.execute(text("SELECT pg_advisory_xact_lock(hashtext('extension_record'), hashtext(:ns))"),
                     {"ns": namespace})
        total = conn.execute(text("""SELECT count(*) AS n, coalesce(sum(length(data::text)), 0) AS bytes
                                     FROM extension_record
                                     WHERE namespace = :ns AND deleted_at IS NULL AND id <> :id"""),
                             {"ns": namespace, "id": rid}).one()
        if total.n >= NS_MAX_ROWS or total.bytes + len(webhooks.dumps(data)) > NS_MAX_BYTES:
            raise Problem(422, "namespace_full",
                          say("detail.namespace_full", "Höchstens {rows} Zeilen und {mb} MB je Namespace",
                              rows=NS_MAX_ROWS, mb=NS_MAX_BYTES // 1_000_000))
        n = conn.execute(text("""SELECT count(*) FROM extension_record WHERE namespace = :ns AND owner_type = :t
                                   AND owner_id IS NOT DISTINCT FROM :o AND deleted_at IS NULL AND id <> :id"""),
                         {"ns": namespace, "t": body.owner_type, "o": body.owner_id, "id": rid}).scalar_one()
        if n >= MAX_PER_OWNER:
            raise Problem(422, "too_many_records",
                          say("detail.too_many_records", "Höchstens {max} Zeilen je Namespace und Besitzer",
                              max=MAX_PER_OWNER))
        try:
            row = conn.execute(
                text("""INSERT INTO extension_record (id, account_id, namespace, type, key, owner_type, owner_id, data)
                        VALUES (:id, :a, :ns, :ty, :k, :t, :o, CAST(:d AS jsonb))
                        ON CONFLICT (id) DO UPDATE SET account_id = excluded.account_id,
                          owner_type = excluded.owner_type,
                          owner_id = excluded.owner_id, data = excluded.data, deleted_at = NULL, updated_at = now()
                        RETURNING id, namespace, type, key, owner_type, owner_id, data, updated_at"""),
                {"id": rid, "a": i.account_id, "ns": namespace, "ty": type_, "k": key, "t": body.owner_type,
                 "o": body.owner_id, "d": webhooks.dumps(data)}).mappings().one()
        except IntegrityError:  # alles andere ist oben geprüft, es bleibt der CHECK auf die Größe
            raise Problem(422, "invalid_record", "Die Daten sind zu groß") from None
        except DataError:  # NUL im Schlüssel oder in den Daten
            raise Problem(422, "invalid_record", "Der Datensatz ist kein gültiges JSON") from None
        audit.write(conn, None, "integration.ext.put", "extension_record", rid,
                    after={"account_id": i.account_id, "namespace": namespace, "type": type_, "key": key,
                           "owner_type": body.owner_type, "owner_id": body.owner_id}, note=i.label)
        return _record_out(conn, plugin, [dict(row)])[0]


@api.delete("/ext/{namespace}/{type_}/{key}", summary="Erweiterungsdaten löschen (ext:write:<namespace>)")
def delete_record(namespace: str, type_: str, key: str, i: CurrentIntegration) -> dict:
    _check_names(namespace, type_, key)
    i.need(f"ext:write:{namespace}")
    rid = record_id(namespace, type_, key)
    with itx(i) as conn:
        _own_namespace(conn, namespace)
        _check_type(_plugin(conn, i), namespace, type_)
        n = conn.execute(text("""UPDATE extension_record SET deleted_at = now(), updated_at = now()
                                 WHERE id = :id AND deleted_at IS NULL"""), {"id": rid}).rowcount
        if n:
            audit.write(conn, None, "integration.ext.delete", "extension_record", rid,
                        after={"account_id": i.account_id, "namespace": namespace}, note=i.label)
    return {"id": str(rid), "deleted": bool(n)}


@api.get("/ext/{namespace}", summary="Eigene Erweiterungsdaten eines Namespace (ext:write:<namespace>)")
def list_records(namespace: str, i: CurrentIntegration, type_: Annotated[str | None, Query(alias="type")] = None,
                 cursor: ExtCursor = None, limit: int = Query(default=500, ge=1, le=5000)) -> RecordsOut:
    """Nach Typ und Schlüssel geordnet. `next_cursor` steht da, wenn Einträge fehlen."""
    _check_names(namespace, type_ or "x")
    after = _read_ext_cursor(cursor) if cursor is not None else (None, None)
    i.need(f"ext:write:{namespace}")
    with itx(i) as conn:
        _own_namespace(conn, namespace)
        rows = conn.execute(
            text("""SELECT id, namespace, type, key, owner_type, owner_id, data, updated_at FROM extension_record
                    WHERE namespace = :ns AND deleted_at IS NULL AND (CAST(:t AS text) IS NULL OR type = :t)
                      AND key <> id::text  -- Datensätze aus Sammlungen (Migration 0054) nur über /plugin/records
                      AND (CAST(:at AS text) IS NULL OR (type, key) > (:at, :ak))
                    ORDER BY type, key LIMIT :n"""),
            {"ns": namespace, "t": type_, "at": after[0], "ak": after[1], "n": limit + 1}).mappings().all()
        more = _ext_cursor(rows[limit - 1]["type"], rows[limit - 1]["key"]) if len(rows) > limit else None
        return RecordsOut(records=_record_out(conn, _plugin(conn, i), [dict(r) for r in rows[:limit]]),
                          next_cursor=more)


# ---- Sammlungen des eigenen Plugins (plugins/records.py)


def _only_subjects(ids: Annotated[str | None, Query(include_in_schema=False)] = None) -> None:
    if ids is not None:
        raise Problem(403, "forbidden", "Ein Dienst sieht Personen nur als Kennung")


SUBJECTS = [Depends(_only_subjects)]


@contextmanager
def _service(i: Integration) -> Iterator[tuple[Connection, records.Service]]:
    with itx(i) as conn:
        plugin = _plugin(conn, i)
        if plugin is None:
            raise Problem(404, "plugin_not_found", "Dieses Dienstkonto gehört zu keinem Plugin")
        yield conn, records.Service(plugin)


@api.get("/plugin/records/{collection}",
         summary="Datensätze einer Sammlung, neueste zuerst (`plugin` in `read`)",
         dependencies=SUBJECTS)
def service_records(collection: CollectionId, i: CurrentIntegration, owner_type: records.OwnerType | None = None,
                    owner_id: UUID | None = None, cursor: records.Cursor = None, limit: records.Limit = 50) -> dict:
    """Personen stehen immer als Kennung da."""
    with _service(i) as (conn, who):
        return records.page(conn, who, collection, "subject", owner_type, owner_id, False, cursor, limit)


@api.get("/plugin/records/{collection}/{id_}",
         summary="Ein Datensatz (`plugin` in `read`)",
         dependencies=SUBJECTS)
def service_record(collection: CollectionId, id_: RecordId, i: CurrentIntegration) -> dict:
    with _service(i) as (conn, who):
        return records.outgoing(conn, who, [records.get(conn, who, collection, id_)], "subject")[0]


@api.get("/plugin/records/{collection}/{id_}/files/{file_id}",
         summary="Datei an einem Datensatz (`plugin` in `read`)", response_class=Response)
def service_file(collection: CollectionId, id_: RecordId, file_id: RecordId, i: CurrentIntegration,
                 variant: plugin_files.Variant = "full") -> Response:
    with _service(i) as (conn, who):
        found = plugin_files.content(conn, who, collection, id_, file_id, variant)
    return plugin_files.answer(*found)


@api.put("/plugin/records/{collection}/{id_}",
         summary="Datensatz anlegen (`id`: UUIDv7) oder ersetzen (`plugin` in `write`)",
         dependencies=SUBJECTS)
def service_put_record(collection: CollectionId, id_: RecordId, body: records.RecordChange,
                       i: CurrentIntegration) -> dict:
    """`version` nur beim Ersetzen: Ist der Datensatz inzwischen neuer, antwortet clubforge mit 409."""
    with _service(i) as (conn, who):
        return records.service_put(conn, who, collection, id_, body, i.label)


@api.delete("/plugin/records/{collection}/{id_}",
         summary="Datensatz löschen (`plugin` in `write`)",
         dependencies=SUBJECTS)
def service_delete_record(collection: CollectionId, id_: RecordId, i: CurrentIntegration,
                          version: records.Version = None) -> dict:
    with _service(i) as (conn, who):
        records.service_delete(conn, who, collection, id_, version, i.label)
    return {}


# Wie `APP_PATH` in packages/plugin-sdk/src/protocol.ts: kein `//host`, kein `/.//host`, nichts unter /plugins, /api
# und /join. Ohne Vorausschau, die kennt die Regex von pydantic nicht: `_targets` schließt sie aus
APP_PATH = r"^/(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*/?)?(?:\?[A-Za-z0-9_=&.-]*)?$"


class NotifyTo(BaseModel):
    """Nur für Plugins: einzelne Personen (Kennungen, `notify:member`) oder eine Rolle des Plugins (`notify:roles`)"""

    model_config = ConfigDict(extra="forbid")
    persons: list[UUID] | None = Field(default=None, min_length=1, max_length=notices.MAX_PERSONS)
    role: Id | None = None

    @model_validator(mode="after")
    def _one(self) -> "NotifyTo":
        if (self.persons is None) == (self.role is None):
            raise ValueError("genau eins von persons und role")
        return self


class NotifyIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: Label
    body: Annotated[str, StringConstraints(strip_whitespace=True, max_length=300)] | None = None
    # Ziel in der App: ein Pfad, nie `//host` (protokollrelativ, führte aus der App hinaus)
    url: Annotated[str, StringConstraints(max_length=200, pattern=APP_PATH)] | None = None
    audience: Literal["club", "rudel"] | None = None
    rudel_ids: list[UUID] = Field(default_factory=list, max_length=20)
    to: NotifyTo | None = None

    @model_validator(mode="after")
    def _targets(self) -> "NotifyIn":
        if (self.audience is None) == (self.to is None):
            raise ValueError("genau eins von audience und to")
        if (self.audience == "rudel") != bool(self.rudel_ids):
            raise ValueError("rudel_ids genau bei audience = rudel")
        if self.url and re.match(r"/(plugins|api|join)([/?]|$)", self.url, re.I):
            raise ValueError("url zeigt nicht auf eine Seite der App")
        return self


class GroupOut(BaseModel):
    id: UUID
    name: str


class GroupsOut(BaseModel):
    groups: list[GroupOut]


@api.get("/groups", summary="Nicht private Gruppen (groups:read)")
def groups(i: CurrentIntegration) -> GroupsOut:
    i.need("groups:read")
    with itx(i) as conn:
        rows = conn.execute(text("SELECT id, name FROM cf_integration_groups()")).all()
    return GroupsOut(groups=[GroupOut(id=r.id, name=r.name) for r in rows])


class GroupMembers(BaseModel):
    member_ids: list[UUID]


@api.get("/groups/{rudel_id}/members",
         summary="Mitglieder einer nicht privaten Gruppe, dazu groups:read (members:read)")
def group_members(rudel_id: UUID, i: CurrentIntegration) -> GroupMembers:
    """IDs wie in `/members`. Eine private oder unbekannte Gruppe ist `404`."""
    i.need("groups:read")
    i.need("members:read")
    with itx(i) as conn:
        if not conn.execute(text("SELECT 1 FROM cf_integration_groups() WHERE id = :r"), {"r": rudel_id}).first():
            raise Problem(404, "not_found", say_group("detail.integration_group_missing", "{one} nicht gefunden"))
        rows = conn.execute(text("SELECT cf_integration_group_members(:r)"), {"r": rudel_id}).scalars().all()
    return GroupMembers(member_ids=list(rows))


class NewsOut(BaseModel):
    id: UUID
    title: str
    body: str
    audience: Literal["club", "rudel"]
    rudel_ids: list[UUID]
    important: bool
    published_at: datetime
    edited_at: datetime | None


class NewsPage(BaseModel):
    news: list[NewsOut]
    next_cursor: str | None


@api.get("/news", summary="Veröffentlichte Neuigkeiten mit Text, die neueste zuerst (news:read:text)")
def news(i: CurrentIntegration, limit: Annotated[int, Query(ge=1, le=100)] = 20,
         cursor: Annotated[str | None, Query(max_length=500)] = None) -> NewsPage:
    """Ohne die verfassende Person, Anhänge und Kommentare."""
    i.need("news:read:text")
    before = parse_cursor(cursor) if cursor else (None, None)
    with itx(i) as conn:
        club_config.require_module(conn, "news")
        rows = conn.execute(text("SELECT * FROM cf_integration_news(:b, :i, :n)"),
                            {"b": before[0], "i": before[1], "n": limit + 1}).all()
    page = rows[:limit]
    return NewsPage(news=[NewsOut.model_validate(dict(r._mapping)) for r in page],
                    next_cursor=make_cursor(page[-1].published_at, page[-1].id) if len(rows) > limit else None)


class ChangeOut(BaseModel):
    id: UUID
    type: str
    data: dict
    occurred_at: datetime


class ChangesPage(BaseModel):
    changes: list[ChangeOut]
    next_cursor: str
    more: bool


@api.get("/changes", summary="Was seit dem letzten Abruf geschehen ist, das älteste zuerst")
def changes(i: CurrentIntegration, limit: Annotated[int, Query(ge=1, le=500)] = 100,
            cursor: Annotated[str | None, Query(max_length=40, pattern=r"^c[0-9]{1,18}$")] = None) -> ChangesPage:
    """Dieselben Meldungen wie die Webhooks, je nach den Rechten des Kontos. Der erste Abruf ohne `cursor` beginnt die
    Liste und ist leer."""
    with itx(i) as conn:
        if registry.by_account(conn, i.account_id) is not None:
            raise Problem(403, "plugin_account", "Plugins bekommen Änderungen als Webhook, nicht als Liste")
        rows = conn.execute(text("SELECT * FROM cf_integration_changes(:a, :n)"),
                            {"a": int(cursor[1:]) if cursor else None, "n": limit + 1}).all()
    if rows and rows[0].gone:
        raise Problem(410, "cursor_expired",
                      "Seit diesem Stand fehlen Änderungen. Lies alles neu und beginne ohne cursor")
    page = [r for r in rows if r.event_type is not None][:limit]
    # Recht inzwischen entzogen: überspringen, der Cursor geht trotzdem weiter
    seen = [r for r in page if (s := webhooks.ACCOUNT_CATALOG[r.event_type].scope) is None or s in i.scopes]
    last = page[-1].seq if page else rows[0].seq if rows else int((cursor or "c0")[1:])
    return ChangesPage(changes=[ChangeOut.model_validate(r.payload) for r in seen], next_cursor=f"c{last}",
                       more=len(rows) > limit)


@api.get("/plugin", summary="Eigenes Plugin: Rollen, Einstellungen, freigegebene Gruppen")
def own_plugin(i: CurrentIntegration) -> dict:
    """Nur für das Dienstkonto eines Plugins. Enthält die geheimen Einstellungen im Klartext; Personen stehen als
    Kennung da, aber nur mit gültiger Zustimmung `identity`; von den übrigen sagt `unnamed` je Rolle bloß die Anzahl,
    unter fünf nur null: Wenige ließen sich erraten. Mitteilungen an eine Rolle brauchen keine Kennung."""
    from .plugins.admin import fernet  # plugins.admin importiert dieses Modul

    with itx(i) as conn:
        p = registry.by_account(conn, i.account_id)
        if p is None:
            raise Problem(404, "plugin_not_found", "Dieses Dienstkonto gehört zu keinem Plugin")
        own = conn.execute(text("SELECT cf_plugin_service(:t)"), {"t": i.token_id}).scalar_one()
        named = p.manifest.identity != "none"
        holders: dict[str, set[str]] = {}
        for r in own["roles"]:
            holders.setdefault(r["role"], set()).add(r["member_id"])
        ids = {m: str(registry.subject(conn, p.id, UUID(m))) for m in sorted(set().union(*holders.values()))
               if conn.execute(text("SELECT cf_plugin_consent(:p, :m, 'identity', false)"),
                               {"p": p.id, "m": m}).scalar_one()} if named else {}
        roles = []
        for role in ["club_admin", *(r.id for r in p.manifest.roles)]:
            members = holders.get(role, set())
            rest = len(members - set(ids))
            roles.append({"role": role, "occupied": bool(members), "unnamed": rest if rest == 0 or rest >= 5 else None}
                         | ({"persons": sorted(ids[m] for m in members & set(ids))} if named else {}))
        stored = {s["key"]: s for s in own["settings"]}
        values = {}
        for s in p.manifest.settings:
            v = stored.get(s.key)
            if v is None or (v["secret_enc"] is not None) != (s.type == "secret"):
                values[s.key] = None
            else:
                values[s.key] = v["value"] if s.type != "secret" else \
                    fernet().decrypt(v["secret_enc"].encode()).decode()
    return {"slug": p.slug, "version": p.version, "identity": p.manifest.identity, "scopes": sorted(p.scopes),
            "roles": roles, "settings": values,
            "groups": None if p.group_ids is None else own["groups"],  # None: nicht beschränkt, leer: nirgends
            "token_expires_at": _iso(datetime.fromisoformat(own["token_expires_at"]))}


def _notify_to(body: NotifyIn, i: Integration):
    assert body.to is not None
    i.need("notify:roles" if body.to.role is not None else "notify:member")
    with itx(i) as conn:
        p = registry.by_account(conn, i.account_id)
        if p is None:
            raise Problem(404, "plugin_not_found", "Dieses Dienstkonto gehört zu keinem Plugin")
        nid, duplicate = notices.from_service(conn, p, title=body.title, body=body.body, url=body.url,
                                              persons=body.to.persons, role=body.to.role)
        if duplicate:
            return JSONResponse({"id": str(nid), "duplicate": True}, status_code=200)
        # ohne Personen: Das Protokoll liest jeder Vereins-Admin
        audit.write(conn, None, "integration.notify_to", "service_account", i.account_id,
                    after={"title": body.title, "notice_id": nid,
                           "to": body.to.role or f"{len(body.to.persons or [])} Personen"}, note=i.label)
    return {"id": str(nid)}


@api.post("/notify", summary="Benachrichtigung an Mitglieder (notify:send)",
          status_code=202,
          responses={200: {"description": "Dublette: dieselbe Benachrichtigung ging binnen einer Stunde schon hinaus"},
                     429: {"description": "Kontingent erschöpft (notify_limit), mit Retry-After"}})
def notify(body: NotifyIn, i: CurrentIntegration):
    if body.to is not None:
        return _notify_to(body, i)
    i.need("notify:send")
    if i.rudel_id is not None and (body.audience == "club" or set(body.rudel_ids) != {i.rudel_id}):
        raise Problem(403, "forbidden",
                      say_group("detail.integration_group_only", "Dieses Dienstkonto ist auf {a.acc} beschränkt; "
                                "Benachrichtigungen gehen nur dorthin"))
    digest = hashlib.sha256(f"{body.title}\0{body.body or ''}".encode()).hexdigest()
    nid = uuid7()
    with itx(i) as conn:
        for r in body.rudel_ids:  # nur bekannte, nicht private Rudel
            if not conn.execute(text("SELECT cf_integration_owner_ok('rudel', :r)"), {"r": r}).scalar_one():
                raise Problem(422, "invalid_rudel",
                              say_group("detail.integration_group_unknown",
                                        "{one} unbekannt oder für dieses Dienstkonto nicht erlaubt"))
        # Kontingent je Konto, gegen gleichzeitige Anfragen unter einem Lock gezählt
        conn.execute(text("SELECT pg_advisory_xact_lock(hashtext('integration_notify'), hashtext(:a))"),
                     {"a": str(i.account_id)})
        now = conn.execute(text("SELECT now()")).scalar_one()
        sent = conn.execute(text("SELECT * FROM cf_integration_notices(:s)"), {"s": now - timedelta(days=1)}).all()
        hour = [r for r in sent if r.at > now - timedelta(hours=1)]
        dup = next((r for r in hour if r.digest == digest), None)
        if dup is not None:
            return JSONResponse({"id": dup.notice_id, "duplicate": True}, status_code=200)
        if len(hour) >= NOTIFY_PER_HOUR:
            wait = hour[-NOTIFY_PER_HOUR].at + timedelta(hours=1) - now
            raise NotifyLimited(f"Höchstens {NOTIFY_PER_HOUR} Benachrichtigungen je Stunde", _seconds(wait))
        club = [r for r in sent if r.audience == "club"]
        if body.audience == "club" and len(club) >= NOTIFY_CLUB_PER_DAY:
            wait = club[-NOTIFY_CLUB_PER_DAY].at + timedelta(days=1) - now
            raise NotifyLimited(f"An den ganzen Verein höchstens {NOTIFY_CLUB_PER_DAY} Benachrichtigungen am Tag",
                                _seconds(wait))
        emit(conn, "IntegrationNotice", "service_account", i.account_id, None,
             {"notice_id": nid, "name": i.name, "title": body.title, "body": body.body, "url": body.url,
              "audience": body.audience, "rudel_ids": body.rudel_ids})
        audit.write(conn, None, "integration.notify", "service_account", i.account_id,
                    after={"title": body.title, "audience": body.audience, "rudel_ids": body.rudel_ids,
                           "notice_id": nid, "digest": digest}, note=i.label)
    return {"id": str(nid)}


def _seconds(d: timedelta) -> int:
    return max(1, int(d.total_seconds()) + 1)


# ---------------------------------------------------------------- Command ext.action (Mitglieder, offline)


class ExtAction(BaseModel):
    record_id: UUID
    action: Annotated[str, StringConstraints(pattern=r"^[a-z0-9_-]{1,40}$")]


def ext_action(conn: Connection, actor: UUID, cmd: ExtAction) -> dict:
    """Knopf in einem Anzeige-Baustein: nur an sichtbaren Bausteinen (RLS) und nur die Aktion, die dort steht."""
    rec = conn.execute(text("""SELECT id, account_id, namespace, type, key, owner_type, owner_id, data
                               FROM extension_record WHERE id = :id"""), {"id": cmd.record_id}).one_or_none()
    if rec is None:
        raise Problem(404, "not_found", "Baustein nicht gefunden")
    if rec.type not in ("ui.card", "ui.section") or (rec.data.get("button") or {}).get("action") != cmd.action:
        raise Problem(422, "invalid_command", "Dieser Baustein hat keine solche Aktion")
    if conn.execute(text("SELECT :n = ANY(cf_plugins_off())"), {"n": rec.namespace}).scalar():
        raise Problem(409, "plugin_disabled", "Dieses Plugin ist abgeschaltet")  # der Dienst erführe nie davon
    if conn.execute(text("SELECT :n = ANY(cf_plugins_barred())"), {"n": rec.namespace}).scalar():
        raise registry.forbidden()
    conn.execute(text("SELECT pg_advisory_xact_lock(hashtext('ext_action'), hashtext(:k))"), {"k": f"{actor}/{rec.id}"})
    recent = conn.execute(text("""SELECT count(*) FROM domain_event WHERE type = 'ExtensionAction'
                                   AND aggregate_id = :r AND actor_id = :m
                                   AND occurred_at > now() - interval '1 minute'"""),
                          {"r": rec.id, "m": actor}).scalar_one()
    if recent >= ACTION_PER_MINUTE:
        raise Problem(429, "rate_limited",
                      say("detail.action_rate", "Höchstens {max} Mal pro Minute", max=ACTION_PER_MINUTE))
    emit(conn, "ExtensionAction", "extension_record", rec.id, actor,
         {"account_id": rec.account_id, "namespace": rec.namespace, "type": rec.type, "key": rec.key,
          "owner_type": rec.owner_type, "owner_id": rec.owner_id, "action": cmd.action, "member_id": actor})
    conn.execute(text("SELECT cf_plugin_acted(:r)"), {"r": rec.id})
    return {"id": str(rec.id), "action": cmd.action}


HANDLERS = {"ext.action": (ExtAction, ext_action)}


def housekeeping(conn: Connection, now: datetime) -> int:
    """Weich gelöschte Erweiterungsdaten nach `PURGE_AFTER` endgültig löschen (die Geräte haben sie längst entfernt)."""
    return conn.execute(text("DELETE FROM extension_record WHERE deleted_at < :t"), {"t": now - PURGE_AFTER}).rowcount


# ---------------------------------------------------------------- Verwaltung (Vereins-Admins, REST)

def no_store(response: Response) -> None:
    """Mehrere Antworten zeigen Token und Geheimnis einmalig; kein Zwischenspeicher darf sie aufheben."""
    response.headers["Cache-Control"] = "no-store"


router = APIRouter(prefix="/api/v1/admin/integrations", dependencies=[Depends(require_module), Depends(no_store)])


@contextmanager
def admin_tx(p) -> Iterator[Connection]:
    with tx(p.member_id) as conn:
        if not authz.db_is_club_admin(conn, p.member_id):
            raise Problem(403, "forbidden", "Das dürfen nur Vereins-Admins")
        yield conn


class AccountIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)]
    scopes: list[str] = Field(default_factory=list, max_length=20)
    rudel_id: UUID | None = None

    @model_validator(mode="after")
    def _scopes(self) -> "AccountIn":
        bad = [s for s in self.scopes if not valid_scope(s)]
        if bad:
            raise ValueError(f"unbekannte Rechte: {bad}")
        self.scopes = sorted(set(self.scopes))
        return self


class AccountPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)] | None = None
    scopes: list[str] | None = Field(default=None, max_length=20)
    rudel_id: UUID | None = None
    clear_rudel: bool = False
    disabled: bool | None = None

    @model_validator(mode="after")
    def _scopes(self) -> "AccountPatch":
        if self.scopes is not None:
            bad = [s for s in self.scopes if not valid_scope(s)]
            if bad:
                raise ValueError(f"unbekannte Rechte: {bad}")
            self.scopes = sorted(set(self.scopes))
        return self


def _iso(v: datetime | None) -> str | None:
    return None if v is None else v.astimezone(UTC).isoformat()


@router.get("")
def overview(p: CurrentPrincipal) -> dict:
    """Alles für die Admin-Seite: Konten mit Tokens (ohne Hash) und Abos (ohne Geheimnis), Namespaces, Katalog."""
    with admin_tx(p) as conn:
        accounts = conn.execute(text("""SELECT a.*, r.name AS rudel_name, p.id IS NOT NULL AS is_plugin, p.slug,
                                          (SELECT count(*) FROM event_source s WHERE s.account_id = a.id
                                             AND s.withdrawn_at IS NULL) AS own_events
                                        FROM service_account a LEFT JOIN rudel r ON r.id = a.rudel_id
                                        LEFT JOIN plugin p ON p.account_id = a.id ORDER BY lower(a.name)""")
                                ).mappings().all()
        tokens = conn.execute(text("""SELECT id, account_id, prefix, expires_at, revoked_at, last_used_at, use_count,
                                             created_at FROM service_token ORDER BY created_at DESC""")
                              ).mappings().all()
        subs = conn.execute(text("""SELECT id, account_id, url, event_types, failures, disabled_at, disabled_reason,
                                           created_at FROM webhook_subscription ORDER BY created_at""")
                            ).mappings().all()
        spaces = conn.execute(text("SELECT * FROM cf_ext_namespaces()")).mappings().all()
    g = settings.club.group
    return {
        "accounts": [{
            "id": str(a["id"]), "name": a["name"], "scopes": a["scopes"],
            "rudel_id": a["rudel_id"] and str(a["rudel_id"]),
            "rudel_name": a["rudel_name"], "plugin": a["is_plugin"], "plugin_slug": a["slug"],
            "disabled_at": _iso(a["disabled_at"]), "created_at": _iso(a["created_at"]),
            "events": a["own_events"], "events_blocked_at": _iso(a["events_blocked_at"]),
            "tokens": [{"id": str(t["id"]), "prefix": t["prefix"], "expires_at": _iso(t["expires_at"]),
                        "revoked_at": _iso(t["revoked_at"]), "last_used_at": _iso(t["last_used_at"]),
                        "use_count": t["use_count"], "created_at": _iso(t["created_at"])}
                       for t in tokens if t["account_id"] == a["id"]],
            "webhooks": [{"id": str(s["id"]), "url": s["url"], "event_types": s["event_types"],
                          "failures": s["failures"], "disabled_at": _iso(s["disabled_at"]),
                          "disabled_reason": s["disabled_reason"], "created_at": _iso(s["created_at"])}
                         for s in subs if s["account_id"] == a["id"]],
        } for a in accounts],
        "namespaces": [{"namespace": s["namespace"], "records": s["records"], "updated_at": _iso(s["updated_at"])}
                       for s in spaces],
        "scopes": [{"scope": s, "label": fmt(SCOPE_LABEL[s], g)} for s in FIXED_SCOPES],
        "events": [{"type": t, "scope": e.scope, "label": fmt(e.label, g)}
                   for t, e in webhooks.ACCOUNT_CATALOG.items()],
    }


def _check_rudel(conn: Connection, rid: UUID | None) -> None:
    if rid is None:
        return
    vis = conn.execute(text("SELECT visibility FROM rudel WHERE id = :r"), {"r": rid}).scalar()
    if vis is None:
        raise Problem(422, "invalid_rudel", say_group("detail.group_not_found", "{one} nicht gefunden"))
    if vis == "private":  # private Rudel sieht kein Dienstkonto (SPEC.md § 4.1 Regel 2)
        raise Problem(422, "invalid_rudel",
                      say_group("detail.integration_private_group",
                                "Auf private {other} lässt sich ein Dienstkonto nicht beschränken"))


def _not_plugin(conn: Connection, aid: UUID) -> None:
    """Rechte, Zugang und Webhook eines Plugins folgen seinem Manifest; von Hand geändert, liefen sie auseinander"""
    if conn.execute(text("SELECT 1 FROM plugin WHERE account_id = :a"), {"a": aid}).first():
        raise Problem(409, "plugin_account", "Dieses Dienstkonto gehört einem Plugin, bitte dort ändern")


def _account(conn: Connection, aid: UUID):
    a = conn.execute(text("SELECT * FROM service_account WHERE id = :a"), {"a": aid}).one_or_none()
    if a is None:
        raise Problem(404, "not_found", "Dienstkonto nicht gefunden")
    _not_plugin(conn, aid)
    return a


@router.post("/accounts", status_code=201)
def create_account(body: AccountIn, p: CurrentPrincipal) -> dict:
    aid = uuid7()
    with admin_tx(p) as conn:
        _check_rudel(conn, body.rudel_id)
        try:
            with conn.begin_nested():
                conn.execute(text("""INSERT INTO service_account (id, name, scopes, rudel_id, created_by)
                                     VALUES (:id, :n, :s, :r, :m)"""),
                             {"id": aid, "n": body.name, "s": body.scopes, "r": body.rudel_id, "m": p.member_id})
        except IntegrityError:
            raise Problem(409, "name_taken", "Ein Dienstkonto mit diesem Namen gibt es schon") from None
        audit.write(conn, p.member_id, "integration.account.create", "service_account", aid,
                    after={"name": body.name, "scopes": body.scopes, "rudel_id": body.rudel_id})
    return {"id": str(aid)}


@router.patch("/accounts/{aid}")
def update_account(aid: UUID, body: AccountPatch, p: CurrentPrincipal) -> dict:
    with admin_tx(p) as conn:
        a = _account(conn, aid)
        _check_rudel(conn, body.rudel_id)
        name = body.name if body.name is not None else a.name
        scopes = body.scopes if body.scopes is not None else a.scopes
        rudel = None if body.clear_rudel else (body.rudel_id or a.rudel_id)
        disabled = a.disabled_at if body.disabled is None else (a.disabled_at or datetime.now(UTC)) if body.disabled \
            else None
        try:
            with conn.begin_nested():
                conn.execute(text("""UPDATE service_account SET name = :n, scopes = :s, rudel_id = :r, disabled_at = :d,
                                       updated_at = now() WHERE id = :a"""),
                             {"n": name, "s": scopes, "r": rudel, "d": disabled, "a": aid})
        except IntegrityError:
            raise Problem(409, "name_taken", "Ein Dienstkonto mit diesem Namen gibt es schon") from None
        audit.write(conn, p.member_id, "integration.account.update", "service_account", aid,
                    before={"name": a.name, "scopes": a.scopes, "rudel_id": a.rudel_id,
                            "disabled": bool(a.disabled_at)},
                    after={"name": name, "scopes": scopes, "rudel_id": rudel, "disabled": bool(disabled)})
    return {"id": str(aid)}


@router.delete("/accounts/{aid}")
def delete_account(aid: UUID, p: CurrentPrincipal, events: Literal["keep", "cancel"] = "keep") -> dict:
    """Konto mit Tokens, Abos und Zustell-Log entfernen; Erweiterungsdaten bleiben (eigener Knopf je Namespace). Seine
    Termine bleiben mit seinem Namen stehen (`keep`), oder künftige werden abgesagt bzw. ohne Antworten gelöscht."""
    from .service_events import let_go  # importiert dieses Modul

    with admin_tx(p) as conn:
        a = _account(conn, aid)
        cancelled = let_go(conn, aid, cancel=events == "cancel")
        conn.execute(text("DELETE FROM service_account WHERE id = :a"), {"a": aid})
        audit.write(conn, p.member_id, "integration.account.delete", "service_account", aid,
                    before={"name": a.name, "scopes": a.scopes},
                    after={"events": events, "events_cancelled": cancelled})
    return {"id": str(aid), "deleted": True}


@router.post("/accounts/{aid}/release-events")
def release_events(aid: UUID, p: CurrentPrincipal) -> dict:
    """Notbremse für Termine lösen, auch beim Konto eines Plugins. Gilt eine Stunde, danach zählt sie wieder."""
    from .service_events import release

    with admin_tx(p) as conn:
        a = conn.execute(text("SELECT name FROM service_account WHERE id = :a"), {"a": aid}).one_or_none()
        if a is None:
            raise Problem(404, "not_found", "Dienstkonto nicht gefunden")
        if released := release(conn, aid):
            audit.write(conn, p.member_id, "integration.events.release", "service_account", aid, note=a.name)
    return {"id": str(aid), "released": released}


class TokenIn(BaseModel):
    days: int = Field(default=365, ge=1, le=MAX_TOKEN_DAYS)


@router.post("/accounts/{aid}/tokens", status_code=201)
def create_token(aid: UUID, body: TokenIn, p: CurrentPrincipal) -> dict:
    """Neues Token. Der Klartext steht nur in dieser Antwort; gespeichert wird der Hash."""
    raw, digest, prefix = new_token()
    tid = uuid7()
    expires = datetime.now(UTC) + timedelta(days=body.days)
    with admin_tx(p) as conn:
        _account(conn, aid)
        conn.execute(text("""INSERT INTO service_token (id, account_id, token_hash, prefix, expires_at, created_by)
                             VALUES (:id, :a, :h, :p, :e, :m)"""),
                     {"id": tid, "a": aid, "h": digest, "p": prefix, "e": expires, "m": p.member_id})
        audit.write(conn, p.member_id, "integration.token.create", "service_account", aid,
                    after={"token_id": tid, "prefix": prefix, "expires_at": expires})
    return {"id": str(tid), "token": raw, "prefix": prefix, "expires_at": _iso(expires)}


@router.delete("/tokens/{tid}")
def revoke_token(tid: UUID, p: CurrentPrincipal) -> dict:
    with admin_tx(p) as conn:
        t = conn.execute(text("""UPDATE service_token SET revoked_at = coalesce(revoked_at, now()) WHERE id = :t
                                 RETURNING account_id, prefix"""), {"t": tid}).one_or_none()
        if t is None:
            raise Problem(404, "not_found", "Token nicht gefunden")
        _not_plugin(conn, t.account_id)
        audit.write(conn, p.member_id, "integration.token.revoke", "service_account", t.account_id,
                    after={"token_id": tid, "prefix": t.prefix})
    return {"id": str(tid), "revoked": True}


class WebhookIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    url: Annotated[str, StringConstraints(strip_whitespace=True, max_length=1000)]
    event_types: list[str] = Field(min_length=1, max_length=len(webhooks.ACCOUNT_CATALOG))


@router.post("/accounts/{aid}/webhooks", status_code=201)
def create_webhook(aid: UUID, body: WebhookIn, p: CurrentPrincipal) -> dict:
    """Webhook-Abo. Ziel nur https auf Port 443, kein privates Netz (`webhooks.url_allowed`); das Geheimnis für die
    Signatur steht nur in dieser Antwort."""
    unknown = sorted(set(body.event_types) - set(webhooks.ACCOUNT_CATALOG))
    if unknown:
        raise Problem(422, "invalid_event_type",
                      say("detail.unknown_event_types", "Unbekannte Ereignisarten: {types}", types=", ".join(unknown)))
    reason = webhooks.url_problem(body.url)
    if reason:
        raise Problem(422, "invalid_url", reason)
    secret = "whsec_" + secrets.token_urlsafe(32)
    sid = uuid7()
    with admin_tx(p) as conn:
        a = _account(conn, aid)
        missing = sorted({webhooks.ACCOUNT_CATALOG[t].scope for t in body.event_types} - {None, *a.scopes})
        if missing:
            raise Problem(422, "missing_scope",
                          say("detail.missing_scopes", "Dem Dienstkonto fehlen die Rechte {scopes}",
                              scopes=", ".join(missing)))
        conn.execute(text("""INSERT INTO webhook_subscription (id, account_id, url, secret_enc, event_types, created_by)
                             VALUES (:id, :a, :u, :s, :e, :m)"""),
                     {"id": sid, "a": aid, "u": body.url, "s": webhooks.encrypt(secret),
                      "e": sorted(set(body.event_types)), "m": p.member_id})
        audit.write(conn, p.member_id, "integration.webhook.create", "service_account", aid,
                    after={"webhook_id": sid, "url": body.url, "event_types": sorted(set(body.event_types))})
    return {"id": str(sid), "secret": secret}


class WebhookPatch(BaseModel):
    enabled: bool


@router.patch("/webhooks/{sid}")
def update_webhook(sid: UUID, body: WebhookPatch, p: CurrentPrincipal) -> dict:
    """Wieder einschalten (nach Abschalten wegen Dauerfehlern) oder abschalten."""
    with admin_tx(p) as conn:
        s = conn.execute(text("""UPDATE webhook_subscription SET
                                   disabled_at = CASE WHEN :on THEN NULL ELSE coalesce(disabled_at, now()) END,
                                   disabled_reason = CASE WHEN :on THEN NULL ELSE 'Von Hand abgeschaltet' END,
                                   failures = CASE WHEN :on THEN 0 ELSE failures END, updated_at = now()
                                 WHERE id = :s RETURNING account_id"""), {"on": body.enabled, "s": sid}).one_or_none()
        if s is None:
            raise Problem(404, "not_found", "Webhook nicht gefunden")
        _not_plugin(conn, s.account_id)
        audit.write(conn, p.member_id, "integration.webhook.update", "service_account", s.account_id,
                    after={"webhook_id": sid, "enabled": body.enabled})
    return {"id": str(sid), "enabled": body.enabled}


@router.delete("/webhooks/{sid}")
def delete_webhook(sid: UUID, p: CurrentPrincipal) -> dict:
    with admin_tx(p) as conn:
        s = conn.execute(text("DELETE FROM webhook_subscription WHERE id = :s RETURNING account_id, url"),
                         {"s": sid}).one_or_none()
        if s is None:
            raise Problem(404, "not_found", "Webhook nicht gefunden")
        _not_plugin(conn, s.account_id)
        audit.write(conn, p.member_id, "integration.webhook.delete", "service_account", s.account_id,
                    before={"webhook_id": sid, "url": s.url})
    return {"id": str(sid), "deleted": True}


@router.post("/webhooks/{sid}/test", status_code=202)
def test_webhook(sid: UUID, p: CurrentPrincipal) -> dict:
    """Probemeldung `WebhookTest` ohne Inhalt; das Ergebnis steht im Zustell-Log."""
    with admin_tx(p) as conn:
        s = conn.execute(text("SELECT account_id, disabled_at FROM webhook_subscription WHERE id = :s FOR UPDATE"),
                         {"s": sid}).one_or_none()
        if s is None:
            raise Problem(404, "not_found", "Webhook nicht gefunden")
        if s.disabled_at is not None:
            raise Problem(409, "webhook_disabled", "Der Webhook ist abgeschaltet. Schalte ihn zuerst wieder ein")
        if conn.execute(text("""SELECT 1 FROM webhook_delivery WHERE subscription_id = :s AND event_type = :t
                                AND status = 'pending'"""), {"s": sid, "t": webhooks.TEST}).first():
            raise Problem(409, "test_pending", "Die vorige Probemeldung ist noch unterwegs")
        did, eid = uuid7(), uuid7()
        conn.execute(text("""INSERT INTO webhook_delivery
                               (id, subscription_id, account_id, event_id, event_type, payload)
                             VALUES (:i, :s, :a, :e, :t, CAST(:p AS jsonb))"""),
                     {"i": did, "s": sid, "a": s.account_id, "e": eid, "t": webhooks.TEST,
                      "p": webhooks.dumps({"id": str(eid), "type": webhooks.TEST, "data": {},
                                           "occurred_at": datetime.now(UTC).isoformat(timespec="milliseconds")})})
        audit.write(conn, p.member_id, "integration.webhook.test", "service_account", s.account_id,
                    after={"webhook_id": sid})
    return {"delivery_id": str(did)}


@router.post("/deliveries/{did}/retry", status_code=202)
def retry_delivery(did: UUID, p: CurrentPrincipal) -> dict:
    """Eine erledigte Zustellung noch einmal, mit derselben ID. Was das Konto heute nicht mehr sehen darf, geht nicht
    hinaus (`webhooks._rebuild`)."""
    with admin_tx(p) as conn:
        d = conn.execute(text("""SELECT d.account_id, d.status, d.event_type, s.disabled_at FROM webhook_delivery d
                                 JOIN webhook_subscription s ON s.id = d.subscription_id
                                 WHERE d.id = :d FOR UPDATE OF d"""), {"d": did}).one_or_none()
        if d is None:
            raise Problem(404, "not_found", "Zustellung nicht gefunden")
        if d.disabled_at is not None:
            raise Problem(409, "webhook_disabled", "Der Webhook ist abgeschaltet. Schalte ihn zuerst wieder ein")
        if d.status == "pending":
            raise Problem(409, "delivery_pending", "Diese Zustellung läuft noch")
        conn.execute(text("""UPDATE webhook_delivery SET status = 'pending', reason = NULL, attempts = 0, again = true,
                               not_before = now(), last_status = NULL, last_error = NULL, sent_at = NULL,
                               updated_at = now() WHERE id = :d"""), {"d": did})
        audit.write(conn, p.member_id, "integration.webhook.retry", "service_account", d.account_id,
                    after={"delivery_id": did, "event_type": d.event_type})
    return {"delivery_id": str(did)}


@router.get("/deliveries")
def deliveries(p: CurrentPrincipal, account_id: UUID | None = None,
               limit: int = Query(default=100, ge=1, le=500)) -> dict:
    """Zustell-Log (neueste zuerst), ohne Nutzlast."""
    with admin_tx(p) as conn:
        rows = conn.execute(text("""SELECT d.id, d.account_id, d.subscription_id, d.event_type, d.status, d.reason,
                                           d.attempts, d.last_status, d.last_error, d.not_before, d.sent_at,
                                           d.created_at, s.url
                                    FROM webhook_delivery d JOIN webhook_subscription s ON s.id = d.subscription_id
                                    WHERE CAST(:a AS uuid) IS NULL OR d.account_id = :a
                                    ORDER BY d.created_at DESC LIMIT :n"""),
                            {"a": account_id, "n": limit}).mappings().all()
    return {"deliveries": [{**{k: (str(v) if isinstance(v, UUID) else _iso(v) if isinstance(v, datetime) else v)
                               for k, v in r.items()}} for r in rows]}


@router.delete("/namespaces/{namespace}")
def delete_namespace(namespace: str, p: CurrentPrincipal) -> dict:
    if not re.fullmatch(NAMESPACE, namespace):
        raise Problem(422, "invalid_record", "Namespace ungültig")
    with admin_tx(p) as conn:
        if conn.execute(text("SELECT 1 FROM plugin WHERE slug = :ns"), {"ns": namespace}).first():
            raise Problem(409, "plugin_account", "Dieser Namespace gehört einem Plugin, bitte dort entfernen")
        n = conn.execute(text("SELECT cf_ext_delete_namespace(:ns)"), {"ns": namespace}).scalar_one()
        audit.write(conn, p.member_id, "integration.namespace.delete", note=namespace, after={"records": n})
    return {"namespace": namespace, "deleted": n}
