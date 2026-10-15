"""Empfänger-Funktionen der Regel-Matrix (SPEC.md § 5): pro Ereignis die Personen und die Texte.

Sie lesen mit der Worker-Verbindung (ohne RLS) und liefern `Notice`s. Was alle Regeln gemeinsam betrifft, macht
`notify.deliver`: Urheber:in selbst nie, nur aktive Mitglieder, Kanäle und Ruhezeit. Hier steht nur die fachliche Frage
„wer ist betroffen“.
"""

from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import Connection, text

from .config import settings
from .news import plain_text
from .notify_model import Notice, fmt_when, urgent

COMMITMENT_TEXT = {"going": "Dabei", "maybe": "Vielleicht", "declined": "Nicht dabei", "waitlist": "Warteliste"}


@dataclass
class Ctx:
    """Ein Ereignis, die Uhrzeit und ein Zwischenspeicher (eine Nachricht ergibt mehrere Regeln, aber eine Abfrage)."""

    conn: Connection
    ev: object
    now: datetime
    cache: dict = field(default_factory=dict)

    @property
    def payload(self) -> dict:
        return self.ev.payload

    @property
    def aggregate_id(self) -> UUID:
        return self.ev.aggregate_id

    @property
    def actor_id(self) -> UUID | None:
        return getattr(self.ev, "actor_id", None)


def _uuid(v) -> UUID:
    return v if isinstance(v, UUID) else UUID(str(v))


def _snippet(body: str | None) -> str | None:
    return body[:140] if body else body


# ---------------------------------------------------------------- Termine


def occurrence_info(conn: Connection, occ_id: UUID):
    return conn.execute(
        text("""SELECT o.id, o.event_id, o.start_at, o.cancelled_at,
                       coalesce(o.title_override, e.title) AS title,
                       coalesce(o.location_override, e.location) AS location
                FROM occurrence o JOIN event e ON e.id = o.event_id WHERE o.id = :o"""), {"o": occ_id}).one_or_none()


def attendees(conn: Connection, occ_id: UUID) -> list[UUID]:
    """Zusage dabei / vielleicht / Warteliste (Mitfahrende folgen mit der Mitfahrt-Funktion)."""
    rows = conn.execute(
        text("""SELECT member_id FROM commitment WHERE occurrence_id = :o
                AND status IN ('going', 'maybe', 'waitlist') ORDER BY member_id"""), {"o": occ_id})
    return [r[0] for r in rows]


def occurrence_changed(ctx: Ctx) -> Iterable[Notice]:
    """Zeit oder Ort geändert (Änderung einzelner Termine, Verschiebung durch die Serienregel, neuer Ort der Serie)."""
    ev, p = ctx.ev, ctx.payload
    if ev.type == "EventLocationChanged":
        yield from _series_location_changed(ctx)
        return
    fields = set(p.get("fields", [])) if ev.type == "OccurrenceChanged" else {"time"}
    fields &= {"time", "location"}
    occ = occurrence_info(ctx.conn, ctx.aggregate_id)
    if not fields or occ is None or occ.cancelled_at is not None:
        return
    parts = []
    if "time" in fields:
        parts.append(f"neue Zeit {fmt_when(occ.start_at)}")
    if "location" in fields:
        parts.append(f"Ort: {occ.location}" if occ.location else "Ort entfällt")
    for m in attendees(ctx.conn, occ.id):
        yield Notice(m, "Termin geändert", f"{occ.title}: {', '.join(parts)}", f"/termin/{occ.id}",
                     starts_at=occ.start_at)


