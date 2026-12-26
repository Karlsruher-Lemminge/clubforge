"""Umfragen und Terminfindung (SPEC.md F-POLL-01…03, SPEC-v2 § 4.5): Commands, Fristende und Erinnerung.

Eine Umfrage ist eine Nachricht (`poll.id = message.id`, Migration 0015): `poll.create` schreibt beides in einer
Transaktion und meldet `PollCreated` statt `MessagePosted`, damit Abonnent:innen nur „Neue Umfrage“ bekommen.
Rechte: anlegen, wer in der Unterhaltung schreiben darf, in Kanal und Thema zusätzlich mit `POLL_CREATE`
(Rudel-Admins implizit); beenden und wieder öffnen nur die anlegende Person. Rudel-Admins entfernen eine Umfrage nur
über das Löschen der Nachricht. Abstimmen darf, wer die Unterhaltung lesen kann (RLS).

Geheime Wahl (`secret`, Migration 0082): eine endgültige Stimme über `poll.ballot`, und nirgends stehen Person und Wahl
zusammen. Deshalb nennen weder Antwort noch Ereignis noch Log die Option, und wieder öffnen geht nicht: Aus dem
Unterschied zweier Ergebnisse ließe sich die nächste Stimme ablesen.
"""

import logging
from datetime import UTC, datetime, timedelta
from typing import Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from pydantic import AwareDatetime, BaseModel, Field, model_validator
from sqlalchemy import Connection, text

from . import authz, club_config, conduct, wordfilter
from . import events as event_cmds
from .chats import (
    _check_can_post,
    _conversation,
    _in_ride,
    _is_one_to_one,
    _lazy_chat,
    _participants,
    _rudel_archived,
    conduct_rudel,
)
from .db import engine
from .errors import Problem, say, say_group
from .i18n import member_locale, t
from .ids import stable
from .notify import deliver
from .notify_model import Notice, fmt_when
from .notify_rules import BY_KEY
from .outbox import emit

log = logging.getLogger("clubforge.polls")

MAX_OPTIONS = 20  # F-POLL-01 AK1
REMIND_BEFORE = timedelta(hours=24)  # F-POLL-03


def vote_id(poll_id: UUID, member_id: UUID, option_id: UUID) -> UUID:
    """Stabile ID je (Umfrage, Person, Option): Gerät und Server erzeugen dieselbe (`stableId('poll_vote', …)`)."""
    return stable("poll_vote", poll_id, member_id, option_id)


def ballot_id(poll_id: UUID, member_id: UUID) -> UUID:
    return stable("poll_ballot", poll_id, member_id)


class OptionIn(BaseModel):
    id: UUID
    label: str = Field(default="", max_length=100)
    # Terminfindung (F-POLL-02 AK1): Datum (all_day, Mitternacht in Vereinszeit), Datum mit Zeit oder Zeitspanne
    starts_at: AwareDatetime | None = None
    ends_at: AwareDatetime | None = None
    all_day: bool = False

    @model_validator(mode="after")
    def _span(self) -> "OptionIn":
        if self.ends_at is not None and (self.starts_at is None or self.ends_at <= self.starts_at):
            raise ValueError("Das Ende liegt vor dem Beginn")
        return self


def _check_option(kind: str, o: OptionIn) -> None:
    if kind == "choice" and not o.label.strip():
        raise Problem(422, "invalid_command", "Optionen brauchen einen Text")
    if kind == "scheduling" and o.starts_at is None:
        raise Problem(422, "invalid_command", "Terminoptionen brauchen ein Datum")


