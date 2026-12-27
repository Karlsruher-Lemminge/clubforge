"""Änderungsverlauf eines Termins (SPEC.md F-EVT-02 AK6): wer wann Zeit, Ort, Titel, Limit oder Absage geändert hat,
für alle, die den Termin bearbeiten dürfen.

Nur online über REST, nicht im Sync. Quelle ist das Protokoll der Ereignisse (13 Monate, `lifecycle.EVENT_RETENTION`);
eine Zeile je Transaktion. Bis 0.8.14 nannten die Ereignisse nur die geänderten Felder: dann fehlen vorher und nachher.
Namen liest die API unter RLS; wer anonymisiert ist, hat keinen."""

from uuid import UUID

from fastapi import APIRouter
from sqlalchemy import text

from . import events
from .auth import CurrentPrincipal
from .db import tx
from .errors import Problem

router = APIRouter(prefix="/api/v1")

FIELDS = ("time", "location", "title", "capacity")
LIMIT = 100


def _changes(ev) -> dict[str, list | None]:
    """Geänderte Felder eines Ereignisses mit [vorher, nachher]; None: nicht festgehalten"""
    p = ev.payload
    if ev.type == "OccurrenceRescheduled":
        old = p.get("old")
        return {"time": [old, [p["start_at"], p["end_at"]]] if old else None}
    if ev.type == "EventLocationChanged":
        return {"location": [p.get("old"), p.get("new")]}
    if "changes" in p:
        return {f: v for f, v in p["changes"].items() if f in FIELDS}
    return {f: None for f in p.get("fields", ()) if f in FIELDS}


def entries(rows) -> list[dict]:
    out: dict[str, dict] = {}
    for ev in rows:  # neueste zuerst
        e = out.setdefault(ev.tx, {"at": ev.at.isoformat(), "by": ev.actor_id, "series": False, "changes": {},
                                   "cancelled": None, "reason": None})
        e["series"] |= ev.type.startswith("Event")
        for f, v in _changes(ev).items():
            if v is not None or f not in e["changes"]:
                e["changes"][f] = v
        if ev.type in ("OccurrenceCancelled", "OccurrenceUncancelled") and e["cancelled"] is None:
            e["cancelled"] = ev.type == "OccurrenceCancelled"
            e["reason"] = ev.payload.get("reason")
    return [e for e in out.values() if e["changes"] or e["cancelled"] is not None][:LIMIT]


@router.get("/occurrences/{occurrence_id}/history")
def occurrence_history(occurrence_id: UUID, p: CurrentPrincipal) -> dict:
    with tx(p.member_id) as conn:
        occ = events._occurrence(conn, occurrence_id)
        if not events.can_edit_occurrence(conn, p.member_id, events._event(conn, occ.event_id), occ.id):
            raise Problem(403, "forbidden", "Den Änderungsverlauf sieht nur, wer den Termin bearbeiten darf")
        found = entries(conn.execute(text("SELECT * FROM cf_occurrence_history(:o)"), {"o": occ.id}).all())
        names = dict(conn.execute(text("""SELECT id, display_name FROM member
                                          WHERE id = ANY(:m) AND anonymized_at IS NULL"""),
                                  {"m": [e["by"] for e in found if e["by"]]}).all())
        source = conn.execute(text("SELECT source_name FROM event WHERE id = :e"), {"e": occ.event_id}).scalar()
    return {"entries": [{**e, "by": e["by"] and str(e["by"]), "name": names.get(e["by"]),
                         "service": source if e["by"] is None else None} for e in found]}
