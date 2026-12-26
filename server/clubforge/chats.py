"""Unterhaltungen (SPEC.md F-CHAT, SPEC-v2 § 4.5): Themen, Event-Chats, Direktnachrichten, Nachrichten, Lesestand,
Blockieren. Registriert werden die Handler in commands.HANDLERS; dazu der REST-Verlauf (`GET …/messages?before`),
weil das Sync-Fenster nur 90 Tage umfasst (F-CHAT-03 AK12).

Rechte: Kanal/Thema wie das Rudel, Event-Chat wie der Termin, Direktnachricht nur Beteiligte (RLS, Migration 0007),
Fahrt-Chat Fahrer:in und aktuelle Mitfahrende; frühere lesen nur, was vor ihrem Ausstieg kam (Migration 0014).
Die Prüfungen für Schreiben, Sperren und Blockieren machen die Handler hier selbst.
"""

import json
import unicodedata
from datetime import UTC, datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Query
from pydantic import AfterValidator, BaseModel, Field, model_validator
from sqlalchemy import Connection, text
from sqlalchemy.exc import IntegrityError

from . import authz, club_config, conduct, wordfilter
from . import events as event_cmds
from .auth import CurrentPrincipal
from .config import settings
from .db import tx
from .errors import Problem, say, say_group
from .ids import stable, uuid7
from .markdown import bare_urls
from .outbox import emit

router = APIRouter(prefix="/api/v1")

MAX_DM = 10  # F-CHAT-06: 2–10 Personen
MENTION_ALL = "*"
TTL_DAYS = (1, 7, 30, 90, 365)  # F-CHAT-09 AK1
KEYCAP = "\u20e3"  # Tastenkappe (\u20e3 hinter 0-9, # oder *)


def _emoji(v: str) -> str:
    """Eine Reaktion ist ein Emoji (auch mit Hautton, Variante, ZWJ-Folge oder Flagge), kein Text: keine Buchstaben,
    Ziffern, ASCII-Zeichen oder Leerraum; Ziffern und # * nur als Tastenkappe (1️⃣)."""
    keycap = KEYCAP in v
    if not keycap and not any(unicodedata.category(c) == "So" for c in v):
        raise ValueError("Als Reaktion geht nur ein Emoji")
    for c in v:
        cat = unicodedata.category(c)
        if cat[0] in "LZ" or cat in ("Cc", "Cs", "Co", "Cn") or (
                (ord(c) < 128 or cat[0] == "N") and not (keycap and (c.isdigit() or c in "#*"))):
            raise ValueError("Als Reaktion geht nur ein Emoji")
    return v


Emoji = Annotated[str, Field(min_length=1, max_length=16), AfterValidator(_emoji)]


def event_chat_id(occurrence_id: UUID) -> UUID:
    return stable("event_chat", occurrence_id)


def ride_chat_id(ride_id: UUID) -> UUID:
    return stable("ride_chat", ride_id)


def news_chat_id(news_post_id: UUID) -> UUID:
    return stable("news_chat", news_post_id)


def dm_id(a: UUID, b: UUID) -> UUID:
    """1:1 wird wiederverwendet (F-CHAT-06 AK2): gleiche ID für dieselben zwei Personen, Gerät wie Server."""
    return stable("dm", *sorted((str(a), str(b))))


def _own_id(cid: UUID) -> None:
    """Neue Gruppen und Themen tragen eine zufällige ID. Berechnete (Einzelunterhaltung, Fahrt-Chat, Kommentare) kann
    jede:r ausrechnen: Wer sie vorab belegt, läse später bei anderen mit."""
    if cid.version != 7:
        raise Problem(422, "invalid_command", "Ungültige ID")


class MessageAttachment(BaseModel):
    id: UUID
    file_id: UUID


class MessageSend(BaseModel):
    id: UUID
    conversation_id: UUID
    body: str = Field(max_length=4000)  # leer nur mit Anhang (F-CHAT-03 AK7)
    reply_to_id: UUID | None = None
    mention_ids: list[UUID] = Field(default_factory=list, max_length=30)
    mention_all: bool = False
    occurrence_id: UUID | None = None  # nur beim ersten Beitrag in den Event-Chat eines Termins
    ride_id: UUID | None = None  # nur beim ersten Beitrag in den Fahrt-Chat (F-RIDE-04 AK1)
    news_post_id: UUID | None = None  # nur beim ersten Kommentar zu einer Neuigkeit
    # Hochgeladene Dateien, die mit der Nachricht angehängt werden (wie je ein `attachment.add`, aber in derselben
    # Transaktion: so kann der Text leer sein und die Vorschau kennt die Anhänge)
    attachments: list[MessageAttachment] = Field(default_factory=list, max_length=10)


class MessageEdit(BaseModel):
    id: UUID
    body: str = Field(max_length=4000)  # leer nur, wenn die Nachricht Anhänge hat
    mention_ids: list[UUID] | None = Field(default=None, max_length=30)
    mention_all: bool | None = None


class MessageRef(BaseModel):
    id: UUID


class TopicCreate(BaseModel):
    id: UUID
    rudel_id: UUID
    subject: str = Field(min_length=1, max_length=120)
    admins_only_post: bool = False


class ConversationUpdate(BaseModel):
    conversation_id: UUID
    subject: str | None = Field(default=None, min_length=1, max_length=120)
    locked: bool | None = None
    admins_only_post: bool | None = None


class SetMessageTtl(BaseModel):
    conversation_id: UUID
    ttl_days: Literal[1, 7, 30, 90, 365] | None  # None = aus
    occurrence_id: UUID | None = None  # nur, wenn der Event-Chat des Termins noch nicht existiert
    ride_id: UUID | None = None  # ebenso für den Fahrt-Chat


class DmCreate(BaseModel):
    id: UUID
    member_ids: list[UUID] = Field(min_length=1, max_length=MAX_DM - 1)  # die anderen Beteiligten
    subject: str | None = Field(default=None, min_length=1, max_length=120)

    @model_validator(mode="after")
    def _unique(self) -> "DmCreate":
        if len(set(self.member_ids)) != len(self.member_ids):
            raise ValueError("Personen doppelt angegeben")
        return self


class DmAdd(BaseModel):
    conversation_id: UUID
    member_ids: list[UUID] = Field(min_length=1, max_length=MAX_DM - 1)


