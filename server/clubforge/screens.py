"""Bildschirm im Vereinsheim (docs/betrieb/bildschirm.md): `GET /anzeige/<token>` zeigt kommende Termine ohne Konto.

Der Link ist das einzige Geheimnis: Wer ihn hat, sieht die Seite. Deshalb zeigt sie nur, was an einer Wand hängen darf
(`cf_screen`, Migration 0081): Titel, Zeit, Ort und Gruppe, keine Personen und keine Texte. Verwaltet wird über REST und
nicht als Command, weil `command_log` das Ergebnis samt Link aufhöbe.

Die Seite holt sich jede Minute selbst neu. `meta refresh` wäre einfacher, bliebe aber beim ersten Update des Servers
auf der Fehlerseite des Browsers stehen, und am Bildschirm sitzt niemand. Das Skript steht mit Prüfsumme in der CSP."""

import base64
import hashlib
import secrets
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import Connection, text

from . import audit, authz, login_email, meeting
from .auth import CurrentPrincipal
from .config import settings
from .db import tx
from .errors import Problem
from .i18n import request_locale
from .i18n import t as tr
from .ids import uuid7

page_router = APIRouter(include_in_schema=False)
router = APIRouter(prefix="/api/v1/admin/screens")
BERLIN = ZoneInfo("Europe/Berlin")
MAX = 20
ROWS = 12  # mehr passt auf keinen Bildschirm

SCRIPT = """
setInterval(async () => {
  try {
    const r = await fetch(location.href, { cache: 'no-store', credentials: 'omit' });
    if (r.status >= 500 || r.status === 429) throw 0;
    const page = new DOMParser().parseFromString(await r.text(), 'text/html');
    document.querySelector('main').replaceWith(page.querySelector('main'));
  } catch { document.querySelector('main').classList.add('stale'); }
}, 60000);
"""
HASH = base64.b64encode(hashlib.sha256(SCRIPT.encode()).digest()).decode()
CSP = (f"default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; script-src 'sha256-{HASH}'; "
       "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")


def link_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


# ---------------------------------------------------------------- Seite


def _day(loc: str, d: date, today: date, years: bool) -> str:
    if d <= today:  # auch was gestern begann und noch läuft
        return tr(loc, "screen_page.today")
    if d == today + timedelta(days=1):
        return tr(loc, "screen_page.tomorrow")
    label = tr(loc, "screen_page.date", weekday=tr(loc, f"screen_page.weekday.{d.weekday()}"), day=d.day,
               month=tr(loc, f"screen_page.month.{d.month}"))
    return f"{label} {d.year}" if years and d.year != today.year else label


def days(loc: str, events: list[dict], now: datetime, *, rows: int = ROWS,
         place: Callable[[dict | None, str | None], str | None] = meeting.label, years: bool = False) -> list[dict]:
    """Termine je Tag in Vereinszeit, höchstens `rows`. `place` macht aus Treffen und Ort, was dort stehen darf (nie
    den Link: hier liest jede Person mit), `years` nennt das Jahr, wenn es ein anderes ist."""
    out: list[dict] = []
    today = now.astimezone(BERLIN).date()
    for e in events[:rows]:
        start, end = (datetime.fromisoformat(e[k]).astimezone(BERLIN) for k in ("start_at", "end_at"))
        label = _day(loc, start.date(), today, years)
        if not out or out[-1]["label"] != label:
            out.append({"label": label, "events": []})
        last = end - timedelta(seconds=1)  # ein Ende um 0 Uhr zählt nicht als weiterer Tag
        if e["all_day"]:
            until = f"{last.day}.{last.month}." if last.date() > start.date() else ""
        else:
            until = f"{end:%H:%M}" if end - start < timedelta(days=1) else f"{end.day}.{end.month}."
        where = place(e.pop("meeting", None), e["location"])
        out[-1]["events"].append({**e, "location": where, "time": "" if e["all_day"] else f"{start:%H:%M}",
                                  "until": until})
    return out


@page_router.get("/anzeige/{token}")
def show(token: str, request: Request) -> Response:
    with tx() as conn:
        data = conn.execute(text("SELECT cf_screen(:h)"), {"h": link_hash(token)}).scalar_one()
    now = datetime.now(UTC)
    # Vor dem Bildschirm sitzt niemand, der eine Sprache wählt: Es gilt die des Browsers
    loc = request_locale(request)
    r = login_email.page(request, "screen" if data else "missing", 200 if data else 404, template="screen_page",
                         csp=CSP, script=SCRIPT, name=data["name"] if data else "",
                         days=days(loc, data["events"], now) if data else [], news=data["news"] if data else [],
                         labels={k: tr(loc, f"screen_page.{k}") for k in ("news", "cancelled", "all_day", "stale")},
                         as_of=tr(loc, "screen_page.as_of", time=f"{now.astimezone(BERLIN):%H:%M}"))
    r.headers["X-Robots-Tag"] = "noindex"
    return r


# ---------------------------------------------------------------- Verwaltung (nur Vereins-Admins, nur online)


class ScreenIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: str = Field(min_length=1, max_length=80)
    rudel_ids: list[UUID] = Field(default_factory=list, max_length=50)
    days: int = Field(default=7, ge=1, le=31)
    show_location: bool = True
    show_news: bool = False


class ScreenOut(ScreenIn):
    id: UUID
    last_seen_at: datetime | None
    created_at: datetime


class ScreenLink(ScreenOut):
    url: str = Field(description="steht nur in dieser einen Antwort")


COLS = "id, name, rudel_ids, days, show_location, show_news, last_seen_at, created_at"


def require_admin(conn: Connection, p) -> None:
    if not authz.db_is_club_admin(conn, p.member_id):
        raise Problem(403, "forbidden", "Nur Vereins-Admins dürfen das")


def _get(conn: Connection, id_: UUID) -> dict:
    r = conn.execute(text(f"SELECT {COLS} FROM screen WHERE id = :i FOR UPDATE"), {"i": id_}).mappings().one_or_none()
    if r is None:
        raise Problem(404, "not_found", "Diesen Bildschirm gibt es nicht mehr")
    return dict(r)


def _snapshot(s: dict) -> dict:
    return {k: s[k] for k in ("name", "rudel_ids", "days", "show_location", "show_news")}


def public_groups(conn: Connection, ids: list[UUID]) -> list[UUID]:
    """Gruppen, deren Termine ohne Konto sichtbar sein dürfen (Bildschirme und Kalender für die Website)"""
    ids = sorted(set(ids))
    n = conn.execute(text("""SELECT count(*) FROM rudel WHERE id = ANY(:i) AND visibility <> 'private'
                             AND archived_at IS NULL"""), {"i": ids}).scalar_one()
    if n != len(ids):
        raise Problem(422, "invalid_group", "Zur Wahl stehen nur Gruppen, die nicht privat oder archiviert sind")
    return ids


def _link() -> tuple[str, str]:
    token = secrets.token_urlsafe(32)
    return f"{settings.public_url}/anzeige/{token}", link_hash(token)


@router.get("")
def list_screens(p: CurrentPrincipal) -> list[ScreenOut]:
    with tx(p.member_id) as conn:
        require_admin(conn, p)
        return [ScreenOut(**r) for r in conn.execute(
            text(f"SELECT {COLS} FROM screen ORDER BY lower(name), id")).mappings()]


@router.post("", status_code=201)
def create_screen(body: ScreenIn, p: CurrentPrincipal) -> ScreenLink:
    url, digest = _link()
    with tx(p.member_id) as conn:
        require_admin(conn, p)
        if conn.execute(text("SELECT count(*) FROM screen")).scalar_one() >= MAX:
            raise Problem(409, "limit_reached", "Mehr als 20 Bildschirme gehen nicht")
        body.rudel_ids = public_groups(conn, body.rudel_ids)
        id_ = uuid7()
        conn.execute(text("""INSERT INTO screen (id, name, token_hash, rudel_ids, days, show_location, show_news)
                             VALUES (:i, :name, :h, :rudel_ids, :days, :show_location, :show_news)"""),
                     {"i": id_, "h": digest, **body.model_dump()})
        out = _get(conn, id_)
        audit.write(conn, p.member_id, "screen.create", "screen", id_, after=_snapshot(out))
    return ScreenLink(**out, url=url)


@router.put("/{id_}")
def update_screen(id_: UUID, body: ScreenIn, p: CurrentPrincipal) -> ScreenOut:
    with tx(p.member_id) as conn:
        require_admin(conn, p)
        before = _get(conn, id_)
        body.rudel_ids = public_groups(conn, body.rudel_ids)
        conn.execute(text("""UPDATE screen SET name = :name, rudel_ids = :rudel_ids, days = :days,
                               show_location = :show_location, show_news = :show_news, updated_at = now()
                             WHERE id = :i"""), {"i": id_, **body.model_dump()})
        out = _get(conn, id_)
        audit.write(conn, p.member_id, "screen.update", "screen", id_, before=_snapshot(before), after=_snapshot(out))
    return ScreenOut(**out)


@router.post("/{id_}/link")
def new_link(id_: UUID, p: CurrentPrincipal) -> ScreenLink:
    """Neuer Link; der alte gilt sofort nicht mehr"""
    url, digest = _link()
    with tx(p.member_id) as conn:
        require_admin(conn, p)
        _get(conn, id_)
        conn.execute(text("UPDATE screen SET token_hash = :h, last_seen_at = NULL, updated_at = now() WHERE id = :i"),
                     {"i": id_, "h": digest})
        out = _get(conn, id_)
        audit.write(conn, p.member_id, "screen.link", "screen", id_, after={"name": out["name"]})
    return ScreenLink(**out, url=url)


@router.delete("/{id_}", status_code=204)
def delete_screen(id_: UUID, p: CurrentPrincipal) -> Response:
    with tx(p.member_id) as conn:
        require_admin(conn, p)
        before = _get(conn, id_)
        conn.execute(text("DELETE FROM screen WHERE id = :i"), {"i": id_})
        audit.write(conn, p.member_id, "screen.delete", "screen", id_, before=_snapshot(before))
    return Response(status_code=204)
