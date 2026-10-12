"""Commands (SPEC-v2 § 4.1, § 4.5): POST /api/v1/commands/{name}, idempotent über Idempotency-Key.

Im Spike: commitment.set, message.send, reaction.set; Rudel-Commands in rudel.py.
"""

import json
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Body, Header
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import Connection, text
from sqlalchemy.exc import IntegrityError

from . import authz
from . import events as event_cmds
from . import rudel as rudel_cmds
from .auth import CurrentPrincipal
from .db import tx
from .errors import Problem
from .ids import stable, uuid7
from .outbox import emit

router = APIRouter(prefix="/api/v1/commands")


class CommitmentSet(BaseModel):
    occurrence_id: UUID
    status: Literal["going", "maybe", "declined"]
    comment: str | None = Field(default=None, max_length=140)
    member_id: UUID | None = None  # für andere setzen (Verantwortliche, F-RSVP-05)


class MessageSend(BaseModel):
    id: UUID
    conversation_id: UUID
    body: str = Field(min_length=1, max_length=4000)
    reply_to_id: UUID | None = None


class ReactionSet(BaseModel):
    message_id: UUID
    emoji: str = Field(min_length=1, max_length=16)
    on: bool


# ---------------------------------------------------------------- commitment.set


def _recount(conn: Connection, occ_id: UUID) -> dict:
    row = conn.execute(
        text("""SELECT count(*) FILTER (WHERE status = 'going') AS going,
                       count(*) FILTER (WHERE status = 'maybe') AS maybe,
                       count(*) FILTER (WHERE status = 'declined') AS declined,
                       count(*) FILTER (WHERE status = 'waitlist') AS waitlist
                FROM commitment WHERE occurrence_id = :o"""), {"o": occ_id}
    ).one()
    stats = dict(row._mapping)
    conn.execute(
        text("""INSERT INTO occurrence_stats (id, going, maybe, declined, waitlist, updated_at)
                VALUES (:o, :going, :maybe, :declined, :waitlist, now())
                ON CONFLICT (id) DO UPDATE SET going = excluded.going, maybe = excluded.maybe,
                  declined = excluded.declined, waitlist = excluded.waitlist, updated_at = now()"""),
        {"o": occ_id, **stats},
    )
    return stats


def _promote_waitlist(conn: Connection, occ_id: UUID, capacity: int | None, actor: UUID) -> list[UUID]:
    """Rückt von der Warteliste nach, solange Plätze frei sind (F-RSVP-03 AK3)."""
    promoted: list[UUID] = []
    while True:
        going = conn.execute(text("SELECT count(*) FROM commitment WHERE occurrence_id = :o AND status = 'going'"),
                             {"o": occ_id}).scalar_one()
        if capacity is not None and going >= capacity:
            break
        nxt = conn.execute(
            text("""SELECT id, member_id FROM commitment WHERE occurrence_id = :o AND status = 'waitlist'
                    ORDER BY waitlist_pos LIMIT 1"""), {"o": occ_id}
        ).first()
        if nxt is None:
            break
        conn.execute(text("""UPDATE commitment SET status = 'going', waitlist_pos = NULL, updated_at = now()
                             WHERE id = :id"""), {"id": nxt.id})
        emit(conn, "WaitlistPromoted", "occurrence", occ_id, actor, {"member_id": nxt.member_id})
        promoted.append(nxt.member_id)
    # Positionen lückenlos halten
    conn.execute(text("""UPDATE commitment c SET waitlist_pos = r.pos FROM (
                           SELECT id, row_number() OVER (ORDER BY waitlist_pos) AS pos FROM commitment
                           WHERE occurrence_id = :o AND status = 'waitlist') r
                         WHERE c.id = r.id AND c.waitlist_pos IS DISTINCT FROM r.pos"""), {"o": occ_id})
    return promoted