class ConversationRef(BaseModel):
    conversation_id: UUID


class MarkRead(BaseModel):
    conversation_id: UUID
    last_read_message_id: UUID


class SetMuted(BaseModel):
    conversation_id: UUID
    muted: bool


class SetNotifyLevel(BaseModel):
    conversation_id: UUID
    level: Literal["all", "mentions", "muted"] | None = None  # None = Standard der Art der Unterhaltung


class SetArchived(BaseModel):
    conversation_id: UUID
    archived: bool


class MemberRef(BaseModel):
    member_id: UUID


# ---------------------------------------------------------------- Hilfen


def _conversation(conn: Connection, cid: UUID):
    """Die Unterhaltung, soweit die handelnde Person sie sehen darf (RLS), sonst None."""
    return conn.execute(
        text("""SELECT id, kind, rudel_id, occurrence_id, ride_id, news_post_id, subject, locked, admins_only_post,
                       created_by, participant_ids, aud_club, aud_rudel
                FROM conversation WHERE id = :c"""), {"c": cid}).one_or_none()


def conduct_rudel(conv) -> UUID | None:
    """Das Rudel einer Unterhaltung für Schreibsperren und Meldungen (F-CHAT-08 AK4/AK6): Kanal und Thema, dazu
    Event-Chats und Kommentare zu Neuigkeiten genau eines Rudels. Alles andere gehört dem Verein."""
    if conv.kind in ("channel", "topic"):
        return conv.rudel_id
    if conv.kind in ("event", "news") and not conv.aud_club and len(conv.aud_rudel) == 1:
        return UUID(str(conv.aud_rudel[0]))
    return None


def _need_conversation(conn: Connection, cid: UUID):
    conv = _conversation(conn, cid)
    if conv is None:
        raise Problem(404, "not_found", "Unterhaltung nicht gefunden")
    return conv


def _is_moderator(conn: Connection, actor: UUID, conv) -> bool:
    """Rudel-Admin (bzw. Vereins-Admin als Mitglied) im Rudel von Kanal/Thema, bei Event-Chats die Verantwortlichen."""
    if conv.kind in ("channel", "topic"):
        return authz.db_is_rudel_admin(conn, actor, conv.rudel_id) or (
            authz.db_is_club_admin(conn, actor) and authz.db_is_rudel_member(conn, actor, conv.rudel_id))
    if conv.kind == "event":
        ev = conn.execute(
            text("SELECT event_id FROM occurrence WHERE id = :o"), {"o": conv.occurrence_id}
        ).scalar_one_or_none()
        return ev is not None and (authz.db_is_responsible(conn, actor, ev)
                                   or authz.db_is_occurrence_responsible(conn, actor, conv.occurrence_id))
    if conv.kind == "news":
        return _news_author(conn, conv.news_post_id) == actor
    return False


def _in_ride(conn: Connection, actor: UUID, ride_id: UUID) -> bool:
    """Fährt die Person (noch) mit bzw. fährt sie selbst? Frühere Mitfahrende stehen nur in participant_ids."""
    return bool(conn.execute(text("SELECT cf_ride_people(:r) ? CAST(:m AS text)"), {"r": ride_id, "m": actor}).scalar())


def _news_author(conn: Connection, news_post_id: UUID) -> UUID | None:
    return conn.execute(text("SELECT author_id FROM news_post WHERE id = :n"), {"n": news_post_id}).scalar_one_or_none()


def _participants(conv) -> list[UUID]:
    return [UUID(str(x)) for x in conv.participant_ids]


def _is_one_to_one(conv) -> bool:
    ids = _participants(conv)
    return len(ids) == 2 and conv.id == dm_id(ids[0], ids[1])


def _rudel_archived(conn: Connection, rudel_id: UUID) -> bool:
    return conn.execute(
        text("SELECT archived_at FROM rudel WHERE id = :r"), {"r": rudel_id}
    ).scalar_one_or_none() is not None


def _check_can_post(conn: Connection, actor: UUID, conv) -> None:
    if conv.kind in ("channel", "topic"):
        if not authz.db_is_rudel_member(conn, actor, conv.rudel_id):
            raise Problem(403, "forbidden", "Kein Zugriff auf diese Unterhaltung")
        if _rudel_archived(conn, conv.rudel_id):
            # F-RUD-05 AK3
            raise Problem(409, "rudel_archived", say_group("detail.group_archived", "{^the.nom} ist archiviert"))
        if conv.kind == "channel":
            if not authz.db_has_capability(conn, actor, conv.rudel_id, "CHANNEL_POST"):
                raise Problem(403, "forbidden", "Im Kanal dürfen nur bestimmte Personen schreiben")
        else:
            if conv.locked:
                raise Problem(409, "locked", "Das Thema ist gesperrt")  # F-CHAT-07 AK2
            if conv.admins_only_post and not _is_moderator(conn, actor, conv):
                raise Problem(403, "forbidden",
                              say_group("detail.topic_admins_only", "In diesem Thema schreiben nur {compound}-Admins"))
    elif conv.kind == "dm":
        ids = _participants(conv)
        if actor not in ids:
            raise Problem(403, "forbidden", "Kein Zugriff auf diese Unterhaltung")
        if conv.id.version == 5 and len(ids) > 2:  # vor 0.8.9 von Dritten vorab belegt (`_own_id`): sie läsen mit
            raise Problem(409, "conflict", "ID bereits vergeben")
        if _is_one_to_one(conv) and authz.db_is_blocked_by_any(conn, actor, [i for i in ids if i != actor]):
            raise Problem(403, "blocked", "Du kannst dieser Person keine Nachricht schicken.")  # F-CHAT-06 AK3
    elif conv.kind == "ride" and not _in_ride(conn, actor, conv.ride_id):
        raise Problem(403, "forbidden", "Du fährst bei dieser Fahrt nicht mehr mit")  # F-RIDE-04 AK2
    elif conv.kind == "news":
        _check_news_comments(conn, conv.news_post_id)
    # Moderation (0021): Schreibsperre und Verhaltensregeln (F-CHAT-08 AK6, AK10)
    conduct.check_can_write(conn, actor, conduct_rudel(conv))


