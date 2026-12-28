"""Mail-Digest (SPEC.md F-NOT-01, F-NOT-03, § 5 Spalte „D“): die Zusammenfassung per Mail, täglich oder wöchentlich am
Montag zwischen 07:00 und 08:00 (Europe/Berlin; Inhalt mit Stand 07:00),
je Person einstellbar (`member_setting.digest`, Standard wöchentlich).

Der Worker-Job `digest_once` legt je Person und Zeitraum genau einen Auftrag in `notification_delivery` an (Regel
`digest`, `tag` = Zeitraum, ID `stable("digest", Person, Zeitraum)`); verschickt wird wie jede andere Mail
(`delivery._send_mail`), mit Wiederholung und Vorprüfung (inaktiv, App-Sperre). Der Inhalt wird beim Anlegen
berechnet und steht als JSON im Auftrag. Ein leerer Digest wird nicht verschickt: Der Auftrag entsteht trotzdem, als
`suppressed` mit Grund `empty`, damit der Zeitraum erledigt ist.

Inhalt, jeweils nur, was die Person sieht: Der Worker umgeht RLS, deshalb setzt `collect` `app.member_id` und prüft mit
denselben Ausdrücken wie die RLS (`cf_visible_occurrence_ids`, `cf_visible_event_ids`, `cf_my_conversation_ids` und
`participant_ids` der Nachricht, also auch Lesegrenzen in Fahrt-Chats):
- meine Termine der nächsten 7 Tage mit Zusage-Status und Termine meiner Rudel ohne Antwort;
- neue Termine in meinen Rudeln, Neuigkeiten, neue Mitfahrten zu Terminen mit meiner Zusage (im Zeitraum);
- offene Umfragen ohne meine Stimme (in Unterhaltungen mit selbstlöschenden Nachrichten nur „Umfrage“);
- ungelesene Nachrichten des Zeitraums je Unterhaltung, auch Direktnachrichten, Event- und Fahrt-Chats; ohne Lesestand
  ist alles neu wie in der Chat-Liste, Kommentare zu Neuigkeiten nur, wenn die Person ihnen folgt (Zahl und erste
  Zeile der neuesten; in Unterhaltungen mit selbstlöschenden Nachrichten ohne Text; stummgeschaltete, Nachrichten
  blockierter Personen, gemeldete in Prüfung und selbst gemeldete nicht).
Ausgeschaltete Module (Verwaltung › Module) fehlen: Neuigkeiten samt Kommentaren, Mitfahrten samt Fahrt-Chats, Umfragen
(auch als ungelesene Nachricht) und Direktnachrichten (`club_config.CONVERSATION_MODULE`).
Ruhezeiten gelten für Mails nicht. Nachholen nach einem Ausfall nur innerhalb von 24 Stunden nach dem Zeitpunkt.
Angelegt wird in Stücken (`CHUNK` Personen je Transaktion). Nach dem Versand leert `housekeeping` den Inhalt, nach
30 Tagen löscht es den Auftrag.
"""

import json
import logging
import re
from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy import Connection, text

from . import club_config, meeting
from .db import engine
from .i18n import member_locale, t
from .ids import stable
from .mail_look import MONTHS, day, lang
from .markdown import to_plain
from .notify_model import TZ, fmt_when

log = logging.getLogger("clubforge.digest")

RULE_KEY = "digest"
LABEL = "Mail-Zusammenfassung"
FREQUENCIES = ("off", "daily", "weekly")
DEFAULT = "weekly"
SEND_AT = 7  # Uhr, Vereinszeit
CATCH_UP = timedelta(hours=24)
# Nicht alle auf einmal: Mailanbieter bremsen oder sperren Stöße, und alle öffnen die App sonst im selben Moment
SPREAD = timedelta(hours=1)
LIMIT = 10
CHUNK = 200  # Personen je Transaktion
KEEP = timedelta(days=30)  # Aufträge danach löschen

# Wie die RLS von `message`/`poll` für die Person in `app.member_id` (siehe collect); dazu nur unbeanstandete
# Nachrichten und keine, die die Person selbst gemeldet hat und die noch offen sind
VISIBLE_MESSAGE = """{m}.conversation_id = ANY (ARRAY(SELECT cf_my_conversation_ids()))
          AND ({m}.participant_ids = '[]' OR {m}.participant_ids ? CAST(:m AS text))
          AND {m}.moderation_state = 'none'
          AND NOT EXISTS (SELECT 1 FROM report rp WHERE rp.target_type = 'message' AND rp.target_id = {m}.id
                          AND rp.reporter_id = :m AND rp.status IN ('open', 'escalated'))"""