class PollCreate(BaseModel):
    id: UUID  # zugleich die ID der Nachricht
    conversation_id: UUID
    occurrence_id: UUID | None = None  # nur, wenn der Event-Chat des Termins noch nicht existiert
    ride_id: UUID | None = None  # ebenso für den Fahrt-Chat
    kind: Literal["choice", "scheduling"] = "choice"
    question: str = Field(min_length=1, max_length=200)
    options: list[OptionIn] = Field(min_length=2, max_length=MAX_OPTIONS)
    multi: bool = False
    allow_add_options: bool = False
    anonymous: bool = False
    results_visibility: Literal["immediate", "after_vote", "after_close"] = "immediate"
    deadline: AwareDatetime | None = None
    remind_before_deadline: bool = False
    secret: bool = False

    @model_validator(mode="after")
    def _rules(self) -> "PollCreate":
        if len({o.id for o in self.options}) != len(self.options):
            raise ValueError("Optionen doppelt angegeben")
        if self.kind == "scheduling" and self.anonymous:
            raise ValueError("Terminfindungen sind nicht anonym")  # die Matrix zeigt Personen × Optionen
        if self.remind_before_deadline and self.deadline is None:
            raise ValueError("Erinnerung nur mit Frist")
        if self.secret:
            if self.kind != "choice" or self.multi or self.allow_add_options:
                raise ValueError("Bei einer geheimen Wahl gibt es genau eine Stimme und feste Optionen")
            self.anonymous, self.results_visibility = True, "after_close"
        return self


class Choice(BaseModel):
    option_id: UUID
    answer: Literal["yes", "maybe", "no"] = "yes"


class PollVote(BaseModel):
    """Die vollständige Auswahl ersetzt die bisherige (SPEC-v2 § 4.5); leer = Stimme zurückziehen."""

    poll_id: UUID
    choices: list[Choice] = Field(default_factory=list, max_length=MAX_OPTIONS)

    @model_validator(mode="after")
    def _unique(self) -> "PollVote":
        if len({c.option_id for c in self.choices}) != len(self.choices):
            raise ValueError("Option doppelt angegeben")
        return self


class PollBallot(BaseModel):
    """Stimme einer geheimen Wahl: genau eine Option, endgültig"""

    poll_id: UUID
    option_id: UUID


class PollAddOption(BaseModel):
    poll_id: UUID
    option: OptionIn


class PollRef(BaseModel):
    poll_id: UUID


class PollCreateEvent(BaseModel):
    """F-POLL-02 AK4: Termin aus der gewählten Option; optional alle mit „Ja“ als „Dabei“ vormerken."""

    poll_id: UUID
    option_id: UUID
    commit_yes: bool = False
    event: event_cmds.EventCreate


# ---------------------------------------------------------------- Hilfen


def _poll(conn: Connection, poll_id: UUID, lock: bool = False):
    """Die Umfrage samt Nachricht, soweit sichtbar (RLS), sonst 404."""
    row = conn.execute(
        text(f"""SELECT p.id, p.kind, p.question, p.multi, p.allow_add_options, p.anonymous, p.results_visibility,
                        p.deadline, p.closed_at, p.created_by, p.conversation_id, p.secret, m.deleted_at
                 FROM poll p JOIN message m ON m.id = p.id WHERE p.id = :p {'FOR UPDATE OF p' if lock else ''}"""),
        {"p": poll_id}).one_or_none()
    if row is None or row.deleted_at is not None:
        raise Problem(404, "not_found", "Umfrage nicht gefunden")
    return row


def _check_open(conn: Connection, actor: UUID, poll) -> None:
    if poll.closed_at is not None:
        raise Problem(409, "poll_closed", "Die Umfrage ist beendet")
    if poll.deadline is not None and poll.deadline <= datetime.now(UTC):
        raise Problem(409, "poll_closed", "Die Frist ist abgelaufen")  # der Worker beendet sie gleich
    conv = _conversation(conn, poll.conversation_id)
    if conv is None:
        return
    if conv.rudel_id is not None and _rudel_archived(conn, conv.rudel_id):
        raise Problem(409, "rudel_archived", say_group("detail.group_archived", "{^the.nom} ist archiviert"))
    # Abstimmen und Optionen ergänzen wie Schreiben: nicht im gesperrten Thema (F-CHAT-07 AK2), nicht in einer
    # 1:1-Unterhaltung mit Blockade (F-CHAT-06 AK3)
    if conv.kind == "topic" and conv.locked:
        raise Problem(409, "locked", "Das Thema ist gesperrt")
    if conv.kind == "dm" and _is_one_to_one(conv):
        others = [i for i in _participants(conv) if i != actor]
        if authz.db_is_blocked_by_any(conn, actor, others):
            raise Problem(403, "blocked", "In dieser Unterhaltung ist das nicht möglich.")
    _check_still_in_ride(conn, actor, conv)


