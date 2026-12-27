"""Kalender für die Vereinswebsite (docs/betrieb/website-kalender.md, F-CAL-03): kommende Termine ohne Konto als Seite
zum Einbetten (`GET /embed/calendar/<token>`) und als Kalender-Abo (`….ics`).

Was dort steht, wählt dieselbe Datenbankfunktion aus wie am Bildschirm (`screens.py`, `cf_public_occurrences`,
Migration 0104). Es bleibt bei Titel, Zeit, Ort, Gruppe, Abteilung und Absage: Die Seite liest die ganze Welt.

Nur diese Seite lässt sich einbetten; Caddy nimmt `/embed/calendar/` deshalb von `X-Frame-Options: DENY` aus, und die
Kopfzeilen kommen von hier. Sie ist ohne Skript, Formular und Cookie, ein untergeschobener Rahmen kann also niemanden zu
etwas verleiten. Der Link steht am Ende öffentlich im Quelltext der Website. Er bleibt trotzdem zufällig und nur als
Prüfsumme gespeichert, damit ihn vor dem Einbinden niemand kennt und „Neuer Link“ ihn wirklich beendet."""

import hashlib
import html
import math
import re
import secrets
from datetime import UTC, datetime
from typing import Literal
from urllib.parse import urlsplit
from uuid import UUID

from fastapi import APIRouter, Request, Response
from fastapi.responses import PlainTextResponse
from icalendar import Calendar, Event
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from sqlalchemy import Connection, text

from . import audit, club_config, login_email, meeting, screens
from .auth import CurrentPrincipal
from .config import settings
from .db import tx
from .errors import Problem
from .i18n import request_locale
from .i18n import t as tr
from .ids import stable, uuid7
from .limits import RateLimit
from .recurrence import day_range

page_router = APIRouter(include_in_schema=False)
router = APIRouter(prefix="/api/v1/admin/web-calendars")
PATH = "/embed/calendar/"
MAX = 20
ROWS = 500  # wie in cf_web_calendar
HOST = re.compile(r"(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]")
LINK = re.compile(r"://|\bwww\.|\b[a-z][a-z0-9-]+\.[a-z]{2,}/\S", re.I)
# Einwahl als Freitext: Rufnummer, Kennung in Gruppen, Kennwort oder ein bekannter Dienst ohne Pfad
DIAL = re.compile(
    r"\+\d[\d ()/-]{6,}|\b0\d{2,5}[ /-]\d{4,}|\b\d{3}[ -]\d{3,4}[ -]\d{3,4}\b"
    r"|\b(?:pin|passcode|kenncode|meeting[ -]?id)\b|"
    + "|".join(re.escape(h) for hosts in meeting.SERVICES.values() for h in hosts),
    re.I,
)
COORDS = re.compile(r"[-+]?\d{1,3}[.,]\d{3,}\D{1,4}[-+]?\d{1,3}[.,]\d{3,}")
CONTROL = re.compile(r"[\x00-\x1f\x7f\x85\u2028\u2029]+")

# Je Anschluss, gezählt vor dem Nachsehen: So sagt auch 429 nichts darüber, ob es einen Link gibt
PER_IP = RateLimit(120, 60)
PER_PROXY = RateLimit(120 * login_email.SHARED_FACTOR, 60)  # interne Adresse: dahinter stehen alle


# ---------------------------------------------------------------- öffentlich


def public_place(meet: dict | None, location: str | None) -> str | None:
    """Ortsname für alle: ohne Treffen, Links, Einwahldaten und Koordinaten, auch wenn sie jemand in „Ort“ schrieb"""
    place = _line(meeting.split(meet, location).location or "")
    return None if not place or any(r.search(place) for r in (LINK, DIAL, COORDS)) else place


def _line(v: str) -> str:
    return " ".join(CONTROL.sub(" ", v).split())


def ancestors(domains: list[str]) -> str:
    """Quellen für `frame-ancestors`; mit und ohne `www.`, weil kaum jemand weiß, welche die eigene Website nutzt"""
    if not domains:
        return "*"
    both = {h for d in domains for h in (d, d.removeprefix("www.") if d.startswith("www.") else f"www.{d}")}
    return " ".join(f"https://{h}" for h in sorted(both))


