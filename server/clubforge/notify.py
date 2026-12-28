"""Consumer `notifications` und Erinnerungsjob (SPEC.md F-NOT-01…05, SPEC-v2 § 4.6).

Aus einem Ereignis der Outbox werden über die Regel-Matrix (`notify_rules`) Glocken-Einträge (`notification`) und
Zustellaufträge (`notification_delivery`) für Push und Mail. Versendet wird hier nichts. Alle IDs sind deterministisch:
Erneutes Abspielen der Outbox erzeugt keine Dubletten.
"""

import json
import logging
from dataclasses import replace
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import Connection, text

from . import club_config, meeting
from .chats import news_chat_id
from .db import engine
from .i18n import member_locale, t
from .ids import stable
from .notify_model import Notice, Pref, Quiet, Rule, decide, fmt_when
from .notify_recipients import Ctx
from .notify_rules import BY_EVENT, BY_KEY

log = logging.getLogger("clubforge.notify")



def _context(conn: Connection, ids: list[UUID], key: str) -> tuple[set[UUID], dict[UUID, Pref], dict[UUID, Quiet]]:
    # nie angemeldet und „keine Mails vor der ersten Anmeldung“: gar keine Benachrichtigung (auch keine Glocke, die sich
    # sonst bis zur ersten Anmeldung stapelt)
    active = {r[0] for r in conn.execute(text("""SELECT id FROM member WHERE id = ANY(:i) AND status = 'active'
                                                 AND app_deletion_at IS NULL
                                                 AND (first_login_at IS NOT NULL OR NOT :quiet)"""),
                                         {"i": ids, "quiet": club_config.no_mail_until_login(conn)})}
    prefs = {r.member_id: Pref(r.push, r.mail, r.bell) for r in conn.execute(
        text("SELECT member_id, push, mail, bell FROM notification_pref WHERE member_id = ANY(:i) AND event_type = :k"),
        {"i": ids, "k": key})}
    quiet = {r.member_id: Quiet(r.quiet_enabled, r.quiet_from, r.quiet_to) for r in conn.execute(
        text("SELECT member_id, quiet_enabled, quiet_from, quiet_to FROM member_setting WHERE member_id = ANY(:i)"),
        {"i": ids})}
    return active, prefs, quiet


def _bell(conn: Connection, source: UUID, rule: Rule, n: Notice) -> tuple[UUID, bool]:
    """Glocken-Eintrag anlegen; Rückgabe: ID und ob die Zeile neu ist bzw. geändert wurde."""
    if n.bundle:
        nid = stable("notification", "bundle", n.bundle, n.member_id)
        # Ein Eintrag je Schlüssel: ändert sich der Text (neue Reaktion, Wartung verschoben), wird er wieder ungelesen
        # und rückt nach oben
        res = conn.execute(
            text("""INSERT INTO notification (id, member_id, type, title, body, target_url, message_id, read_at)
                    VALUES (:id, :m, :t, :ti, :b, :u, :msg, CASE WHEN :read THEN now() END)
                    ON CONFLICT (id) DO UPDATE SET title = excluded.title, body = excluded.body,
                      read_at = excluded.read_at, created_at = now(), updated_at = now(), in_window = true
                    WHERE (notification.title, notification.body) IS DISTINCT FROM (excluded.title, excluded.body)"""),
            {"id": nid, "m": n.member_id, "t": rule.key, "ti": n.title, "b": n.body, "u": n.url, "msg": n.message_id,
             "read": n.read})
        return nid, res.rowcount > 0
    # Dieselbe Formel wie vor der Regel-Matrix: schon verteilte Ereignisse erzeugen beim Abspielen keine Dubletten.
    # Ein Ereignis ergibt je Person höchstens einen Eintrag (Erwähnung und Abonnement schließen sich aus).
    nid = stable("notification", source, n.member_id)
    res = conn.execute(
        text("""INSERT INTO notification (id, member_id, type, title, body, target_url, message_id, read_at)
                VALUES (:id, :m, :t, :ti, :b, :u, :msg, CASE WHEN :read THEN now() END)
                ON CONFLICT (id) DO NOTHING"""),
        {"id": nid, "m": n.member_id, "t": rule.key, "ti": n.title, "b": n.body, "u": n.url, "msg": n.message_id,
         "read": n.read})
    return nid, res.rowcount > 0


