"""Neuigkeiten (SPEC.md § 3.9 F-NEWS-01/02, SPEC-v2 § 4.5): Commands, Empfängerzahl und zeitgesteuerte Veröffentlichung.

`news.create/update/publish/delete` sind online-only, `news.set_reaction` läuft offline. Rechte (SPEC.md § 4.2/4.3):
Zielgruppe „Verein“ verlangt `NEWS_POST` im Rudel „Alle Mitglieder“ (oder Vereins-Admin), Zielgruppe „Rudel“ `NEWS_POST`
in jedem Ziel-Rudel. „Wichtig“ nur mit einer Vereinsrolle, die das darf (`club_role.may_send_important`), und mit der
bestätigten Empfängerzahl (`confirm_recipients`): weicht sie ab, lehnt der Command ab und nennt die aktuelle Zahl.

Veröffentlicht wird über die Spalte `published`; geplante Neuigkeiten setzt `publish_due` im Worker. Das Ereignis
`NewsPublished` entsteht genau einmal beim Veröffentlichen (nicht beim Entwurf), `NewsUpdated` ohne Benachrichtigung.
Nach dem Veröffentlichen ist die Zielgruppe fest (die Benachrichtigungen sind verschickt). `NewsDeleted` räumt im
Worker die Glocken-Einträge und offenen Zustellungen der Neuigkeit ab.
"""

from datetime import UTC, datetime
from typing import Literal
from uuid import UUID

from fastapi import APIRouter
from pydantic import BaseModel, Field, field_validator, model_validator
from sqlalchemy import Connection, text

from . import audit, authz, conduct, wordfilter
from .auth import CurrentPrincipal
from .chats import Emoji
from .config import settings
from .db import engine, tx
from .errors import Problem, say
from .ids import stable
from .markdown import to_plain
from .outbox import emit

router = APIRouter(prefix="/api/v1")

PublishMode = Literal["draft", "now", "scheduled"]