def _headers(domains: list[str], cache: str) -> dict[str, str]:
    # Caddy setzt hier keine Kopfzeilen (sonst stünde X-Frame-Options dabei), deshalb alle an einer Stelle
    return {"Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; "
                                       f"base-uri 'none'; form-action 'none'; frame-ancestors {ancestors(domains)}",
            "Cache-Control": cache, "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff",
            "X-Robots-Tag": "noindex", "Vary": "Accept-Language",
            "Permissions-Policy": "camera=(), microphone=(), payment=(), usb=(), geolocation=()"}


def _wait(request: Request) -> int:
    """0 = erlaubt, sonst Sekunden"""
    ip = login_email._client_ip(request)
    return math.ceil((PER_PROXY if login_email._shared(ip) else PER_IP).wait(ip))


def _load(token: str) -> dict | None:
    with tx() as conn:
        return conn.execute(text("SELECT cf_web_calendar(:h)"), {"h": screens.link_hash(token)}).scalar_one()


def _locale(request: Request, lang: str | None) -> str:
    """`?lang=` geht vor: Eine deutsche Website soll auch im englischen Browser deutsch bleiben können"""
    return lang if lang in ("de", "en") else request_locale(request)


def _cached(request: Request, response: Response) -> Response:
    etag = '"' + hashlib.sha256(response.body).hexdigest()[:32] + '"'
    response.headers["ETag"] = etag
    if request.headers.get("if-none-match") != etag:
        return response
    keep = {k: v for k, v in response.headers.items() if k not in ("content-length", "content-type")}
    return Response(status_code=304, headers=keep)


def render_ics(data: dict, loc: str, now: datetime) -> bytes:
    """Kalender-Abo. Die Kennung ist je Kalender abgeleitet: Die ID des Termins bleibt im Verein, und wer dazu das
    eigene Abo hat, bekommt keine zwei Fassungen desselben Eintrags. Text maskiert `icalendar`."""
    cal = Calendar()
    cal.add("prodid", "-//clubforge//Website//DE")
    cal.add("version", "2.0")
    cal.add("calscale", "GREGORIAN")
    cal.add("x-wr-calname", _line(data["name"]))
    cal.add("refresh-interval;value=duration", "PT1H")
    stamp = now.replace(minute=0, second=0, microsecond=0)  # nie, wann jemand den Termin geändert hat
    for e in data["events"]:
        ev = Event()
        start, end = datetime.fromisoformat(e["start_at"]), datetime.fromisoformat(e["end_at"])
        if e["all_day"]:
            start, end = day_range(start, end, e["tzid"])
        else:
            start, end = start.astimezone(UTC), end.astimezone(UTC)
        ev.add("uid", f"{stable('web_calendar', UUID(data['id']), UUID(e['id']))}@clubforge")
        ev.add("dtstamp", stamp)
        ev.add("dtstart", start)
        ev.add("dtend", end)
        title = _line(e["title"])
        ev.add("summary", tr(loc, "ical.cancelled_prefix", "ABGESAGT: ") + title if e["cancelled"] else title)
        ev.add("status", "CANCELLED" if e["cancelled"] else "CONFIRMED")
        if place := public_place(e["meeting"], e["location"]):
            ev.add("location", place)
        if names := _names(e):
            ev.add("categories", names)
        cal.add_component(ev)
    return cal.to_ical()


def _names(e: dict) -> list[str]:
    """Gruppen, dann Abteilungen; heißt beides gleich, steht es einmal da"""
    return list(dict.fromkeys(_line(n) for n in (*e["groups"], *e["departments"])))


# Vor der Seite: `{token}` nähme sonst auch „….ics“
@page_router.get(PATH + "{token}.ics")
def feed(token: str, request: Request, lang: str | None = None) -> Response:
    if wait := _wait(request):
        return PlainTextResponse("Zu viele Abrufe. Bitte später erneut versuchen.\n", 429,
                                 {**_headers([], "no-store"), "Retry-After": str(wait)})
    data = _load(token)
    if data is None:
        return PlainTextResponse("Diesen Kalender gibt es nicht.\n", 404, _headers([], "no-store"))
    body = render_ics(data, _locale(request, lang), datetime.now(UTC))
    return _cached(request, Response(body, media_type="text/calendar; charset=utf-8",
                                     headers=_headers(data["domains"], "public, max-age=300")))


