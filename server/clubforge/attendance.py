"""Anwesenheit (F-RSVP-06, Modul `attendance`, Migration 0051): Verantwortliche und Vereins-Admins haken je Einzeltermin
ab, wer da war. Keine Benachrichtigung, kein Ereignis, keine Rangliste.

Zeitfenster: ab `OPENS_BEFORE` vor Beginn bis `CLOSES_AFTER` nach dem Ende (mehrtägige Termine). Am Beckenrand ist oft
kein Netz, deshalb zählt der Zeitpunkt der Erfassung (`marked_at` vom Gerät), nicht der Eingang. Eine Geräteuhr lässt
sich verstellen, also gilt sie nur begrenzt: Was in der Zukunft liegt, wird auf die Uhr des Servers gekappt, und
`ACCEPT_LATE` nach Ende des Fensters nimmt der Server nichts mehr an, egal was das Gerät meldet. `received_at` hält den
Eingang fest.

Berichtigung (Art. 16 DSGVO): Fenster und Absage gelten nur für neue Einträge. Ein vorhandener lässt sich immer ändern
oder zurücknehmen, sonst bliebe nach Absage, Verlegung oder Fristende ein falscher stehen.
"""

from datetime import UTC, datetime, timedelta
from uuid import UUID

from pydantic import BaseModel
from sqlalchemy import Connection, text

from . import authz, club_config
from .errors import Problem
from .ids import stable
from .rides import Instant

# Spiegel für die Anzeige: packages/core/src/attendance.ts
OPENS_BEFORE = timedelta(minutes=60)
CLOSES_AFTER = timedelta(days=14)
ACCEPT_LATE = timedelta(days=7)


class AttendanceSet(BaseModel):
    occurrence_id: UUID
    member_id: UUID
    present: bool | None  # None nimmt den Eintrag zurück
    marked_at: Instant | None = None  # Erfassung auf dem Gerät; fehlt sie, zählt der Eingang


def may_manage(conn: Connection, m: UUID, occurrence_id: UUID, event_id: UUID) -> bool:
    return (authz.db_is_responsible(conn, m, event_id) or authz.db_is_occurrence_responsible(conn, m, occurrence_id)
            or authz.db_is_club_admin(conn, m))


def _check_window(occ, at: datetime, now: datetime) -> None:
    if at < occ.start_at - OPENS_BEFORE:
        raise Problem(409, "attendance_too_early", "Abhaken geht ab 60 Minuten vor Beginn")
    closes = occ.end_at + CLOSES_AFTER
    if at > closes or now > closes + ACCEPT_LATE:
        raise Problem(409, "attendance_closed", "Abhaken geht nur bis 14 Tage nach dem Termin")


def _may_be_added(conn: Connection, member_id: UUID, occurrence_id: UUID) -> bool:
    """Darf den Termin sehen: Verein, Gruppe, eingeladen oder selbst schon beteiligt (`aud_always`)."""
    return bool(conn.execute(text("""
        SELECT 1 FROM member m JOIN occurrence o ON o.id = :o
        WHERE m.id = :m AND m.listed
          AND (o.aud_club OR o.aud_members ? CAST(:m AS text) OR o.aud_always ? CAST(:m AS text)
               OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(o.aud_rudel) r
                          WHERE cf_is_rudel_member(:m, CAST(r AS uuid))))"""),
        {"m": member_id, "o": occurrence_id}).first())


def _withdraw(conn: Connection, aid: UUID, occurrence_id: UUID, member_id: UUID, at: datetime) -> None:
    """Rücknahme vermerken; die späteste zählt. Kein Wettlauf: der Termin ist gesperrt."""
    p = {"i": aid, "o": occurrence_id, "m": member_id, "at": at}
    if conn.execute(text("SELECT 1 FROM attendance_withdrawn WHERE id = :i"), p).first():
        conn.execute(text("UPDATE attendance_withdrawn SET marked_at = greatest(marked_at, :at) WHERE id = :i"), p)
    else:
        conn.execute(text("""INSERT INTO attendance_withdrawn (id, occurrence_id, member_id, marked_at)
                             VALUES (:i, :o, :m, :at)"""), p)