def deliver(conn: Connection, source: UUID, rule: Rule, notices: list[Notice], now: datetime,
            actor_id: UUID | None = None) -> int:
    """Eine Regel für mehrere Personen anwenden. `source` macht die IDs deterministisch (Ereignis-ID bzw. Schlüssel
    der Erinnerung). Gemeinsame Regeln für alle Zeilen der Matrix: Urheber:in selbst nie (außer bei Regeln mit
    `to_actor`, dort gibt der Verteiler keine `actor_id` mit), nur aktive Mitglieder (Ausgetretene bekommen nichts).
    Gibt die Zahl der Glocken-Einträge und Aufträge zurück, die neu entstanden sind."""
    notices = [n for n in notices if n.member_id != actor_id]
    if not notices:
        return 0
    active, prefs, quiet = _context(conn, sorted({n.member_id for n in notices}, key=str), rule.key)
    if club := club_config.rule_channels(club_config.load(conn), rule.key):  # Standard des Vereins (Admin-Bereich)
        rule = replace(rule, **club)
    created = 0
    for n in notices:
        if n.member_id not in active:
            continue
        plan = decide(rule, n, prefs.get(n.member_id), quiet.get(n.member_id), now)
        bell_id, fresh = _bell(conn, source, rule, n) if plan.bell else (None, False)
        for d in plan.deliveries:
            res = conn.execute(
                text("""INSERT INTO notification_delivery
                          (id, member_id, notification_id, rule_key, channel, priority, status, reason, not_before,
                           title, body, target_url, message_id, conversation_id, tag, only_if_unread,
                           bundle_title, command_id, plugin_id, plugin_to, details)
                        VALUES (:id, :m, :nid, :k, :ch, :pr, :st, :re, :nb, :ti, :b, :u, :msg, :conv, :tag, :unread,
                                :bt, :cmd, :plugin, :pto, CAST(:det AS jsonb))
                        ON CONFLICT (id) DO NOTHING"""),
                {"id": stable("delivery", source, n.member_id, rule.key, d.channel), "m": n.member_id, "nid": bell_id,
                 "k": rule.key, "ch": d.channel, "pr": n.priority, "st": d.status, "re": d.reason, "nb": d.not_before,
                 "ti": n.title,
                 "b": None if n.no_preview else (n.mail_body if d.channel == "mail" and n.mail_body else n.body),
                 "u": n.url, "msg": n.message_id, "conv": n.conversation_id, "tag": n.tag,
                 "unread": rule.only_if_unread and d.channel == "mail",
                 "bt": n.bundle_title, "cmd": n.command_id, "plugin": n.plugin_id, "pto": n.plugin_to,
                 "det": json.dumps(n.details, ensure_ascii=False) if n.details and d.channel == "mail" else None})
            created += res.rowcount
        created += fresh
    return created


def subscribe_new_topic(conn: Connection, ev) -> None:
    """F-NOT-02 AK3: Wer für das Rudel „neue Themen abonnieren“ gewählt hat, bekommt das neue Thema als abonniert."""
    conn.execute(
        text("""UPDATE conversation_participant cp SET notify_level = 'all', updated_at = now()
                FROM rudel_notification_pref p
                WHERE cp.conversation_id = :c AND cp.notify_level IS NULL AND p.rudel_id = :r
                  AND p.member_id = cp.member_id AND p.subscribe_new_topics"""),
        {"c": ev.aggregate_id, "r": UUID(str(ev.payload["rudel_id"]))})


def remove_news_notices(conn: Connection, ev) -> None:
    """Gelöschte Neuigkeit: Glocken-Einträge zur Neuigkeit und zu ihren Kommentaren weg, offene Zustellungen verworfen
    (wie bei abgelaufenen Nachrichten). Bis der Worker hier ist, verwirft `delivery._precheck` sie ebenso."""
    urls = [f"/news/{ev.aggregate_id}", f"/chats/{news_chat_id(ev.aggregate_id)}"]
    conn.execute(text("DELETE FROM notification WHERE target_url = ANY(:u)"), {"u": urls})
    conn.execute(text("""UPDATE notification_delivery SET status = 'suppressed', reason = 'news_deleted', body = NULL,
                           updated_at = now()
                         WHERE target_url = ANY(:u) AND status = 'pending'"""), {"u": urls})


def notifications(conn: Connection, ev, now: datetime | None = None) -> None:
    """Consumer: ein Ereignis der Outbox durch die Regel-Matrix schicken. `now` nur für Tests."""
    now = now or datetime.now(UTC)
    if ev.type == "TopicCreated":
        subscribe_new_topic(conn, ev)
    elif ev.type == "NewsDeleted" or (ev.type == "ContentModerated" and ev.aggregate_type == "news_post"):
        remove_news_notices(conn, ev)  # auch: von der Moderation zurückgezogen (F-CHAT-08)
    rules = BY_EVENT.get(ev.type)
    if not rules:
        return
    ctx = Ctx(conn, ev, now)
    actor = getattr(ev, "actor_id", None)
    for rule in rules:
        deliver(conn, ev.id, rule, list(rule.recipients(ctx)), now, None if rule.to_actor else actor)