def _series_location_changed(ctx: Ctx) -> Iterable[Notice]:
    """Neuer Ort über `event.update`: gilt für die künftigen Termine ohne eigenen Ort. Eine Meldung je Person, mit dem
    nächsten Termin, für den sie zugesagt hat (nicht eine je Termin)."""
    rows = ctx.conn.execute(
        text("""SELECT o.id, o.start_at, coalesce(o.title_override, e.title) AS title, e.location, c.member_id
                FROM occurrence o JOIN event e ON e.id = o.event_id AND e.deleted_at IS NULL
                JOIN commitment c ON c.occurrence_id = o.id AND c.status IN ('going', 'maybe', 'waitlist')
                WHERE o.event_id = :e AND o.start_at > :now AND o.cancelled_at IS NULL
                  AND o.location_override IS NULL
                ORDER BY o.start_at, c.member_id"""), {"e": ctx.aggregate_id, "now": ctx.now}).all()
    per_member: dict[UUID, list] = {}
    for r in rows:
        per_member.setdefault(r.member_id, []).append(r)
    for m, occs in sorted(per_member.items(), key=lambda kv: str(kv[0])):
        first = occs[0]
        where = f"Ort: {first.location}" if first.location else "Ort entfällt"
        body = f"{first.title}, {fmt_when(first.start_at)}: {where}"
        if len(occs) > 1:
            body = f"{first.title}: {where} (gilt für {len(occs)} Termine ab {fmt_when(first.start_at)})"
        yield Notice(m, "Termin geändert", body, f"/termin/{first.id}", starts_at=first.start_at)


def occurrence_cancelled(ctx: Ctx) -> Iterable[Notice]:
    occ = occurrence_info(ctx.conn, ctx.aggregate_id)
    if occ is None:
        return
    reason = ctx.payload.get("reason")
    body = f"{occ.title}, {fmt_when(occ.start_at)}" + (f": {reason}" if reason else "")
    for m in attendees(ctx.conn, occ.id):
        yield Notice(m, "Termin abgesagt", body, f"/termin/{occ.id}",
                     priority=urgent(occ.start_at, ctx.now), starts_at=occ.start_at)


def occurrence_uncancelled(ctx: Ctx) -> Iterable[Notice]:
    occ = occurrence_info(ctx.conn, ctx.aggregate_id)
    if occ is None:
        return
    for m in attendees(ctx.conn, occ.id):
        yield Notice(m, "Absage zurückgenommen", f"{occ.title}, {fmt_when(occ.start_at)}: Der Termin findet statt.",
                     f"/termin/{occ.id}", starts_at=occ.start_at)


def waitlist_promoted(ctx: Ctx) -> Iterable[Notice]:
    occ = occurrence_info(ctx.conn, ctx.aggregate_id)
    yield Notice(_uuid(ctx.payload["member_id"]), "Du bist nachgerückt",
                 f"{occ.title if occ else 'Termin'}: Ein Platz ist frei geworden – du bist jetzt dabei.",
                 f"/termin/{ctx.aggregate_id}", priority="high", starts_at=occ.start_at if occ else None)


def commitment_set_for_me(ctx: Ctx) -> Iterable[Notice]:
    p = ctx.payload
    if not p.get("set_by") or str(p["set_by"]) == str(p["member_id"]):
        return
    occ = occurrence_info(ctx.conn, ctx.aggregate_id)
    status = COMMITMENT_TEXT.get(p["status"], p["status"])
    yield Notice(_uuid(p["member_id"]), "Zusage für dich gesetzt", f"{occ.title if occ else 'Termin'}: {status}",
                 f"/termin/{ctx.aggregate_id}", starts_at=occ.start_at if occ else None)


def _event_url(conn: Connection, event_id: UUID, now: datetime) -> str:
    """Ein Termin des Events für den Link: der nächste kommende, sonst der letzte."""
    row = conn.execute(
        text("""SELECT id FROM occurrence WHERE event_id = :e
                ORDER BY (start_at >= :n) DESC, CASE WHEN start_at >= :n THEN start_at END, start_at DESC LIMIT 1"""),
        {"e": event_id, "n": now}).first()
    return f"/termin/{row[0]}" if row else "/"


