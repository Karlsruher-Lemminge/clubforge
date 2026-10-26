"""Mitfahrten (SPEC.md F-RIDE-01…03, SPEC-v2 § 4.5): anbieten, ändern, absagen, mitfahren, aussteigen, entfernen.

Alle Commands gehen offline in der App. Plätze vergibt nur der Server: `ride.join` sperrt die Fahrt (`FOR UPDATE`) und
zählt erst dann die Mitfahrenden; ist sie inzwischen voll, wird abgelehnt und die App nimmt die lokale Änderung zurück.
Wer eine Fahrt sieht, darf mitfahren und selbst eine anbieten (Sichtbarkeit wie der Termin, RLS). Ändern, absagen und
Mitfahrende entfernen darf nur die Person, die fährt (SPEC.md § 4.3). Mitfahren geht nicht, wenn zwischen den beiden
eine Blockade besteht, gleich in welcher Richtung (F-CHAT-06).

Eine Person ist pro Termin entweder Fahrer:in einer aktiven Fahrt oder Mitfahrende:r in höchstens einer (F-RIDE-01 AK2,
dazu die naheliegende Regel für Mitfahrende).

Sperren: Jeder Command sperrt zuerst den Termin (`FOR UPDATE`), dann die Fahrt. Neue Fahrten und Mitfahrende schreiben
per Trigger die Zielgruppe des Termins neu (eigene Fahrten halten ihn sichtbar, Migration 0019) und von dort aus seine
Fahrten; eine Zusage sperrt ebenso erst den Termin. `FOR SHARE` reicht nicht: Zwei gleichzeitige Angebote hielten
beide die geteilte Sperre und warteten dann aufeinander. Die Termin-Sperre schützt auch gegen eine gleichzeitige Absage
oder Änderung der Sichtbarkeit.
"""

from datetime import UTC, datetime
from typing import Annotated
from uuid import UUID

from pydantic import AfterValidator, BaseModel, Field, StringConstraints
from sqlalchemy import Connection, text

from . import conduct
from .authz import db_is_blocked_by_any
from .errors import Problem
from .ids import stable
from .outbox import emit

EDITABLE = ("depart_at", "meeting_point", "place_id", "seats", "note", "return_at")


def _aware(v: datetime) -> datetime:
    if v.tzinfo is None:
        raise ValueError("Zeitpunkt mit Zeitzone angeben (ISO mit Z)")
    return v


Instant = Annotated[datetime, AfterValidator(_aware)]
MeetingPoint = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
Note = Annotated[str, StringConstraints(strip_whitespace=True, max_length=300), AfterValidator(lambda v: v or None)]
Seats = Annotated[int, Field(ge=1, le=8)]


class RideOffer(BaseModel):
    id: UUID
    occurrence_id: UUID
    depart_at: Instant
    meeting_point: MeetingPoint
    place_id: UUID | None = None
    seats: Seats
    note: Note | None = None
    return_at: Instant | None = None  # Rückfahrt, rein informativ (F-RIDE-01 AK1); None = keine


class RideUpdate(BaseModel):
    """Nur die angegebenen Felder ändern sich; `note`, `place_id` und `return_at` lassen sich mit null leeren."""

    ride_id: UUID
    depart_at: Instant | None = None
    meeting_point: MeetingPoint | None = None
    place_id: UUID | None = None
    seats: Seats | None = None
    note: Note | None = None
    return_at: Instant | None = None


class RideCancel(BaseModel):
    ride_id: UUID
    reason: str | None = Field(default=None, max_length=200)


class RideRef(BaseModel):
    ride_id: UUID


class RidePassengerRef(BaseModel):
    ride_id: UUID
    member_id: UUID


# ---------------------------------------------------------------- Hilfen


def _lock_occurrence(conn: Connection, occurrence_id: UUID):
    """Termin sperren (Reihenfolge siehe oben); RLS: nur sichtbare Termine."""
    return conn.execute(text("SELECT id, cancelled_at, end_at FROM occurrence WHERE id = :o FOR UPDATE"),
                        {"o": occurrence_id}).one_or_none()


def _lock_member(conn: Connection, occurrence_id: UUID, actor: UUID) -> None:
    """Eine Rolle pro Termin (`_check_free`) auch bei gleichzeitigen Commands von zwei Geräten."""
    conn.execute(text("SELECT pg_advisory_xact_lock(hashtext(:o), hashtext(:m))"),
                 {"o": str(occurrence_id), "m": str(actor)})