# ---------------------------------------------------------------- Erinnerungen (F-NOT-05)


def create_reminders(conn: Connection, now: datetime, only: list[UUID] | None = None) -> int:
    """AK1: Push-Auftrag vor Terminen mit eigener Zusage „dabei“ (Vorlauf je Event einstellbar, Standard 2 h, 0 = aus).
    AK2: 24 h vor einem Termin mit Mindestteilnehmerzahl eine Info an die Verantwortlichen, wenn sie nicht erreicht ist
    (Glocke und Push). Idempotent: die IDs hängen an Termin, Person und Beginn. Eine Verschiebung erinnert neu.

    Wer erst nach dem Erinnerungszeitpunkt zugesagt hat, bekommt keine nachträgliche Erinnerung. `only` beschränkt auf
    bestimmte Termine (Tests)."""
    n = 0
    scope = [] if only is None else only
    rule = BY_KEY["reminder"]
    rows = conn.execute(
        text("""SELECT c.member_id, o.id AS occ, o.start_at,
                       coalesce(o.title_override, e.title) AS title,
                       coalesce(o.location_override, e.location) AS location,
                       coalesce(o.meeting_override, e.meeting) AS meeting
                FROM commitment c JOIN occurrence o ON o.id = c.occurrence_id JOIN event e ON e.id = o.event_id
                LEFT JOIN event_notification_pref p ON p.member_id = c.member_id AND p.event_id = e.id
                CROSS JOIN LATERAL (SELECT coalesce(p.reminder_min, :d) AS lead) l
                WHERE c.status = 'going' AND o.cancelled_at IS NULL AND e.deleted_at IS NULL
                  AND o.start_at > :now AND o.start_at <= :now + interval '48 hours' AND l.lead > 0
                  AND (:all OR o.id = ANY(:only))
                  AND o.start_at - make_interval(mins => l.lead) <= :now
                  AND c.updated_at <= o.start_at - make_interval(mins => l.lead)
                ORDER BY o.start_at, c.member_id"""),
        {"now": now, "d": club_config.reminder_min(club_config.load(conn)), "all": only is None, "only": scope}).all()
    for r in rows:
        loc = member_locale(conn, r.member_id)
        place = meeting.label(r.meeting, r.location)
        body = fmt_when(r.start_at, loc) + (f" · {place}" if place else "")
        notice = Notice(r.member_id, t(loc, "notify.reminder", "Erinnerung: {title}", title=r.title), body,
                        f"/events/{r.occ}", starts_at=r.start_at)
        n += deliver(conn, stable("reminder", r.occ, r.member_id, r.start_at.isoformat()), rule, [notice], now)
    rule = BY_KEY["min_participants"]
    rows = conn.execute(
        text("""SELECT o.id AS occ, o.event_id, o.start_at, e.min_participants AS need,
                       coalesce(o.title_override, e.title) AS title,
                       -- wie Belegung und Limit: Gäste zählen mit (cf_occurrence_counts, Migration 0020)
                       (SELECT k.going + k.guests FROM cf_occurrence_counts(o.id) k) AS going
                FROM occurrence o JOIN event e ON e.id = o.event_id
                WHERE e.min_participants IS NOT NULL AND o.cancelled_at IS NULL AND e.deleted_at IS NULL
                  AND o.start_at > :now AND o.start_at <= :now + interval '24 hours'
                  AND (:all OR o.id = ANY(:only))
                ORDER BY o.start_at"""), {"now": now, "all": only is None, "only": scope}).all()
    for r in rows:
        if r.going >= r.need:
            continue
        who = conn.execute(
            text("""SELECT member_id FROM event_responsible WHERE event_id = :e
                    UNION SELECT member_id FROM occurrence_responsible WHERE occurrence_id = :o"""),
            {"e": r.event_id, "o": r.occ}).scalars().all()
        notices = []
        for m in sorted(who, key=str):
            loc = member_locale(conn, m)
            body = t(loc, "notify.min_body",
                     "{title}, {when}: {going} von {need} Zusagen, es fehlen noch {missing}.",
                     title=r.title, when=fmt_when(r.start_at, loc), going=r.going, need=r.need,
                     missing=r.need - r.going)
            notices.append(Notice(m, t(loc, "notify.min_title", "Mindestteilnehmerzahl nicht erreicht"), body,
                                  f"/events/{r.occ}", starts_at=r.start_at))
        n += deliver(conn, stable("min_participants", r.occ, r.start_at.isoformat()), rule, notices, now)
    return n


def reminders_once(now: datetime | None = None) -> int:
    with engine.begin() as conn:
        n = create_reminders(conn, now or datetime.now(UTC))
    if n:
        log.info("%d Erinnerungen angelegt", n)
    return n