STATUS_TEXT = {"going": "Dabei", "maybe": "Vielleicht", "waitlist": "Warteliste"}


def _shown(value: object) -> str:
    """Wie ein f-String: None wird zu „None“."""
    return "None" if value is None else str(value)


def _locale(conn: Connection, member_id: UUID) -> str:
    """member_setting ist Stream `me`: die Person muss in der Transaktion gesetzt sein."""
    conn.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(member_id)})
    return member_locale(conn, member_id)


def _commitment(row, locale: str | None) -> str:
    if row.cancelled_at:
        return t(locale, "digest.cancelled", "Abgesagt")
    if row.status == "waitlist" and row.waitlist_pos:
        return t(locale, "digest.waitlist_pos", "Warteliste {pos}", pos=row.waitlist_pos)
    if row.status == "going":
        return t(locale, "digest.going", STATUS_TEXT["going"])
    if row.status == "maybe":
        return t(locale, "digest.maybe", STATUS_TEXT["maybe"])
    if row.status == "waitlist":
        return t(locale, "digest.waitlist", STATUS_TEXT["waitlist"])
    return t(locale, "digest.none", "Noch keine Antwort")


def period(freq: str, now: datetime) -> tuple[str, datetime, datetime] | None:
    """Fälliger Zeitraum (Schlüssel, Beginn, Ende) zu `now`, oder None. Ende ist der Versandzeitpunkt."""
    local = now.astimezone(TZ)
    end = local.replace(hour=SEND_AT, minute=0, second=0, microsecond=0)
    if freq == "daily":
        if local < end:
            end -= timedelta(days=1)
        key, start = f"daily:{end.date().isoformat()}", end - timedelta(days=1)
    elif freq == "weekly":
        end -= timedelta(days=end.weekday())
        if local < end:
            end -= timedelta(days=7)
        year, week, _ = end.isocalendar()
        key, start = f"weekly:{year}-W{week:02d}", end - timedelta(days=7)
    else:
        return None
    if local - end > CATCH_UP:
        return None
    return key, start.astimezone(UTC), end.astimezone(UTC)


def _line(s: str | None, n: int = 120, *, chat: bool = False) -> str | None:
    if not s:
        return None
    first = next((x for x in to_plain(s, chat=chat).splitlines() if x.strip()), "")
    first = re.sub(r"\s+", " ", first).strip()
    return first if len(first) <= n else first[: n - 1].rstrip() + "…"


def collect(conn: Connection, m: UUID, start: datetime, end: datetime) -> dict[str, list[dict]]:
    """Abschnitte des Digests für Person `m` und Zeitraum [start, end); leere Abschnitte fehlen."""
    on = club_config.modules(club_config.load(conn))
    # Unterhaltungen ausgeschalteter Module (Direktnachrichten, Kommentare, Fahrt-Chats) fehlen ganz
    off = [kind for kind, module in club_config.CONVERSATION_MODULE.items() if not on[module]]
    p = {"m": m, "s": start, "e": end, "n": LIMIT, "off": off, "polls": on["polls"]}
    out: dict[str, list[dict]] = {}
    # Sichtbarkeit wie in der App: die RLS-Funktionen lesen die Person aus `app.member_id` (nur in dieser Transaktion)
    try:
        _collect(conn, p, out, on, _locale(conn, m))
    finally:
        conn.execute(text("SELECT set_config('app.member_id', '', true)"))
    return {k: v for k, v in out.items() if v}