def _lock_ride(conn: Connection, ride_id: UUID, member: UUID | None = None):
    """Termin und Fahrt sperren, in dieser Reihenfolge; mit `member` vorher dessen Rolle am Termin."""
    occ = conn.execute(text("SELECT occurrence_id FROM ride WHERE id = :r"), {"r": ride_id}).scalar()
    if occ is not None:
        if member is not None:
            _lock_member(conn, occ, member)
        _lock_occurrence(conn, occ)
    # soweit die handelnde Person die Fahrt sehen darf (RLS)
    row = conn.execute(text("""SELECT r.id, r.occurrence_id, r.driver_id, r.seats, r.status, o.cancelled_at, o.end_at
                               FROM ride r JOIN occurrence o ON o.id = r.occurrence_id
                               WHERE r.id = :r FOR UPDATE OF r"""), {"r": ride_id}).one_or_none()
    if row is None:
        raise Problem(404, "not_found", "Fahrt nicht gefunden")
    return row


def _own_ride(conn: Connection, actor: UUID, ride_id: UUID):
    ride = _lock_ride(conn, ride_id)
    if ride.driver_id != actor:
        raise Problem(403, "forbidden", "Das darf nur die Person, die fährt")
    return ride


def _check_free(conn: Connection, actor: UUID, occurrence_id: UUID, except_ride: UUID | None = None) -> None:
    """Pro Termin höchstens eine Rolle: eine eigene aktive Fahrt oder ein Platz in einer anderen."""
    if conn.execute(text("""SELECT 1 FROM ride WHERE occurrence_id = :o AND driver_id = :m AND status = 'active'"""),
                    {"o": occurrence_id, "m": actor}).first():
        raise Problem(409, "already_driving", "Du bietest zu diesem Termin schon eine Fahrt an")
    if conn.execute(text("""SELECT 1 FROM ride_passenger p JOIN ride r ON r.id = p.ride_id
                            WHERE r.occurrence_id = :o AND p.member_id = :m AND r.status = 'active'
                              AND r.id IS DISTINCT FROM :x"""),
                    {"o": occurrence_id, "m": actor, "x": except_ride}).first():
        raise Problem(409, "already_passenger", "Du fährst zu diesem Termin schon bei jemandem mit")


def _passengers(conn: Connection, ride_id: UUID) -> int:
    return conn.execute(text("SELECT count(*) FROM ride_passenger WHERE ride_id = :r"), {"r": ride_id}).scalar_one()


# ---------------------------------------------------------------- Commands


def ride_offer(conn: Connection, actor: UUID, cmd: RideOffer) -> dict:
    """F-RIDE-01. Die Zusage „Dabei“ (AK3) schickt die App als eigenen Command, nicht dieser Handler."""
    existing = conn.execute(text("SELECT driver_id FROM ride WHERE id = :r"), {"r": cmd.id}).one_or_none()
    if existing is not None:
        if existing.driver_id != actor:
            raise Problem(409, "conflict", "ID bereits vergeben")
        return {"id": str(cmd.id), "duplicate": True}
    _lock_member(conn, cmd.occurrence_id, actor)
    occ = _lock_occurrence(conn, cmd.occurrence_id)
    if occ is None:
        raise Problem(404, "not_found", "Termin nicht gefunden")
    if occ.cancelled_at is not None:
        raise Problem(409, "occurrence_cancelled", "Der Termin ist abgesagt")
    if occ.end_at < datetime.now(UTC):
        raise Problem(409, "occurrence_past", "Der Termin ist schon vorbei")
    _check_free(conn, actor, occ.id)
    # Treffpunkt und Notiz lesen alle, die den Termin sehen: Schreibsperre und Verhaltensregeln (F-CHAT-08 AK10)
    conduct.check_can_write(conn, actor, conduct.occurrence_rudel(conn, occ.id))
    conn.execute(text("""INSERT INTO ride (id, occurrence_id, driver_id, depart_at, meeting_point, place_id, seats,
                                           note, return_at)
                         VALUES (:id, :o, :d, :dep, :mp, :pl, :s, :n, :ret)"""),
                 {"id": cmd.id, "o": occ.id, "d": actor, "dep": cmd.depart_at, "mp": cmd.meeting_point,
                  "pl": cmd.place_id, "s": cmd.seats, "n": cmd.note, "ret": cmd.return_at})
    emit(conn, "RideOffered", "ride", cmd.id, actor, {"occurrence_id": str(occ.id), "driver_id": str(actor)})
    return {"id": str(cmd.id)}


