"""Live-Standort im Chat (SPEC.md F-CHAT-10, Modul `live_location`, Standard aus; Migration 0093).

Ein kurzlebiger REST-Weg ohne Sync und ohne Commands: Der Sync hielte den Punkt auf jedem Gerät, `command_log` und
`domain_event` hielten ihn auf dem Server. Hier gibt es eine Zeile je Person und Chat, die der nächste Punkt
überschreibt. Koordinaten stehen nur im Rumpf der Anfrage, nie in URL, Protokoll, Audit oder Ereignis; auch dass jemand
teilt, wird nirgends festgehalten."""

from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Response
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import Connection, text
from sqlalchemy.exc import DBAPIError

from . import chats, club_config
from .auth import CurrentPrincipal
from .db import engine, tx
from .errors import Problem

MODULE = "live_location"
KINDS = ("event", "ride", "dm")
MAX = timedelta(hours=24)
MIN_GAP_S = 5  # die App sendet höchstens alle 15 s
DIGITS = 4  # rund 11 m: genug, um sich zu finden

router = APIRouter(prefix="/api/v1", tags=["live"])


class Start(BaseModel):
    """`minutes` oder `until_end` (nur Terminchat). Termin oder Fahrt nennen, falls es den Chat noch nicht gibt."""
    minutes: Literal[15, 60, 480, 1440] | None = None
    until_end: bool = False
    occurrence_id: UUID | None = None
    ride_id: UUID | None = None

    @model_validator(mode="after")
    def _one(self) -> "Start":
        if (self.minutes is None) != self.until_end:
            raise ValueError("Entweder eine Dauer oder „bis zum Ende“ angeben")
        return self


class Point(BaseModel):
    shares: Annotated[list[UUID], Field(min_length=1, max_length=50)]
    lat: Annotated[float, Field(ge=-90, le=90, allow_inf_nan=False)]
    lon: Annotated[float, Field(ge=-180, le=180, allow_inf_nan=False)]
    accuracy: Annotated[float, Field(ge=0, le=100_000, allow_inf_nan=False)] | None = None


def _iso(d: datetime | None) -> str | None:
    return d and d.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _allowed(conn: Connection, actor: UUID, conv) -> None:
    """Teilen darf, wer dort schreiben darf; gilt bei jedem Punkt erneut."""
    if conv.kind not in KINDS:
        raise Problem(422, "invalid_command", "Den Standort teilst du nur in Termin-, Fahrt- und Direktchats")
    club_config.require_conversation(conn, conv.kind)
    chats._check_can_post(conn, actor, conv)


def _event_end(conn: Connection, occurrence_id: UUID | None) -> datetime | None:
    """Ende des Termins, solange es bevorsteht (RLS: nur sichtbare Termine)."""
    return conn.execute(text("""SELECT end_at FROM occurrence
                                WHERE id = :o AND cancelled_at IS NULL AND end_at > now()"""),
                        {"o": occurrence_id}).scalar_one_or_none()


@router.get("/conversations/{conversation_id}/live", dependencies=[club_config.module_gate(MODULE)])
def state(conversation_id: UUID, p: CurrentPrincipal, response: Response, occurrence_id: UUID | None = None) -> dict:
    """Wer gerade teilt, und bis wann der Termin geht (für „Bis zum Ende“). Ohne Chat: niemand."""
    response.headers["Cache-Control"] = "no-store"
    with tx(p.member_id) as conn:
        conv = chats._conversation(conn, conversation_id)
        if conv is not None and conv.kind not in KINDS:
            raise Problem(422, "invalid_command", "Den Standort teilst du nur in Termin-, Fahrt- und Direktchats")
        end = _event_end(conn, conv.occurrence_id if conv and conv.kind == "event" else occurrence_id)
        rows = conn.execute(text("SELECT * FROM cf_live_points(:c)"), {"c": conversation_id}).all()
        now = conn.execute(text("SELECT now()")).scalar_one()
    return {"now": _iso(now), "event_end": _iso(end), "people": [
        {"id": str(r.member_id), "name": r.display_name, "expires_at": _iso(r.expires_at), "lat": r.lat, "lon": r.lon,
         "accuracy": r.accuracy, "at": _iso(r.at)} for r in rows]}


@router.post("/conversations/{conversation_id}/live", dependencies=[club_config.module_gate(MODULE)])
def start(conversation_id: UUID, body: Start, p: CurrentPrincipal) -> dict:
    """Beginnt neu oder ändert die Dauer; ein vorhandener Punkt bleibt."""
    with tx(p.member_id) as conn:
        conv = chats._conversation(conn, conversation_id)
        if conv is None:
            if body.occurrence_id is None and body.ride_id is None:
                raise Problem(404, "not_found", "Unterhaltung nicht gefunden")
            conv = chats._lazy_chat(conn, p.member_id, conversation_id, body.occurrence_id, body.ride_id)
        _allowed(conn, p.member_id, conv)
        now = conn.execute(text("SELECT now()")).scalar_one()
        if body.until_end:
            end = _event_end(conn, conv.occurrence_id) if conv.kind == "event" else None
            if end is None:
                raise Problem(409, "event_over", "Der Termin ist schon zu Ende oder hat kein Ende")
            until = min(end, now + MAX)
        else:
            until = now + timedelta(minutes=body.minutes or 0)
        share = conn.execute(text("""
            INSERT INTO live_location (conversation_id, member_id, expires_at) VALUES (:c, :m, :u)
            ON CONFLICT (conversation_id, member_id)
            DO UPDATE SET expires_at = excluded.expires_at, started_at = now(), share = gen_random_uuid()
            RETURNING share"""), {"c": conv.id, "m": p.member_id, "u": until}).scalar_one()
    return {"expires_at": _iso(until), "share": str(share)}