def commitment_set(conn: Connection, actor: UUID, cmd: CommitmentSet) -> dict:
    target = cmd.member_id or actor
    # Zeilensperre auf dem Termin: Plätze und Warteliste werden nacheinander vergeben (F-RSVP-03 AK6)
    occ = conn.execute(
        text("""SELECT o.id, o.start_at, o.cancelled_at, e.id AS event_id,
                       coalesce(o.capacity_override, e.capacity) AS capacity, e.waitlist, e.allow_maybe,
                       e.rsvp_deadline_min, e.allow_decline_after_deadline
                FROM occurrence o JOIN event e ON e.id = o.event_id
                WHERE o.id = :o AND e.deleted_at IS NULL FOR UPDATE OF o"""), {"o": cmd.occurrence_id}
    ).one_or_none()
    if occ is None:
        raise Problem(404, "not_found", "Termin nicht gefunden")
    if target != actor and not (authz.db_is_responsible(conn, actor, occ.event_id)
                                or authz.db_is_occurrence_responsible(conn, actor, occ.id)):
        raise Problem(403, "forbidden", "Nur Verantwortliche dürfen für andere zusagen")
    if occ.cancelled_at is not None:
        raise Problem(409, "occurrence_cancelled", "Der Termin ist abgesagt")
    if cmd.status == "maybe" and not occ.allow_maybe:
        raise Problem(422, "maybe_not_allowed", "„Vielleicht“ ist für diesen Termin abgeschaltet")
    deadline = occ.start_at - timedelta(minutes=occ.rsvp_deadline_min)
    after_deadline = datetime.now(UTC) >= deadline
    if after_deadline and target == actor and not (cmd.status == "declined" and occ.allow_decline_after_deadline):
        raise Problem(409, "rsvp_closed", "Die Anmeldefrist ist abgelaufen")

    prev = conn.execute(text("SELECT id, status FROM commitment WHERE occurrence_id = :o AND member_id = :m"),
                        {"o": cmd.occurrence_id, "m": target}).one_or_none()
    status, pos = cmd.status, None
    if cmd.status == "going" and (prev is None or prev.status not in ("going",)):
        going = conn.execute(text("SELECT count(*) FROM commitment WHERE occurrence_id = :o AND status = 'going'"),
                             {"o": cmd.occurrence_id}).scalar_one()
        if occ.capacity is not None and going >= occ.capacity:
            if prev is not None and prev.status == "waitlist":
                status = "waitlist"
                pos = conn.execute(text("SELECT waitlist_pos FROM commitment WHERE id = :id"),
                                   {"id": prev.id}).scalar_one()
            elif not occ.waitlist:
                raise Problem(409, "capacity_full", "Der Termin ist voll")
            else:
                status = "waitlist"
                pos = 1 + conn.execute(
                    text("""SELECT coalesce(max(waitlist_pos), 0) FROM commitment
                            WHERE occurrence_id = :o AND status = 'waitlist'"""), {"o": cmd.occurrence_id}
                ).scalar_one()
    cid = stable("commitment", cmd.occurrence_id, target)
    conn.execute(
        text("""INSERT INTO commitment (id, occurrence_id, member_id, status, waitlist_pos, comment, set_by)
                VALUES (:id, :o, :m, :s, :p, :c, :by)
                ON CONFLICT (occurrence_id, member_id) DO UPDATE SET status = excluded.status,
                  waitlist_pos = excluded.waitlist_pos, comment = excluded.comment, set_by = excluded.set_by,
                  updated_at = now()"""),
        {"id": cid, "o": cmd.occurrence_id, "m": target, "s": status, "p": pos, "c": cmd.comment, "by": actor},
    )
    emit(conn, "CommitmentChanged", "occurrence", cmd.occurrence_id, actor,
         {"member_id": target, "status": status, "previous": prev.status if prev else None, "set_by": actor})
    if prev is not None and prev.status == "going" and status != "going" and not after_deadline:
        _promote_waitlist(conn, cmd.occurrence_id, occ.capacity, actor)
    stats = _recount(conn, cmd.occurrence_id)
    return {"status": status, "waitlist_pos": pos, "stats": stats}


# ---------------------------------------------------------------- message.send / reaction.set


def message_send(conn: Connection, actor: UUID, cmd: MessageSend) -> dict:
    conv = conn.execute(text("SELECT id, kind, rudel_id FROM conversation WHERE id = :c"),
                        {"c": cmd.conversation_id}).one_or_none()
    if conv is None or not authz.db_is_rudel_member(conn, actor, conv.rudel_id):
        raise Problem(403, "forbidden", "Kein Zugriff auf diese Unterhaltung")
    if conn.execute(text("SELECT archived_at FROM rudel WHERE id = :r"), {"r": conv.rudel_id}).scalar_one() is not None:
        raise Problem(409, "rudel_archived", "Das Rudel ist archiviert")  # F-RUD-05 AK3
    existing = conn.execute(text("SELECT author_id FROM message WHERE id = :id"), {"id": cmd.id}).one_or_none()
    if existing is not None:
        if existing.author_id != actor:
            raise Problem(409, "conflict", "ID bereits vergeben")
        return {"id": str(cmd.id), "duplicate": True}
    conn.execute(
        text("""INSERT INTO message (id, conversation_id, author_id, body, reply_to_id)
                VALUES (:id, :c, :a, :b, :r)"""),
        {"id": cmd.id, "c": cmd.conversation_id, "a": actor, "b": cmd.body, "r": cmd.reply_to_id},
    )
    conn.execute(text("UPDATE conversation SET last_message_at = now(), updated_at = now() WHERE id = :c"),
                 {"c": cmd.conversation_id})
    emit(conn, "MessagePosted", "conversation", cmd.conversation_id, actor, {"message_id": cmd.id})
    return {"id": str(cmd.id)}


