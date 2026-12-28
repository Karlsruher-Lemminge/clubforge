"""Commands (SPEC-v2 § 4.1, § 4.5): POST /api/v1/commands/{name}, idempotent über Idempotency-Key.

Im Spike: commitment.set, reaction.set; Rudel-Commands in rudel.py, Unterhaltungen in chats.py, Mitfahrten in rides.py.
"""

import json
import logging
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Body, Header
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, StringConstraints, ValidationError
from sqlalchemy import Connection, text
from sqlalchemy.exc import DataError, IntegrityError

from . import app_limits, audit, authz, club_config, conduct, notify_cmds
from . import attendance as attendance_cmds
from . import chats as chat_cmds
from . import club_admin as club_admin_cmds
from . import club_roles as club_role_cmds
from . import events as event_cmds
from . import files as file_cmds
from . import image_approval as image_approval_cmds
from . import integrations as integration_cmds
from . import maintenance as maintenance_cmds
from . import moderation as moderation_cmds
from . import news as news_cmds
from . import polls as poll_cmds
from . import profile as profile_cmds
from . import rides as ride_cmds
from . import rudel as rudel_cmds
from . import wordfilter as wordfilter_cmds
from .auth import CurrentPrincipal
from .config import settings
from .db import engine, tx
from .errors import Problem, current_locale, readable, say
from .ids import stable, uuid7
from .notify_model import fmt_when
from .outbox import Via, emit
from .outbox import via as outbox_via
from .plugins import records as record_cmds

router = APIRouter(prefix="/api/v1/commands")
log = logging.getLogger("clubforge.commands")

COMMITMENT_RETENTION = timedelta(days=730)  # § 10.4: Zusagen 24 Monate nach dem Termin (lifecycle.retention)
# Protokoll der Commands (SPEC-v2 § 2.5): die volle Antwort braucht nur, wer bald danach wiederholt; danach bleiben
# Status und Code. Der Schlüssel muss halten, solange ein Gerät den Command noch senden kann (key_retention).
RESULT_RETENTION = timedelta(days=30)


def key_retention() -> timedelta:
    """Wie lange ein Idempotency-Key hält. Die App verliert ihre Warteschlange mit der Sitzung (Refresh scheitert →
    lokale Daten weg), eine Sitzung lebt höchstens `session_max_days`. Im Web bleibt die Warteschlange über eine neue
    Anmeldung erhalten; ältere Schlüssel lehnt `run` deshalb ab, statt sie womöglich ein zweites Mal auszuführen."""
    return max(timedelta(days=180), timedelta(days=settings.session_max_days))


def _key_time(key: UUID) -> datetime | None:
    """Zeitpunkt aus einer UUIDv7 (die App erzeugt den Schlüssel beim Einreihen); andere Versionen tragen keinen."""
    return datetime.fromtimestamp((key.int >> 80) / 1000, UTC) if key.version == 7 else None


class Guest(BaseModel):
    """Gast zu einer Zusage (F-RSVP-04 AK1): Name Pflicht, Notiz optional."""

    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
    note: Annotated[str | None, StringConstraints(strip_whitespace=True, max_length=140)] = None


class CommitmentSet(BaseModel):
    occurrence_id: UUID
    status: Literal["going", "maybe", "declined"]
    comment: str | None = Field(default=None, max_length=140)
    member_id: UUID | None = None  # für andere setzen (Verantwortliche, F-RSVP-05)
    guests: list[Guest] | None = Field(default=None, max_length=10)  # None = unverändert (F-RSVP-04)


class ReactionSet(BaseModel):
    message_id: UUID
    emoji: chat_cmds.Emoji
    on: bool


# ---------------------------------------------------------------- commitment.set