def responsible_assigned(ctx: Ctx) -> Iterable[Notice]:
    p = ctx.payload
    if p.get("occurrence_id"):
        occ = occurrence_info(ctx.conn, _uuid(p["occurrence_id"]))
        if occ is None:
            return
        title, url, starts = occ.title, f"/termin/{occ.id}", occ.start_at
    else:
        row = ctx.conn.execute(text("SELECT title FROM event WHERE id = :e AND deleted_at IS NULL"),
                               {"e": _uuid(p["event_id"])}).first()
        if row is None:
            return
        title, url, starts = row[0], _event_url(ctx.conn, _uuid(p["event_id"]), ctx.now), None
    yield Notice(_uuid(p["member_id"]), "Du bist als Verantwortliche:r eingetragen", title, url, starts_at=starts)


def event_audience(conn: Connection, event_id: UUID) -> set[UUID]:
    """Wer das Event sehen darf (wie `cf_visible_event_base_ids`), nur aktive Mitglieder."""
    rows = conn.execute(text("""
        SELECT m.id FROM member m JOIN event e ON e.id = :e WHERE m.status = 'active' AND (
          e.visibility = 'club'
          OR (e.visibility = 'rudel' AND EXISTS (SELECT 1 FROM event_rudel er JOIN rudel_membership rm
                                                  ON rm.rudel_id = er.rudel_id
                                                 WHERE er.event_id = e.id AND rm.member_id = m.id))
          OR (e.visibility = 'private' AND EXISTS (SELECT 1 FROM event_invitee ei
                                                    WHERE ei.event_id = e.id AND ei.member_id = m.id))
          OR EXISTS (SELECT 1 FROM event_responsible r WHERE r.event_id = e.id AND r.member_id = m.id)
          OR e.created_by = m.id)"""), {"e": event_id})
    return {r[0] for r in rows}


def event_created(ctx: Ctx) -> Iterable[Notice]:
    """Neuer Termin im Rudel (Einzeltermin oder neue Serie): Mitglieder der Ziel-Rudel bzw. des Vereins."""
    ev = ctx.conn.execute(text("SELECT id, title, visibility FROM event WHERE id = :e AND deleted_at IS NULL"),
                          {"e": ctx.aggregate_id}).one_or_none()
    first = ctx.conn.execute(text("SELECT id, start_at FROM occurrence WHERE event_id = :e ORDER BY start_at LIMIT 1"),
                             {"e": ctx.aggregate_id}).one_or_none()
    if ev is None or first is None or ev.visibility == "private":
        return
    series = ctx.payload.get("occurrences", 1) > 1
    where = ""
    if ev.visibility == "rudel":
        names = ctx.conn.execute(text("""SELECT r.name FROM event_rudel er JOIN rudel r ON r.id = er.rudel_id
                                         WHERE er.event_id = :e ORDER BY r.name"""), {"e": ev.id}).scalars().all()
        where = f" · {', '.join(names)}"
    body = f"{ev.title}, {'ab ' if series else ''}{fmt_when(first.start_at)}{where}"
    for m in sorted(event_audience(ctx.conn, ev.id), key=str):
        yield Notice(m, "Neue Terminserie" if series else "Neuer Termin", body, f"/termin/{first.id}",
                     starts_at=first.start_at)


def series_new_occurrence(ctx: Ctx) -> Iterable[Notice]:
    """F-NOT-02 AK4: wer „über neue Termine dieser Serie benachrichtigen“ gewählt hat."""
    p = ctx.payload
    event_id = _uuid(p["event_id"])
    ev = ctx.conn.execute(text("SELECT title FROM event WHERE id = :e AND deleted_at IS NULL"),
                          {"e": event_id}).one_or_none()
    if ev is None:
        return
    subscribers = {r[0] for r in ctx.conn.execute(
        text("SELECT member_id FROM event_notification_pref WHERE event_id = :e AND notify_new_occurrences"),
        {"e": event_id})}
    start = datetime.fromisoformat(p["first_start"]).astimezone(UTC)
    n = p["count"]
    body = f"{ev.title}: {n} neue Termine, nächster {fmt_when(start)}" if n > 1 else f"{ev.title}, {fmt_when(start)}"
    for m in sorted(subscribers & event_audience(ctx.conn, event_id), key=str):
        yield Notice(m, "Neuer Termin in deiner Serie", body, f"/termin/{p['first_occurrence_id']}", starts_at=start)