def _check_news_comments(conn: Connection, news_post_id: UUID) -> None:
    """Kommentare nur zu veröffentlichten Neuigkeiten mit „Kommentare erlaubt“ (F-NEWS-01 AK2); wer die Neuigkeit sieht,
    darf kommentieren (RLS)."""
    post = conn.execute(text("SELECT published, comments_enabled FROM news_post WHERE id = :n"),
                        {"n": news_post_id}).one_or_none()
    if post is None or not post.published:
        raise Problem(404, "not_found", "Neuigkeit nicht gefunden")
    if not post.comments_enabled:
        raise Problem(403, "comments_disabled", "Zu dieser Neuigkeit sind keine Kommentare erlaubt")


def _mentions(conn: Connection, actor: UUID, conv, ids: list[UUID], everyone: bool,
              plugins: set[UUID]) -> list[str]:
    """Erwähnungen: nur Personen, die die Unterhaltung lesen können, und angesprochene Plugins; @alle nur mit
    MENTION_ALL (F-CHAT-03 AK4)."""
    ids = [i for i in ids if i not in plugins]
    out: list[str] = []
    if ids:
        readers = {r[0] for r in conn.execute(text("SELECT cf_conversation_readers(:c)"), {"c": conv.id})}
        if any(i not in readers for i in ids):
            raise Problem(422, "invalid_mention", "Erwähnt werden können nur Personen, die die Unterhaltung lesen")
        out = sorted({str(i) for i in ids if i != actor})
    out += sorted(map(str, plugins))
    if everyone:
        in_rudel = conv.kind in ("channel", "topic")
        if not (in_rudel and authz.db_has_capability(conn, actor, conv.rudel_id, "MENTION_ALL")):
            raise Problem(403, "forbidden", "@alle ist hier nicht erlaubt")
        out.append(MENTION_ALL)
    return out


# ---------------------------------------------------------------- Nachrichten


def _event_chat(conn: Connection, actor: UUID, conversation_id: UUID, occurrence_id: UUID | None):
    """Event-Chat entsteht mit der ersten Nachricht (F-CHAT-05); die ID ist deterministisch (Gerät und Server)."""
    if occurrence_id is None:
        raise Problem(404, "not_found", "Unterhaltung nicht gefunden")
    if conversation_id != event_chat_id(occurrence_id):
        raise Problem(422, "invalid_command", "conversation_id passt nicht zum Termin")
    if not conn.execute(text("SELECT 1 FROM occurrence WHERE id = :o"), {"o": occurrence_id}).first():
        raise Problem(404, "not_found", "Termin nicht gefunden")  # RLS: nur sichtbare Termine
    try:
        with conn.begin_nested():
            conn.execute(text("""INSERT INTO conversation (id, kind, occurrence_id, created_by)
                                 VALUES (:id, 'event', :o, :a)"""),
                         {"id": conversation_id, "o": occurrence_id, "a": actor})
    except IntegrityError:
        pass  # gleichzeitig von jemand anderem angelegt
    return _need_conversation(conn, conversation_id)


def _news_chat(conn: Connection, actor: UUID, conversation_id: UUID, news_post_id: UUID):
    """Kommentare zu einer Neuigkeit: Unterhaltung entsteht mit dem ersten Kommentar (wie der Event-Chat)."""
    if conversation_id != news_chat_id(news_post_id):
        raise Problem(422, "invalid_command", "conversation_id passt nicht zur Neuigkeit")
    _check_news_comments(conn, news_post_id)
    try:
        with conn.begin_nested():
            conn.execute(text("""INSERT INTO conversation (id, kind, news_post_id, created_by)
                                 VALUES (:id, 'news', :n, :a)"""),
                         {"id": conversation_id, "n": news_post_id, "a": actor})
    except IntegrityError:
        pass  # gleichzeitig von jemand anderem angelegt
    return _need_conversation(conn, conversation_id)


def _ride_chat(conn: Connection, actor: UUID, conversation_id: UUID, ride_id: UUID):
    """Fahrt-Chat entsteht mit der ersten Nachricht (F-RIDE-04 AK1); anlegen dürfen ihn nur Beteiligte der Fahrt."""
    club_config.require_module(conn, "rides")  # vor dem Anlegen (poll.create, set_message_ttl legen ihn auch an)
    if conversation_id != ride_chat_id(ride_id):
        raise Problem(422, "invalid_command", "conversation_id passt nicht zur Fahrt")
    if not conn.execute(text("SELECT 1 FROM ride WHERE id = :r"), {"r": ride_id}).first():
        raise Problem(404, "not_found", "Fahrt nicht gefunden")  # RLS: nur Fahrten sichtbarer Termine
    if not _in_ride(conn, actor, ride_id):
        raise Problem(403, "forbidden", "Den Fahrt-Chat haben nur Fahrer:in und Mitfahrende")
    try:
        with conn.begin_nested():
            conn.execute(text("""INSERT INTO conversation (id, kind, ride_id, created_by)
                                 VALUES (:id, 'ride', :r, :a)"""), {"id": conversation_id, "r": ride_id, "a": actor})
    except IntegrityError:
        pass  # gleichzeitig von jemand anderem angelegt
    return _need_conversation(conn, conversation_id)


def _lazy_chat(conn: Connection, actor: UUID, conversation_id: UUID, occurrence_id: UUID | None,
               ride_id: UUID | None, news_post_id: UUID | None = None):
    """Event-, Fahrt- oder Kommentar-Chat, der noch nicht existiert."""
    if news_post_id is not None:
        return _news_chat(conn, actor, conversation_id, news_post_id)
    if ride_id is not None:
        return _ride_chat(conn, actor, conversation_id, ride_id)
    return _event_chat(conn, actor, conversation_id, occurrence_id)