def _recount(conn: Connection, occ_id: UUID) -> dict:
    # über alle Zusagen, auch die, die die handelnde Person nicht sieht (Teilnehmerliste nur für Verantwortliche)
    row = conn.execute(text("SELECT going, maybe, declined, waitlist, guests FROM cf_occurrence_counts(:o)"),
                       {"o": occ_id}).one()
    stats = dict(row._mapping)
    conn.execute(
        text("""INSERT INTO occurrence_stats (id, going, maybe, declined, waitlist, guests, updated_at)
                VALUES (:o, :going, :maybe, :declined, :waitlist, :guests, now())
                ON CONFLICT (id) DO UPDATE SET going = excluded.going, maybe = excluded.maybe,
                  declined = excluded.declined, waitlist = excluded.waitlist, guests = excluded.guests,
                  updated_at = now()"""),
        {"o": occ_id, **stats},
    )
    return stats


def _promote_waitlist(conn: Connection, occ_id: UUID, capacity: int | None, actor: UUID | None,
                      promote: bool = True) -> list[UUID]:
    """Rückt von der Warteliste nach, solange Plätze und Gäste passen (F-RSVP-03 AK3); hält die Positionen lückenlos."""
    promoted = list(conn.execute(text("SELECT cf_promote_waitlist(:o, :c, :p)"),
                                 {"o": occ_id, "c": capacity, "p": promote}).scalars())
    for m in promoted:
        emit(conn, "WaitlistPromoted", "occurrence", occ_id, actor, {"member_id": m})
    return promoted


def _in_audience(conn: Connection, member_id: UUID, occ_id: UUID) -> bool:
    """Aktiv, für andere sichtbar (`listed`, Migration 0047) und in der Zielgruppe des Termins (Verein, Ziel-Rudel,
    Eingeladene) oder schon mit einer Zusage dabei."""
    return bool(conn.execute(text("""
        SELECT 1 FROM member m JOIN occurrence o ON o.id = :o
        WHERE m.id = :m AND m.listed
          AND (o.aud_club OR o.aud_members ? CAST(:m AS text)
               OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(o.aud_rudel) r
                          WHERE cf_is_rudel_member(:m, CAST(r AS uuid)))
               OR EXISTS (SELECT 1 FROM commitment c WHERE c.occurrence_id = o.id AND c.member_id = :m))"""),
        {"m": member_id, "o": occ_id}).first())


def guest_id(occurrence_id: UUID, host_id: UUID, i: int) -> UUID:
    """Gäste haben feste Plätze je Zusage: Gerät und Server erzeugen dieselbe ID (packages/core: guestId)."""
    return stable("commitment_guest", occurrence_id, host_id, str(i))


