"""Ältere Termine online: Das Gerät hält nur das Sync-Fenster (−30 Tage … +12 Monate, SPEC-v2 § 2.3, `in_window`),
der Server alle Termine. Kalender (Woche, Monat) und Suchtreffer holen, was davor liegt, hier nach; nur lesen, im
RLS-Kontext der Person wie das Kalender-Abo. Nichts davon kommt in den Sync, das Gerät hält es nur im Speicher.

Zusagen fasst `lifecycle.retention` nach 24 Monaten zusammen (`COMMITMENT_RETENTION`); bei älteren Terminen fehlen
deshalb `my_status` und die Zahlen.
"""

from datetime import UTC, datetime, timedelta
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query
from sqlalchemy import text

from .auth import CurrentPrincipal
from .db import tx
from .errors import Problem

router = APIRouter(prefix="/api/v1/calendar")

# Ein Monatsblatt (sechs Wochen) mit Rand; mehr fragt die App nie auf einmal
MAX_SPAN = timedelta(days=62)
LIMIT = 500

COLUMNS = """o.id, o.event_id, o.start_at, o.end_at, o.cancelled_at, e.all_day,
             coalesce(o.title_override, e.title) AS title, coalesce(o.location_override, e.location) AS location,
             e.color, c.status AS my_status,
             (SELECT coalesce(json_agg(json_build_object('id', r.id, 'name', r.name, 'color', r.color) ORDER BY r.name),
                              '[]'::json)
              FROM event_rudel er JOIN rudel r ON r.id = er.rudel_id WHERE er.event_id = e.id) AS groups"""


def _iso(v: datetime | None) -> str | None:
    return v.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z") if v else None


def _row(r) -> dict:
    out = {k: (str(v) if isinstance(v, UUID) else v) for k, v in r._mapping.items()}
    for k in ("start_at", "end_at", "cancelled_at"):
        out[k] = _iso(r._mapping[k])
    return out


@router.get("/past")
def past(p: CurrentPrincipal, from_: Annotated[datetime, Query(alias="from")], to: datetime) -> dict:
    """Termine mit Beginn in [from, to), höchstens `MAX_SPAN` und nicht in der Zukunft."""
    if from_.tzinfo is None or to.tzinfo is None:
        raise Problem(422, "invalid_range", "Zeitraum mit Zeitzone angeben")
    if not from_ < to or to - from_ > MAX_SPAN or to > datetime.now(UTC) + timedelta(days=1):
        raise Problem(422, "invalid_range", "Zeitraum ungültig: höchstens 62 Tage und nicht in der Zukunft")
    with tx(p.member_id) as conn:  # RLS: nur sichtbare Termine
        rows = conn.execute(text(f"""
            SELECT {COLUMNS}
            FROM occurrence o JOIN event e ON e.id = o.event_id
            LEFT JOIN commitment c ON c.occurrence_id = o.id AND c.member_id = :m
            WHERE e.deleted_at IS NULL AND o.start_at >= :f AND o.start_at < :t
            ORDER BY o.start_at, o.id LIMIT {LIMIT}"""), {"m": p.member_id, "f": from_, "t": to}).all()
    return {"occurrences": [_row(r) for r in rows]}


@router.get("/earliest")
def earliest(p: CurrentPrincipal) -> dict:
    """Beginn des frühesten Termins, den die Person sehen darf: so weit blättert der Kalender zurück."""
    with tx(p.member_id) as conn:
        first = conn.execute(text("""SELECT min(o.start_at) FROM occurrence o JOIN event e ON e.id = o.event_id
                                     WHERE e.deleted_at IS NULL""")).scalar()
    return {"earliest": _iso(first)}


@router.get("/occurrences/{occurrence_id}")
def occurrence(occurrence_id: UUID, p: CurrentPrincipal) -> dict:
    """Ein Termin zum Lesen, wenn er nicht (mehr) auf dem Gerät liegt: Kalender vor dem Fenster, Suchtreffer. Zahlen
    über `cf_occurrence_counts` (zählt auch bei Teilnehmerliste nur für Verantwortliche)."""
    with tx(p.member_id) as conn:
        r = conn.execute(text(f"""
            SELECT {COLUMNS}, coalesce(o.description_override, e.description) AS description, o.cancel_reason,
                   k.going, k.maybe, k.guests
            FROM occurrence o JOIN event e ON e.id = o.event_id
            LEFT JOIN commitment c ON c.occurrence_id = o.id AND c.member_id = :m
            CROSS JOIN LATERAL cf_occurrence_counts(o.id) k
            WHERE o.id = :o AND e.deleted_at IS NULL"""), {"m": p.member_id, "o": occurrence_id}).one_or_none()
        if r is None:
            raise Problem(404, "not_found", "Termin nicht gefunden")
    return _row(r)