def attendance_set(conn: Connection, actor: UUID, cmd: AttendanceSet) -> dict:
    # Sperre auf dem Termin: zwei Verantwortliche haken dieselbe Person nacheinander ab
    occ = conn.execute(text("""SELECT o.id, o.event_id, o.start_at, o.end_at, o.cancelled_at
                               FROM occurrence o WHERE o.id = :o FOR UPDATE"""),
                       {"o": cmd.occurrence_id}).one_or_none()
    # Das Event erst nach der Sperre lesen: Wer auf ein offenes `event.delete` gewartet hat, sähe es sonst noch
    if occ is None or not conn.execute(text("SELECT 1 FROM event WHERE id = :e AND deleted_at IS NULL"),
                                       {"e": occ.event_id}).first():
        raise Problem(404, "not_found", "Termin nicht gefunden")
    if not may_manage(conn, actor, occ.id, occ.event_id):
        raise Problem(403, "forbidden", "Anwesenheit tragen nur Verantwortliche und Vereins-Admins ein")
    now = datetime.now(UTC)
    at = min(cmd.marked_at or now, now)
    aid = stable("attendance", occ.id, cmd.member_id)
    prev = conn.execute(text("SELECT present, marked_at FROM attendance WHERE id = :i"), {"i": aid}).one_or_none()
    if prev is not None and prev.marked_at > at:
        return {"id": str(aid), "present": prev.present, "stale": True}
    if cmd.present is None:
        conn.execute(text("DELETE FROM attendance WHERE id = :i"), {"i": aid})
        # Auch ohne Eintrag vermerken: Ein älterer kann noch von einem anderen Gerät kommen
        if now <= occ.end_at + CLOSES_AFTER + ACCEPT_LATE and (prev or _may_be_added(conn, cmd.member_id, occ.id)):
            _withdraw(conn, aid, occ.id, cmd.member_id, at)
        return {"id": str(aid), "present": None, "stale": False}
    if prev is None:
        if occ.cancelled_at is not None:
            raise Problem(409, "occurrence_cancelled", "Der Termin ist abgesagt")
        _check_window(occ, at, now)
        withdrawn = conn.execute(text("SELECT marked_at FROM attendance_withdrawn WHERE id = :i"), {"i": aid}).scalar()
        if withdrawn is not None and withdrawn > at:
            return {"id": str(aid), "present": None, "stale": True}
        if not _may_be_added(conn, cmd.member_id, occ.id):
            raise Problem(409, "not_in_audience", "Die Person kann diesen Termin nicht sehen")
        conn.execute(text("""INSERT INTO attendance (id, occurrence_id, member_id, present, set_by, marked_at,
                                                     received_at) VALUES (:i, :o, :m, :p, :by, :at, :now)"""),
                     {"i": aid, "o": occ.id, "m": cmd.member_id, "p": cmd.present, "by": actor, "at": at, "now": now})
        conn.execute(text("DELETE FROM attendance_withdrawn WHERE id = :i"), {"i": aid})
    else:
        conn.execute(text("""UPDATE attendance SET present = :p, set_by = :by, marked_at = :at, received_at = :now,
                               updated_at = now() WHERE id = :i"""),
                     {"i": aid, "p": cmd.present, "by": actor, "at": at, "now": now})
    return {"id": str(aid), "present": cmd.present, "stale": False}


def freeze(conn: Connection, *, before: datetime | None = None, member_id: UUID | None = None) -> int:
    """Einträge löschen und nur ihre Zahl je Termin behalten: nach der Frist (`before`, Ende des Termins) oder beim
    Anonymisieren einer Person. Löschen und Zählen in einer Anweisung, so zählt nichts doppelt."""
    return conn.execute(text("""
        WITH gone AS (
          DELETE FROM attendance a USING occurrence o
          WHERE o.id = a.occurrence_id AND (CAST(:before AS timestamptz) IS NULL OR o.end_at < :before)
            AND (CAST(:m AS uuid) IS NULL OR a.member_id = :m)
          RETURNING a.occurrence_id, a.present),
        added AS (
          INSERT INTO attendance_total (id, present, absent)
          SELECT occurrence_id, count(*) FILTER (WHERE present), count(*) FILTER (WHERE NOT present)
          FROM gone GROUP BY occurrence_id
          ON CONFLICT (id) DO UPDATE SET present = attendance_total.present + excluded.present,
            absent = attendance_total.absent + excluded.absent, updated_at = now())
        SELECT count(*) FROM gone"""), {"before": before, "m": member_id}).scalar_one()


def forget_withdrawals(conn: Connection, now: datetime) -> int:
    """Rücknahmen, gegen die kein älterer Eintrag mehr angenommen würde (`_check_window`)."""
    return conn.execute(text("""DELETE FROM attendance_withdrawn w USING occurrence o
                                WHERE o.id = w.occurrence_id AND o.end_at < :cut"""),
                        {"cut": now - CLOSES_AFTER - ACCEPT_LATE}).rowcount


def totals(conn: Connection, occurrence_id: UUID, event_id: UUID, m: UUID) -> dict | None:
    """Zahl für ältere Termine (archive.py), aus Einträgen und schon gelöschten. None: Modul aus, keine Berechtigung
    oder nichts eingetragen; so verrät die Antwort anderen auch nicht, dass abgehakt wurde."""
    on = club_config.modules(club_config.load(conn))["attendance"]
    if not on or not may_manage(conn, m, occurrence_id, event_id):
        return None
    r = conn.execute(text("""
        SELECT sum(present)::int AS present, sum(absent)::int AS absent FROM (
          SELECT present, absent FROM attendance_total WHERE id = :o
          UNION ALL SELECT present::int, 1 - present::int FROM attendance WHERE occurrence_id = :o) x"""),
        {"o": occurrence_id}).one()
    return None if r.present is None else {"present": r.present, "absent": r.absent}


HANDLERS = {"attendance.set": (AttendanceSet, attendance_set)}