def commitment_set(conn: Connection, actor: UUID, cmd: CommitmentSet) -> dict:
    target = cmd.member_id or actor
    # Zeilensperre auf dem Termin: Plätze und Warteliste werden nacheinander vergeben (F-RSVP-03 AK6)
    occ = conn.execute(
        text("""SELECT o.id, o.start_at, o.end_at, o.cancelled_at, e.id AS event_id,
                       coalesce(o.capacity_override, e.capacity) AS capacity, e.waitlist, e.allow_maybe,
                       e.rsvp_deadline_min, e.allow_decline_after_deadline, o.rsvp_opens_at,
                       coalesce(o.allow_guests_override, e.allow_guests) AS allow_guests,
                       coalesce(o.max_guests_override, e.max_guests) AS max_guests
                FROM occurrence o JOIN event e ON e.id = o.event_id
                WHERE o.id = :o AND e.deleted_at IS NULL FOR UPDATE OF o"""), {"o": cmd.occurrence_id}
    ).one_or_none()
    if occ is None:
        raise Problem(404, "not_found", "Termin nicht gefunden")
    # § 10.4: Nach der Frist sind die Zusagen zu Zahlen verdichtet (lifecycle.retention); keine neuen mehr
    if occ.end_at < datetime.now(UTC) - COMMITMENT_RETENTION:
        raise Problem(409, "retention_expired", "Der Termin liegt über 24 Monate zurück; Zusagen werden nicht mehr "
                      "gespeichert")
    if target != actor and not (authz.db_is_responsible(conn, actor, occ.event_id)
                                or authz.db_is_occurrence_responsible(conn, actor, occ.id)):
        raise Problem(403, "forbidden", "Nur Verantwortliche dürfen für andere zusagen")
    if target != actor and not _in_audience(conn, target, occ.id):
        # Die Zusage machte den Termin über aud_always für die Person sichtbar (wie poll.create_event)
        raise Problem(422, "not_in_audience", "Für diese Person lässt sich hier keine Zusage setzen")
    if occ.cancelled_at is not None:
        raise Problem(409, "occurrence_cancelled", "Der Termin ist abgesagt")
    if cmd.status == "maybe" and not occ.allow_maybe:
        raise Problem(422, "maybe_not_allowed", "„Vielleicht“ ist für diesen Termin abgeschaltet")
    if cmd.guests:
        club_config.require_module(conn, "guests")
    if cmd.guests and (cmd.status != "going" or not occ.allow_guests or len(cmd.guests) > occ.max_guests):
        raise Problem(422, "guests_not_allowed", "Gäste sind hier nicht erlaubt" if not occ.allow_guests
                      else say("detail.guests_max", "Höchstens {max} Gäste pro Zusage", max=occ.max_guests)
                      if cmd.status == "going"
                      else "Gäste gibt es nur mit „Dabei“")
    deadline = occ.start_at - timedelta(minutes=occ.rsvp_deadline_min)
    after_deadline = datetime.now(UTC) >= deadline
    if after_deadline and target == actor and not (cmd.status == "declined" and occ.allow_decline_after_deadline):
        raise Problem(409, "rsvp_closed", "Die Anmeldefrist ist abgelaufen")
    # Es zählt die Ankunft hier, wie beim Anmeldeschluss; absagen geht immer
    if (occ.rsvp_opens_at is not None and datetime.now(UTC) < occ.rsvp_opens_at and target == actor
            and cmd.status != "declined"):
        raise Problem(409, "rsvp_not_open", say("detail.rsvp_not_open", "Zusagen sind erst ab {when} möglich",
                                                when=fmt_when(occ.rsvp_opens_at, current_locale())),
                      opens_at=occ.rsvp_opens_at.astimezone(UTC).isoformat())

    prev = conn.execute(text("""SELECT id, status, waitlist_pos, comment FROM commitment
                                WHERE occurrence_id = :o AND member_id = :m"""),
                        {"o": cmd.occurrence_id, "m": target}).one_or_none()
    if (cmd.comment or "").strip() and (prev is None or prev.comment != cmd.comment):
        # Der Kommentar steht in der Teilnehmerliste: neuer Text nur ohne Schreibsperre (F-CHAT-08 AK10)
        conduct.check_can_write(conn, actor, conduct.occurrence_rudel(conn, occ.id))
    old_guests = [(g.name, g.note) for g in conn.execute(
        text("SELECT name, note FROM commitment_guest WHERE commitment_id = :c ORDER BY pos"),
        {"c": prev.id}).all()] if prev else []
    # Ohne „Dabei“ entfallen die Gäste (F-RSVP-04 AK3); ohne Angabe bleiben sie, wie sie sind
    if cmd.status != "going":
        guests = []
    elif cmd.guests is None:
        guests = old_guests
    else:
        guests = [(g.name, g.note or None) for g in cmd.guests]
    counts = conn.execute(text("SELECT going, guests, max_waitlist_pos FROM cf_occurrence_counts(:o)"),
                          {"o": cmd.occurrence_id}).one()
    # belegt ohne die eigene Zusage
    others = counts.going + counts.guests - (1 + len(old_guests) if prev is not None and prev.status == "going" else 0)
    need = 1 + len(guests)
    status, pos = cmd.status, None
    full = occ.capacity is not None and others + need > occ.capacity
    if cmd.status == "going" and full:
        if prev is not None and prev.status == "going":
            if len(guests) > len(old_guests):
                raise Problem(409, "guests_full", "Für weitere Gäste ist kein Platz mehr frei")
        elif prev is not None and prev.status == "waitlist":
            status, pos = "waitlist", prev.waitlist_pos
        elif not occ.waitlist:
            raise Problem(409, "capacity_full", "Der Termin ist voll")
        else:
            status, pos = "waitlist", counts.max_waitlist_pos + 1
    cid = stable("commitment", cmd.occurrence_id, target)
    conn.execute(
        text("""INSERT INTO commitment (id, occurrence_id, member_id, status, waitlist_pos, comment, set_by)
                VALUES (:id, :o, :m, :s, :p, :c, :by)
                ON CONFLICT (occurrence_id, member_id) DO UPDATE SET status = excluded.status,
                  waitlist_pos = excluded.waitlist_pos, comment = excluded.comment, set_by = excluded.set_by,
                  updated_at = now()"""),
        {"id": cid, "o": cmd.occurrence_id, "m": target, "s": status, "p": pos, "c": cmd.comment, "by": actor},
    )
    if guests != old_guests:
        conn.execute(text("DELETE FROM commitment_guest WHERE commitment_id = :c"), {"c": cid})
        for i, (name, note) in enumerate(guests):
            conn.execute(text("""INSERT INTO commitment_guest (id, occurrence_id, commitment_id, host_member_id, pos,
                                                           name, note)
                                 VALUES (:id, :o, :c, :m, :i, :n, :note)"""),
                         {"id": guest_id(cmd.occurrence_id, target, i), "o": cmd.occurrence_id, "c": cid, "m": target,
                          "i": i, "n": name, "note": note})
    emit(conn, "CommitmentChanged", "occurrence", cmd.occurrence_id, actor,
         {"member_id": target, "status": status, "previous": prev.status if prev else None, "set_by": actor,
          "guests": len(guests)})
    # Plätze frei geworden (Absage oder weniger Gäste): nachrücken bis zum Anmeldeschluss (AK4), Positionen immer
    freed = prev is not None and prev.status == "going" and (status != "going" or len(guests) < len(old_guests))
    if freed or (prev is not None and prev.status == "waitlist" and status != "waitlist"):
        _promote_waitlist(conn, cmd.occurrence_id, occ.capacity, actor, promote=freed and not after_deadline)
    stats = _recount(conn, cmd.occurrence_id)
    return {"status": status, "waitlist_pos": pos, "guests": len(guests), "stats": stats,
            "previous": prev.status if prev else None}


