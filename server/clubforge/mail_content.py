"""Inhalt der Benachrichtigungs-Mails: aus einem Zustellauftrag wird `mail_look.Content`.

Termin, Nachricht und Neuigkeit werden beim Versand nachgeschlagen, damit Tag, Uhrzeit und Ort stimmen. Was dann nicht
mehr zu erfahren ist (die alte Zeit, der alte Ort), steht im Auftrag (`details`, Migration 0112). Einen Termin, den die
Person inzwischen nicht mehr sieht, schlägt niemand nach: Dann bleibt es bei Titel und Text des Auftrags, wie bei allen
übrigen Regeln.
"""

from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import Connection, text

from . import markdown, meeting
from .i18n import t
from .mail_look import Content, clock, day, event, one_line, para, person, row, say, warning
from .notify_model import TZ, fmt_when

NEWS_MAX = 10_000


def compose(conn: Connection, d: Any, locale: str | None) -> Content | None:
    """Inhalt für den Auftrag `d` oder None (dann gelten Titel und Text)."""
    details = d.details or {}
    if d.rule_key == "mention" and d.message_id is not None:
        return _mention(conn, d, details, locale)
    if d.rule_key == "news_important":
        return _news(conn, d, locale)
    if d.rule_key in ("identity_changed", "personal_key_created", "assistant_connected"):
        return _account(d, details, locale)
    occ = _occurrence(conn, d)
    if occ is None:
        return None
    build = {"occurrence_changed": _changed, "occurrence_cancelled": _cancelled, "waitlist_promoted": _promoted}
    return build.get(d.rule_key, _about)(conn, d, occ, details, locale)


def _id(url: str | None, prefix: str) -> UUID | None:
    if not url or not url.startswith(prefix):
        return None
    try:
        return UUID(url.removeprefix(prefix))
    except ValueError:
        return None


# ---------------------------------------------------------------- Termine


def _occurrence(conn: Connection, d: Any) -> Any:
    oid = _id(d.target_url, "/events/")
    if oid is None:
        return None
    # Der Worker umgeht RLS: Sichtbarkeit mit denselben Funktionen wie in digest.collect
    conn.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(d.member_id)})
    try:
        o = conn.execute(text("""
            SELECT o.id, o.start_at, o.cancelled_at, o.cancel_reason, coalesce(o.title_override, e.title) AS title,
                   coalesce(o.location_override, e.location) AS location,
                   coalesce(o.meeting_override, e.meeting) AS meeting,
                   coalesce(o.capacity_override, e.capacity) AS capacity, s.going + s.guests AS taken,
                   (SELECT c.status FROM commitment c WHERE c.occurrence_id = o.id AND c.member_id = :m) AS answer
            FROM occurrence o JOIN event e ON e.id = o.event_id AND e.deleted_at IS NULL
            LEFT JOIN occurrence_stats s ON s.id = o.id
            WHERE o.id = :o AND o.id = ANY (ARRAY(SELECT cf_visible_occurrence_ids()))"""),
            {"o": oid, "m": d.member_id}).one_or_none()
    finally:
        conn.execute(text("SELECT set_config('app.member_id', '', true)"))
    return o


def _place(occ: Any) -> str | None:
    return meeting.label(occ.meeting, occ.location)


def _when_where(occ: Any, locale: str | None) -> dict | None:
    return row(", ".join(x for x in (clock(occ.start_at, locale), _place(occ)) if x))