def _check_still_in_ride(conn: Connection, actor: UUID, conv) -> None:
    if conv is not None and conv.kind == "ride" and not _in_ride(conn, actor, conv.ride_id):
        raise Problem(403, "forbidden", "Du fährst bei dieser Fahrt nicht mehr mit")  # wie Schreiben (F-RIDE-04 AK2)


def _insert_option(conn: Connection, poll_id: UUID, o: OptionIn, sort: int, actor: UUID) -> None:
    conn.execute(text("""INSERT INTO poll_option (id, poll_id, label, starts_at, ends_at, all_day, sort, added_by)
                         VALUES (:id, :p, :l, :s, :e, :a, :o, :by)"""),
                 {"id": o.id, "p": poll_id, "l": o.label.strip(), "s": o.starts_at, "e": o.ends_at, "a": o.all_day,
                  "o": sort, "by": actor})


# ---------------------------------------------------------------- Commands


def poll_create(conn: Connection, actor: UUID, cmd: PollCreate) -> dict:
    conv = _conversation(conn, cmd.conversation_id)
    if conv is None:
        if cmd.occurrence_id is None and cmd.ride_id is None:
            raise Problem(403, "forbidden", "Kein Zugriff auf diese Unterhaltung")
        conv = _lazy_chat(conn, actor, cmd.conversation_id, cmd.occurrence_id, cmd.ride_id)
    if conv.kind == "news":
        raise Problem(422, "invalid_command", "In Kommentaren zu Neuigkeiten gibt es keine Umfragen")
    club_config.require_conversation(conn, conv.kind)  # Direktnachrichten und Fahrt-Chats: Modulschalter
    _check_can_post(conn, actor, conv)
    if conv.kind in ("channel", "topic") and not authz.db_has_capability(conn, actor, conv.rudel_id, "POLL_CREATE"):
        raise Problem(403, "forbidden",
                      say_group("detail.poll_create_restricted",
                                "Umfragen anlegen dürfen in {this.dat} nur bestimmte Personen"))
    existing = conn.execute(text("SELECT author_id FROM message WHERE id = :id"), {"id": cmd.id}).one_or_none()
    if existing is not None:
        if existing.author_id != actor:
            raise Problem(409, "conflict", "ID bereits vergeben")
        return {"id": str(cmd.id), "conversation_id": str(conv.id), "duplicate": True}
    if cmd.deadline is not None and cmd.deadline <= datetime.now(UTC):
        raise Problem(422, "invalid_command", "Die Frist liegt in der Vergangenheit")
    for o in cmd.options:
        _check_option(cmd.kind, o)
    wordfilter.check(conn, cmd.question, *(o.label for o in cmd.options))
    question = cmd.question.strip()
    conn.execute(text("INSERT INTO message (id, conversation_id, author_id, body) VALUES (:id, :c, :a, :b)"),
                 {"id": cmd.id, "c": conv.id, "a": actor, "b": question})
    conn.execute(text("UPDATE conversation SET last_message_at = now(), updated_at = now() WHERE id = :c"),
                 {"c": conv.id})
    conn.execute(
        text("""INSERT INTO poll (id, created_by, kind, question, multi, allow_add_options, anonymous,
                                  results_visibility, deadline, remind_before_deadline, conversation_id, secret)
                VALUES (:id, :a, :k, :q, :mu, :add, :anon, :vis, :dl, :rem, :c, :secret)"""),
        {"id": cmd.id, "a": actor, "k": cmd.kind, "q": question, "mu": cmd.multi and cmd.kind == "choice",
         "add": cmd.allow_add_options, "anon": cmd.anonymous, "vis": cmd.results_visibility, "dl": cmd.deadline,
         "rem": cmd.remind_before_deadline, "c": conv.id, "secret": cmd.secret})
    for i, o in enumerate(cmd.options):
        _insert_option(conn, cmd.id, o, i, actor)
    conn.execute(text("SELECT cf_poll_recount(:p)"), {"p": cmd.id})
    emit(conn, "PollCreated", "conversation", conv.id, actor,
         {"message_id": cmd.id, "poll_id": cmd.id, "kind": conv.kind, "poll_kind": cmd.kind})
    return {"id": str(cmd.id), "conversation_id": str(conv.id)}