def commitment_command(conn: Connection, actor: UUID, cmd: CommitmentSet) -> dict:
    from .plugins import linked

    linked.check_decline(conn, actor, cmd.occurrence_id, cmd.member_id or actor, cmd.status)
    return commitment_set(conn, actor, cmd)


# Ablehnungen, von denen die Person auch erfährt, wenn sie beim Senden nicht hinschaut (Issue #7, SPEC.md § 5)
REJECTION_NOTICE = ("capacity_full", "rsvp_closed", "rsvp_not_open", "occurrence_cancelled", "not_found", "guests_full",
                    "guests_not_allowed", "maybe_not_allowed", "decline_closed")


def commitment_outcome(conn: Connection, actor: UUID, cmd: CommitmentSet, key: UUID, result: dict | None,
                       problem: Problem | None) -> None:
    """Folge von `commitment.set`, wenn die eigene Zusage nicht wie gewünscht ankommt: abgelehnt (voll, Frist
    abgelaufen, Termin abgesagt oder weg, Gäste passen nicht) oder Warteliste statt „Dabei“.
    Läuft in `run` nach der Entscheidung in derselben
    Transaktion wie `command_log`, auch nach einer Ablehnung, deren Änderungen schon zurückgerollt sind: Eine
    Wiederholung mit demselben Schlüssel trifft das Protokoll und erzeugt kein zweites Ereignis. Für andere gesetzte
    Zusagen nicht (die verantwortliche Person sieht die Antwort selbst). `command_id` verbindet die Meldung mit dem
    Ergebnis auf dem Gerät (`command.seen`)."""
    if cmd.member_id is not None and cmd.member_id != actor:
        return
    if problem is not None:
        # „Nicht dabei“ zu einem Termin, der abgesagt oder weg ist: nichts verpasst
        if problem.code not in REJECTION_NOTICE or (problem.code in ("occurrence_cancelled", "not_found")
                                                    and cmd.status == "declined"):
            return
        outcome, pos = problem.code, None
    elif (result is not None and cmd.status == "going" and result.get("status") == "waitlist"
          and result.get("previous") != "waitlist"):  # schon auf der Warteliste: nichts Neues
        outcome, pos = "waitlist", result.get("waitlist_pos")
    else:
        return
    emit(conn, "CommitmentRejected", "occurrence", cmd.occurrence_id, actor,
         {"member_id": actor, "requested": cmd.status, "outcome": outcome, "waitlist_pos": pos, "command_id": key})