def _changed(conn: Connection, d: Any, occ: Any, details: dict, locale: str | None) -> Content:
    old = details.get("old") or {}
    place, was_place = _place(occ), old.get("place")
    was = datetime.fromisoformat(old["start"]) if old.get("start") else None
    moved = was is not None and was != occ.start_at
    other_day = moved and was.astimezone(TZ).date() != occ.start_at.astimezone(TZ).date()
    elsewhere = "place" in old and was_place != place
    if moved and elsewhere:
        heading = t(locale, "mail.changed_both", "Neue Zeit und neuer Ort")
    elif moved:
        heading = t(locale, "mail.changed_time", "Neue Zeit")
    elif elsewhere:
        heading = t(locale, "mail.changed_place", "Neuer Ort") if place else t(locale, "mail.changed_no_place",
                                                                               "Der Ort steht noch nicht fest")
    else:
        heading = d.title
    if other_day:
        time_row = row(f"{day(occ.start_at, locale)}, {clock(occ.start_at, locale)}",
                       f"{day(was, locale)}, {clock(was, locale, unit=False)}")
    else:
        time_row = row(clock(occ.start_at, locale), clock(was, locale, unit=False) if moved else None)
    place_row = row(place, was_place if elsewhere else None, strong=elsewhere)
    blocks = [event(occ.start_at, occ.title, [time_row, place_row], locale)]
    if (n := details.get("count", 1)) > 1:
        many = say(locale, "mail.changed_series", "Der neue Ort gilt für alle {n} {event.other} ab diesem Tag.")
        blocks.append(para(many.replace("{n}", str(n))))
    keep = {"going": t(locale, "mail.keep_going", "Deine Zusage gilt weiter. Passt es nicht mehr, sag bitte in der App "
                       "ab."),
            "maybe": t(locale, "mail.keep_maybe", "Deine Antwort „Vielleicht“ gilt weiter. Du kannst sie in der App "
                       "ändern."),
            "waitlist": t(locale, "mail.keep_waitlist", "Du bleibst auf der Warteliste.")}.get(occ.answer)
    if keep:
        blocks.append(para(keep))
    subject = t(locale, "mail.changed_subject", "Geändert: {title}, {when}", title=one_line(occ.title, 70),
                when=f"{day(occ.start_at, locale)}, {clock(occ.start_at, locale, unit=False)}")
    return Content(subject, heading, blocks, preheader=f"{heading}: " + ", ".join(
        x for x in (day(occ.start_at, locale), clock(occ.start_at, locale), place) if x))


def _cancelled(conn: Connection, d: Any, occ: Any, details: dict, locale: str | None) -> Content:
    title = one_line(occ.title, 120)
    heading = t(locale, "mail.cancelled_heading", "{title} fällt aus", title=title)
    reason = row(occ.cancel_reason, label=t(locale, "mail.reason", "Grund:"), strong=True)
    blocks = [event(occ.start_at, title, [_when_where(occ, locale), reason], locale, off=True)]
    if conn.execute(text("SELECT 1 FROM ride WHERE occurrence_id = :o AND driver_id = :m AND status <> 'cancelled'"),
                    {"o": occ.id, "m": d.member_id}).first():
        blocks.append(para(t(locale, "mail.cancelled_ride", "Auch deine Mitfahrt ist abgesagt. Wer bei dir mitfahren "
                             "wollte, weiß Bescheid.")))
    subject = t(locale, "mail.cancelled_subject", "Fällt aus: {title}, {when}", title=one_line(occ.title, 80),
                when=day(occ.start_at, locale))
    return Content(subject, heading, blocks, preheader=occ.cancel_reason or heading)


def _promoted(conn: Connection, d: Any, occ: Any, details: dict, locale: str | None) -> Content:
    full = occ.capacity and occ.taken is not None and occ.taken >= occ.capacity
    note = row(t(locale, "mail.promoted_full", "Alle {n} Plätze belegt", n=occ.capacity), strong=True) if full else None
    subject = t(locale, "mail.promoted_subject", "Du bist dabei: {title}, {when}", title=one_line(occ.title, 80),
                when=day(occ.start_at, locale))
    return Content(subject, t(locale, "mail.promoted_heading", "Ein Platz ist frei: Du bist dabei"),
                   [event(occ.start_at, occ.title, [_when_where(occ, locale), note], locale)],
                   after=t(locale, "mail.promoted_after", "Kannst du doch nicht? Sag früh ab, dann rückt die nächste "
                           "Person nach."),
                   preheader=", ".join(x for x in (day(occ.start_at, locale), clock(occ.start_at, locale),
                                                   _place(occ)) if x))


def _about(conn: Connection, d: Any, occ: Any, details: dict, locale: str | None) -> Content:
    """Übrige Regeln zu einem Termin: Überschrift und Text des Auftrags, dazu das Kalenderblatt. Was dort schon steht
    (Titel und Zeit am Anfang des Textes), fällt im Text weg."""
    when = fmt_when(occ.start_at, locale)
    body = (d.body or "").strip()
    for head in (f"{occ.title}, {when}", occ.title, when):
        if body == head:
            body = ""
        elif body.startswith(head + ": "):
            body = body[len(head) + 2:]
            break
    heading = d.title.removesuffix(f": {occ.title}")
    date = day(occ.start_at, locale)
    subject = f"{one_line(heading, 60)}: {one_line(occ.title, 60)}, {date}"
    off = occ.cancelled_at is not None
    return Content(subject, heading, [event(occ.start_at, occ.title, [_when_where(occ, locale)], locale, off=off),
                                      *([para(body)] if body else [])], preheader=body or date)


