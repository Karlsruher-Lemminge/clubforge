"""Lesebestätigung (SPEC.md F-CHAT-04): wer eine eigene Nachricht gelesen hat, und der eigene Schalter.

Auf Abruf statt im Sync: Ein Lesestand je Person und Unterhaltung für alle Beteiligten hieße bei jedem Lesen eine
Änderung auf jedem Gerät, und die Rohdaten verrieten, was die Schalter verbergen. Die App fragt nur zur letzten eigenen
Nachricht und wenn jemand die Namen öffnet.

Namen gibt es nur für die, die gelesen haben. Alle übrigen sind eine Zahl: Ob jemand nicht gelesen, die Bestätigung
ausgeschaltet oder die fragende Person blockiert hat, ist daran nicht zu erkennen."""

from uuid import UUID

from fastapi import APIRouter, Response
from pydantic import BaseModel
from sqlalchemy import Connection, text

from . import club_config
from .auth import CurrentPrincipal
from .db import tx
from .errors import Problem
from .poll_results import READERS

router = APIRouter(prefix="/api/v1")

NOTHING = {"enabled": False, "names": None, "others": None}


class ReceiptsIn(BaseModel):
    on: bool


def _setting(conn: Connection, member_id: UUID) -> dict:
    on = conn.execute(text("SELECT enabled FROM read_receipt WHERE member_id = :m"), {"m": member_id}).scalar()
    return {"club": club_config.read_receipts(conn), "on": on is not False}


@router.get("/me/read-receipts")
def my_setting(p: CurrentPrincipal) -> dict:
    with tx(p.member_id) as conn:
        return _setting(conn, p.member_id)


@router.put("/me/read-receipts")
def set_mine(body: ReceiptsIn, p: CurrentPrincipal) -> dict:
    """Wieder einschalten gilt ab jetzt; ein zweites „an“ ändert nichts."""
    with tx(p.member_id) as conn:
        if body.on != _setting(conn, p.member_id)["on"]:
            conn.execute(text("""INSERT INTO read_receipt (member_id, enabled, since)
                                 VALUES (:m, :on, CASE WHEN :on THEN now() END)
                                 ON CONFLICT (member_id) DO UPDATE SET enabled = excluded.enabled,
                                   since = excluded.since"""), {"m": p.member_id, "on": body.on})
        return _setting(conn, p.member_id)


@router.get("/messages/{message_id}/readers")
def readers(message_id: UUID, p: CurrentPrincipal, response: Response) -> dict:
    """`enabled`: im Verein und bei mir an. `names` ist `null`, wenn die Nachricht älter ist als das Einschalten."""
    response.headers["Cache-Control"] = "no-store"
    with tx(p.member_id) as conn:
        msg = conn.execute(text("""SELECT author_id, created_at FROM message
                                   WHERE id = :m AND deleted_at IS NULL AND (expires_at IS NULL OR expires_at > now())
                                """), {"m": message_id}).one_or_none()
        if msg is None:
            raise Problem(404, "not_found", "Nachricht nicht gefunden")
        if msg.author_id != p.member_id:
            raise Problem(403, "forbidden", "Das siehst du nur bei deinen eigenen Nachrichten")
        since = conn.execute(text("SELECT cf_my_receipts_from()")).scalar()
        if since is None:
            return NOTHING
        if msg.created_at < since:
            return {**NOTHING, "enabled": True}
        read = set(conn.execute(text("SELECT cf_message_readers(:m)"), {"m": message_id}).scalars())
        circle = [r for r in conn.execute(text(READERS), {"p": message_id}) if r.id != p.member_id]
    names = [{"id": str(r.id), "name": r.display_name} for r in circle if r.id in read]
    return {"enabled": True, "names": names, "others": len(circle) - len(names)}