def message_send(conn: Connection, actor: UUID, cmd: MessageSend) -> dict:
    if not cmd.body.strip() and not cmd.attachments:
        raise Problem(422, "invalid_command", "Die Nachricht ist leer")
    conv = _conversation(conn, cmd.conversation_id)
    if conv is None:
        if cmd.occurrence_id is None and cmd.ride_id is None and cmd.news_post_id is None:
            raise Problem(403, "forbidden", "Kein Zugriff auf diese Unterhaltung")
        conv = _lazy_chat(conn, actor, cmd.conversation_id, cmd.occurrence_id, cmd.ride_id,
                          cmd.news_post_id)
    club_config.require_conversation(conn, conv.kind)  # Modulschalter (Admin-Bereich)
    if cmd.attachments:
        club_config.require_module(conn, "attachments")
    _check_can_post(conn, actor, conv)
    if cmd.reply_to_id is not None:
        reply = conn.execute(
            text("SELECT conversation_id FROM message WHERE id = :m"), {"m": cmd.reply_to_id}
        ).one_or_none()
        if reply is None or reply.conversation_id != conv.id:
            raise Problem(422, "invalid_command", "Die Antwort gehört nicht zu dieser Unterhaltung")
    existing = conn.execute(text("SELECT author_id FROM message WHERE id = :id"), {"id": cmd.id}).one_or_none()
    if existing is not None:
        if existing.author_id != actor:
            raise Problem(409, "conflict", "ID bereits vergeben")
        return {"id": str(cmd.id), "conversation_id": str(conv.id), "duplicate": True}
    wordfilter.check(conn, cmd.body)
    from .plugins import chat as plugin_chat  # lädt über die Integrations-API auch dieses Modul

    plugins = plugin_chat.listening(conn, conv, actor)
    called = plugin_chat.addressed(conn, plugins, cmd.body, cmd.mention_ids, cmd.reply_to_id)
    mentions = _mentions(conn, actor, conv, cmd.mention_ids, cmd.mention_all, called)
    conn.execute(
        text("""INSERT INTO message (id, conversation_id, author_id, body, reply_to_id, mention_ids)
                VALUES (:id, :c, :a, :b, :r, CAST(:m AS jsonb))"""),
        {"id": cmd.id, "c": conv.id, "a": actor, "b": cmd.body, "r": cmd.reply_to_id, "m": json.dumps(mentions)},
    )
    skipped: list[str] = []
    if cmd.attachments:
        from . import files  # files braucht chats (Rechte zum Schreiben)

        # Datei abgelaufen oder gelöscht (lange offline): überspringen statt den Text zu verlieren (RLS: nur eigene)
        present = set(conn.execute(text("SELECT id FROM file WHERE id = ANY(:f) AND purge_after IS NULL"),
                                   {"f": [a.file_id for a in cmd.attachments]}).scalars())
        for a in cmd.attachments:
            if a.file_id not in present:
                skipped.append(str(a.id))
                continue
            files.attachment_add(conn, actor, files.AttachmentAdd(id=a.id, file_id=a.file_id, owner_type="message",
                                                                  owner_id=cmd.id))
        if len(skipped) == len(cmd.attachments) and not cmd.body.strip():
            raise Problem(422, "invalid_command", "Die Nachricht ist leer (die Anhänge sind nicht mehr da)")
    conn.execute(text("UPDATE conversation SET last_message_at = now(), updated_at = now() WHERE id = :c"),
                 {"c": conv.id})
    emit(conn, "MessagePosted", "conversation", conv.id, actor, {"message_id": cmd.id, "kind": conv.kind})
    for p in sorted(called, key=str):
        emit(conn, "BotMentioned", "message", cmd.id, actor, {"plugin_id": p})
    out = {"id": str(cmd.id), "conversation_id": str(conv.id)}
    if skipped:
        out["skipped_attachments"] = skipped  # Hinweis für die App: diese Anhänge fehlen
    return out


def _message(conn: Connection, mid: UUID):
    m = conn.execute(text("""SELECT id, conversation_id, author_id, deleted_at, link_preview FROM message
                             WHERE id = :m"""), {"m": mid}).one_or_none()
    if m is None:
        raise Problem(404, "not_found", "Nachricht nicht gefunden")  # RLS: nur sichtbare
    return m


def message_edit(conn: Connection, actor: UUID, cmd: MessageEdit) -> dict:
    m = _message(conn, cmd.id)
    if m.author_id != actor:
        raise Problem(403, "forbidden", "Du kannst nur eigene Nachrichten bearbeiten")
    if m.deleted_at is not None:
        raise Problem(409, "message_deleted", "Die Nachricht wurde gelöscht")
    if conn.execute(text("SELECT 1 FROM poll WHERE id = :m"), {"m": cmd.id}).first():  # Frage = Text (F-POLL)
        raise Problem(409, "is_poll", "Umfragen lassen sich nicht bearbeiten")
    if not cmd.body.strip() and not conn.execute(
            text("SELECT 1 FROM attachment WHERE owner_type = 'message' AND owner_id = :m"), {"m": cmd.id}).first():
        raise Problem(422, "invalid_command", "Die Nachricht ist leer")
    conv = _need_conversation(conn, m.conversation_id)
    club_config.require_conversation(conn, conv.kind)
    # Dieselben Bedingungen wie beim Schreiben (gesperrtes Thema, archiviertes Rudel, Kanalrecht, ausgestiegen,
    # Blockade, Kommentare aus), dazu Schreibsperre und Verhaltensregeln (M1)
    _check_can_post(conn, actor, conv)
    wordfilter.check(conn, cmd.body)
    sets, params = "body = :b, edited_at = now(), updated_at = now()", {"b": cmd.body, "m": cmd.id}
    if cmd.mention_ids is not None or cmd.mention_all is not None:
        from .plugins import chat as plugin_chat

        # nur vermerkt: Ein Plugin, das erst beim Bearbeiten genannt wird, erfährt nichts davon
        plugins = plugin_chat.listening(conn, conv, actor)
        called = plugin_chat.addressed(conn, plugins, cmd.body, cmd.mention_ids or [], None)
        mentions = _mentions(conn, actor, conv, cmd.mention_ids or [], bool(cmd.mention_all), called)
        sets += ", mention_ids = CAST(:mn AS jsonb)"
        params["mn"] = json.dumps(mentions)
    if m.link_preview and m.link_preview["url"] not in bare_urls(cmd.body):
        sets += ", link_preview = NULL"  # Link weg: Karte gleich weg; eine neue holt der Worker (link_preview.consume)
    conn.execute(text(f"UPDATE message SET {sets} WHERE id = :m"), params)
    emit(conn, "MessageEdited", "conversation", conv.id, actor, {"message_id": cmd.id})
    return {"id": str(cmd.id)}