# ---------------------------------------------------------------- reaction.set


def reaction_set(conn: Connection, actor: UUID, cmd: ReactionSet) -> dict:
    msg = conn.execute(text("SELECT conversation_id FROM message WHERE id = :id AND deleted_at IS NULL"),
                       {"id": cmd.message_id}).one_or_none()  # RLS: nur sichtbare Nachrichten
    if msg is None:
        raise Problem(404, "not_found", "Nachricht nicht gefunden")
    kind = conn.execute(text("SELECT kind FROM conversation WHERE id = :c"), {"c": msg.conversation_id}).scalar()
    if kind is not None:
        club_config.require_conversation(conn, kind)  # Direktnachrichten, Kommentare, Fahrt-Chats: Modulschalter
    rid = stable("reaction", cmd.message_id, actor, cmd.emoji)
    if cmd.on:
        # Höchstens eine Reaktion pro Person (Migration 0031): eine andere ersetzt die bisherige; der zuletzt
        # angewendete Command gewinnt, auch wenn die Offline-Warteschlange Commands wiederholt
        replaced = conn.execute(
            text("""DELETE FROM message_reaction WHERE message_id = :m AND member_id = :a AND id <> :id
                    RETURNING id"""), {"id": rid, "m": cmd.message_id, "a": actor}).first()
        inserted = conn.execute(
            text("""INSERT INTO message_reaction (id, message_id, member_id, emoji) VALUES (:id, :m, :a, :e)
                    ON CONFLICT DO NOTHING RETURNING id"""),
            {"id": rid, "m": cmd.message_id, "a": actor, "e": cmd.emoji}).first()
        # Ein Wechsel ist keine neue Reaktion: sonst gäbe es je Wechsel einen weiteren Zustellauftrag
        if inserted and not replaced:
            emit(conn, "ReactionAdded", "message", cmd.message_id, actor, {"emoji": cmd.emoji})
    else:
        conn.execute(text("DELETE FROM message_reaction WHERE id = :id"), {"id": rid})
    return {"id": str(rid), "on": cmd.on}


# ---------------------------------------------------------------- Endpunkt