def poll_vote(conn: Connection, actor: UUID, cmd: PollVote) -> dict:
    """F-POLL-01 AK4 / F-POLL-02 AK2: bis zur Frist änderbar; Einfachauswahl höchstens eine Option."""
    # Sperre: gleichzeitige Stimmen (auch derselben Person von zwei Geräten) und Beenden laufen nacheinander, sonst
    # zählt cf_poll_recount mit veraltetem Stand oder eine Stimme bleibt beim Beenden unfreigegeben
    poll = _poll(conn, cmd.poll_id, lock=True)
    if poll.secret:  # Apps vor 0.8.7 kennen `poll.ballot` nicht; hier stünde die Wahl neben der Person
        raise Problem(409, "secret_ballot", "Das ist eine geheime Wahl. Zum Abstimmen brauchst du eine neuere App.")
    _check_open(conn, actor, poll)
    options = {r[0] for r in conn.execute(text("SELECT id FROM poll_option WHERE poll_id = :p"), {"p": poll.id})}
    if any(c.option_id not in options for c in cmd.choices):
        raise Problem(422, "invalid_command", "Option gehört nicht zur Umfrage")
    if poll.kind == "choice":
        if any(c.answer != "yes" for c in cmd.choices):
            raise Problem(422, "invalid_command", "Bei einer Abstimmung gibt es nur „Ja“")
        if not poll.multi and len(cmd.choices) > 1:
            raise Problem(422, "single_choice", "Hier ist nur eine Antwort möglich")
    wanted = {c.option_id: c.answer for c in cmd.choices}
    current = {r.option_id: r.answer for r in conn.execute(
        text("SELECT option_id, answer FROM poll_vote WHERE poll_id = :p AND member_id = :m"),
        {"p": poll.id, "m": actor})}
    gone = [o for o in current if o not in wanted]
    if gone:
        conn.execute(text("DELETE FROM poll_vote WHERE poll_id = :p AND member_id = :m AND option_id = ANY(:o)"),
                     {"p": poll.id, "m": actor, "o": gone})
    for option_id, answer in wanted.items():
        if option_id not in current:
            conn.execute(text("""INSERT INTO poll_vote (id, poll_id, option_id, member_id, answer)
                                 VALUES (:id, :p, :o, :m, :a)"""),
                         {"id": vote_id(poll.id, actor, option_id), "p": poll.id, "o": option_id, "m": actor,
                          "a": answer})
        elif current[option_id] != answer:
            conn.execute(text("UPDATE poll_vote SET answer = :a, updated_at = now() WHERE id = :id"),
                         {"a": answer, "id": vote_id(poll.id, actor, option_id)})
    conn.execute(text("SELECT cf_poll_recount(:p)"), {"p": poll.id})
    return {"poll_id": str(poll.id), "choices": len(wanted)}


def poll_ballot(conn: Connection, actor: UUID, cmd: PollBallot) -> dict:
    poll = _poll(conn, cmd.poll_id, lock=True)
    if not poll.secret:
        raise Problem(422, "invalid_command", "Das ist keine geheime Wahl")
    _check_open(conn, actor, poll)
    match conn.execute(text("SELECT cf_poll_cast(:i, :p, :o)"),
                       {"i": ballot_id(poll.id, actor), "p": poll.id, "o": cmd.option_id}).scalar_one():
        case "again":
            raise Problem(409, "already_voted", "Du hast schon abgestimmt. Die Stimme ist endgültig.")
        case "closed":
            raise Problem(409, "poll_closed", "Die Frist ist abgelaufen")
        case "invalid":
            raise Problem(422, "invalid_command", "Option gehört nicht zur Umfrage")
    return {"poll_id": str(poll.id)}


