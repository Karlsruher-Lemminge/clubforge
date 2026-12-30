"""Plugins im Gruppenkanal (Entwurf § 6.1, docs/plugins/referenz/dienst.md, Migration 0086).

Ein Plugin schreibt unter seinem Namen, nur in Kanälen freigegebener Gruppen, und liest nur Nachrichten, die es
ansprechen: `@Name` oder eine Antwort auf eine Nachricht von ihm. Direktnachrichten, Themen und Termin-Chats gibt es
für Plugins nicht. Der Webhook `BotMentioned` nennt nur IDs; den Text holt der Dienst ab, solange er noch dasteht.

Ein Plugin löst nie selbst `BotMentioned` aus, sonst antworteten sich zwei endlos."""

import re
from datetime import datetime, timedelta
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Response
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import Connection, text
from sqlalchemy.exc import IntegrityError

from .. import wordfilter
from ..auth import CurrentPrincipal
from ..db import tx
from ..errors import Problem, say
from ..ids import stable
from ..integrations import CurrentIntegration, Integration, api, itx
from ..outbox import emit
from . import registry
from .notices import Limited
from .registry import Plugin

router = APIRouter(prefix="/api/v1")
HOUR, DAY = timedelta(hours=1), timedelta(days=1)
CHANNEL_PER_HOUR, PLUGIN_PER_DAY = 30, 300
LISTEN = "chat:mentions"


class ChatLimited(Limited):
    def __init__(self, detail: str, retry_after: int) -> None:
        super().__init__(detail, retry_after)
        self.code = "chat_limit"


# ---------------------------------------------------------------- Personen schreiben an ein Plugin


def listening(conn: Connection, conv, actor: UUID) -> list[Plugin]:
    """Plugins, die in diesem Kanal auf `@Name` hören und die die Person benutzen darf."""
    if conv.kind != "channel":
        return []
    return [p for p in registry.load_all(conn)
            if LISTEN in p.scopes and conv.rudel_id in (p.group_ids or ()) and registry.may_use(conn, p, actor)]


def names(p: Plugin) -> set[str]:
    return {n for n in p.name.model_dump(exclude_none=True).values() if n}


def named(p: Plugin, body: str) -> bool:
    return any(re.search(rf"(?<![\w@])@{re.escape(n)}(?!\w)", body, re.IGNORECASE) for n in names(p))


def addressed(conn: Connection, plugins: list[Plugin], body: str, ids: list[UUID], reply_to: UUID | None) -> set[UUID]:
    """Wen die Nachricht anspricht. Der Text zählt mit: Ältere Apps kennen Plugins nicht als Vorschlag."""
    if not plugins:
        return set()
    answered = reply_to and conn.execute(text("SELECT source_plugin_id FROM message WHERE id = :m"),
                                         {"m": reply_to}).scalar()
    return {p.id for p in plugins if p.id in ids or p.id == answered or named(p, body)}


@router.get("/conversations/{conversation_id}/plugins")
def in_conversation(conversation_id: UUID, p: CurrentPrincipal) -> list[dict]:
    """Plugins, die man in dieser Unterhaltung ansprechen kann (Vorschläge beim Tippen von `@`)."""
    with tx(p.member_id) as conn:
        conv = conn.execute(text("SELECT kind, rudel_id FROM conversation WHERE id = :c"),
                            {"c": conversation_id}).one_or_none()  # RLS: nur eigene
        if conv is None:
            raise Problem(404, "not_found", "Unterhaltung nicht gefunden")
        return [{"id": str(x.id), "name": x.name.model_dump(exclude_none=True)}
                for x in listening(conn, conv, p.member_id)]


# ---------------------------------------------------------------- Dienst


class ChannelOut(BaseModel):
    conversation_id: UUID
    rudel_id: UUID
    name: str = Field(description="Name der Gruppe")


class MessageIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    conversation_id: UUID
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000)]
    reply_to_id: UUID | None = Field(default=None, description="Nachricht, die das Plugin anspricht, oder eine eigene")
    key: Annotated[str, StringConstraints(min_length=1, max_length=100, pattern=r"^[^\x00-\x1f\x7f]+$")] = Field(
        description="Eigener Schlüssel: Eine Wiederholung mit demselben schreibt nichts Neues")


class MessageOut(BaseModel):
    id: UUID
    conversation_id: UUID
    rudel_id: UUID
    text: str
    reply_to_id: UUID | None = Field(description="Eigene Nachricht, auf die geantwortet wurde")
    created_at: datetime
    edited_at: datetime | None


class SentOut(BaseModel):
    id: UUID
    duplicate: bool = False


def _plugin(conn: Connection, i: Integration) -> Plugin:
    p = registry.by_account(conn, i.account_id)
    if p is None:
        raise Problem(404, "plugin_not_found", "Dieses Dienstkonto gehört zu keinem Plugin")
    return p