def message_delete(conn: Connection, actor: UUID, cmd: MessageRef) -> dict:
    """Weich löschen (F-CHAT-03 AK6): Autor:in oder Moderation. Den Text hält `deleted_body` 30 Tage vor (Worker)."""
    m = _message(conn, cmd.id)
    conv = _need_conversation(conn, m.conversation_id)
    if m.author_id != actor and not _is_moderator(conn, actor, conv):
        raise Problem(403, "forbidden", "Dafür fehlt dir die Berechtigung")
    if m.deleted_at is not None:
        return {"id": str(cmd.id), "duplicate": True}
    conn.execute(text("""UPDATE message SET deleted_at = now(), deleted_by = :a, deleted_body = body, body = '',
                           mention_ids = '[]', updated_at = now() WHERE id = :m"""), {"a": actor, "m": cmd.id})
    emit(conn, "MessageDeleted", "conversation", conv.id, actor, {"message_id": cmd.id, "author_id": m.author_id})
    return {"id": str(cmd.id)}


def message_remove_preview(conn: Connection, actor: UUID, cmd: MessageRef) -> dict:
    """Linkvorschau entfernen: nur die Autor:in, auch bei ausgeschaltetem Modul. Der Link bleibt vermerkt, damit die
    Karte beim Bearbeiten nicht wiederkommt."""
    m = _message(conn, cmd.id)
    if m.author_id != actor:
        raise Problem(403, "forbidden", "Dafür fehlt dir die Berechtigung")
    if not m.link_preview or m.link_preview.get("off"):
        return {"id": str(cmd.id), "duplicate": True}
    conn.execute(text("""UPDATE message SET updated_at = now(),
                           link_preview = jsonb_build_object('url', link_preview->'url', 'off', true)
                         WHERE id = :m"""), {"m": cmd.id})
    return {"id": str(cmd.id)}


# ---------------------------------------------------------------- Themen


def topic_create(conn: Connection, actor: UUID, cmd: TopicCreate) -> dict:
    if not authz.db_is_rudel_member(conn, actor, cmd.rudel_id):
        raise Problem(404, "not_found", say_group("detail.group_not_found", "{one} nicht gefunden"))
    if _rudel_archived(conn, cmd.rudel_id):
        raise Problem(409, "rudel_archived", say_group("detail.group_archived", "{^the.nom} ist archiviert"))
    if not authz.db_has_capability(conn, actor, cmd.rudel_id, "TOPIC_CREATE"):
        raise Problem(403, "forbidden", say_group("detail.topic_create_restricted",
                                                  "Themen anlegen dürfen in {this.dat} nur bestimmte Personen"))
    conduct.check_can_write(conn, actor, cmd.rudel_id)
    _own_id(cmd.id)
    existing = conn.execute(text("SELECT created_by FROM conversation WHERE id = :c"), {"c": cmd.id}).one_or_none()
    if existing is not None:
        if existing.created_by != actor:
            raise Problem(409, "conflict", "ID bereits vergeben")
        return {"id": str(cmd.id), "duplicate": True}
    conn.execute(text("""INSERT INTO conversation (id, kind, rudel_id, subject, admins_only_post, created_by)
                         VALUES (:id, 'topic', :r, :s, :ao, :a)"""),
                 {"id": cmd.id, "r": cmd.rudel_id, "s": cmd.subject.strip(), "ao": cmd.admins_only_post, "a": actor})
    emit(conn, "TopicCreated", "conversation", cmd.id, actor, {"rudel_id": cmd.rudel_id, "subject": cmd.subject})
    return {"id": str(cmd.id)}


def conversation_update(conn: Connection, actor: UUID, cmd: ConversationUpdate) -> dict:
    conv = _need_conversation(conn, cmd.conversation_id)
    fields = cmd.model_fields_set - {"conversation_id"}
    if not fields:
        return {"changed": []}
    if conv.kind == "dm":
        if fields != {"subject"} or _is_one_to_one(conv):
            raise Problem(422, "invalid_command", "Nur Unterhaltungen mit mehreren Personen haben einen Titel")
    elif conv.kind == "topic":
        privileged = fields - {"subject"}
        creator = conv.created_by == actor
        if (privileged or not creator) and not _is_moderator(conn, actor, conv):
            # F-CHAT-07 AK2
            raise Problem(403, "forbidden",
                          say_group("detail.group_admins_only_that", "Das dürfen nur {compound}-Admins"))
        if _rudel_archived(conn, conv.rudel_id):
            raise Problem(409, "rudel_archived", say_group("detail.group_archived", "{^the.nom} ist archiviert"))
    else:
        raise Problem(422, "invalid_command", "Diese Unterhaltung lässt sich nicht ändern")
    club_config.require_conversation(conn, conv.kind)
    if "subject" in fields:  # den Titel lesen alle Beteiligten
        conduct.check_can_write(conn, actor, conduct_rudel(conv))
    values = {f: getattr(cmd, f) for f in fields}
    if any(v is None for v in values.values()):
        raise Problem(422, "invalid_command", "Wert darf nicht leer sein")
    assignments = ", ".join(f"{f} = :{f}" for f in values)
    sql = f"UPDATE conversation SET {assignments}, updated_at = now() WHERE id = :c"
    conn.execute(text(sql), {**values, "c": conv.id})
    emit(conn, "ConversationUpdated", "conversation", conv.id, actor, {"fields": sorted(fields)})
    return {"changed": sorted(fields)}


def _can_set_ttl(conn: Connection, actor: UUID, conv) -> bool:
    """F-CHAT-09 AK2: DM jede beteiligte Person, Kanal/Thema Rudel-Admins, Event-Chat wer den Termin bearbeiten darf,
    Fahrt-Chat die Person, die fährt (SPEC.md § 4.3, Fußnote 3)."""
    if conv.kind == "dm":
        return actor in _participants(conv)
    if conv.kind == "ride":
        return conn.execute(text("SELECT driver_id FROM ride WHERE id = :r"), {"r": conv.ride_id}).scalar() == actor
    if conv.kind in ("channel", "topic"):
        return authz.db_is_rudel_admin(conn, actor, conv.rudel_id)
    if conv.kind == "event":
        event_id = conn.execute(text("SELECT event_id FROM occurrence WHERE id = :o"),
                                {"o": conv.occurrence_id}).scalar_one_or_none()
        return event_id is not None and event_cmds.can_edit_occurrence(
            conn, actor, event_cmds.event_row(conn, event_id), conv.occurrence_id)
    if conv.kind == "news":  # SPEC.md § 4.3 Fußnote 3: in den Kommentaren eigener Neuigkeiten
        return _news_author(conn, conv.news_post_id) == actor
    return False