def poll_add_option(conn: Connection, actor: UUID, cmd: PollAddOption) -> dict:
    """F-POLL-01 AK1: nur mit „Mitglieder dürfen Optionen ergänzen“ (die anlegende Person immer), höchstens 20."""
    poll = _poll(conn, cmd.poll_id, lock=True)
    if poll.secret or (poll.created_by != actor and not poll.allow_add_options):
        raise Problem(403, "forbidden", "In dieser Umfrage lassen sich keine Optionen ergänzen")
    existing = conn.execute(text("SELECT poll_id FROM poll_option WHERE id = :id"), {"id": cmd.option.id}).first()
    if existing is not None:
        if existing.poll_id != poll.id:
            raise Problem(409, "conflict", "ID bereits vergeben")
        return {"id": str(cmd.option.id), "duplicate": True}
    _check_open(conn, actor, poll)
    _check_option(poll.kind, cmd.option)
    if cmd.option.label.strip():  # der Text der Option ist für alle sichtbar: Schreibsperre, Verhaltensregeln
        conv = _conversation(conn, poll.conversation_id)
        conduct.check_can_write(conn, actor, conduct_rudel(conv) if conv is not None else None)
        wordfilter.check(conn, cmd.option.label)
    rows = conn.execute(text("SELECT label, sort FROM poll_option WHERE poll_id = :p"), {"p": poll.id}).all()
    if len(rows) >= MAX_OPTIONS:
        raise Problem(422, "too_many_options",
                      say("detail.poll_max_options", "Eine Umfrage hat höchstens {max} Optionen", max=MAX_OPTIONS))
    if poll.kind == "choice" and cmd.option.label.strip().casefold() in {r.label.casefold() for r in rows}:
        raise Problem(409, "duplicate_option", "Diese Option gibt es schon")
    _insert_option(conn, poll.id, cmd.option, 1 + max(r.sort for r in rows), actor)
    return {"id": str(cmd.option.id)}


def _own_poll(conn: Connection, actor: UUID, poll_id: UUID):
    poll = _poll(conn, poll_id, lock=True)
    if poll.created_by != actor:
        raise Problem(403, "forbidden", "Nur wer die Umfrage angelegt hat, kann sie beenden oder wieder öffnen")
    _check_still_in_ride(conn, actor, _conversation(conn, poll.conversation_id))
    return poll


def poll_close(conn: Connection, actor: UUID, cmd: PollRef) -> dict:
    """F-POLL-01 AK5: vorzeitig beenden; Ergebnisse „nach Ende“ gehen damit an alle (Trigger poll_reveal)."""
    poll = _own_poll(conn, actor, cmd.poll_id)
    if poll.closed_at is not None:
        return {"poll_id": str(poll.id), "duplicate": True}
    conn.execute(text("UPDATE poll SET closed_at = now(), updated_at = now() WHERE id = :p"), {"p": poll.id})
    conn.execute(text("SELECT cf_poll_recount(:p)"), {"p": poll.id})
    emit(conn, "PollClosed", "poll", poll.id, actor, {"conversation_id": poll.conversation_id})
    return {"poll_id": str(poll.id)}


def poll_reopen(conn: Connection, actor: UUID, cmd: PollRef) -> dict:
    """Wieder öffnen nimmt die Freigabe „nach Ende“ zurück. Eine abgelaufene Frist entfällt dabei, sonst wäre die
    Umfrage sofort wieder zu."""
    poll = _own_poll(conn, actor, cmd.poll_id)
    if poll.closed_at is None:
        return {"poll_id": str(poll.id), "duplicate": True}
    if poll.secret:
        raise Problem(409, "secret_ballot", "Eine geheime Wahl lässt sich nicht wieder öffnen")
    conn.execute(text("""UPDATE poll SET closed_at = NULL, updated_at = now(),
                           remind_before_deadline = CASE WHEN deadline <= now() THEN false
                                                         ELSE remind_before_deadline END,
                           deadline = CASE WHEN deadline <= now() THEN NULL ELSE deadline END
                         WHERE id = :p"""), {"p": poll.id})
    emit(conn, "PollReopened", "poll", poll.id, actor, {"conversation_id": poll.conversation_id})
    return {"poll_id": str(poll.id)}


def _check_option_time(option, local_start: datetime) -> None:
    """Die „Ja“-Stimmen gelten der gewählten Option: übernommen werden sie nur für deren Tag und, wenn die Option eine
    Uhrzeit hat, für deren Beginn (Wandzeit Europe/Berlin). Dauer, Titel und Ort darf das Formular ändern."""
    if option.starts_at is None:
        return
    start = option.starts_at.astimezone(ZoneInfo(event_cmds.TZ)).replace(tzinfo=None)
    if local_start.date() != start.date() or (not option.all_day and local_start.time() != start.time()):
        raise Problem(422, "option_mismatch",
                      "Zusagen lassen sich nur für Tag und Uhrzeit der gewählten Option übernehmen")