def _collect(conn: Connection, p: dict, out: dict[str, list[dict]], on: dict[str, bool],
             locale: str | None) -> None:

    upcoming = conn.execute(text("""
        SELECT o.id, coalesce(o.title_override, e.title) AS title, o.start_at, o.cancelled_at, c.status,
               c.waitlist_pos, coalesce(o.location_override, e.location) AS location,
               coalesce(o.meeting_override, e.meeting) AS meeting
        FROM occurrence o JOIN event e ON e.id = o.event_id
        LEFT JOIN commitment c ON c.occurrence_id = o.id AND c.member_id = :m
        WHERE o.start_at >= :e AND o.start_at < :e + interval '7 days' AND e.deleted_at IS NULL
          AND (c.status IN ('going', 'maybe', 'waitlist')
               OR (c.id IS NULL AND o.cancelled_at IS NULL AND EXISTS (
                     SELECT 1 FROM event_rudel er JOIN rudel_membership rm ON rm.rudel_id = er.rudel_id
                     WHERE er.event_id = e.id AND rm.member_id = :m)))
          AND o.id = ANY (ARRAY(SELECT cf_visible_occurrence_ids()))
        ORDER BY o.start_at LIMIT :n"""), p).all()
    out["upcoming"] = [{
        "title": r.title, "when": fmt_when(r.start_at, locale), "url": f"/events/{r.id}",
        "status": _commitment(r, locale),
        "open": r.status is None, "going": r.status == "going" and r.cancelled_at is None,
        "off": r.cancelled_at is not None, "at": r.start_at.isoformat(), "place": meeting.label(r.meeting, r.location),
    } for r in upcoming]

    events = conn.execute(text("""
        SELECT e.id, e.title, nxt.id AS occ, nxt.start_at
        FROM event e
        JOIN LATERAL (SELECT o.id, o.start_at FROM occurrence o WHERE o.event_id = e.id AND o.start_at >= :e
                      AND o.cancelled_at IS NULL ORDER BY o.start_at LIMIT 1) nxt ON true
        WHERE e.created_at >= :s AND e.created_at < :e AND e.deleted_at IS NULL AND e.series_parent_id IS NULL
          AND e.created_by IS DISTINCT FROM :m
          AND EXISTS (SELECT 1 FROM event_rudel er JOIN rudel_membership rm ON rm.rudel_id = er.rudel_id
                      WHERE er.event_id = e.id AND rm.member_id = :m)
          AND e.id = ANY (ARRAY(SELECT cf_visible_event_ids()))
        ORDER BY nxt.start_at LIMIT :n"""), p).all()
    out["new_events"] = [{"title": r.title, "when": fmt_when(r.start_at, locale), "url": f"/events/{r.occ}",
                          "at": r.start_at.isoformat()}
                         for r in events]

    news = [] if not on["news"] else conn.execute(text("""
        SELECT n.id, n.title, n.body, a.display_name AS author
        FROM news_post n JOIN member a ON a.id = n.author_id
        WHERE n.published AND n.published_at >= :s AND n.published_at < :e AND n.author_id <> :m
          AND (n.audience = 'club' OR EXISTS (
                 SELECT 1 FROM news_post_rudel nr JOIN rudel_membership rm ON rm.rudel_id = nr.rudel_id
                 WHERE nr.news_post_id = n.id AND rm.member_id = :m))
          AND (n.important OR NOT EXISTS (SELECT 1 FROM member_block b
                                          WHERE b.member_id = :m AND b.blocked_member_id = n.author_id))
        ORDER BY n.published_at DESC LIMIT :n"""), p).all()
    out["news"] = [{"title": r.title, "text": _line(r.body), "author": r.author, "url": f"/news/{r.id}"}
                   for r in news]

    rides = [] if not on["rides"] else conn.execute(text("""
        SELECT r.occurrence_id, coalesce(o.title_override, e.title) AS title, r.depart_at, d.display_name AS driver,
               r.seats - r.taken AS free
        FROM ride r JOIN occurrence o ON o.id = r.occurrence_id JOIN event e ON e.id = o.event_id
        JOIN member d ON d.id = r.driver_id
        JOIN commitment c ON c.occurrence_id = r.occurrence_id AND c.member_id = :m AND c.status = 'going'
        WHERE r.created_at >= :s AND r.created_at < :e AND r.status = 'active' AND r.driver_id <> :m
          AND o.start_at >= :e
          AND NOT EXISTS (SELECT 1 FROM ride own WHERE own.occurrence_id = r.occurrence_id AND own.driver_id = :m
                          AND own.status = 'active')
          AND NOT EXISTS (SELECT 1 FROM member_block b WHERE (b.member_id = :m AND b.blocked_member_id = r.driver_id)
                          OR (b.member_id = r.driver_id AND b.blocked_member_id = :m))
          AND r.occurrence_id = ANY (ARRAY(SELECT cf_visible_occurrence_ids()))
        ORDER BY r.depart_at LIMIT :n"""), p).all()
    out["rides"] = [{"title": r.title, "when": fmt_when(r.depart_at, locale), "driver": r.driver,
                     "at": r.depart_at.isoformat(),
                     "free": max(r.free, 0), "url": f"/events/{r.occurrence_id}"} for r in rides]

    polls = [] if not on["polls"] else conn.execute(text(f"""
        SELECT p.id, p.question, p.deadline, p.conversation_id, c.kind, c.news_post_id,
               c.message_ttl IS NOT NULL OR msg.expires_at IS NOT NULL AS expiring
        FROM poll p JOIN message msg ON msg.id = p.id JOIN conversation c ON c.id = p.conversation_id
        WHERE p.closed_at IS NULL AND (p.deadline IS NULL OR p.deadline > :e) AND p.created_by <> :m
          AND p.created_at < :e
          AND msg.deleted_at IS NULL AND NOT (c.kind = ANY(:off))
          AND NOT EXISTS (SELECT 1 FROM poll_vote v WHERE v.poll_id = p.id AND v.member_id = :m)
          AND NOT EXISTS (SELECT 1 FROM poll_ballot b WHERE b.poll_id = p.id AND b.member_id = :m)
          AND {VISIBLE_MESSAGE.format(m="msg")}
        ORDER BY p.created_at DESC LIMIT :n"""), p).all()
    # selbstlöschend: auch die Frage nicht in die Mail (wie der Text von Nachrichten)
    out["polls"] = [{
        "title": t(locale, "digest.poll", "Umfrage") if r.expiring else r.question,
        "until": fmt_when(r.deadline, locale) if r.deadline else None,
        "at": r.deadline.isoformat() if r.deadline else None,
        "url": f"/news/{r.news_post_id}" if r.kind == "news" else f"/chats/{r.conversation_id}",
    } for r in polls]

    unread = conn.execute(text(f"""
        SELECT c.id, c.kind, c.subject, c.news_post_id, c.message_ttl IS NOT NULL AS ttl, r.name AS rudel_name,
               coalesce(o.title_override, e.title) AS event_title, np.title AS news_title,
               count(*) AS n, (array_agg(m.body ORDER BY m.created_at DESC))[1] AS body,
               (array_agg(coalesce(a.display_name, m.source_name) ORDER BY m.created_at DESC))[1] AS author,
               bool_or(m.expires_at IS NOT NULL) AS expiring, max(m.created_at) AS last_at
        FROM conversation c
        LEFT JOIN conversation_participant cp ON cp.conversation_id = c.id AND cp.member_id = :m
        JOIN message m ON m.conversation_id = c.id LEFT JOIN member a ON a.id = m.author_id
        LEFT JOIN rudel r ON r.id = c.rudel_id
        LEFT JOIN ride rd ON rd.id = c.ride_id
        LEFT JOIN occurrence o ON o.id = coalesce(c.occurrence_id, rd.occurrence_id)
        LEFT JOIN event e ON e.id = o.event_id
        LEFT JOIN news_post np ON np.id = c.news_post_id
        WHERE c.id = ANY (ARRAY(SELECT cf_my_conversation_ids()))
          AND NOT coalesce(cp.archived, false) AND cp.notify_level IS DISTINCT FROM 'muted'
          AND (c.kind <> 'news' OR cp.id IS NOT NULL)  -- Kommentare nur, wenn die Person ihnen folgt
          AND NOT (c.kind = ANY(:off)) AND (:polls OR NOT EXISTS (SELECT 1 FROM poll pl WHERE pl.id = m.id))
          AND m.created_at >= :s AND m.created_at < :e AND m.created_at > coalesce(cp.last_read_at, '-infinity')
          AND m.author_id IS DISTINCT FROM :m AND m.deleted_at IS NULL AND m.system_type IS NULL
          AND NOT EXISTS (SELECT 1 FROM member_block b WHERE b.member_id = :m AND b.blocked_member_id = m.author_id)
          AND {VISIBLE_MESSAGE.format(m="m")}
        GROUP BY c.id, r.name, o.title_override, e.title, np.title
        ORDER BY max(m.created_at) DESC LIMIT :n"""), p).all()

    def label(r) -> str:
        if r.kind == "dm":
            author = _shown(r.author)
            if r.subject:
                return t(locale, "digest.dm_subject", "Direktnachricht von {author}: {subject}",
                         author=author, subject=_shown(r.subject))
            return t(locale, "digest.dm", "Direktnachricht von {author}", author=author)
        if r.kind == "topic":
            return r.subject or r.rudel_name or t(locale, "digest.topic", "Thema")
        if r.kind == "ride":
            return t(locale, "digest.ride_to", "Fahrt zu {title}", title=_shown(r.event_title))
        return r.event_title or r.news_title or r.rudel_name or t(locale, "digest.conversation", "Unterhaltung")

    out["unread"] = [{
        "title": label(r), "count": r.n, "author": r.author,
        # selbstlöschend: kein Text in der Mail (wie no_preview bei Push)
        "text": None if r.ttl or r.expiring else _line(r.body, chat=True),
        "url": f"/news/{r.news_post_id}" if r.kind == "news" else f"/chats/{r.id}",
    } for r in unread]