# ---------------------------------------------------------------- Unterhaltungen


def _chat(ctx: Ctx) -> dict[str, list[Notice]]:
    """Alles zu einer Nachricht in einem Durchgang: Erwähnung/Antwort, Direktnachricht, abonnierte Unterhaltung.

    Stufe je Person (`conversation_participant.notify_level`, F-NOT-02 AK2, F-CHAT-03 AK4): Erwähnungen und Antworten
    kommen immer, auch bei „Stumm“; alles andere nur bei „Alles“. Ohne eigene Wahl gilt der Standard der Art:
    Kanal nur Erwähnungen, Thema alles für die, die es angelegt oder darin geschrieben haben, Event-Chat alles bei
    Zusage „dabei“, Direktnachricht alles."""
    if "chat" in ctx.cache:
        return ctx.cache["chat"]
    out: dict[str, list[Notice]] = {"mention": [], "direct_message": [], "chat_message": []}
    ctx.cache["chat"] = out
    conn = ctx.conn
    msg = conn.execute(
        text("""SELECT m.id, m.body, m.mention_ids, m.deleted_at, m.reply_to_id, m.author_id, m.system_type,
                       c.id AS conv, c.kind, c.subject, c.created_by, c.occurrence_id,
                       c.message_ttl IS NOT NULL AS ttl, a.display_name AS author,
                       r.name AS rudel_name, coalesce(o.title_override, e.title) AS event_title,
                       c.news_post_id, np.title AS news_title, np.author_id AS news_author
                FROM message m JOIN conversation c ON c.id = m.conversation_id
                JOIN member a ON a.id = m.author_id
                LEFT JOIN rudel r ON r.id = c.rudel_id
                LEFT JOIN occurrence o ON o.id = c.occurrence_id
                LEFT JOIN event e ON e.id = o.event_id
                LEFT JOIN news_post np ON np.id = c.news_post_id
                WHERE m.id = :m"""), {"m": _uuid(ctx.payload["message_id"])}).one_or_none()
    if msg is None or msg.deleted_at is not None or msg.system_type is not None:
        return out
    blocked = {r[0] for r in conn.execute(
        text("SELECT member_id FROM member_block WHERE blocked_member_id = :a"), {"a": msg.author_id})}
    readers = {r[0] for r in conn.execute(text("SELECT cf_conversation_readers(:c)"), {"c": msg.conv})}
    readers -= {msg.author_id} | blocked
    mentioned = readers if "*" in msg.mention_ids else {UUID(x) for x in msg.mention_ids if x != "*"} & readers
    replied = None
    if msg.reply_to_id is not None:
        replied = conn.execute(text("SELECT author_id FROM message WHERE id = :m"), {"m": msg.reply_to_id}).scalar()
    # Kommentare zu Neuigkeiten stehen auf der Seite der Neuigkeit
    url = f"/neuigkeiten/{msg.news_post_id}" if msg.kind == "news" else f"/chats/{msg.conv}"
    snippet = _snippet(msg.body)
    common = {"message_id": msg.id, "conversation_id": msg.conv, "no_preview": msg.ttl}
    label = msg.subject if msg.kind == "topic" else (msg.event_title or msg.news_title or msg.rudel_name or "Chat")
    bundled = {"bundle_title": (f"{{n}} neue Nachrichten von {msg.author}" if msg.kind == "dm"
                                else f"{{n}} neue Nachrichten in {label}")}
    for m in sorted(mentioned | ({replied} & readers if replied else set()), key=str):
        title = f"{msg.author} hat dich erwähnt" if m in mentioned else f"{msg.author} hat dir geantwortet"
        out["mention"].append(Notice(m, title, snippet, url, tag=str(msg.conv), **bundled, **common))
    others = readers - mentioned - ({replied} if replied else set())
    if not others:
        return out
    explicit = dict(conn.execute(
        text("""SELECT member_id, notify_level FROM conversation_participant
                WHERE conversation_id = :c AND notify_level IS NOT NULL"""), {"c": msg.conv}).all())
    default_all: set[UUID] = set()
    if msg.kind == "dm":
        default_all = others
    elif msg.kind == "topic":
        default_all = {msg.created_by} | {r[0] for r in conn.execute(
            text("SELECT DISTINCT author_id FROM message WHERE conversation_id = :c AND system_type IS NULL"),
            {"c": msg.conv})}
    elif msg.kind == "event":
        default_all = {r[0] for r in conn.execute(
            text("SELECT member_id FROM commitment WHERE occurrence_id = :o AND status = 'going'"),
            {"o": msg.occurrence_id})}
    elif msg.kind == "news":  # F-CHAT-01: abonniert, wer kommentiert hat; die verfassende Person immer
        default_all = {msg.news_author} | {r[0] for r in conn.execute(
            text("SELECT DISTINCT author_id FROM message WHERE conversation_id = :c AND system_type IS NULL"),
            {"c": msg.conv})}
    for m in sorted(others, key=str):
        if (explicit.get(m) or ("all" if m in default_all else "mentions")) != "all":
            continue
        if msg.kind == "dm":
            title = f"Neue Nachricht von {msg.author}" + (f" in {msg.subject}" if msg.subject else "")
            out["direct_message"].append(Notice(m, title, snippet, url, tag=str(msg.conv), **bundled, **common))
        else:
            out["chat_message"].append(Notice(m, f"{msg.author} in {label}", snippet, url, tag=str(msg.conv),
                                              **bundled, **common))
    return out


