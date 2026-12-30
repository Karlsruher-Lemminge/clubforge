"""Persönliches iCal-Abo (SPEC.md F-CAL-01).

Der Feed läuft ohne Login über ein geheimes Token, aber im RLS-Kontext des Mitglieds: Er enthält nie mehr,
als die Person in der App sieht. Serien kommen als einzelne VEVENTs (AK3).
"""

import hashlib
import secrets
import time
from collections import deque
from datetime import UTC, datetime, timedelta
from typing import Literal
from uuid import UUID

from cryptography.fernet import Fernet
from fastapi import APIRouter, Header, Response
from fastapi.responses import PlainTextResponse
from icalendar import Calendar, Event
from pydantic import BaseModel, Field
from sqlalchemy import text

from . import meeting
from .auth import CurrentPrincipal
from .config import settings
from .db import tx
from .errors import Problem
from .i18n import member_locale, t
from .ids import uuid7
from .recurrence import day_range

router = APIRouter(prefix="/api/v1")

Mode = Literal["mine", "all", "rudel"]
PREFIX = {"going": "✓ ", "maybe": "? ", "waitlist": "⏳ "}
RATE_LIMIT = 60  # Abrufe pro Token und Stunde (AK6); Kalender-Apps fragen typischerweise stündlich


class Scope(BaseModel):
    mode: Mode = "mine"
    rudel_ids: list[UUID] = Field(default_factory=list, max_length=50)


class TokenOut(BaseModel):
    url: str
    webcal_url: str
    scope: Scope
    created_at: datetime


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _fernet() -> Fernet:
    return Fernet(settings.secret_key.encode())


def _out(token: str, scope: dict, created_at: datetime) -> TokenOut:
    url = f"{settings.public_url}/api/v1/ical/{token}.ics"
    return TokenOut(url=url, webcal_url="webcal://" + url.split("://", 1)[1], scope=Scope(**scope),
                    created_at=created_at)


@router.get("/me/ical-token")
def get_token(p: CurrentPrincipal) -> TokenOut | None:
    with tx(p.member_id) as conn:
        row = conn.execute(text("""SELECT token_enc, scope, created_at FROM ical_token
                                   WHERE member_id = :m AND revoked_at IS NULL"""), {"m": p.member_id}).one_or_none()
    if row is None:
        return None
    return _out(_fernet().decrypt(row.token_enc.encode()).decode(), row.scope, row.created_at)


@router.post("/me/ical-token")
def create_token(p: CurrentPrincipal, scope: Scope | None = None) -> TokenOut:
    """Neues Token; ein bestehendes wird sofort ungültig (AK5)."""
    token = secrets.token_urlsafe(32)
    with tx(p.member_id) as conn:
        old = conn.execute(text("""UPDATE ical_token SET revoked_at = now()
                                   WHERE member_id = :m AND revoked_at IS NULL RETURNING scope"""),
                           {"m": p.member_id}).first()
        sc = (scope or (Scope(**old.scope) if old else Scope())).model_dump(mode="json")
        row = conn.execute(
            text("""INSERT INTO ical_token (id, member_id, token_hash, token_enc, scope)
                    VALUES (:id, :m, :h, :e, CAST(:s AS jsonb)) RETURNING created_at"""),
            {"id": uuid7(), "m": p.member_id, "h": _hash(token), "e": _fernet().encrypt(token.encode()).decode(),
             "s": Scope(**sc).model_dump_json()},
        ).one()
    return _out(token, sc, row.created_at)


@router.patch("/me/ical-token")
def update_scope(p: CurrentPrincipal, scope: Scope) -> TokenOut:
    with tx(p.member_id) as conn:
        row = conn.execute(
            text("""UPDATE ical_token SET scope = CAST(:s AS jsonb) WHERE member_id = :m AND revoked_at IS NULL
                    RETURNING token_enc, scope, created_at"""),
            {"m": p.member_id, "s": scope.model_dump_json()},
        ).one_or_none()
    if row is None:
        raise Problem(404, "not_found", "Noch kein Kalender-Abo angelegt")
    return _out(_fernet().decrypt(row.token_enc.encode()).decode(), row.scope, row.created_at)


@router.delete("/me/ical-token", status_code=204)
def end_subscription(p: CurrentPrincipal) -> None:
    """Abo beenden: Der Link gilt sofort nicht mehr. Ohne Abo ein Nichts, auch bei Wiederholung."""
    with tx(p.member_id) as conn:
        conn.execute(text("UPDATE ical_token SET revoked_at = now() WHERE member_id = :m AND revoked_at IS NULL"),
                     {"m": p.member_id})


# ---------------------------------------------------------------- Feed

_hits: dict[str, deque[float]] = {}


def _rate_limited(key: str) -> bool:
    """Einfaches Fenster pro Prozess; reicht für eine Instanz der API. Gezählt werden nur gültige Abos (der Aufrufer
    prüft vorher), sonst wüchse die Tabelle mit jedem erfundenen Token; abgelaufene Einträge fallen heraus."""
    now = time.monotonic()
    for k in [k for k, q in _hits.items() if not q or q[-1] < now - 3600]:
        del _hits[k]
    q = _hits.setdefault(key, deque())
    while q and q[0] < now - 3600:
        q.popleft()
    if len(q) >= RATE_LIMIT:
        return True
    q.append(now)
    return False