@api.get("/plugin/channels", summary="Kanäle, in denen das Plugin schreiben darf (chat:write)")
def channels(i: CurrentIntegration) -> list[ChannelOut]:
    i.need("chat:write")
    with itx(i) as conn:
        _plugin(conn, i)
        return [ChannelOut(**r) for r in conn.execute(text(
            "SELECT conversation_id, rudel_id, name FROM cf_plugin_channels() ORDER BY name, rudel_id")).mappings()]


@api.get("/plugin/messages/{message_id}", summary="Nachricht, die das Plugin anspricht (chat:mentions)")
def read_message(message_id: UUID, i: CurrentIntegration) -> MessageOut:
    i.need(LISTEN)
    with itx(i) as conn:
        _plugin(conn, i)
        m = conn.execute(text("SELECT * FROM cf_plugin_message(:m)"), {"m": message_id}).one_or_none()
        if m is None:  # klingt für fremde wie für gelöschte
            raise Problem(404, "message_not_found", "Nachricht nicht gefunden")
        return MessageOut(id=m.id, conversation_id=m.conversation_id, rudel_id=m.rudel_id, text=m.body,
                          reply_to_id=m.reply_to_id, created_at=m.created_at, edited_at=m.edited_at)


@api.post("/plugin/messages", summary="Nachricht in einen Kanal schreiben (chat:write)", status_code=201,
          responses={200: {"description": "Dublette: Unter diesem Schlüssel steht schon eine Nachricht"},
                     429: {"description": "Kontingent erschöpft (chat_limit), mit Retry-After"}})
def send_message(body: MessageIn, i: CurrentIntegration, response: Response) -> SentOut:
    i.need("chat:write")
    with itx(i) as conn:
        p = _plugin(conn, i)
        mid = stable("plugin_message", p.id, body.key)
        # sonst zählen gleichzeitige Anfragen aneinander vorbei
        conn.execute(text("SELECT pg_advisory_xact_lock(hashtext('plugin_chat'), hashtext(:p))"), {"p": str(p.id)})
        now = conn.execute(text("SELECT now()")).scalar_one()
        sent = conn.execute(text("SELECT * FROM cf_plugin_messages_since(:s)"), {"s": now - DAY}).all()
        if any(r.id == mid for r in sent):
            response.status_code = 200
            return SentOut(id=mid, duplicate=True)
        here = [r for r in sent if r.conversation_id == body.conversation_id and r.created_at > now - HOUR]
        for rows, limit, span, detail in (
                (here, CHANNEL_PER_HOUR, HOUR,
                 say("detail.chat_channel_limit", "Höchstens {n} Nachrichten je Kanal und Stunde",
                     n=CHANNEL_PER_HOUR)),
                (sent, PLUGIN_PER_DAY, DAY, say("detail.chat_day_limit", "Höchstens {n} Nachrichten am Tag",
                                                n=PLUGIN_PER_DAY))):
            if len(rows) >= limit:
                raise ChatLimited(detail, max(1, int((rows[-limit].created_at + span - now).total_seconds()) + 1))
        wordfilter.check(conn, body.text)
        try:
            with conn.begin_nested():
                written = conn.execute(text("SELECT cf_plugin_message_add(:m, :c, :b, :r, :n)"),
                                       {"m": mid, "c": body.conversation_id, "b": body.text, "r": body.reply_to_id,
                                        "n": p.name.de}).scalar_one()
        except IntegrityError as e:
            # Der Schlüssel ist älter als der Tag, den die Mengen oben lesen
            if getattr(e.orig, "sqlstate", None) != "23505":
                raise
            response.status_code = 200
            return SentOut(id=mid, duplicate=True)
        if not written:
            raise Problem(404, "channel_not_found", "Diesen Kanal oder die Nachricht, auf die du antwortest, gibt es "
                                                    "für das Plugin nicht")
        emit(conn, "MessagePosted", "conversation", body.conversation_id, None,
             {"message_id": mid, "kind": "channel"})
    return SentOut(id=mid)


@api.delete("/plugin/messages/{message_id}", summary="Eigene Nachricht löschen (chat:write)", status_code=204)
def delete_message(message_id: UUID, i: CurrentIntegration) -> None:
    i.need("chat:write")
    with itx(i) as conn:
        _plugin(conn, i)
        conv = conn.execute(text("SELECT cf_plugin_message_drop(:m)"), {"m": message_id}).scalar()
        if conv is None:
            raise Problem(404, "message_not_found", "Nachricht nicht gefunden")
        emit(conn, "MessageDeleted", "conversation", conv, None, {"message_id": message_id, "author_id": None})