def ride_update(conn: Connection, actor: UUID, cmd: RideUpdate) -> dict:
    """F-RIDE-03 AK1: Plätze nie unter die Zahl der Mitfahrenden."""
    ride = _own_ride(conn, actor, cmd.ride_id)
    if ride.status != "active":
        raise Problem(409, "ride_cancelled", "Die Fahrt ist abgesagt")
    fields = [f for f in EDITABLE if f in cmd.model_fields_set]
    if any(getattr(cmd, f) is None for f in fields if f in ("depart_at", "meeting_point", "seats")):
        raise Problem(422, "invalid_command", "Abfahrt, Treffpunkt und Plätze dürfen nicht leer sein")
    if "seats" in fields and cmd.seats < _passengers(conn, ride.id):
        raise Problem(409, "seats_below_passengers", "Es fahren schon mehr Personen mit, als Plätze übrig blieben")
    values = {f: getattr(cmd, f) for f in fields}
    current = conn.execute(text(f"SELECT {', '.join(EDITABLE)} FROM ride WHERE id = :r"), {"r": ride.id}).one()
    changed = sorted(f for f, v in values.items() if getattr(current, f) != v)
    if not changed:
        return {"changed": []}
    if {"meeting_point", "note"} & set(changed):
        conduct.check_can_write(conn, actor, conduct.occurrence_rudel(conn, ride.occurrence_id))
    sets = ", ".join(f"{f} = :{f}" for f in changed)
    conn.execute(text(f"UPDATE ride SET {sets}, updated_at = now() WHERE id = :r"),
                 {**{f: values[f] for f in changed}, "r": ride.id})
    emit(conn, "RideUpdated", "ride", ride.id, actor, {"fields": changed, "occurrence_id": str(ride.occurrence_id)})
    return {"changed": changed}


def ride_cancel(conn: Connection, actor: UUID, cmd: RideCancel) -> dict:
    """F-RIDE-03 AK2: Die Fahrt bleibt mit „abgesagt“ sichtbar, die Mitfahrenden bleiben für die Anzeige eingetragen."""
    ride = _own_ride(conn, actor, cmd.ride_id)
    if ride.status == "cancelled":
        return {"status": "cancelled", "duplicate": True}
    reason = (cmd.reason or "").strip() or None
    conn.execute(text("""UPDATE ride SET status = 'cancelled', cancel_reason = :c, cancelled_at = now(),
                           updated_at = now() WHERE id = :r"""), {"c": reason, "r": ride.id})
    # Ruht die Fahrt wegen der Terminabsage, wissen die Mitfahrenden schon Bescheid; sie lebt dann nur nicht wieder auf
    if ride.status == "active":
        emit(conn, "RideCancelled", "ride", ride.id, actor,
             {"reason": reason, "occurrence_id": str(ride.occurrence_id)})
    return {"status": "cancelled"}