HANDLERS: dict[str, tuple[type[BaseModel], Callable[[Connection, UUID, BaseModel], dict]]] = {
    "commitment.set": (CommitmentSet, commitment_command),  # type: ignore[dict-item]
    "reaction.set": (ReactionSet, reaction_set),  # type: ignore[dict-item]
    # Unterhaltungen (F-CHAT)
    **chat_cmds.HANDLERS,  # type: ignore[dict-item]
    # Rudel (F-RUD, Katalog SPEC-v2 § 4.5)
    "rudel.create": (rudel_cmds.RudelCreate, rudel_cmds.rudel_create),  # type: ignore[dict-item]
    "rudel.update": (rudel_cmds.RudelUpdate, rudel_cmds.rudel_update),  # type: ignore[dict-item]
    "rudel.archive": (rudel_cmds.RudelRef, rudel_cmds.rudel_archive),  # type: ignore[dict-item]
    "rudel.join": (rudel_cmds.RudelRef, rudel_cmds.rudel_join),  # type: ignore[dict-item]
    "rudel.leave": (rudel_cmds.RudelRef, rudel_cmds.rudel_leave),  # type: ignore[dict-item]
    "rudel.hide": (rudel_cmds.RudelHide, rudel_cmds.rudel_hide),  # type: ignore[dict-item]
    "rudel.decide_join_request": (rudel_cmds.DecideJoinRequest, rudel_cmds.rudel_decide_join_request),  # type: ignore[dict-item]
    "rudel.add_member": (rudel_cmds.MemberAdd, rudel_cmds.rudel_add_member),  # type: ignore[dict-item]
    "rudel.add_members": (rudel_cmds.MembersAdd, rudel_cmds.rudel_add_members),  # type: ignore[dict-item]
    "rudel.remove_member": (rudel_cmds.MemberRef, rudel_cmds.rudel_remove_member),  # type: ignore[dict-item]
    "rudel.set_role": (rudel_cmds.SetRole, rudel_cmds.rudel_set_role),  # type: ignore[dict-item]
    "rudel.set_capabilities": (rudel_cmds.SetCapabilities, rudel_cmds.rudel_set_capabilities),  # type: ignore[dict-item]
    # Termine und Serien (F-EVT, online-only)
    **event_cmds.HANDLERS,  # type: ignore[dict-item]
    # Mitfahrten (F-RIDE)
    **ride_cmds.HANDLERS,  # type: ignore[dict-item]
    # Anwesenheit (F-RSVP-06)
    **attendance_cmds.HANDLERS,  # type: ignore[dict-item]
    # Profil (F-MEM)
    **profile_cmds.HANDLERS,  # type: ignore[dict-item]
    # Benachrichtigungen (F-NOT)
    **notify_cmds.HANDLERS,  # type: ignore[dict-item]
    # Wartungsfenster und Systemhinweise (F-ADM-10)
    **maintenance_cmds.HANDLERS,  # type: ignore[dict-item]
    # Admin-Bereich: Vereinskonfiguration und Verwaltung (F-ADM)
    **club_config.HANDLERS,  # type: ignore[dict-item]
    **club_admin_cmds.HANDLERS,  # type: ignore[dict-item]
    **club_role_cmds.HANDLERS,  # type: ignore[dict-item]
    # Umfragen und Terminfindung (F-POLL)
    **poll_cmds.HANDLERS,  # type: ignore[dict-item]
    # Melden und Moderation (F-CHAT-08)
    **moderation_cmds.HANDLERS,  # type: ignore[dict-item]
    # Neuigkeiten (F-NEWS)
    **news_cmds.HANDLERS,  # type: ignore[dict-item]
    # Knopf in einem Anzeige-Baustein einer Integration (SPEC-plattform § 4.4)
    **integration_cmds.HANDLERS,  # type: ignore[dict-item]
    **record_cmds.HANDLERS,  # type: ignore[dict-item]
    # Anhänge, Bilder und Strecken (F-EVT-10/11, F-CHAT-03 AK7, F-NEWS-01 AK1, F-MEM-04)
    **file_cmds.HANDLERS,  # type: ignore[dict-item]
    # Nutzerinhalte: Freigabe von Bildern und Wortfilter (Migration 0061)
    **image_approval_cmds.HANDLERS,  # type: ignore[dict-item]
    **wordfilter_cmds.HANDLERS,  # type: ignore[dict-item]
}

# Folgen nach der Entscheidung eines Commands, auch nach einer Ablehnung: (conn, actor, cmd, key, Ergebnis bei
# Erfolg, Problem bei Ablehnung). Sie schreiben in die Transaktion von `command_log`, nicht in die des Handlers.
OUTCOME_HOOKS: dict[str, Callable[..., None]] = {
    "commitment.set": commitment_outcome,
}


def _has_nul(value: object) -> bool:
    """NUL-Bytes nimmt Postgres in Text nicht an (DataError); vorher ablehnen statt mit 500 zu scheitern."""
    if isinstance(value, str):
        return "\x00" in value
    if isinstance(value, dict):
        return any(_has_nul(k) or _has_nul(v) for k, v in value.items())
    if isinstance(value, list):
        return any(_has_nul(v) for v in value)
    return False


def _parse(name: str, payload: dict) -> BaseModel:
    model, _ = HANDLERS[name]
    if _has_nul(payload):
        raise Problem(422, "invalid_command", "Texte dürfen keine Steuerzeichen enthalten")
    try:
        return model.model_validate(payload)
    except ValidationError as e:
        raise Problem(422, "invalid_command", readable(e.errors(include_url=False))[:500]) from None
    except (OverflowError, ValueError):  # Zahl oder Datum außerhalb jedes Bereichs, aus einem Validator durchgereicht
        raise Problem(422, "invalid_command", readable([])) from None