@page_router.get(PATH + "{token}")
def show(token: str, request: Request, lang: str | None = None) -> Response:
    loc = _locale(request, lang)
    if wait := _wait(request):
        r = _page(request, loc, "busy", 429, None)
        r.headers["Retry-After"] = str(wait)
        return r
    data = _load(token)
    if data is None:
        return _page(request, loc, "missing", 404, None)
    return _cached(request, _page(request, loc, "calendar", 200, data, token))


def _page(request: Request, loc: str, kind: str, status: int, data: dict | None, token: str = "") -> Response:
    ics = f"{settings.public_url}{PATH}{token}.ics"
    brand = club_config.cached().get("brand") or {}
    r = login_email.page(
        request, kind, status, template="web_calendar", locale=loc,
        name=data["name"] if data else "", theme=data["theme"] if data else "auto",
        primary_dark=brand.get("primary_dark") or settings.club.primary_dark,
        days=screens.days(loc, [{**e, "names": _names(e)} for e in data["events"]], datetime.now(UTC), rows=ROWS,
                          place=public_place, years=True) if data else [],
        webcal="webcal://" + ics.split("://", 1)[1],
        labels={"subscribe": tr(loc, "web_calendar.subscribe"), "cancelled": tr(loc, "screen_page.cancelled"),
                "all_day": tr(loc, "screen_page.all_day")})
    del r.headers["X-Frame-Options"]  # das Einbetten regelt hier allein `frame-ancestors`
    for k, v in _headers(data["domains"] if data else [], "public, max-age=300" if data else "no-store").items():
        r.headers[k] = v
    return r


# ---------------------------------------------------------------- Verwaltung (nur Vereins-Admins, nur online)


class CalendarIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: str = Field(min_length=1, max_length=80)
    rudel_ids: list[UUID] = Field(default_factory=list, max_length=50)
    groups_only: bool = Field(default=False,
                              description="ohne Termine für den ganzen Verein, etwa für Abteilungsseiten")
    days: int = Field(default=90, ge=1, le=366)
    show_location: bool = True
    theme: Literal["auto", "light", "dark"] = "auto"
    domains: list[str] = Field(default_factory=list, max_length=10,
                               description="Websites, die die Seite einbetten dürfen; leer: alle")

    @field_validator("domains")
    @classmethod
    def _hosts(cls, v: list[str]) -> list[str]:
        """Nur der Host zählt; er landet in einer Kopfzeile und muss deshalb genau stimmen"""
        out: list[str] = []
        for raw in v:
            try:
                host = (urlsplit(raw if "://" in raw else f"https://{raw}").hostname or "").encode("idna").decode()
            except ValueError:  # auch UnicodeError
                host = ""
            if not HOST.fullmatch(host):
                raise ValueError("Das ist keine gültige Adresse einer Website, zum Beispiel verein.example.org")
            if host not in out:
                out.append(host)
        return out

    @model_validator(mode="after")
    def _needs_group(self) -> "CalendarIn":
        if self.groups_only and not self.rudel_ids:
            raise ValueError("Nur gewählte Gruppen geht erst mit mindestens einer Gruppe")
        return self


class CalendarOut(CalendarIn):
    id: UUID
    active: bool
    last_seen_at: datetime | None
    created_at: datetime


class CalendarLink(CalendarOut):
    """Die drei Adressen stehen nur in dieser einen Antwort"""

    url: str
    ics_url: str
    embed: str = Field(description="HTML zum Einfügen in die Website")


class ActiveIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    active: bool


FIELDS = ("name", "rudel_ids", "groups_only", "days", "show_location", "theme", "domains")
COLS = f"id, {', '.join(FIELDS)}, active, last_seen_at, created_at"


def _get(conn: Connection, id_: UUID) -> dict:
    r = conn.execute(text(f"SELECT {COLS} FROM web_calendar WHERE id = :i FOR UPDATE"),
                     {"i": id_}).mappings().one_or_none()
    if r is None:
        raise Problem(404, "not_found", "Diesen Kalender gibt es nicht mehr")
    return dict(r)


def _snapshot(c: dict) -> dict:
    return {k: c[k] for k in (*FIELDS, "active")}


def _with_link(row: dict, token: str) -> CalendarLink:
    url = f"{settings.public_url}{PATH}{token}"
    embed = (f'<iframe src="{html.escape(url)}" title="{html.escape(_line(row["name"]))}" loading="lazy" '
             'style="width:100%;height:600px;border:0"></iframe>')
    return CalendarLink(**row, url=url, ics_url=f"{url}.ics", embed=embed)