@router.delete("/conversations/{conversation_id}/live", status_code=204)
def stop(conversation_id: UUID, p: CurrentPrincipal) -> Response:
    """Löscht die Zeile sofort. Geht immer, auch wenn das Modul aus ist oder der Chat nicht mehr offensteht."""
    with tx(p.member_id) as conn:
        conn.execute(text("DELETE FROM live_location WHERE conversation_id = :c AND member_id = :m"),
                     {"c": conversation_id, "m": p.member_id})
    return Response(status_code=204)


@router.put("/live/point", dependencies=[club_config.module_gate(MODULE)])
def point(body: Point, p: CurrentPrincipal) -> dict:
    """Ein Punkt für die genannten Freigaben. Eine auf einem anderen Gerät neu begonnene kennt dieses hier nicht: Sonst
    schickte der Rechner zu Hause seinen Ort in eine Freigabe, die unterwegs begann."""
    try:
        keep, due, ended = _store(p.member_id, body)
    except DBAPIError:
        # Der Fehler nennt die Werte der Anweisung und stünde so im Protokoll
        raise Problem(503, "server_unavailable", "Der Server ist gerade nicht erreichbar") from None
    # erst nach dem Commit ablehnen: das Löschen soll bleiben
    if not keep:
        raise Problem(409, "not_sharing", "Du teilst deinen Standort gerade nicht")
    if not due:
        raise Problem(429, "rate_limited", "Zu viele Punkte in kurzer Zeit")
    return {"sharing": [str(c) for c in keep], "ended": ended}


def _store(member_id: UUID, body: Point) -> tuple[list[UUID], list[UUID], bool]:
    """Chats, in denen weiter geteilt wird, davon die mit neuem Punkt, und ob eine Freigabe endete."""
    ended = False
    with tx(member_id) as conn:
        mine = conn.execute(text("""SELECT conversation_id, expires_at > now() AS live,
                                           coalesce(at > now() - make_interval(secs => :gap), false) AS early
                                    FROM live_location WHERE member_id = :m AND share = ANY(:s) FOR UPDATE"""),
                            {"m": member_id, "s": body.shares, "gap": MIN_GAP_S}).all()
        keep = []
        for r in mine:
            try:
                conv = chats._conversation(conn, r.conversation_id) if r.live else None
                if conv is not None:
                    _allowed(conn, member_id, conv)
                    keep.append(r)
                    continue
            except Problem:
                pass
            ended = True
            conn.execute(text("DELETE FROM live_location WHERE conversation_id = :c AND member_id = :m"),
                         {"c": r.conversation_id, "m": member_id})
        due = [r.conversation_id for r in keep if not r.early]
        if due:
            conn.execute(text("""UPDATE live_location SET lat = :lat, lon = :lon, accuracy = :acc, at = now()
                                 WHERE member_id = :m AND conversation_id = ANY(:c)"""),
                         {"m": member_id, "c": due, "lat": round(body.lat, DIGITS), "lon": round(body.lon, DIGITS),
                          "acc": None if body.accuracy is None else round(body.accuracy, -1)})
    return [r.conversation_id for r in keep], due, ended


def end_all(conn: Connection, member_id: UUID) -> None:
    """Beim Abmelden: Wer geht, teilt nicht weiter."""
    conn.execute(text("DELETE FROM live_location WHERE member_id = :m"), {"m": member_id})


def sweep(conn: Connection) -> int:
    """Jede Minute: abgelaufen, Modul aus, Chat nicht mehr lesbar, gesperrt, deaktiviert oder nirgends angemeldet."""
    on = club_config.modules(club_config.load(conn)).get(MODULE, False)
    return conn.execute(text("""
        DELETE FROM live_location l
        WHERE NOT :on OR l.expires_at <= now() OR NOT cf_live_reader(l.conversation_id, l.member_id)
           OR NOT EXISTS (SELECT 1 FROM session s WHERE s.member_id = l.member_id AND s.revoked_at IS NULL
                                                    AND s.expires_at > now())
           OR EXISTS (SELECT 1 FROM member_sanction x WHERE x.member_id = l.member_id AND x.kind = 'mute'
                        AND x.rudel_id IS NULL AND x.lifted_at IS NULL AND x.until > now())"""), {"on": on}).rowcount


def sweep_once() -> int:
    with engine.begin() as conn:
        return sweep(conn)