def dry_run(conn: Connection, name: str, actor: UUID, payload: dict) -> dict:
    """Ergebnis des Commands, ohne etwas zu ändern (Vorschau für Programme): Er läuft wie in `run`, mit allen Prüfungen,
    und wird samt Ereignissen zurückgerollt. Lehnt er ab, kommt dieselbe Ablehnung."""
    cmd = _parse(name, payload)
    club_config.require_command(conn, name)
    savepoint = conn.begin_nested()
    try:
        return HANDLERS[name][1](conn, actor, cmd)
    except IntegrityError as e:
        log.info("Command %s (Vorschau): Konflikt in der Datenbank: %s", name, e.orig)
        raise Problem(409, "conflict", "Die Änderung passt nicht zu vorhandenen Daten") from None
    except (DataError, OverflowError) as e:
        log.info("Command %s (Vorschau): ungültiger Wert: %s", name, e)
        raise Problem(422, "invalid_command", readable([])) from None
    finally:
        savepoint.rollback()


def run(name: str, actor: UUID, payload: dict, idempotency_key: UUID, via: Via | None = None) -> tuple[int, dict]:
    """`via`: Änderung über einen persönlichen Key; steht dann in jedem Ereignis und als Eintrag im Audit-Log."""
    token = outbox_via.set(via)
    try:
        return _run(name, actor, payload, idempotency_key, via)
    finally:
        outbox_via.reset(token)


def _run(name: str, actor: UUID, payload: dict, idempotency_key: UUID, via: Via | None) -> tuple[int, dict]:
    if name not in HANDLERS:
        raise Problem(404, "unknown_command", name)
    # Gerät und App erzeugen den Schlüssel als UUIDv7 (Zeitstempel für die Schlüsselfrist, housekeeping)
    if idempotency_key.version != 7:
        raise Problem(422, "invalid_key", "Idempotency-Key muss eine UUIDv7 sein")
    handler, cmd = HANDLERS[name][1], _parse(name, payload)
    for attempt in range(3):
        try:
            with tx(actor) as conn:
                done = conn.execute(text("SELECT member_id, name, status_code, result FROM command_log WHERE id = :id"),
                                    {"id": idempotency_key}).one_or_none()
                if done is not None:
                    # Die Antwort gehört der Person und dem Command, die den Schlüssel zuerst benutzt haben
                    if done.member_id != actor or done.name != name:
                        raise Problem(409, "idempotency_conflict",
                                      "Dieser Schlüssel wurde schon für eine andere Änderung verwendet")
                    return done.status_code, done.result
                created = _key_time(idempotency_key)
                if created is not None and created < datetime.now(UTC) - key_retention():
                    # könnte schon gelaufen und sein Protokoll gelöscht sein (housekeeping): nicht erneut ausführen
                    raise Problem(410, "command_expired",
                                  "Diese Änderung war zu lange nicht übertragen und wurde verworfen.")
                club_config.require_command(conn, name)  # Modul ausgeschaltet → module_disabled
                savepoint = conn.begin_nested()
                problem = None
                try:
                    status, result = 202, handler(conn, actor, cmd)
                    savepoint.commit()
                except Problem as p:
                    # Fachliche Ablehnung: Änderungen verwerfen, Antwort trotzdem protokollieren,
                    # damit eine Wiederholung dieselbe Antwort bekommt
                    savepoint.rollback()
                    problem, (status, result) = p, (p.status, p.body())
                except IntegrityError as e:
                    savepoint.rollback()
                    # Die Meldung der Datenbank nennt Constraints und Werte (auch, ob eine fremde ID existiert)
                    log.info("Command %s: Konflikt in der Datenbank: %s", name, e.orig)
                    status, result = 409, Problem(409, "conflict",
                                                  "Die Änderung passt nicht zu vorhandenen Daten").body()
                except (DataError, OverflowError) as e:
                    savepoint.rollback()
                    log.info("Command %s: ungültiger Wert: %s", name, e)
                    status, result = 422, Problem(422, "invalid_command", readable([])).body()
                if hook := OUTCOME_HOOKS.get(name):
                    hook(conn, actor, cmd, idempotency_key, result if status == 202 else None, problem)
                if via is not None and status == 202:
                    audit.write(conn, actor, "personal.change", via.target_type, via.target_id,
                                after={"operation": via.operation, "via": via.public()})
                result = json.loads(json.dumps(result, default=str))
                stored = problem.logged.body() if problem and problem.logged else result
                conn.execute(
                    text("""INSERT INTO command_log (id, member_id, name, status_code, result)
                            VALUES (:id, :m, :n, :s, CAST(:r AS jsonb))"""),
                    {"id": idempotency_key, "m": actor, "n": name, "s": status, "r": json.dumps(stored)},
                )
            return status, result
        except IntegrityError:
            # gleichzeitige Wiederholung mit demselben Schlüssel: die andere Anfrage hat gewonnen
            if attempt == 2:
                raise
    raise RuntimeError("unreachable")