@router.get("")
def list_calendars(p: CurrentPrincipal) -> list[CalendarOut]:
    with tx(p.member_id) as conn:
        screens.require_admin(conn, p)
        return [CalendarOut(**r) for r in conn.execute(
            text(f"SELECT {COLS} FROM web_calendar ORDER BY lower(name), id")).mappings()]


@router.post("", status_code=201)
def create_calendar(body: CalendarIn, p: CurrentPrincipal) -> CalendarLink:
    token = secrets.token_urlsafe(32)
    with tx(p.member_id) as conn:
        screens.require_admin(conn, p)
        if conn.execute(text("SELECT count(*) FROM web_calendar")).scalar_one() >= MAX:
            raise Problem(409, "limit_reached", "Mehr als 20 Kalender gehen nicht")
        body.rudel_ids = screens.public_groups(conn, body.rudel_ids)
        id_ = uuid7()
        conn.execute(text("""INSERT INTO web_calendar (id, name, token_hash, rudel_ids, groups_only, days,
                                                       show_location, theme, domains)
                             VALUES (:i, :name, :h, :rudel_ids, :groups_only, :days,
                                     :show_location, :theme, :domains)"""),
                     {"i": id_, "h": screens.link_hash(token), **body.model_dump()})
        out = _get(conn, id_)
        audit.write(conn, p.member_id, "web_calendar.create", "web_calendar", id_, after=_snapshot(out))
    return _with_link(out, token)


@router.put("/{id_}")
def update_calendar(id_: UUID, body: CalendarIn, p: CurrentPrincipal) -> CalendarOut:
    with tx(p.member_id) as conn:
        screens.require_admin(conn, p)
        before = _get(conn, id_)
        body.rudel_ids = screens.public_groups(conn, body.rudel_ids)
        conn.execute(text("""UPDATE web_calendar SET name = :name, rudel_ids = :rudel_ids, groups_only = :groups_only,
                               days = :days, show_location = :show_location, theme = :theme, domains = :domains,
                               updated_at = now()
                             WHERE id = :i"""), {"i": id_, **body.model_dump()})
        out = _get(conn, id_)
        audit.write(conn, p.member_id, "web_calendar.update", "web_calendar", id_, before=_snapshot(before),
                    after=_snapshot(out))
    return CalendarOut(**out)


@router.put("/{id_}/active")
def set_active(id_: UUID, body: ActiveIn, p: CurrentPrincipal) -> CalendarOut:
    """Aus: Der Link antwortet wie einer, den es nie gab. Wieder an: Er gilt weiter, die Website bleibt, wie sie ist"""
    with tx(p.member_id) as conn:
        screens.require_admin(conn, p)
        before = _get(conn, id_)
        if before["active"] != body.active:
            conn.execute(text("UPDATE web_calendar SET active = :a, updated_at = now() WHERE id = :i"),
                         {"i": id_, "a": body.active})
            audit.write(conn, p.member_id, "web_calendar.enable" if body.active else "web_calendar.disable",
                        "web_calendar", id_, before={"active": before["active"]},
                        after={"name": before["name"], "active": body.active})
    return CalendarOut(**{**before, "active": body.active})


@router.post("/{id_}/link")
def new_link(id_: UUID, p: CurrentPrincipal) -> CalendarLink:
    """Neuer Link; der alte gilt sofort nicht mehr, auch als Kalender-Abo"""
    token = secrets.token_urlsafe(32)
    with tx(p.member_id) as conn:
        screens.require_admin(conn, p)
        _get(conn, id_)
        conn.execute(text("""UPDATE web_calendar SET token_hash = :h, last_seen_at = NULL, updated_at = now()
                             WHERE id = :i"""), {"i": id_, "h": screens.link_hash(token)})
        out = _get(conn, id_)
        audit.write(conn, p.member_id, "web_calendar.link", "web_calendar", id_, after={"name": out["name"]})
    return _with_link(out, token)


@router.delete("/{id_}", status_code=204)
def delete_calendar(id_: UUID, p: CurrentPrincipal) -> Response:
    with tx(p.member_id) as conn:
        screens.require_admin(conn, p)
        before = _get(conn, id_)
        conn.execute(text("DELETE FROM web_calendar WHERE id = :i"), {"i": id_})
        audit.write(conn, p.member_id, "web_calendar.delete", "web_calendar", id_, before=_snapshot(before))
    return Response(status_code=204)