def set_message_ttl(conn: Connection, actor: UUID, cmd: SetMessageTtl) -> dict:
    """Gilt nur für danach eingehende Nachrichten (F-CHAT-09 AK4); schreibt die Systemnachricht (AK3)."""
    conv = _conversation(conn, cmd.conversation_id)
    if conv is None:
        conv = _lazy_chat(conn, actor, cmd.conversation_id, cmd.occurrence_id, cmd.ride_id)
    club_config.require_conversation(conn, conv.kind)
    if not _can_set_ttl(conn, actor, conv):
        raise Problem(403, "forbidden", "Selbstlöschende Nachrichten darfst du hier nicht einstellen")
    if conv.kind == "dm":  # die Systemnachricht erreicht sonst auch, wer die Person blockiert hat
        _check_can_post(conn, actor, conv)
    if conv.kind in ("channel", "topic") and _rudel_archived(conn, conv.rudel_id):
        raise Problem(409, "rudel_archived", say_group("detail.group_archived", "{^the.nom} ist archiviert"))
    current = conn.execute(text("SELECT extract(day FROM message_ttl)::int FROM conversation WHERE id = :c"),
                           {"c": conv.id}).scalar_one()
    if current == cmd.ttl_days:
        return {"ttl_days": cmd.ttl_days, "unchanged": True}
    conn.execute(text("UPDATE conversation SET message_ttl = make_interval(days => :d), updated_at = now() "
                      "WHERE id = :c"), {"d": cmd.ttl_days, "c": conv.id})
    conn.execute(
        text("""INSERT INTO message (id, conversation_id, author_id, body, system_type)
                VALUES (:id, :c, :a, :b, 'ttl_changed')"""),
        {"id": uuid7(), "c": conv.id, "a": actor, "b": str(cmd.ttl_days or 0)})
    conn.execute(text("UPDATE conversation SET last_message_at = now() WHERE id = :c"), {"c": conv.id})
    emit(conn, "ConversationUpdated", "conversation", conv.id, actor,
         {"fields": ["message_ttl"], "ttl_days": cmd.ttl_days})
    return {"ttl_days": cmd.ttl_days}


# ---------------------------------------------------------------- Direktnachrichten


def _active_members(conn: Connection, ids: list[UUID]) -> None:
    n = conn.execute(
        # `listed`: aktiv und für andere sichtbar (Migration 0047: ohne erste Anmeldung ggf. verborgen)
        text("SELECT count(*) FROM member WHERE id = ANY(:i) AND listed"), {"i": ids}
    ).scalar_one()
    if n != len(ids):
        raise Problem(404, "not_found", "Person nicht gefunden")


def dm_create(conn: Connection, actor: UUID, cmd: DmCreate) -> dict:
    others = [m for m in cmd.member_ids]
    if actor in others:
        raise Problem(422, "invalid_command", "Du bist automatisch dabei")
    if len(others) == 1:
        if cmd.id != dm_id(actor, others[0]):
            raise Problem(422, "invalid_command", "ID passt nicht zur Einzelunterhaltung")
    else:
        _own_id(cmd.id)
    existing = _conversation(conn, cmd.id)
    if existing is not None:
        if existing.kind != "dm" or (len(others) == 1 and set(_participants(existing)) != {actor, *others}):
            raise Problem(409, "conflict", "ID bereits vergeben")
        return {"id": str(cmd.id), "duplicate": True}
    if conn.execute(text("SELECT 1 FROM conversation WHERE id = :c"), {"c": cmd.id}).first():
        raise Problem(409, "conflict", "ID bereits vergeben")
    _active_members(conn, others)
    if authz.db_is_blocked_by_any(conn, actor, others):
        raise Problem(403, "blocked", "Mit dieser Person kannst du keine Unterhaltung beginnen.")  # F-CHAT-06 AK3
    everyone = sorted({str(actor), *map(str, others)})
    subject = cmd.subject.strip() if cmd.subject and len(others) > 1 else None
    try:
        with conn.begin_nested():
            conn.execute(text("""INSERT INTO conversation (id, kind, subject, created_by, participant_ids, message_ttl)
                                 VALUES (:id, 'dm', :s, :a, CAST(:p AS jsonb), make_interval(days => :ttl))"""),
                         {"id": cmd.id, "s": subject, "a": actor, "p": json.dumps(everyone),
                          "ttl": settings.dm_default_ttl_days})
    except IntegrityError:
        return {"id": str(cmd.id), "duplicate": True}  # gleichzeitig von der anderen Seite angelegt
    emit(conn, "ConversationCreated", "conversation", cmd.id, actor, {"kind": "dm", "participants": everyone})
    return {"id": str(cmd.id)}


def _group(conn: Connection, actor: UUID, cid: UUID):
    conv = _need_conversation(conn, cid)
    if conv.kind != "dm" or actor not in _participants(conv):
        raise Problem(404, "not_found", "Unterhaltung nicht gefunden")
    if _is_one_to_one(conv):
        raise Problem(409, "not_a_group", "Das geht nur in Unterhaltungen mit mehreren Personen")
    return conv


def dm_add_participants(conn: Connection, actor: UUID, cmd: DmAdd) -> dict:
    conv = _group(conn, actor, cmd.conversation_id)
    current = _participants(conv)
    new = [m for m in dict.fromkeys(cmd.member_ids) if m not in current]
    if not new:
        return {"participants": len(current), "duplicate": True}
    if len(current) + len(new) > MAX_DM:
        raise Problem(422, "too_many_participants",
                      say("detail.max_participants", "Eine Unterhaltung hat höchstens {max} Personen", max=MAX_DM))
    _active_members(conn, new)
    if authz.db_is_blocked_by_any(conn, actor, new):
        raise Problem(403, "blocked", "Diese Person kannst du nicht hinzufügen.")
    everyone = sorted(str(i) for i in [*current, *new])
    conn.execute(text("UPDATE conversation SET participant_ids = CAST(:p AS jsonb), updated_at = now() WHERE id = :c"),
                 {"p": json.dumps(everyone), "c": conv.id})
    emit(conn, "ConversationParticipantsAdded", "conversation", conv.id, actor, {"member_ids": new})
    return {"participants": len(everyone)}