@router.post("/{name}")
def command(name: str, p: CurrentPrincipal, idempotency_key: Annotated[UUID, Header()],
            payload: Annotated[dict, Body()]) -> JSONResponse:
    if kind := app_limits.COMMANDS.get(name):
        app_limits.check(kind, p.member_id)
    if name == "route.update":
        with app_limits.one_route():
            status, result = run(name, p.member_id, payload, idempotency_key)
    else:
        status, result = run(name, p.member_id, payload, idempotency_key)
    if status == 202:
        return JSONResponse({"ok": True, "result": result}, status_code=202)
    return JSONResponse(result, status_code=status, media_type="application/problem+json")


def housekeeping(now: datetime | None = None, batch: int = 1000, only: list[UUID] | None = None) -> dict:
    """Löschfrist (docs/betrieb/datenschutz.md): Antworten nach RESULT_RETENTION auf Status und Code kürzen (sie können
    Profilangaben, fremde IDs und Fehlertexte enthalten), Zeilen löschen, wenn Zeile **und** Schlüssel älter als
    key_retention sind. Mit dem Schlüssel-Zeitstempel bleibt eine vorgehende Uhr des Geräts harmlos: Gelöscht wird nur,
    was `run` ohnehin ablehnt. In Stücken zu `batch` Zeilen, jedes in eigener Transaktion. `only` für Tests."""
    now = now or datetime.now(UTC)
    scope = {"all": only is None, "only": only or []}
    steps = {  # erst löschen: was ohnehin wegfällt, muss nicht gekürzt werden
        # Version und Zeitstempel einer UUIDv7 stehen im Text an festen Stellen (Zeichen 15, die ersten 48 Bit)
        "deleted": ("""DELETE FROM command_log WHERE id IN (
                         SELECT id FROM command_log WHERE created_at < :t AND (:all OR id = ANY(:only))
                           AND (substr(id::text, 15, 1) <> '7'
                                OR ('x' || substr(replace(id::text, '-', ''), 1, 12))::bit(48)::bigint
                                   < extract(epoch FROM CAST(:t AS timestamptz)) * 1000)
                         ORDER BY created_at LIMIT :n FOR UPDATE SKIP LOCKED)""",
                    now - key_retention()),
        "pruned": ("""UPDATE command_log SET result = CASE WHEN status_code < 400 THEN '{"pruned": true}'
                        ELSE jsonb_strip_nulls(jsonb_build_object('pruned', true, 'type', result->'type',
                          'title', result->'title', 'status', result->'status', 'code', result->'code')) END
                      WHERE id IN (SELECT id FROM command_log WHERE created_at < :t AND NOT (result ? 'pruned')
                                     AND (:all OR id = ANY(:only))
                                   ORDER BY created_at LIMIT :n FOR UPDATE SKIP LOCKED)""",
                   now - RESULT_RETENTION),
    }
    out = {}
    for name, (sql, cut) in steps.items():
        out[name] = 0
        while True:
            with engine.begin() as conn:
                n = conn.execute(text(sql), {**scope, "t": cut, "n": batch}).rowcount
            out[name] += n
            if n < batch:
                break
    return out


def new_key() -> UUID:
    return uuid7()