def heading_for(freq: str, end: datetime, locale: str | None = None) -> str:
    """„Deine Woche, 4. bis 10. Januar“ bzw. „Deine Übersicht, Di 5. Januar“."""
    if freq == "daily":
        return t(locale, "digest.heading_daily", "Deine Übersicht, {day}", day=day(end, locale))
    first, last = end.astimezone(TZ), end.astimezone(TZ) + timedelta(days=6)
    dot, months = "" if locale == "en" else ".", MONTHS[lang(locale)]
    start = f"{first.day}{dot}" + ("" if first.month == last.month else f" {months[first.month - 1]}")
    return t(locale, "digest.heading_weekly", "Deine Woche, {first} bis {last}", first=start,
             last=f"{last.day}{dot} {months[last.month - 1]}")


# Womit der Betreff beginnt, wenn in den nächsten Tagen kein Termin ansteht (Schlüssel, Einzahl, Mehrzahl)
SUBJECT = (("new_events", "1 neuer Termin", "{n} neue Termine"), ("news", "1 Neuigkeit", "{n} Neuigkeiten"),
           ("polls", "1 offene Umfrage", "{n} offene Umfragen"), ("rides", "1 neue Mitfahrt", "{n} neue Mitfahrten"),
           ("unread", "ungelesene Nachrichten", "ungelesene Nachrichten"))