def dm_leave(conn: Connection, actor: UUID, cmd: ConversationRef) -> dict:
    conv = _group(conn, actor, cmd.conversation_id)
    rest = sorted(str(i) for i in _participants(conv) if i != actor)
    conn.execute(text("UPDATE conversation SET participant_ids = CAST(:p AS jsonb), updated_at = now() WHERE id = :c"),
                 {"p": json.dumps(rest), "c": conv.id})
    conn.execute(text("DELETE FROM conversation_participant WHERE conversation_id = :c AND member_id = :m"),
                 {"c": conv.id, "m": actor})
    emit(conn, "ConversationLeft", "conversation", conv.id, actor, {})
    return {"participants": len(rest)}


# ---------------------------------------------------------------- Lesestand, Stumm, Archiv, Blockieren


def mark_read(conn: Connection, actor: UUID, cmd: MarkRead) -> dict:
    """Lesestand geht nie zurück: das Maximum gewinnt (SPEC-v2 § 4.5). Verglichen wird die Zeit der Nachricht."""
    msg = conn.execute(text("SELECT conversation_id, created_at FROM message WHERE id = :m"),
                       {"m": cmd.last_read_message_id}).one_or_none()
    if msg is None or msg.conversation_id != cmd.conversation_id:
        raise Problem(404, "not_found", "Nachricht nicht gefunden")
    conn.execute(
        text("""INSERT INTO conversation_participant AS cp
                    (id, conversation_id, member_id, last_read_message_id, last_read_at)
                VALUES (:id, :c, :m, :msg, :at)
                ON CONFLICT (conversation_id, member_id) DO UPDATE SET
                  last_read_message_id = CASE WHEN excluded.last_read_at > coalesce(cp.last_read_at, '-infinity')
                                              THEN excluded.last_read_message_id ELSE cp.last_read_message_id END,
                  last_read_at = greatest(cp.last_read_at, excluded.last_read_at), updated_at = now()"""),
        {"id": stable("conversation_participant", cmd.conversation_id, actor), "c": cmd.conversation_id, "m": actor,
         "msg": cmd.last_read_message_id, "at": msg.created_at})
    return {"conversation_id": str(cmd.conversation_id)}


def _participant_flag(conn: Connection, actor: UUID, cid: UUID, column: str, value: bool | str | None) -> dict:
    _need_conversation(conn, cid)
    conn.execute(
        text(f"""INSERT INTO conversation_participant AS cp (id, conversation_id, member_id, {column})
                 VALUES (:id, :c, :m, :v)
                 ON CONFLICT (conversation_id, member_id)
                 DO UPDATE SET {column} = excluded.{column}, updated_at = now()"""),
        {"id": stable("conversation_participant", cid, actor), "c": cid, "m": actor, "v": value})
    return {column: value}


def set_notify_level(conn: Connection, actor: UUID, cmd: SetNotifyLevel) -> dict:
    """Alles / Nur Erwähnungen / Stumm (F-NOT-02 AK2); Erwähnungen kommen auch bei „Stumm“ (F-CHAT-03 AK4)."""
    return _participant_flag(conn, actor, cmd.conversation_id, "notify_level", cmd.level)


def set_muted(conn: Connection, actor: UUID, cmd: SetMuted) -> dict:
    """Älterer Command, bleibt für bestehende Clients: Stumm an = Stufe „Stumm“, aus = Standard."""
    return {**_participant_flag(conn, actor, cmd.conversation_id, "notify_level", "muted" if cmd.muted else None),
            "muted": cmd.muted}


def archive_for_me(conn: Connection, actor: UUID, cmd: SetArchived) -> dict:
    return _participant_flag(conn, actor, cmd.conversation_id, "archived", cmd.archived)


def member_block(conn: Connection, actor: UUID, cmd: MemberRef) -> dict:
    if cmd.member_id == actor:
        raise Problem(422, "invalid_command", "Du kannst dich nicht selbst blockieren")
    if not conn.execute(text("SELECT 1 FROM member WHERE id = :m"), {"m": cmd.member_id}).first():
        raise Problem(404, "not_found", "Person nicht gefunden")
    conn.execute(text("""INSERT INTO member_block (id, member_id, blocked_member_id) VALUES (:id, :a, :b)
                         ON CONFLICT (member_id, blocked_member_id) DO NOTHING"""),
                 {"id": stable("member_block", actor, cmd.member_id), "a": actor, "b": cmd.member_id})
    return {"member_id": str(cmd.member_id), "blocked": True}


def member_unblock(conn: Connection, actor: UUID, cmd: MemberRef) -> dict:
    conn.execute(text("DELETE FROM member_block WHERE member_id = :a AND blocked_member_id = :b"),
                 {"a": actor, "b": cmd.member_id})
    return {"member_id": str(cmd.member_id), "blocked": False}


HANDLERS: dict = {
    "message.send": (MessageSend, message_send),
    "message.edit": (MessageEdit, message_edit),
    "message.delete": (MessageRef, message_delete),
    "message.remove_preview": (MessageRef, message_remove_preview),
    "conversation.create_topic": (TopicCreate, topic_create),
    "conversation.update": (ConversationUpdate, conversation_update),
    "conversation.set_message_ttl": (SetMessageTtl, set_message_ttl),
    "conversation.create_dm": (DmCreate, dm_create),
    "conversation.add_participants": (DmAdd, dm_add_participants),
    "conversation.leave": (ConversationRef, dm_leave),
    "conversation.mark_read": (MarkRead, mark_read),
    "conversation.set_notify_level": (SetNotifyLevel, set_notify_level),
    "conversation.set_muted": (SetMuted, set_muted),
    "conversation.archive_for_me": (SetArchived, archive_for_me),
    "member.block": (MemberRef, member_block),
    "member.unblock": (MemberRef, member_unblock),
}


# ---------------------------------------------------------------- REST: Verlauf (F-CHAT-03 AK12)