def poll_create_event(conn: Connection, actor: UUID, cmd: PollCreateEvent) -> dict:
    """Termin über das vorhandene event.create; die anlegende Person wird verantwortlich, wenn sie Zusagen für andere
    setzt (F-RSVP-05). Die Zusagen setzt commitment.set mit `set_by` → Benachrichtigung „Zusage für mich gesetzt“.
    Wer nicht mehr passt (Termin voll ohne Warteliste), wird übersprungen, statt den Termin scheitern zu lassen."""
    from .commands import CommitmentSet, commitment_set  # commands registriert diese Handler (Kreis vermeiden)

    poll = _poll(conn, cmd.poll_id)
    if poll.created_by != actor:
        raise Problem(403, "forbidden", "Nur wer die Umfrage angelegt hat, kann daraus einen Termin anlegen")
    _check_still_in_ride(conn, actor, _conversation(conn, poll.conversation_id))
    if poll.kind != "scheduling":
        raise Problem(422, "invalid_command", "Termine entstehen nur aus Terminfindungen")
    option = conn.execute(text("SELECT starts_at, all_day FROM poll_option WHERE id = :o AND poll_id = :p"),
                          {"o": cmd.option_id, "p": poll.id}).one_or_none()
    if option is None:
        raise Problem(422, "invalid_command", "Option gehört nicht zur Umfrage")
    voters: list[UUID] = []
    event = cmd.event
    if cmd.commit_yes:
        if poll.results_visibility == "after_close" and poll.closed_at is None:
            raise Problem(409, "poll_open", "Zusagen lassen sich erst nach dem Ende der Umfrage übernehmen")
        _check_option_time(option, event.local_start)
        voters = conn.execute(
            text("""SELECT v.member_id FROM poll_vote v JOIN member m ON m.id = v.member_id
                    WHERE v.option_id = :o AND v.answer = 'yes' AND m.status = 'active'
                      AND m.app_deletion_at IS NULL ORDER BY v.created_at"""),
            {"o": cmd.option_id}).scalars().all()
        if actor not in event.responsible_ids:
            event = event.model_copy(update={"responsible_ids": [*event.responsible_ids, actor]})
    result = event_cmds.event_create(conn, actor, event)
    occ = conn.execute(text("SELECT id FROM occurrence WHERE event_id = :e ORDER BY start_at LIMIT 1"),
                       {"e": event.id}).scalar_one()
    committed, skipped = 0, []
    # Nur zusagen, wer den Termin ohnehin sieht: die Zusage machte ihn sonst über aud_always sichtbar
    audience = conn.execute(
        text("""SELECT aud_club, aud_members, ARRAY(SELECT jsonb_array_elements_text(aud_rudel)) AS rudel
                FROM occurrence WHERE id = :o"""), {"o": occ}).one()
    for m in voters:
        if not (m == actor or audience.aud_club or str(m) in audience.aud_members
                or any(conn.execute(text("SELECT cf_is_rudel_member(:m, CAST(:r AS uuid))"), {"m": m, "r": r}).scalar()
                       for r in audience.rudel)):
            skipped.append(str(m))
            continue
        try:
            with conn.begin_nested():
                commitment_set(conn, actor, CommitmentSet(occurrence_id=occ, status="going",
                                                          member_id=None if m == actor else m))
            committed += 1
        except Problem:
            skipped.append(str(m))
    return {**result, "occurrence_id": str(occ), "committed": committed, "skipped": skipped}


HANDLERS: dict = {
    "poll.create": (PollCreate, poll_create),
    "poll.vote": (PollVote, poll_vote),
    "poll.ballot": (PollBallot, poll_ballot),
    "poll.add_option": (PollAddOption, poll_add_option),
    "poll.close": (PollRef, poll_close),
    "poll.reopen": (PollRef, poll_reopen),
    "poll.create_event": (PollCreateEvent, poll_create_event),
}