def reaction_set(conn: Connection, actor: UUID, cmd: ReactionSet) -> dict:
    if not conn.execute(text("SELECT 1 FROM message WHERE id = :id AND deleted_at IS NULL"),
                        {"id": cmd.message_id}).first():  # RLS: nur sichtbare Nachrichten
        raise Problem(404, "not_found", "Nachricht nicht gefunden")
    rid = stable("reaction", cmd.message_id, actor, cmd.emoji)
    if cmd.on:
        inserted = conn.execute(
            text("""INSERT INTO message_reaction (id, message_id, member_id, emoji) VALUES (:id, :m, :a, :e)
                    ON CONFLICT DO NOTHING RETURNING id"""),
            {"id": rid, "m": cmd.message_id, "a": actor, "e": cmd.emoji}).first()
        if inserted:
            emit(conn, "ReactionAdded", "message", cmd.message_id, actor, {"emoji": cmd.emoji})
    else:
        conn.execute(text("DELETE FROM message_reaction WHERE id = :id"), {"id": rid})
    return {"id": str(rid), "on": cmd.on}


# ---------------------------------------------------------------- Endpunkt

HANDLERS: dict[str, tuple[type[BaseModel], Callable[[Connection, UUID, BaseModel], dict]]] = {
    "commitment.set": (CommitmentSet, commitment_set),  # type: ignore[dict-item]
    "message.send": (MessageSend, message_send),  # type: ignore[dict-item]
    "reaction.set": (ReactionSet, reaction_set),  # type: ignore[dict-item]
    # Rudel (F-RUD, Katalog SPEC-v2 § 4.5)
    "rudel.create": (rudel_cmds.RudelCreate, rudel_cmds.rudel_create),  # type: ignore[dict-item]
    "rudel.update": (rudel_cmds.RudelUpdate, rudel_cmds.rudel_update),  # type: ignore[dict-item]
    "rudel.archive": (rudel_cmds.RudelRef, rudel_cmds.rudel_archive),  # type: ignore[dict-item]
    "rudel.join": (rudel_cmds.RudelRef, rudel_cmds.rudel_join),  # type: ignore[dict-item]
    "rudel.leave": (rudel_cmds.RudelRef, rudel_cmds.rudel_leave),  # type: ignore[dict-item]
    "rudel.hide": (rudel_cmds.RudelHide, rudel_cmds.rudel_hide),  # type: ignore[dict-item]
    "rudel.decide_join_request": (rudel_cmds.DecideJoinRequest, rudel_cmds.rudel_decide_join_request),  # type: ignore[dict-item]
    "rudel.add_member": (rudel_cmds.MemberAdd, rudel_cmds.rudel_add_member),  # type: ignore[dict-item]
    "rudel.remove_member": (rudel_cmds.MemberRef, rudel_cmds.rudel_remove_member),  # type: ignore[dict-item]
    "rudel.set_role": (rudel_cmds.SetRole, rudel_cmds.rudel_set_role),  # type: ignore[dict-item]
    "rudel.set_capabilities": (rudel_cmds.SetCapabilities, rudel_cmds.rudel_set_capabilities),  # type: ignore[dict-item]
    # Termine und Serien (F-EVT, online-only)
    **event_cmds.HANDLERS,  # type: ignore[dict-item]
}


def run(name: str, actor: UUID, payload: dict, idempotency_key: UUID) -> tuple[int, dict]:
    if name not in HANDLERS:
        raise Problem(404, "unknown_command", name)
    model, handler = HANDLERS[name]
    try:
        cmd = model.model_validate(payload)
    except ValidationError as e:
        raise Problem(422, "invalid_command", str(e.errors(include_url=False))[:500]) from None
    for attempt in range(3):
        try:
            with tx(actor) as conn:
                done = conn.execute(text("SELECT status_code, result FROM command_log WHERE id = :id"),
                                    {"id": idempotency_key}).one_or_none()
                if done is not None:
                    return done.status_code, done.result
                savepoint = conn.begin_nested()
                try:
                    status, result = 202, handler(conn, actor, cmd)
                    savepoint.commit()
                except Problem as p:
                    # Fachliche Ablehnung: Änderungen verwerfen, Antwort trotzdem protokollieren,
                    # damit eine Wiederholung dieselbe Antwort bekommt
                    savepoint.rollback()
                    status, result = p.status, p.body()
                except IntegrityError as e:
                    savepoint.rollback()
                    status, result = 409, Problem(409, "conflict", str(e.orig)[:200]).body()
                result = json.loads(json.dumps(result, default=str))
                conn.execute(
                    text("""INSERT INTO command_log (id, member_id, name, status_code, result)
                            VALUES (:id, :m, :n, :s, CAST(:r AS jsonb))"""),
                    {"id": idempotency_key, "m": actor, "n": name, "s": status, "r": json.dumps(result)},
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
    status, result = run(name, p.member_id, payload, idempotency_key)
    if status == 202:
        return JSONResponse({"ok": True, "result": result}, status_code=202)
    return JSONResponse(result, status_code=status, media_type="application/problem+json")


def new_key() -> UUID:
    return uuid7()