# ---------------------------------------------------------------- Chat und Neuigkeiten


def _mention(conn: Connection, d: Any, details: dict, locale: str | None) -> Content | None:
    m = conn.execute(text("""
        SELECT m.created_at, coalesce(a.display_name, m.source_name) AS author, c.kind, c.subject,
               r.name AS rudel_name, np.title AS news_title, coalesce(o.title_override, e.title) AS event_title
        FROM message m JOIN conversation c ON c.id = m.conversation_id
        LEFT JOIN member a ON a.id = m.author_id
        LEFT JOIN rudel r ON r.id = c.rudel_id
        LEFT JOIN ride rd ON rd.id = c.ride_id
        LEFT JOIN occurrence o ON o.id = coalesce(c.occurrence_id, rd.occurrence_id)
        LEFT JOIN event e ON e.id = o.event_id
        LEFT JOIN news_post np ON np.id = c.news_post_id
        WHERE m.id = :m"""), {"m": d.message_id}).one_or_none()
    if m is None or not m.author:
        return None
    where = m.subject if m.kind in ("topic", "dm") else m.event_title or m.news_title or m.rudel_name
    at = f"{day(m.created_at, locale, weekday=False)}, {clock(m.created_at, locale)}"
    sub = t(locale, "mail.said_in", "in {where}, {at}", where=one_line(where, 80), at=at) if where else at
    subject = d.title
    if where:
        names = {"author": one_line(m.author, 40), "where": one_line(where, 45)}
        subject = (t(locale, "mail.replied_subject", "{author} hat dir in „{where}“ geantwortet", **names)
                   if details.get("reply") else
                   t(locale, "mail.mentioned_subject", "{author} hat dich in „{where}“ erwähnt", **names))
    # Ohne Text: Unterhaltung mit selbstlöschenden Nachrichten (`no_preview`)
    quote = {"kind": "quote", "text": d.body} if d.body else para(
        t(locale, "mail.no_preview", "Der Text steht nur in der App, weil Nachrichten dort nach einer Frist "
          "verschwinden."))
    return Content(subject, d.title, [person(m.author, sub), quote],
                   button=t(locale, "mail.reply", "Im Chat antworten") if m.kind != "news" else None,
                   preheader=d.body or sub)


def _news(conn: Connection, d: Any, locale: str | None) -> Content | None:
    nid = _id(d.target_url, "/news/")
    n = nid and conn.execute(text("""
        SELECT n.title, n.body, n.published_at, a.display_name AS author,
               (SELECT r.name FROM member_role mr JOIN club_role r ON r.id = mr.club_role_id
                WHERE mr.member_id = n.author_id AND r.show_in_profile ORDER BY r.sort, r.name LIMIT 1) AS role
        FROM news_post n JOIN member a ON a.id = n.author_id WHERE n.id = :n AND n.published"""),
        {"n": nid}).one_or_none()
    if not n:
        return None
    src = n.body or ""
    long = len(src) > NEWS_MAX
    src = src[:NEWS_MAX]
    plain = markdown.to_plain(src)
    blocks: list[dict[str, Any]] = [
        person(n.author, ", ".join(x for x in (n.role, day(n.published_at, locale, weekday=False)) if x))]
    if plain:
        blocks.append({"kind": "rich", "html": markdown.to_html(src, heading_offset=1), "text": plain})
    if long:
        blocks.append(para(t(locale, "mail.news_more", "Der Text geht in der App weiter."), soft=True))
    return Content(d.title, one_line(n.title, 200),
                   [{"kind": "tag", "text": t(locale, "mail.important", "Wichtig")}, *blocks], preheader=plain)


# ---------------------------------------------------------------- Eigenes Konto


def _account(d: Any, details: dict, locale: str | None) -> Content:
    at = t(locale, "mail.happened", "Das war am {day} um {time}.", day=day(d.created_at, locale, weekday=False),
           time=clock(d.created_at, locale))
    first, *rest = warning(details.get("text") or d.body or "", locale)
    blocks = [first, para(at, soft=True), *rest] if first["kind"] == "text" else [para(at), first, *rest]
    button = {"/profile/sign-in": t(locale, "mail.check_sign_in", "Anmeldewege prüfen"),
              "/profile/programs": t(locale, "mail.check_access", "Zugriffe prüfen"),
              "/profile/apps": t(locale, "mail.check_access", "Zugriffe prüfen")}.get(d.target_url)
    return Content(details.get("subject") or d.title, details.get("heading") or d.title, blocks, button=button)