def _iso(v: datetime | None) -> str | None:
    """Wie `toISOString()` und der Sync: Millisekunden, Z (AGENTS.md)."""
    return None if v is None else v.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%S.") + f"{v.microsecond // 1000:03d}Z"


# Sprung zu einer Nachricht (Suche): so viele Nachrichten bis zu ihr höchstens in einer Antwort
UNTIL_MAX = 500
_HISTORY = """SELECT x.id, x.author_id, CASE WHEN x.deleted_at IS NULL THEN x.body ELSE '' END AS body,
                     x.created_at, x.edited_at, x.deleted_at, x.deleted_by, x.reply_to_id, x.mention_ids,
                     x.moderation_state, x.expires_at, x.system_type, x.link_preview,
                     coalesce(m.display_name, x.source_name) AS display_name, m.avatar_color, x.source_name,
                     coalesce((SELECT jsonb_agg(jsonb_build_object('emoji', r.emoji, 'member_id', r.member_id))
                               FROM message_reaction r WHERE r.message_id = x.id), '[]') AS reactions
              FROM message x LEFT JOIN member m ON m.id = x.author_id
              WHERE x.conversation_id = :c
                AND (CAST(:b AS timestamptz) IS NULL
                     OR (x.created_at, x.id) < (CAST(:b AS timestamptz), CAST(:bi AS uuid)))
                AND (CAST(:s AS timestamptz) IS NULL
                     OR (x.created_at, x.id) >= (CAST(:s AS timestamptz), CAST(:si AS uuid)))
                AND (x.expires_at IS NULL OR x.expires_at > now())
                AND (NOT :images OR EXISTS (SELECT 1 FROM attachment a WHERE a.owner_type = 'message'
                                              AND a.owner_id = x.id AND a.kind = 'image'))
              ORDER BY x.created_at DESC, x.id DESC LIMIT :n"""
# Spalten und Werte wie in der lokalen Datenbank der App (`ATTACHMENT_COLUMNS` in core: Wahrheitswerte als 0/1, Linie
# und Profil als Text), damit sie die Zeilen ohne Umrechnen zeigt. Wer was sieht, entscheidet RLS; von einem
# eigenen ausgeblendeten Bild oder Video bleiben die Spalten, die auch der Sync liefert.
_HISTORY_ATTACHMENTS = """
    SELECT a.id, a.file_id, a.owner_type, a.owner_id, a.kind, a.mime, a.size, a.name, a.width, a.height,
           a.has_preview::int AS has_preview, a.sort, a.created_by, a.created_at, a.review_state,
           a.video_status, a.duration_ms,
           r.id AS route_id, r.name AS route_name, r.status AS route_status, r.distance_m, r.ascent_m, r.descent_m,
           r.ele_min, r.ele_max, r.is_loop::int AS is_loop, r.start_lat, r.start_lon, r.end_lat, r.end_lon,
           r.line::text AS line, r.profile::text AS profile, r.point_count, r.trimmed_m,
           r.had_timestamps::int AS route_had_timestamps, 0 AS pending
    FROM attachment a LEFT JOIN route r ON r.attachment_id = a.id
    WHERE a.owner_type = 'message' AND a.owner_id = ANY(:ids) ORDER BY a.sort, a.created_at"""


def _history_rows(conn: Connection, conversation_id: UUID, before, before_id, n: int, stop=None,
                  images: bool = False) -> list:
    return conn.execute(text(_HISTORY), {
        "c": conversation_id, "b": before, "bi": before_id or UUID(int=0), "n": n, "images": images,
        "s": stop.created_at if stop else None, "si": stop.id if stop else UUID(int=0)}).mappings().all()


@router.get("/conversations/{conversation_id}/messages")
def history(conversation_id: UUID, p: CurrentPrincipal, before: datetime | None = None, before_id: UUID | None = None,
            limit: Annotated[int, Query(ge=1, le=100)] = 50, until_id: UUID | None = None,
            images: bool = False) -> dict:
    """Ältere Nachrichten mit Cursor (created_at, id), neueste zuerst, samt Anhängen. Gelöschte kommen ohne Text.

    `images` liefert nur Nachrichten mit Bildern: So blättert die Großansicht weiter zurück, ohne den Verlauf zu laden.

    Mit `until_id` (Treffer der Suche): alles ab dem Cursor bis einschließlich dieser Nachricht, dazu `limit` ältere als
    Kontext. So entsteht keine Lücke zu dem, was die App schon zeigt. Liegen mehr als `UNTIL_MAX` dazwischen, kommen
    die ersten `UNTIL_MAX` mit `reached = false`; die App fragt mit dem neuen Cursor weiter."""
    with tx(p.member_id) as conn:
        if _conversation(conn, conversation_id) is None:
            raise Problem(404, "not_found", "Unterhaltung nicht gefunden")
        reached = None
        if until_id is None:
            rows = _history_rows(conn, conversation_id, before, before_id, limit + 1, images=images)
            more = len(rows) > limit
            rows = rows[:limit]
        else:
            stop = conn.execute(text("""SELECT created_at, id FROM message
                                        WHERE id = :m AND conversation_id = :c
                                          AND (expires_at IS NULL OR expires_at > now())"""),
                                {"m": until_id, "c": conversation_id}).first()
            if stop is None:
                raise Problem(404, "message_not_found", "Nachricht nicht gefunden")
            rows = _history_rows(conn, conversation_id, before, before_id, UNTIL_MAX + 1, stop)
            reached = len(rows) <= UNTIL_MAX
            if reached:
                context = _history_rows(conn, conversation_id, stop.created_at, stop.id, limit + 1)
                more = len(context) > limit
                rows = [*rows, *context[:limit]]
            else:
                more, rows = True, rows[:UNTIL_MAX]
        attached: dict = {}
        for a in conn.execute(text(_HISTORY_ATTACHMENTS), {"ids": [r.id for r in rows]}).mappings():
            known = authz.held_columns(a["kind"]) | {"pending"} if a["review_state"] != "ok" else a.keys()
            row = {k: (str(v) if isinstance(v, UUID) else v) if k in known else None for k, v in a.items()}
            attached.setdefault(a["owner_id"], []).append({**row, "created_at": _iso(a["created_at"])})
    page = []
    for r in rows:
        row = {k: (str(v) if isinstance(v, UUID) else v) for k, v in r.items()}
        for k in ("created_at", "edited_at", "deleted_at", "expires_at"):
            row[k] = _iso(r[k])
        row["attachments"] = attached.get(r["id"], [])
        page.append(row)
    out: dict = {"messages": page, "has_more": more}
    if reached is not None:
        out["reached"] = reached
    return out