def title_for(freq: str, sections: dict[str, list[dict]], locale: str | None = None) -> str:
    """Betreff mit Inhalt: „Deine Woche: 3 Termine, 1 Antwort fehlt“."""
    def count(name: str, n: int, one: str, many: str) -> str:
        shown = f"{n}+" if n >= LIMIT else n  # mehr als LIMIT Einträge zählt niemand
        return t(locale, f"digest.count_{name}_{'one' if n == 1 else 'other'}", one if n == 1 else many, n=shown)

    coming = [x for x in sections.get("upcoming", []) if not x.get("off")]
    parts = [count("events", len(coming), "1 Termin", "{n} Termine")] if coming else []
    if missing := sum(1 for x in coming if x.get("open")):
        parts.append(count("open", missing, "1 Antwort fehlt", "{n} Antworten fehlen"))
    if not parts:
        parts = [count(key, len(sections[key]), one, many) for key, one, many in SUBJECT if sections.get(key)][:2]
    name = t(locale, "digest.your_day", "Deine Übersicht") if freq == "daily" else t(locale, "digest.your_week",
                                                                                       "Deine Woche")
    return f"{name}: {', '.join(parts)}" if parts else name


def _due(conn: Connection, freq: str, key: str, only: list[UUID] | None) -> list[UUID]:
    return list(conn.execute(text("""
        SELECT m.id FROM member m LEFT JOIN member_setting s ON s.member_id = m.id
        WHERE m.status = 'active' AND m.app_blocked_at IS NULL AND m.app_deletion_at IS NULL
          AND m.email IS NOT NULL
          AND (m.first_login_at IS NOT NULL OR NOT :quiet)
          AND coalesce(s.digest, :default) = :f AND (:all OR m.id = ANY(:only))
          AND NOT EXISTS (SELECT 1 FROM notification_delivery d WHERE d.member_id = m.id
                          AND d.rule_key = 'digest' AND d.tag = :k)
        ORDER BY m.id"""),
        {"default": DEFAULT, "f": freq, "k": key, "all": only is None, "only": only or [],
         "quiet": club_config.no_mail_until_login(conn)}).scalars())