class NewsFields(BaseModel):
    title: str = Field(min_length=1, max_length=120)
    body: str = Field(default="", max_length=10_000)
    audience: Literal["club", "rudel"]
    rudel_ids: list[UUID] = Field(default_factory=list, max_length=20)
    pinned_until: datetime | None = None
    important: bool = False
    important_until: datetime | None = None  # None = 14 Tage ab Veröffentlichung (rechnet die App)
    comments_enabled: bool = True

    @field_validator("title")
    @classmethod
    def _title(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("Titel fehlt")
        return v.strip()

    @model_validator(mode="after")
    def _targets(self) -> "NewsFields":
        if self.audience == "rudel" and not self.rudel_ids:
            raise ValueError(f"Mindestens {settings.club.group.a['nom']} wählen")
        if self.audience == "club":
            self.rudel_ids = []
        if self.pinned_until is not None and self.pinned_until.tzinfo is None:
            raise ValueError("pinned_until braucht eine Zeitzone")
        if self.important_until is not None and self.important_until.tzinfo is None:
            raise ValueError("important_until braucht eine Zeitzone")
        if not self.important:
            self.important_until = None
        return self


class PublishFields(BaseModel):
    publish: PublishMode = "draft"
    publish_at: datetime | None = None  # nur bei „scheduled“
    confirm_recipients: int | None = None  # Pflicht bei „Wichtig“ (Bestätigung „an N Personen senden?“)

    @model_validator(mode="after")
    def _when(self) -> "PublishFields":
        if self.publish == "scheduled":
            if self.publish_at is None or self.publish_at.tzinfo is None:
                raise ValueError("publish_at mit Zeitzone fehlt")
        else:
            self.publish_at = None
        return self


class NewsCreate(NewsFields, PublishFields):
    id: UUID


class NewsUpdate(NewsFields):
    news_post_id: UUID
    # Nur bei noch nicht veröffentlichten: Entwurf bleiben, planen oder sofort veröffentlichen; None = unverändert
    publish: PublishMode | None = None
    publish_at: datetime | None = None
    confirm_recipients: int | None = None


class NewsPublish(BaseModel):
    news_post_id: UUID
    publish_at: datetime | None = None  # None = sofort, sonst planen
    confirm_recipients: int | None = None


class NewsRef(BaseModel):
    news_post_id: UUID


class NewsReactionSet(BaseModel):
    news_post_id: UUID
    emoji: Emoji
    on: bool


# ---------------------------------------------------------------- Rechte und Zielgruppe


def _all_members_rudel(conn: Connection) -> UUID:
    return conn.execute(text("SELECT id FROM rudel WHERE kind = 'all_members' LIMIT 1")).scalar_one()


def can_post(conn: Connection, actor: UUID, audience: str, rudel_ids: list[UUID]) -> bool:
    if audience == "club":
        return authz.db_is_club_admin(conn, actor) or authz.db_has_capability(
            conn, actor, _all_members_rudel(conn), "NEWS_POST")
    return bool(rudel_ids) and all(authz.db_has_capability(conn, actor, r, "NEWS_POST") for r in rudel_ids)


def may_send_important(conn: Connection, actor: UUID) -> bool:
    """„Wichtig“-Mail nur mit einer Vereinsrolle mit Freigabe (SPEC.md § 4.3: Vorstand)."""
    return bool(conn.execute(text("""SELECT 1 FROM member_role mr JOIN club_role r ON r.id = mr.club_role_id
                                     WHERE mr.member_id = :m AND r.may_send_important LIMIT 1"""),
                             {"m": actor}).first())


def audience_members(conn: Connection, audience: str, rudel_ids: list[UUID]) -> set[UUID]:
    rows = conn.execute(text("SELECT cf_news_audience(:a, CAST(:r AS uuid[]))"), {"a": audience, "r": rudel_ids})
    return {r[0] for r in rows}


def recipient_count(conn: Connection, actor: UUID, audience: str, rudel_ids: list[UUID]) -> int:
    """Wer die Neuigkeit bekommt: aktive Mitglieder der Zielgruppe ohne die verfassende Person."""
    return len(audience_members(conn, audience, rudel_ids) - {actor})


def _check_important(conn: Connection, actor: UUID, audience: str, rudel_ids: list[UUID], confirm: int | None) -> None:
    if not may_send_important(conn, actor):
        raise Problem(403, "forbidden", "„Wichtig“ dürfen nur bestimmte Vereinsrollen verschicken")
    n = recipient_count(conn, actor, audience, rudel_ids)
    if confirm != n:
        raise Problem(409, "recipients_changed",
                      say("detail.news_recipients", "Die Neuigkeit geht an {count} Personen – bitte erneut bestätigen",
                          count=n),
                      recipients=n)


def _post(conn: Connection, nid: UUID, lock: bool = False):
    row = conn.execute(text(f"""SELECT id, title, audience, important, important_until, published, publish_at,
                                       author_id, comments_enabled, moderated_at
                                FROM news_post WHERE id = :n {'FOR UPDATE' if lock else ''}"""),
                       {"n": nid}).one_or_none()
    if row is None:
        raise Problem(404, "not_found", "Neuigkeit nicht gefunden")  # RLS: nur sichtbare
    return row


def _not_moderated(post) -> None:
    """Entfernt (Moderation, M4): bleibt Entwurf der verfassenden Person, lässt sich aber nur noch löschen."""
    if post.moderated_at is not None:
        raise Problem(409, "moderated", "Die Moderation hat die Neuigkeit entfernt; sie lässt sich nur noch löschen")


def _rudel_ids(conn: Connection, nid: UUID) -> list[UUID]:
    return list(conn.execute(text("SELECT rudel_id FROM news_post_rudel WHERE news_post_id = :n ORDER BY rudel_id"),
                             {"n": nid}).scalars())


def _set_rudel(conn: Connection, nid: UUID, ids: list[UUID]) -> None:
    """Ziel-Rudel auf genau `ids` setzen; ohne ON CONFLICT (Muster `events._set_links`)."""
    conn.execute(text("DELETE FROM news_post_rudel WHERE news_post_id = :n AND NOT (rudel_id = ANY(:ids))"),
                 {"n": nid, "ids": ids})
    have = set(conn.execute(text("SELECT rudel_id FROM news_post_rudel WHERE news_post_id = :n"),
                            {"n": nid}).scalars())
    for r in dict.fromkeys(ids):
        if r not in have:
            conn.execute(text("INSERT INTO news_post_rudel (id, news_post_id, rudel_id) VALUES (:id, :n, :r)"),
                         {"id": stable("news_post_rudel", nid, r), "n": nid, "r": r})


def _check_important_end(until: datetime | None, start: datetime) -> None:
    if until is not None and until <= start:
        raise Problem(422, "invalid_command", "„Wichtig“ endet vor dem Veröffentlichen")


def _publish(conn: Connection, actor: UUID, nid: UUID, mode: PublishMode, at: datetime | None) -> None:
    if mode == "now":
        conn.execute(text("""UPDATE news_post SET published = true, published_at = now(), publish_at = NULL,
                               updated_at = now() WHERE id = :n"""), {"n": nid})
        emit(conn, "NewsPublished", "news_post", nid, actor, {"scheduled": False})
    else:
        if mode == "scheduled" and at is not None and at <= datetime.now(UTC):
            raise Problem(422, "invalid_command", "Der Zeitpunkt liegt in der Vergangenheit")
        conn.execute(text("UPDATE news_post SET publish_at = :at, updated_at = now() WHERE id = :n"),
                     {"n": nid, "at": at})


# ---------------------------------------------------------------- Commands


def news_create(conn: Connection, actor: UUID, cmd: NewsCreate) -> dict:
    existing = conn.execute(text("SELECT author_id FROM news_post WHERE id = :n"), {"n": cmd.id}).one_or_none()
    if existing is not None:
        raise Problem(409, "conflict", "ID bereits vergeben")
    if not can_post(conn, actor, cmd.audience, cmd.rudel_ids):
        raise Problem(403, "forbidden", "Du darfst hier keine Neuigkeiten schreiben")
    conduct.check_can_write_in(conn, actor, cmd.rudel_ids)  # Schreibsperre, Verhaltensregeln (F-CHAT-08 AK10)
    wordfilter.check(conn, cmd.title, to_plain(cmd.body))
    if cmd.important and cmd.publish != "draft":
        _check_important(conn, actor, cmd.audience, cmd.rudel_ids, cmd.confirm_recipients)
    elif cmd.important and not may_send_important(conn, actor):
        raise Problem(403, "forbidden", "„Wichtig“ dürfen nur bestimmte Vereinsrollen verschicken")
    if cmd.publish != "draft":
        _check_important_end(cmd.important_until, cmd.publish_at or datetime.now(UTC))
    conn.execute(text("""INSERT INTO news_post (id, title, body, audience, pinned_until, important, important_until,
                                                comments_enabled, author_id)
                         VALUES (:id, :t, :b, :a, :pin, :imp, :until, :com, :by)"""),
                 {"id": cmd.id, "t": cmd.title, "b": cmd.body, "a": cmd.audience, "pin": cmd.pinned_until,
                  "imp": cmd.important, "until": cmd.important_until, "com": cmd.comments_enabled, "by": actor})
    _set_rudel(conn, cmd.id, cmd.rudel_ids)
    _publish(conn, actor, cmd.id, cmd.publish, cmd.publish_at)
    return {"id": str(cmd.id), "published": cmd.publish == "now"}


def news_update(conn: Connection, actor: UUID, cmd: NewsUpdate) -> dict:
    post = _post(conn, cmd.news_post_id, lock=True)
    if post.author_id != actor:
        raise Problem(403, "forbidden", "Nur die verfassende Person kann die Neuigkeit bearbeiten")
    _not_moderated(post)
    if not can_post(conn, actor, cmd.audience, cmd.rudel_ids):
        raise Problem(403, "forbidden", "Du darfst hier keine Neuigkeiten schreiben")
    conduct.check_can_write_in(conn, actor, cmd.rudel_ids)
    wordfilter.check(conn, cmd.title, to_plain(cmd.body))
    if post.published:
        if cmd.publish is not None:
            raise Problem(409, "already_published", "Die Neuigkeit ist schon veröffentlicht")
        if cmd.important != post.important:
            # Die Mail ist verschickt (oder eben nicht); eine Änderung würde nichts mehr auslösen
            raise Problem(409, "important_fixed", "„Wichtig“ lässt sich nach dem Veröffentlichen nicht mehr ändern")
        if cmd.audience != post.audience or sorted(set(cmd.rudel_ids)) != _rudel_ids(conn, post.id):
            raise Problem(409, "audience_locked",
                          "Die Zielgruppe lässt sich nach dem Veröffentlichen nicht mehr ändern")
    mode = cmd.publish
    # Bleibt die Neuigkeit geplant (publish None), verschickt publish_due sie später: auch dann die Zahl bestätigen
    scheduled = mode == "scheduled" or (mode is None and not post.published and post.publish_at is not None)
    if cmd.important and (mode == "now" or scheduled):
        _check_important(conn, actor, cmd.audience, cmd.rudel_ids, cmd.confirm_recipients)
    elif cmd.important and not post.important and not may_send_important(conn, actor):
        raise Problem(403, "forbidden", "„Wichtig“ dürfen nur bestimmte Vereinsrollen verschicken")
    if mode == "scheduled" and (cmd.publish_at is None or cmd.publish_at.tzinfo is None):
        raise Problem(422, "invalid_command", "publish_at mit Zeitzone fehlt")
    # Ältere Apps kennen das Feld nicht: weggelassen heißt unverändert, nicht gelöscht
    until = cmd.important_until if "important_until" in cmd.model_fields_set else post.important_until
    if not cmd.important:
        until = None
    if mode == "now" or scheduled:
        _check_important_end(until, datetime.now(UTC) if mode == "now" else (cmd.publish_at or post.publish_at))
    conn.execute(text("""UPDATE news_post SET title = :t, body = :b, audience = :a, pinned_until = :pin,
                           important = :imp, important_until = :until, comments_enabled = :com, updated_at = now(),
                           edited_at = CASE WHEN published THEN now() ELSE edited_at END
                         WHERE id = :n"""),
                 {"n": post.id, "t": cmd.title, "b": cmd.body, "a": cmd.audience, "pin": cmd.pinned_until,
                  "imp": cmd.important, "until": until, "com": cmd.comments_enabled})
    _set_rudel(conn, post.id, cmd.rudel_ids)
    if post.published:
        emit(conn, "NewsUpdated", "news_post", post.id, actor, {})
    elif mode is not None:
        _publish(conn, actor, post.id, mode, cmd.publish_at if mode == "scheduled" else None)
    return {"id": str(post.id), "published": post.published or mode == "now"}


def news_publish(conn: Connection, actor: UUID, cmd: NewsPublish) -> dict:
    post = _post(conn, cmd.news_post_id, lock=True)
    if post.author_id != actor:
        raise Problem(403, "forbidden", "Nur die verfassende Person kann die Neuigkeit veröffentlichen")
    _not_moderated(post)
    if post.published:
        return {"id": str(post.id), "published": True, "duplicate": True}
    if cmd.publish_at is not None and cmd.publish_at.tzinfo is None:
        raise Problem(422, "invalid_command", "publish_at braucht eine Zeitzone")
    rudel_ids = _rudel_ids(conn, post.id)
    if not can_post(conn, actor, post.audience, rudel_ids):
        raise Problem(403, "forbidden", "Du darfst hier keine Neuigkeiten schreiben")
    conduct.check_can_write_in(conn, actor, rudel_ids)
    if post.important:
        _check_important(conn, actor, post.audience, rudel_ids, cmd.confirm_recipients)
        _check_important_end(post.important_until, cmd.publish_at or datetime.now(UTC))
    mode: PublishMode = "now" if cmd.publish_at is None else "scheduled"
    _publish(conn, actor, post.id, mode, cmd.publish_at)
    return {"id": str(post.id), "published": mode == "now"}


def news_delete(conn: Connection, actor: UUID, cmd: NewsRef) -> dict:
    """Hart löschen; Ziel-Rudel und Reaktionen per Kaskade, die Kommentare per Trigger (Migration 0016)."""
    post = conn.execute(text("SELECT id, author_id, title FROM news_post WHERE id = :n"),
                        {"n": cmd.news_post_id}).one_or_none()
    if post is None:
        return {"id": str(cmd.news_post_id), "duplicate": True}
    if post.author_id != actor and not authz.db_is_club_admin(conn, actor):
        raise Problem(403, "forbidden", "Dafür fehlt dir die Berechtigung")
    conn.execute(text("DELETE FROM news_post WHERE id = :n"), {"n": post.id})
    emit(conn, "NewsDeleted", "news_post", post.id, actor, {})
    if post.author_id != actor:
        audit.write(conn, actor, "news.delete", "news_post", post.id,
                    before={"title": post.title, "author_id": post.author_id})
    return {"id": str(post.id)}


def news_set_reaction(conn: Connection, actor: UUID, cmd: NewsReactionSet) -> dict:
    """Offline-Command: idempotent über die stabile ID (Gerät und Server rechnen dieselbe). Höchstens eine Reaktion
    pro Person (Migration 0031): eine andere ersetzt die bisherige, der zuletzt angewendete Command gewinnt."""
    if not conn.execute(text("SELECT 1 FROM news_post WHERE id = :n AND published"),
                        {"n": cmd.news_post_id}).first():  # RLS: nur sichtbare
        raise Problem(404, "not_found", "Neuigkeit nicht gefunden")
    rid = stable("news_reaction", cmd.news_post_id, actor, cmd.emoji)
    if cmd.on:
        conn.execute(text("DELETE FROM news_reaction WHERE news_post_id = :n AND member_id = :a AND id <> :id"),
                     {"id": rid, "n": cmd.news_post_id, "a": actor})
        conn.execute(text("""INSERT INTO news_reaction (id, news_post_id, member_id, emoji)
                             VALUES (:id, :n, :a, :e) ON CONFLICT DO NOTHING"""),
                     {"id": rid, "n": cmd.news_post_id, "a": actor, "e": cmd.emoji})
    else:
        conn.execute(text("DELETE FROM news_reaction WHERE id = :id"), {"id": rid})
    return {"id": str(rid), "on": cmd.on}


HANDLERS: dict = {
    "news.create": (NewsCreate, news_create),
    "news.update": (NewsUpdate, news_update),
    "news.publish": (NewsPublish, news_publish),
    "news.delete": (NewsRef, news_delete),
    "news.set_reaction": (NewsReactionSet, news_set_reaction),
}


# ---------------------------------------------------------------- REST


class RecipientsIn(BaseModel):
    audience: Literal["club", "rudel"]
    rudel_ids: list[UUID] = Field(default_factory=list, max_length=20)


@router.post("/news/recipients")
def recipients(p: CurrentPrincipal, body: RecipientsIn) -> dict:
    """Erste Stufe der Bestätigung für „Wichtig“: an wie viele Personen ginge die Neuigkeit (F-NEWS-01 AK2)?"""
    with tx(p.member_id) as conn:
        if not can_post(conn, p.member_id, body.audience, body.rudel_ids):
            raise Problem(403, "forbidden", "Du darfst hier keine Neuigkeiten schreiben")
        return {"recipients": recipient_count(conn, p.member_id, body.audience, body.rudel_ids),
                "may_send_important": may_send_important(conn, p.member_id)}


@router.get("/news/{news_post_id}")
def get_news(news_post_id: UUID, p: CurrentPrincipal) -> dict:
    """Stammdaten zum Bearbeiten (die Ziel-Rudel stehen auf dem Gerät nur als Anzeige-Kopie)."""
    with tx(p.member_id) as conn:
        row = conn.execute(text("""SELECT id, title, body, audience, pinned_until, important, important_until,
                                          comments_enabled, publish_at, published, published_at, author_id
                                   FROM news_post WHERE id = :n"""), {"n": news_post_id}).one_or_none()
        if row is None:
            raise Problem(404, "not_found", "Neuigkeit nicht gefunden")
        rudel_ids = _rudel_ids(conn, news_post_id)
        if row.author_id != p.member_id:  # private Ziele nennt der Server nur, wer dazugehört (0045)
            rudel_ids = authz.db_visible_rudel(conn, rudel_ids)
    out = {k: (str(v) if isinstance(v, UUID) else v.isoformat() if hasattr(v, "isoformat") else v)
           for k, v in row._mapping.items()}
    return {**out, "rudel_ids": [str(r) for r in rudel_ids], "can_edit": row.author_id == p.member_id}


# ---------------------------------------------------------------- Worker


def _still_allowed(conn: Connection, post) -> bool:
    """Darf die verfassende Person beim Veröffentlichen noch, was sie beim Planen durfte?"""
    active = conn.execute(text("SELECT status = 'active' AND app_deletion_at IS NULL AND app_blocked_at IS NULL "
                               "FROM member WHERE id = :m"),
                          {"m": post.author_id}).scalar()
    try:
        conduct.check_can_write_in(conn, post.author_id, _rudel_ids(conn, post.id))
    except Problem:  # Schreibsperre oder neue Verhaltensregeln seit dem Planen
        return False
    return bool(active) and can_post(conn, post.author_id, post.audience, _rudel_ids(conn, post.id)) and (
        not post.important or may_send_important(conn, post.author_id))


def publish_due(now: datetime | None = None, *, only: list[UUID] | None = None) -> int:
    """Geplante Neuigkeiten veröffentlichen (F-NEWS-01 AK3). Gesperrt mit `SKIP LOCKED` und nur `NOT published`: Zwei
    Worker oder ein zweiter Lauf finden dieselbe Zeile nicht noch einmal, das Ereignis entsteht genau einmal. Die
    Empfängerzahl für „Wichtig“ wurde beim Planen bestätigt; die Rechte prüft der Job erneut. Fehlen sie inzwischen
    (ausgetreten, Capability oder Rolle entzogen), bleibt die Neuigkeit ein Entwurf und die Person erfährt es über die
    Glocke (`NewsPublishFailed`). `now` und `only`: Tests. Gibt die Zahl der veröffentlichten zurück."""
    now = now or datetime.now(UTC)
    with engine.begin() as conn:
        rows = conn.execute(
            text("""SELECT id, author_id, audience, important FROM news_post
                    WHERE NOT published AND moderated_at IS NULL AND publish_at <= :now
                      AND (:all OR id = ANY(:only))
                    ORDER BY publish_at, id FOR UPDATE SKIP LOCKED"""),
            {"now": now, "all": only is None, "only": only or []}).all()
        published = 0
        for r in rows:
            if not _still_allowed(conn, r):
                conn.execute(text("UPDATE news_post SET publish_at = NULL, updated_at = now() WHERE id = :n"),
                             {"n": r.id})
                emit(conn, "NewsPublishFailed", "news_post", r.id, None, {"author_id": str(r.author_id)})
                continue
            conn.execute(text("UPDATE news_post SET published = true, published_at = :now, updated_at = now() "
                              "WHERE id = :n"), {"n": r.id, "now": now})
            emit(conn, "NewsPublished", "news_post", r.id, r.author_id, {"scheduled": True})
            published += 1
    return published