def _occurrences(member_id: UUID, scope: Scope) -> tuple[list, str]:
    now = datetime.now(UTC)
    params = {"m": member_id, "from": now - timedelta(days=91), "to": now + timedelta(days=366),
              "rudel": [str(r) for r in scope.rudel_ids]}
    match scope.mode:
        case "mine":
            filt = "c.status IN ('going', 'maybe', 'waitlist')"
        case "all":
            filt = "true"
        case "rudel":
            filt = "EXISTS (SELECT 1 FROM event_rudel er JOIN rudel r ON r.id = er.rudel_id WHERE er.event_id = e.id AND er.rudel_id = ANY(CAST(:rudel AS uuid[])))"  # noqa: E501
    with tx(member_id) as conn:  # RLS: nur, was das Mitglied sehen darf; Sprache aus derselben Transaktion
        loc = member_locale(conn, member_id)
        rows = conn.execute(text(f"""
            SELECT o.id, o.start_at, o.end_at, o.cancelled_at, o.cancel_reason, o.updated_at,
                   coalesce(o.title_override, e.title) AS title,
                   coalesce(o.location_override, e.location) AS location,
                   coalesce(o.meeting_override, e.meeting) AS meeting,
                   coalesce(o.description_override, e.description) AS description, e.all_day, e.tzid,
                   c.status AS my_status
            FROM occurrence o JOIN event e ON e.id = o.event_id
            LEFT JOIN commitment c ON c.occurrence_id = o.id AND c.member_id = :m
            WHERE e.deleted_at IS NULL AND o.start_at >= :from AND o.start_at < :to AND {filt}
            ORDER BY o.start_at"""), params).all()
    return rows, loc


def render(rows: list, scope: Scope, locale: str | None = None) -> bytes:
    cal = Calendar()
    cal.add("prodid", "-//clubforge//iCal-Abo//DE")
    cal.add("version", "2.0")
    cal.add("calscale", "GREGORIAN")
    cal.add("x-wr-calname", t(locale, "ical.calname", "Vereinstermine"))
    cal.add("refresh-interval;value=duration", "PT1H")
    for r in rows:
        ev = Event()
        title = r.title
        if scope.mode != "mine" and r.my_status in PREFIX:
            title = PREFIX[r.my_status] + title
        if r.cancelled_at:
            # Ohne Sprache (und bei Deutsch) bleibt „ABGESAGT: “
            prefix = t(locale, "ical.cancelled_prefix", "ABGESAGT: ")
            title = f"{prefix}{title}" + (f" ({r.cancel_reason})" if r.cancel_reason else "")
            ev.add("status", "CANCELLED")
        else:
            ev.add("status", "CONFIRMED")
        link = f"{settings.public_url}/events/{r.id}"
        desc = (r.description or "").strip()
        if len(desc) > 500:
            desc = desc[:500].rstrip() + " …"
        ev.add("uid", f"{r.id}@clubforge")
        ev.add("summary", title)
        start, end = day_range(r.start_at, r.end_at, r.tzid) if r.all_day else (r.start_at, r.end_at)
        ev.add("dtstart", start)  # ein `date` schreibt icalendar als VALUE=DATE
        ev.add("dtend", end)
        ev.add("dtstamp", r.updated_at)
        ev.add("last-modified", r.updated_at)
        # Ohne Ort steht der Link im Feld „Ort“: Dort suchen Kalender ihn für ihren eigenen Knopf zum Teilnehmen
        video, place = meeting.split(r.meeting, r.location)
        if place or video:
            ev.add("location", place or video["url"])
        dial = "\n".join(meeting.lines(video)) if video else ""
        ev.add("description", "\n\n".join(x for x in (desc, dial, link) if x))
        ev.add("url", link)
        cal.add_component(ev)
    return cal.to_ical()


@router.get("/ical/{token}.ics")
def feed(token: str, if_none_match: str | None = Header(default=None)) -> Response:
    h = _hash(token)
    with tx() as conn:
        row = conn.execute(text("""SELECT t.member_id, t.scope FROM ical_token t JOIN member m ON m.id = t.member_id
                                   WHERE t.token_hash = :h AND t.revoked_at IS NULL AND m.status = 'active'
                                     AND m.app_blocked_at IS NULL AND m.app_deletion_at IS NULL"""),
                           {"h": h}).one_or_none()
    if row is None:  # auch nach Austritt (AK5)
        # Klartext statt JSON: Kalender-Clients lesen nur den Status, ein Mensch im Browser versteht den Satz
        return PlainTextResponse("Unbekanntes oder widerrufenes Kalender-Abo.\n", status_code=404)
    if _rate_limited(h):
        return PlainTextResponse("Zu viele Abrufe. Bitte später erneut versuchen.\n", status_code=429)
    scope = Scope(**row.scope)
    rows, loc = _occurrences(row.member_id, scope)
    body = render(rows, scope, loc)
    etag = '"' + hashlib.sha256(body).hexdigest()[:32] + '"'
    headers = {"ETag": etag, "Cache-Control": "private, max-age=300"}
    if if_none_match == etag:
        return Response(status_code=304, headers=headers)
    return Response(body, media_type="text/calendar; charset=utf-8", headers=headers)