def due_members(conn: Connection, now: datetime, only: list[UUID] | None = None) -> list[UUID]:
    """Alle Personen, für die jetzt eine Zusammenfassung fällig ist (beide Häufigkeiten)."""
    out: list[UUID] = []
    for freq in ("daily", "weekly"):
        per = period(freq, now)
        if per is not None:
            out += _due(conn, freq, per[0], only)
    return out


def create_digests(conn: Connection, now: datetime, only: list[UUID] | None = None) -> int:
    """Aufträge für alle fälligen Personen anlegen (`only`: Tests); idempotent je Person und Zeitraum. Rückgabe:
    angelegte, nicht leere Aufträge."""
    made = 0
    for freq in ("daily", "weekly"):
        per = period(freq, now)
        if per is None:
            continue
        key, start, end = per
        for m in _due(conn, freq, key, only):
            try:  # eigener Sicherungspunkt: ein Fehler bei einer Person hält die anderen nicht auf
                with conn.begin_nested():
                    made += _create_one(conn, m, freq, key, start, end, now)
            except Exception:
                log.exception("Mail-Zusammenfassung für %s", m)
    return made


def send_offset(m: UUID) -> timedelta:
    """Minute der Person innerhalb von `SPREAD`: gleichmäßig verteilt und bei jeder Zusammenfassung dieselbe."""
    return timedelta(minutes=stable("digest_minute", m).int % int(SPREAD.total_seconds() // 60))


def _create_one(conn: Connection, m: UUID, freq: str, key: str, start: datetime, end: datetime, now: datetime) -> int:
    sections = collect(conn, m, start, end)
    # Sprache nach dem Sammeln: `collect` setzt `app.member_id` erst nach dem Laden der Vereinswerte
    loc = _locale(conn, m)
    conn.execute(text("SELECT set_config('app.member_id', '', true)"))
    conn.execute(text("""
        INSERT INTO notification_delivery (id, member_id, rule_key, channel, status, reason, title, body, target_url,
                                           tag, not_before, created_at)
        VALUES (:id, :m, 'digest', 'mail', :st, :r, :t, :b, '/', :k, :nb, :at)
        ON CONFLICT (id) DO NOTHING"""),
        {"id": stable("digest", m, key), "m": m, "st": "pending" if sections else "suppressed",
         "r": None if sections else "empty", "t": title_for(freq, sections, loc),
         "b": json.dumps({"freq": freq, "sections": sections, "heading": heading_for(freq, end, loc)},
                         ensure_ascii=False), "k": key, "nb": now + send_offset(m),
         "at": now})
    return 1 if sections else 0


def housekeeping(conn: Connection, now: datetime) -> None:
    """Inhalt verschickter (oder verworfener) Zusammenfassungen leeren, Aufträge nach `KEEP` löschen: Sie enthalten
    Auszüge aus Nachrichten und Terminen und werden nach dem Versand nicht mehr gebraucht."""
    conn.execute(text("""UPDATE notification_delivery SET body = NULL, updated_at = now()
                         WHERE rule_key = 'digest' AND status <> 'pending' AND body IS NOT NULL"""))
    conn.execute(text("DELETE FROM notification_delivery WHERE rule_key = 'digest' AND created_at < :t"),
                 {"t": now - KEEP})


def digest_once(now: datetime | None = None, only: list[UUID] | None = None) -> int:
    """Fällige Zusammenfassungen anlegen, `CHUNK` Personen je Transaktion. `only`: Tests."""
    now = now or datetime.now(UTC)
    with engine.begin() as conn:
        housekeeping(conn, now)
    n, done = 0, set()
    while True:
        with engine.begin() as conn:
            # wer fehlschlägt, bleibt fällig; `done` verhindert eine Endlosschleife (nächster Lauf versucht es wieder)
            chunk = [m for m in due_members(conn, now, only) if m not in done][:CHUNK]
            if not chunk:
                break
            n += create_digests(conn, now, only=chunk)
        done.update(chunk)
    if n:
        log.info("%d Mail-Zusammenfassungen angelegt", n)
    return n