def mention(ctx: Ctx) -> Iterable[Notice]:
    return _chat(ctx)["mention"]


def direct_message(ctx: Ctx) -> Iterable[Notice]:
    return _chat(ctx)["direct_message"]


def chat_message(ctx: Ctx) -> Iterable[Notice]:
    return _chat(ctx)["chat_message"]


def reaction(ctx: Ctx) -> Iterable[Notice]:
    """Reaktion auf meine Nachricht: ein gebündelter Glocken-Eintrag je Nachricht („Ada und 2 weitere haben reagiert“).
    Text und Zahl kommen aus `message_reaction`, nicht aus einem Zähler: erneutes Abspielen ändert nichts."""
    msg = ctx.conn.execute(
        text("SELECT id, author_id, conversation_id, body, deleted_at FROM message WHERE id = :m"),
        {"m": ctx.aggregate_id}).one_or_none()
    if msg is None or msg.deleted_at is not None:
        return
    names = ctx.conn.execute(
        text("""SELECT m.display_name FROM message_reaction r JOIN member m ON m.id = r.member_id
                WHERE r.message_id = :m AND r.member_id <> :a AND m.status = 'active'
                GROUP BY m.id ORDER BY min(r.created_at), m.display_name"""), {"m": msg.id, "a": msg.author_id}
    ).scalars().all()
    if not names:
        return
    if len(names) == 1:
        title = f"{names[0]} hat reagiert"
    elif len(names) == 2:
        title = f"{names[0]} und {names[1]} haben reagiert"
    else:
        title = f"{names[0]} und {len(names) - 1} weitere haben reagiert"
    yield Notice(msg.author_id, title, _snippet(msg.body), f"/chats/{msg.conversation_id}", priority="low",
                 message_id=msg.id, bundle=f"reaction/{msg.id}")


# ---------------------------------------------------------------- Rudel


