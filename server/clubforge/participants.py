"""Teilnehmerliste exportieren (SPEC.md F-RSVP-05 AK2, Rechte-Matrix § 4.3): CSV für Verantwortliche des Termins (auch
abweichende des Einzeltermins) und Rudel-Admins eines Rudels des Termins; Vereins-Admins ohne Rolle im Termin nicht.
Ist die Teilnehmerliste nur für Verantwortliche (`participants_visibility = 'responsible'`), auch Rudel-Admins nicht.

Nur online über REST. UTF-8 mit BOM und `;` als Trenner, damit Excel Umlaute und Spalten richtig liest; Zellen, die mit
`=`, `+`, `-`, `@`, Tab oder Wagenrücklauf beginnen, bekommen ein `'` davor (keine Formeln aus Kommentaren oder Namen).
Gelesen wird im RLS-Kontext der Person. Jeder Export steht im Audit-Log (Export personenbezogener Daten).
"""

import csv
import io
import re
from uuid import UUID

from fastapi import APIRouter
from fastapi.responses import Response
from sqlalchemy import Connection, text

from . import audit, authz
from .auth import CurrentPrincipal
from .db import tx
from .errors import Problem
from .notify_model import TZ

router = APIRouter(prefix="/api/v1")

HEADER = ["Name", "Status", "Warteliste-Position", "Kommentar", "Gesetzt von", "Gäste", "Mitfahrt"]
STATUS = {"going": "Dabei", "maybe": "Vielleicht", "waitlist": "Warteliste", "declined": "Abgesagt"}
ORDER = {"going": 0, "maybe": 1, "waitlist": 2, "declined": 3}


def may_export(conn: Connection, m: UUID, occurrence_id: UUID, event_id: UUID) -> None:
    if authz.db_is_responsible(conn, m, event_id) or authz.db_is_occurrence_responsible(conn, m, occurrence_id):
        return
    rudel = conn.execute(text("SELECT rudel_id FROM event_rudel WHERE event_id = :e"), {"e": event_id}).scalars()
    if not any(authz.db_is_rudel_admin(conn, m, r) for r in rudel):
        raise Problem(403, "forbidden", "Exportieren dürfen Verantwortliche des Termins und Admins seiner Gruppe")
    restricted = conn.execute(text("SELECT participants_visibility = 'responsible' FROM event WHERE id = :e"),
                              {"e": event_id}).scalar()
    if restricted:  # dann sehen auch Rudel-Admins die Liste in der App nicht
        raise Problem(403, "forbidden", "Teilnehmerliste nur für Verantwortliche des Termins")


def _cell(v: object) -> str:
    s = "" if v is None else str(v)
    guard = s[:1] in ("=", "+", "-", "@", "\t", "\r")  # vor dem Zusammenfassen der Zeilen prüfen
    s = re.sub(r"[\r\n]+", " ", s)
    return "'" + s if guard else s


def rows(conn: Connection, occurrence_id: UUID) -> list[list[str]]:
    people = conn.execute(text("""
        SELECT c.member_id, m.display_name, c.status, c.waitlist_pos, c.comment,
               CASE WHEN c.set_by IS NOT NULL AND c.set_by <> c.member_id THEN s.display_name END AS set_by
        FROM commitment c JOIN member m ON m.id = c.member_id LEFT JOIN member s ON s.id = c.set_by
        WHERE c.occurrence_id = :o"""), {"o": occurrence_id}).all()
    guests: dict[UUID, list[str]] = {}
    for g in conn.execute(text("""SELECT host_member_id, name, note FROM commitment_guest WHERE occurrence_id = :o
                                  ORDER BY host_member_id, pos"""), {"o": occurrence_id}):
        guests.setdefault(g.host_member_id, []).append(g.name + (f" ({g.note})" if g.note else ""))
    ride: dict[UUID, str] = {}
    for r in conn.execute(text("""
            SELECT r.driver_id, d.display_name AS driver, p.member_id AS passenger
            FROM ride r JOIN member d ON d.id = r.driver_id LEFT JOIN ride_passenger p ON p.ride_id = r.id
            WHERE r.occurrence_id = :o AND r.status = 'active'"""), {"o": occurrence_id}):
        ride[r.driver_id] = "Fahrer:in"
        if r.passenger is not None:
            ride[r.passenger] = f"fährt mit bei {r.driver}"
    out: list[list[str]] = []
    for p in sorted(people, key=lambda x: (ORDER.get(x.status, 9), x.waitlist_pos or 0, x.display_name.lower())):
        mine = guests.get(p.member_id, []) if p.status != "declined" else []
        out.append([p.display_name, STATUS.get(p.status, p.status), p.waitlist_pos or "", p.comment, p.set_by,
                    len(mine) or "", ride.get(p.member_id, "")])
        for g in mine:  # „Gast von …“ als eigene Zeile, damit die Zahl der Personen stimmt
            out.append([g, f"Gast von {p.display_name}", "", "", "", "", ""])
    return [[_cell(v) for v in row] for row in out]


def to_csv(header: list[str], body: list[list[str]]) -> bytes:
    buf = io.StringIO()
    w = csv.writer(buf, delimiter=";", lineterminator="\r\n")
    w.writerow(header)
    w.writerows(body)
    return ("﻿" + buf.getvalue()).encode("utf-8")


@router.get("/occurrences/{occurrence_id}/participants.csv")
def export_participants(occurrence_id: UUID, p: CurrentPrincipal) -> Response:
    with tx(p.member_id) as conn:
        occ = conn.execute(text("""SELECT o.id, o.event_id, o.start_at, coalesce(o.title_override, e.title) AS title
                                   FROM occurrence o JOIN event e ON e.id = o.event_id
                                   WHERE o.id = :o AND e.deleted_at IS NULL"""), {"o": occurrence_id}).one_or_none()
        if occ is None:
            raise Problem(404, "not_found", "Termin nicht gefunden")
        may_export(conn, p.member_id, occ.id, occ.event_id)
        body = rows(conn, occ.id)
        audit.write(conn, p.member_id, "participants.export", "occurrence", occ.id,
                    after={"event_id": occ.event_id, "rows": len(body)})
    day = occ.start_at.astimezone(TZ).date().isoformat()
    slug = re.sub(r"[^a-z0-9]+", "-", occ.title.lower().translate(str.maketrans("äöüß", "aous"))).strip("-")[:40]
    return Response(to_csv(HEADER, body), media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="teilnehmer-{day}-{slug or "termin"}.csv"',
                             "Cache-Control": "no-store"})