# ---------------------------------------------------------------- Worker: Fristende und Erinnerung (F-POLL-03)


def close_due_polls(conn: Connection, now: datetime, only: list[UUID] | None = None) -> int:
    """Frist abgelaufen: beenden (`closed_at` = Frist). Streams kennen kein now(), die Freigabe „nach Ende“ hängt an
    `closed_at`. `only` beschränkt auf bestimmte Umfragen (Tests)."""
    rows = conn.execute(
        text("""UPDATE poll SET closed_at = deadline, updated_at = now()
                WHERE closed_at IS NULL AND deadline <= :now AND (:all OR id = ANY(:only))
                RETURNING id, conversation_id"""),
        {"now": now, "all": only is None, "only": only or []}).all()
    for r in rows:
        conn.execute(text("SELECT cf_poll_recount(:p)"), {"p": r.id})
        emit(conn, "PollClosed", "poll", r.id, None, {"conversation_id": r.conversation_id, "deadline": True})
    return len(rows)


def create_poll_reminders(conn: Connection, now: datetime, only: list[UUID] | None = None) -> int:
    """24 h vor der Frist an alle, die die Unterhaltung lesen und noch nicht abgestimmt haben (die anlegende Person
    nie). Genau einmal: `reminded_at` und deterministische IDs je Umfrage und Frist. Wer die Umfrage erst nach dem
    Erinnerungszeitpunkt angelegt hat, erinnert nicht (wie bei Terminen)."""
    rule = BY_KEY["poll_reminder"]
    polls = conn.execute(
        text("""SELECT p.id, p.conversation_id, p.question, p.deadline, p.created_by, p.participant_ids,
                       c.message_ttl IS NOT NULL AS ttl
                FROM poll p JOIN message m ON m.id = p.id JOIN conversation c ON c.id = p.conversation_id
                WHERE p.remind_before_deadline AND p.reminded_at IS NULL AND p.closed_at IS NULL
                  AND m.deleted_at IS NULL AND p.deadline > :now AND p.deadline <= :now + :lead
                  AND p.created_at <= p.deadline - :lead AND (:all OR p.id = ANY(:only))
                ORDER BY p.deadline FOR UPDATE OF p SKIP LOCKED"""),
        {"now": now, "lead": REMIND_BEFORE, "all": only is None, "only": only or []}).all()
    n = 0
    for p in polls:
        readers = {r[0] for r in conn.execute(text("SELECT cf_conversation_readers(:c)"), {"c": p.conversation_id})}
        if p.participant_ids:  # Fahrt-Chat: nur, wer die Umfrage sieht (nicht, wer erst später wieder eingestiegen ist)
            readers &= {UUID(m) for m in p.participant_ids}
        voted = {r[0] for r in conn.execute(text(
            """SELECT member_id FROM poll_vote WHERE poll_id = :p
               UNION SELECT member_id FROM poll_ballot WHERE poll_id = :p"""), {"p": p.id})}
        # Wie „Neue Umfrage“: an der Nachricht hängen (läuft sie ab, verschwindet auch die Glocke), bei Frist in der
        # Unterhaltung ohne Frage in Push und Mail
        notices = []
        for m in sorted(readers - voted, key=str):
            loc = member_locale(conn, m)
            notices.append(Notice(
                m, t(loc, "notify.poll_soon", "Umfrage endet bald"),
                t(loc, "notify.poll_soon_body", "{question} · Frist {when}",
                  question=p.question, when=fmt_when(p.deadline, loc)),
                f"/chats/{p.conversation_id}", message_id=p.id, conversation_id=p.conversation_id,
                no_preview=p.ttl))
        n += deliver(conn, stable("poll_reminder", p.id, p.deadline.isoformat()), rule, notices, now, p.created_by)
        conn.execute(text("UPDATE poll SET reminded_at = :now WHERE id = :p"), {"now": now, "p": p.id})
    return n


def polls_once(now: datetime | None = None) -> int:
    now = now or datetime.now(UTC)
    with engine.begin() as conn:
        n = close_due_polls(conn, now) + create_poll_reminders(conn, now)
    if n:
        log.info("%d Umfragen beendet bzw. Erinnerungen angelegt", n)
    return n