def _rudel(ctx: Ctx):
    return ctx.conn.execute(text("SELECT name FROM rudel WHERE id = :id"), {"id": ctx.aggregate_id}).one_or_none()


def rudel_join_request(ctx: Ctx) -> Iterable[Notice]:
    rudel = _rudel(ctx)
    if rudel is None:
        return
    who = ctx.conn.execute(text("SELECT display_name FROM member WHERE id = :id"),
                           {"id": _uuid(ctx.payload["member_id"])}).scalar_one()
    admins = ctx.conn.execute(text("SELECT member_id FROM rudel_membership WHERE rudel_id = :r AND role = 'admin'"),
                              {"r": ctx.aggregate_id}).scalars().all()
    for admin in sorted(admins, key=str):
        yield Notice(admin, "Neue Beitrittsanfrage",
                     f"{who} möchte {settings.club.group.the['dat']} {rudel.name} beitreten.",
                     f"/rudel/{ctx.aggregate_id}")


def rudel_join_decided(ctx: Ctx) -> Iterable[Notice]:
    """Beitritt bestätigt/abgelehnt und „ins Rudel/in die Gruppe geholt“ (nur, wenn es nicht die Person selbst war)."""
    rudel, p, url = _rudel(ctx), ctx.payload, f"/rudel/{ctx.aggregate_id}"
    if rudel is None:
        return
    if ctx.ev.type == "RudelJoinDecided":
        ok = p["approved"]
        yield Notice(_uuid(p["member_id"]), "Beitritt bestätigt" if ok else "Beitrittsanfrage abgelehnt",
                     f"{rudel.name}: " + ("Du bist jetzt Mitglied." if ok else "Deine Anfrage wurde abgelehnt."), url)
    elif str(p["member_id"]) != str(p["added_by"]):
        yield Notice(_uuid(p["member_id"]), f"Du wurdest {settings.club.group.into} geholt",
                     f"{rudel.name}: Du bist jetzt Mitglied.", url)


# ---------------------------------------------------------------- Neuigkeiten


def _news(ctx: Ctx):
    """Die veröffentlichte Neuigkeit und ihre Zielgruppe (ohne verfassende Person, das macht `deliver`)."""
    if "news" in ctx.cache:
        return ctx.cache["news"]
    post = ctx.conn.execute(
        text("""SELECT p.id, p.title, p.body, p.audience, p.important, p.published, m.display_name AS author
                FROM news_post p JOIN member m ON m.id = p.author_id WHERE p.id = :n"""),
        {"n": ctx.aggregate_id}).one_or_none()
    members: list[UUID] = []
    if post is not None and post.published:
        rudel = ctx.conn.execute(text("SELECT rudel_id FROM news_post_rudel WHERE news_post_id = :n"),
                                 {"n": post.id}).scalars().all()
        members = sorted(ctx.conn.execute(text("SELECT cf_news_audience(:a, CAST(:r AS uuid[]))"),
                                          {"a": post.audience, "r": list(rudel)}).scalars(), key=str)
    ctx.cache["news"] = (post, members)
    return ctx.cache["news"]


def news_new(ctx: Ctx) -> Iterable[Notice]:
    post, members = _news(ctx)
    if post is None or post.important:
        return
    for m in members:
        snippet = _snippet(plain_text(post.body))
        yield Notice(m, f"Neuigkeit: {post.title}", f"{post.author}: {snippet}" if snippet else f"von {post.author}",
                     f"/neuigkeiten/{post.id}")


def news_important(ctx: Ctx) -> Iterable[Notice]:
    """„Wichtig“: Mail an alle in der Zielgruppe (die Regel erzwingt sie); der Text steht vollständig in der Mail."""
    post, members = _news(ctx)
    if post is None or not post.important:
        return
    for m in members:
        yield Notice(m, f"Wichtig: {post.title}", plain_text(post.body)[:1000] or None, f"/neuigkeiten/{post.id}")