def ride_join(conn: Connection, actor: UUID, cmd: RideRef) -> dict:
    """F-RIDE-02 AK2: Platzvergabe nur hier, unter Zeilensperre auf der Fahrt (wie Plätze und Warteliste am Termin)."""
    ride = _lock_ride(conn, cmd.ride_id, member=actor)
    pid = stable("ride_passenger", ride.id, actor)
    if conn.execute(text("SELECT 1 FROM ride_passenger WHERE id = :p"), {"p": pid}).first():
        return {"id": str(pid), "duplicate": True}
    if ride.driver_id == actor:
        raise Problem(409, "own_ride", "Das ist deine eigene Fahrt")
    if ride.status != "active":
        raise Problem(409, "ride_cancelled", "Die Fahrt ist abgesagt")
    if ride.cancelled_at is not None:
        raise Problem(409, "occurrence_cancelled", "Der Termin ist abgesagt")
    if ride.end_at < datetime.now(UTC):
        raise Problem(409, "occurrence_past", "Der Termin ist schon vorbei")
    # eigene Blockaden liest die API selbst (RLS), fremde nur über cf_blocked_by_any; die Meldung verrät keine Richtung
    if db_is_blocked_by_any(conn, actor, [ride.driver_id]) or conn.execute(
            text("SELECT 1 FROM member_block WHERE member_id = :a AND blocked_member_id = :d"),
            {"a": actor, "d": ride.driver_id}).first():
        raise Problem(403, "ride_unavailable", "Mitfahren ist bei dieser Fahrt nicht möglich")
    _check_free(conn, actor, ride.occurrence_id, except_ride=ride.id)
    if _passengers(conn, ride.id) >= ride.seats:
        raise Problem(409, "ride_full", "Fahrt ist inzwischen voll")
    conn.execute(text("INSERT INTO ride_passenger (id, ride_id, member_id) VALUES (:p, :r, :m)"),
                 {"p": pid, "r": ride.id, "m": actor})
    emit(conn, "RidePassengerJoined", "ride", ride.id, actor,
         {"member_id": str(actor), "occurrence_id": str(ride.occurrence_id)})
    return {"id": str(pid)}


def ride_leave(conn: Connection, actor: UUID, cmd: RideRef) -> dict:
    """F-RIDE-02 AK3, idempotent."""
    ride = _lock_ride(conn, cmd.ride_id)
    gone = conn.execute(text("DELETE FROM ride_passenger WHERE ride_id = :r AND member_id = :m"),
                        {"r": ride.id, "m": actor}).rowcount
    if gone:
        emit(conn, "RidePassengerLeft", "ride", ride.id, actor,
             {"member_id": str(actor), "occurrence_id": str(ride.occurrence_id)})
    return {"left": bool(gone)}


def ride_remove_passenger(conn: Connection, actor: UUID, cmd: RidePassengerRef) -> dict:
    """F-RIDE-02 AK4: nur die Person, die fährt; idempotent."""
    ride = _own_ride(conn, actor, cmd.ride_id)
    gone = conn.execute(text("DELETE FROM ride_passenger WHERE ride_id = :r AND member_id = :m"),
                        {"r": ride.id, "m": cmd.member_id}).rowcount
    if gone:
        emit(conn, "RidePassengerRemoved", "ride", ride.id, actor,
             {"member_id": str(cmd.member_id), "occurrence_id": str(ride.occurrence_id)})
    return {"removed": bool(gone)}


HANDLERS: dict = {
    "ride.offer": (RideOffer, ride_offer),
    "ride.update": (RideUpdate, ride_update),
    "ride.cancel": (RideCancel, ride_cancel),
    "ride.join": (RideRef, ride_join),
    "ride.leave": (RideRef, ride_leave),
    "ride.remove_passenger": (RidePassengerRef, ride_remove_passenger),
}


# ---------------------------------------------------------------- Consumer im Worker


def consume(conn: Connection, ev) -> None:
    """Consumer `rides`: Wird der Termin abgesagt, heißen seine aktiven Fahrten „Termin abgesagt“ (F-RIDE-03 AK3); die
    Fahrer:innen informiert die Terminabsage (notify_recipients.attendees). Wird die Absage zurückgenommen, sind die
    Fahrten wieder aktiv, außer die Person bietet inzwischen eine andere an. Nie eine Ausnahme werfen: Der Verteiler
    wiederholt sonst denselben Stapel."""
    if ev.type == "OccurrenceCancelled":
        conn.execute(text("""UPDATE ride SET status = 'event_cancelled', updated_at = now()
                             WHERE occurrence_id = :o AND status = 'active'"""), {"o": ev.aggregate_id})
    elif ev.type == "OccurrenceUncancelled":
        conn.execute(text("""UPDATE ride r SET status = 'active', updated_at = now()
                             WHERE r.occurrence_id = :o AND r.status = 'event_cancelled'
                               AND NOT EXISTS (SELECT 1 FROM ride x WHERE x.occurrence_id = r.occurrence_id
                                                 AND x.driver_id = r.driver_id AND x.status = 'active')
                               AND r.id = (SELECT x.id FROM ride x WHERE x.occurrence_id = r.occurrence_id
                                             AND x.driver_id = r.driver_id AND x.status = 'event_cancelled'
                                           ORDER BY x.created_at DESC LIMIT 1)"""), {"o": ev.aggregate_id})
