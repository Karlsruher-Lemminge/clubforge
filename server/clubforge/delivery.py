"""Zustell-Job (SPEC.md F-NOT-01, SPEC-v2 § 4.6): arbeitet fällige `notification_delivery` ab, Push und Mail.

Die Aufträge legt der Consumer `notifications` an (Teil A); hier wird versendet. Ablauf je Auftrag:

1. Beanspruchen (`FOR UPDATE SKIP LOCKED`): `attempts` hochzählen und `not_before` um eine Frist (Lease) verschieben.
   Stürzt
   der Worker beim Senden ab, wird der Auftrag nach der Frist erneut versucht. Es ist keine Zeile während des Sendens
   gesperrt, mehrere Worker stören sich nicht.
2. Vorprüfung: Person noch aktiv, Nachricht noch da (selbstlöschende Nachrichten, F-CHAT-09) und für die Person noch
   lesbar (Austritt, Fahrt verlassen, Meldung in Prüfung, Autor:in inzwischen blockiert), Mail „nur wenn ungelesen“
   (Erwähnung nach 24 h) nicht mehr nötig, Ergebnis eines Commands nicht schon auf dem Gerät gesehen (`command_id`),
   Auftrag nicht veraltet. Sonst `suppressed` mit Grund.
3. Senden. Push an alle Geräte der Person; 404/410 löscht das Abo. Nimmt es ein Gerät an und ein anderes gerade nicht,
   bleibt der Auftrag offen; `done_subs` merkt sich, wer fertig ist, die Wiederholung trifft nur die übrigen.
   Mail über SMTP. Gesendet wird außerhalb einer Datenbank-Transaktion: Vorprüfung und Vorbereitung committen vorher,
   Ergebnisse an den Abos danach in eigener Transaktion. Der Worker ruft den Job in
   einem eigenen Faden auf (`worker.delivery_loop`).
4. Ergebnis: `sent`, `suppressed` oder `failed`; bei vorübergehenden Fehlern bleibt der Auftrag `pending` mit Wartezeit
   (Backoff), nach `MAX_ATTEMPTS` Versuchen ist er `failed`. Hatte ihn schon ein Gerät (`sent_at`), endet er immer als
   `sent`; `reason` und `last_error` sagen dann, warum die übrigen leer ausgingen.

Bündelung (F-NOT-01): Push derselben Unterhaltung, die weniger als `BUNDLE_WINDOW` nach einem gesendeten folgen, werden
zusammengefasst („3 neue Nachrichten in …“): gleicher `tag` und `Topic`, damit der Push-Dienst und der Browser die
ältere Anzeige ersetzen; die Zahl zählt der Server aus den gesendeten Aufträgen. In Unterhaltungen mit Frist steht kein
Nachrichtentext im Push (der Consumer legt den Auftrag dann ohne Text an).
"""

import json
import logging
import smtplib
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from email.message import EmailMessage
from uuid import UUID

from py_vapid import Vapid02
from sqlalchemy import Connection, text

from . import badge, club_config, mail, mail_content, push
from .config import settings
from .db import engine
from .i18n import member_locale
from .notify_model import APP_BLOCKED_TAG

log = logging.getLogger("clubforge.delivery")

LEASE = timedelta(minutes=5)
BACKOFF = (timedelta(seconds=30), timedelta(minutes=2), timedelta(minutes=10), timedelta(hours=1))
MAX_ATTEMPTS = 5
CANCEL_RULES = ("occurrence_cancelled", "occurrence_uncancelled")
# Je Person, Ziel (Termin, Gruppe) und Kanal gehen in REPEAT_WINDOW höchstens REPEAT_MAX hinaus, danach später nur
# die letzte; die Glocke zeigt alle
REPEAT_RULES = {**dict.fromkeys(CANCEL_RULES, CANCEL_RULES), **{k: (k,) for k in (
    "occurrence_changed", "responsible_assigned", "commitment_set_for_me", "track_changed", "carpool_new",
    "carpool_joined", "carpool_changed", "carpool_cancelled", "rudel_join_request", "rudel_join_decided")}}
LATER = "repeated"
REPEAT_MAX, REPEAT_WINDOW = 4, timedelta(hours=1)
NEWS_RULES = ("news_new", "news_important")
BUNDLE_WINDOW = timedelta(minutes=2)
STALE = {"push": timedelta(hours=6), "mail": timedelta(days=3)}  # danach ist ein Hinweis nur noch Lärm
PUSH_TTL = {"low": 3600, "normal": 6 * 3600, "high": 24 * 3600}  # Sekunden, die der Push-Dienst ihn aufhebt
SUB_MAX_FAILURES = 5  # dauerhaft abgelehnte Versuche, bevor ein Abo gelöscht wird


@dataclass
class Outcome:
    status: str  # sent | suppressed | failed | retry | later
    reason: str | None = None
    error: str | None = None


def deliver_due(now: datetime | None = None, *, only: list[UUID] | None = None, limit: int = 50,
                signer: Vapid02 | None = None, extra_hosts: frozenset[str] | None = None) -> int:
    """Fällige Aufträge senden; Rückgabe: Zahl bearbeiteter Aufträge. `now`, `only`, `signer`, `extra_hosts`: Tests."""
    now = now or datetime.now(UTC)
    with engine.begin() as conn:
        rows = conn.execute(
            text("""WITH due AS (
                      SELECT id FROM notification_delivery
                      WHERE status = 'pending' AND not_before <= :now AND (:all OR id = ANY(:only))
                      ORDER BY not_before, id LIMIT :n FOR UPDATE SKIP LOCKED)
                    UPDATE notification_delivery d SET attempts = d.attempts + 1, not_before = :lease,
                      updated_at = now()
                    FROM due WHERE d.id = due.id RETURNING d.*"""),
            {"now": now, "lease": now + LEASE, "n": limit, "all": only is None, "only": only or []}).all()
    for d in sorted(rows, key=lambda r: r.created_at):  # RETURNING sichert keine Reihenfolge zu
        try:
            out = _process(d, now, signer, extra_hosts)
        except Exception as e:  # ein kaputter Auftrag darf die übrigen nicht aufhalten
            log.exception("Zustellung %s", d.id)
            out = Outcome("retry", error=f"{type(e).__name__}: {e}"[:200])
        _finish(d, out, now)
    return len(rows)


def _finish(d, out: Outcome, now: datetime) -> None:
    status, not_before = out.status, d.not_before
    if status == "later":  # kein Fehlversuch
        status, not_before = "pending", now + REPEAT_WINDOW
    if status == "retry":
        if d.attempts >= MAX_ATTEMPTS:
            status, out.reason = "failed", "max_attempts"
        else:
            status, not_before = "pending", now + BACKOFF[min(d.attempts - 1, len(BACKOFF) - 1)]
    with engine.begin() as conn:
        conn.execute(
            text("""UPDATE notification_delivery SET reason = :r, last_error = :e, not_before = :nb,
                      attempts = attempts - CAST(:later AS integer),
                      status = CASE WHEN :s <> 'pending' AND sent_at IS NOT NULL THEN 'sent' ELSE :s END,
                      sent_at = CASE WHEN :s = 'sent' THEN coalesce(sent_at, :now) ELSE sent_at END, updated_at = now()
                    WHERE id = :id"""),
            {"s": status, "r": out.reason, "e": out.error, "nb": not_before, "now": now, "id": d.id,
             "later": out.status == "later"})


def _process(d, now: datetime, signer: Vapid02 | None, extra_hosts: frozenset[str] | None) -> Outcome:
    with engine.begin() as conn:  # nur lesen und vorbereiten; das Netz kommt nach dem Commit
        skip = _precheck(conn, d, now)
        if skip:
            return Outcome("later" if skip == LATER else "suppressed", skip)
        prepared = _prepare_push(conn, d, now) if d.channel == "push" else _prepare_mail(conn, d)
    if isinstance(prepared, Outcome):
        return prepared
    if d.channel == "push":
        return _send_push(prepared, d, now, signer, extra_hosts)
    return _send_mail(prepared)


def _precheck(conn: Connection, d, now: datetime) -> str | None:
    """Grund, den Auftrag zu verwerfen, oder None."""
    if now - d.created_at.astimezone(UTC) > STALE[d.channel]:
        return "stale"
    m = conn.execute(text("SELECT status, app_blocked_at, app_deletion_at, first_login_at FROM member WHERE id = :m"),
                     {"m": d.member_id}).one_or_none()
    if m is None or m.status != "active":
        return "member_inactive"
    if m.app_deletion_at is not None:
        return "app_deletion"  # App-Konto gelöscht (Migration 0050)
    # Einstellung kann sich zwischen Anlegen und Senden ändern (Migration 0047)
    if m.first_login_at is None and club_config.no_mail_until_login(conn):
        return "never_logged_in"
    if m.app_blocked_at is not None and not (d.rule_key == "moderation_action" and d.channel == "mail"
                                             and d.tag == APP_BLOCKED_TAG):
        return "app_blocked"  # App-Sperre: kein Push, keine Mail, außer der Mitteilung über die Sperre
    if d.command_id is not None and conn.execute(
            text("SELECT seen_at IS NOT NULL FROM command_log WHERE id = :c AND member_id = :m"),
            {"c": d.command_id, "m": d.member_id}).scalar():
        return "seen"  # Ergebnis eines eigenen Commands: der Hinweis in der App war schon da (command.seen)
    if d.plugin_id is not None:  # Ruhezeit und Wiederholung verzögern: Freigabe entzogen, Plugin aus oder entfernt
        if conn.execute(text("SELECT status FROM plugin WHERE id = :p"), {"p": d.plugin_id}).scalar() != "enabled":
            return "plugin_off"
        if not conn.execute(text("SELECT cf_may_use('plugin', :p, :m)"), {"p": d.plugin_id, "m": d.member_id}).scalar():
            return "plugin_access"
        if conn.execute(text("SELECT 1 FROM plugin_mute WHERE plugin_id = :p AND member_id = :m"),
                        {"p": d.plugin_id, "m": d.member_id}).first():
            return "plugin_muted"
        kind, _, role = (d.plugin_to or "").partition(":")
        if (kind == "person" and not conn.execute(text("SELECT cf_plugin_consent(:p, :m, 'identity', false)"),
                                                  {"p": d.plugin_id, "m": d.member_id}).scalar()) or (
                role and not conn.execute(text("SELECT :r = ANY (cf_plugin_member_roles(:p, :m))"),
                                          {"r": role, "p": d.plugin_id, "m": d.member_id}).scalar()):
            return "plugin_access"
    if d.rule_key in NEWS_RULES and d.target_url and d.target_url.startswith("/news/"):
        # gelöscht (oder nicht mehr veröffentlicht): nichts mehr zu melden; der Schlüssel steht nur im Ziel-Link
        nid = d.target_url.removeprefix("/news/")
        if not conn.execute(text("SELECT published FROM news_post WHERE id::text = :n"), {"n": nid}).scalar():
            return "news_deleted"
        if d.rule_key == "news_new" and conn.execute(
                text("""SELECT 1 FROM news_post n JOIN member_block b ON b.blocked_member_id = n.author_id
                        WHERE n.id::text = :n AND b.member_id = :m"""), {"n": nid, "m": d.member_id}).first():
            return "blocked"
    if d.rule_key in CANCEL_RULES and d.target_url and d.target_url.startswith("/events/"):
        # Inzwischen zurückgenommen oder wieder abgesagt: Diese Mitteilung stimmt nicht mehr
        off = conn.execute(text("SELECT cancelled_at IS NOT NULL FROM occurrence WHERE id = CAST(:o AS uuid)"),
                           {"o": d.target_url.removeprefix("/events/")}).scalar()
        if off is None or off != (d.rule_key == "occurrence_cancelled"):
            return "outdated"
    if d.rule_key in REPEAT_RULES and d.target_url:
        # `newer` nur bei gleicher Art: Ereignisse eines Stapels tragen dieselbe Zeit, sonst fiele die gültige weg
        same = conn.execute(text("""
            SELECT count(*) FILTER (WHERE rule_key = :k AND (created_at, id) > (:at, :id)) AS newer,
                   count(*) FILTER (WHERE status = 'sent' AND sent_at > :since AND id <> :id) AS sent
            FROM notification_delivery
            WHERE member_id = :m AND channel = :c AND target_url = :u AND rule_key = ANY(:r)
              AND created_at > CAST(:at AS timestamptz) - interval '3 days'"""),
            {"at": d.created_at, "id": d.id, "since": now - REPEAT_WINDOW, "m": d.member_id, "c": d.channel,
             "u": d.target_url, "k": d.rule_key, "r": list(REPEAT_RULES[d.rule_key])}).one()
        if same.newer and (d.rule_key in CANCEL_RULES or same.sent >= REPEAT_MAX):
            return "outdated"
        if same.sent >= REPEAT_MAX:
            return LATER
    # Push fragt sonst nicht nach dem Lesestand; hat ein Gerät sie schon, kann sie dort gelesen sein
    check_read = d.only_if_unread or d.sent_at is not None
    if d.message_id is not None:
        msg = conn.execute(text("""SELECT m.created_at, m.deleted_at, m.moderation_state, m.author_id,
                                          m.conversation_id, m.participant_ids, c.kind
                                   FROM message m JOIN conversation c ON c.id = m.conversation_id WHERE m.id = :m"""),
                           {"m": d.message_id}).one_or_none()
        if msg is None:
            return "message_expired"  # selbstlöschend: Nachricht und damit der Anlass sind weg
        if msg.deleted_at is not None:
            return "message_deleted"
        if msg.moderation_state != "none":  # gemeldet und in Prüfung, ausgeblendet oder entfernt
            return "under_review" if msg.moderation_state == "under_review" else "message_removed"
        # Lesbar zum Zeitpunkt des Versands, nicht nur beim Anlegen: Ruhezeit und „nur wenn ungelesen“ verzögern um
        # Stunden, inzwischen kann die Person ausgetreten sein (wie `_chat` in notify_recipients)
        if d.member_id != msg.author_id or d.rule_key == "reaction":
            if msg.kind in ("dm", "ride") and str(d.member_id) not in {str(m) for m in msg.participant_ids}:
                return "not_visible"
            if not conn.execute(text("SELECT :m IN (SELECT cf_conversation_readers(:c))"),
                                {"m": d.member_id, "c": msg.conversation_id}).scalar():
                return "not_visible"
        if conn.execute(text("SELECT 1 FROM member_block WHERE member_id = :m AND blocked_member_id = :a"),
                        {"m": d.member_id, "a": msg.author_id}).first():
            return "blocked"
        if check_read and d.conversation_id is not None:
            read = conn.execute(
                text("""SELECT coalesce(last_read_at >= :t, false) FROM conversation_participant
                        WHERE conversation_id = :c AND member_id = :m"""),
                {"t": msg.created_at, "c": d.conversation_id, "m": d.member_id}).scalar()
            if read:
                return "read"
    if check_read and d.notification_id is not None:
        if conn.execute(text("SELECT read_at IS NOT NULL FROM notification WHERE id = :n"),
                        {"n": d.notification_id}).scalar():
            return "read"
    return None


# ---------------------------------------------------------------- Push


@dataclass
class _Push:
    subs: list
    payload: dict


def _prepare_push(conn: Connection, d, now: datetime) -> _Push | Outcome:
    # Eine Wiederholung darf auf dem Gerät keine neuere Mitteilung mit gleichem `tag` ersetzen. Bei gleicher
    # `created_at` (ein Stapel des Verteilers) ist offen, welche neuer ist: Dann geht sie hinaus, damit keine fehlt.
    subs = conn.execute(
        text("""SELECT s.id, s.endpoint, s.p256dh, s.auth FROM push_subscription s
                WHERE s.member_id = :m AND s.id <> ALL(:done) AND (:first OR NOT EXISTS (
                  SELECT 1 FROM notification_delivery n WHERE n.member_id = :m AND n.channel = 'push' AND n.tag = :t
                    AND n.created_at > :c AND s.id = ANY(n.done_subs)))
                ORDER BY s.created_at, s.id"""),
        {"m": d.member_id, "done": d.done_subs, "first": d.attempts <= 1, "t": d.tag, "c": d.created_at}).all()
    if not subs:
        return Outcome("suppressed", "no_device")
    title, count = d.title, 1
    if d.tag:
        count += conn.execute(
            text("""SELECT count(*) FROM notification_delivery WHERE member_id = :m AND channel = 'push' AND tag = :t
                      AND sent_at > :since AND id <> :id"""),
            {"m": d.member_id, "t": d.tag, "since": now - BUNDLE_WINDOW, "id": d.id}).scalar_one()
        if count > 1 and d.bundle_title:
            title = d.bundle_title.replace("{n}", str(count))
    # `id`: Anzeigeschlüssel ohne `tag`, damit eine Wiederholung nach verlorener Antwort nicht doppelt erscheint
    payload = {"id": str(d.id), "title": title[:120], "url": d.target_url or "/", "priority": d.priority}
    if d.body:
        payload["body"] = d.body[:200]
    if d.tag:
        payload["tag"] = d.tag
        payload["count"] = count
    if any(push.via_gateway(s.endpoint) for s in subs):  # Browser haben keine Zahl am Symbol, das Zählen kostet
        payload["badge"] = badge.unread(conn, d.member_id, now)
    return _Push(subs, payload)


def _send_push(p: _Push, d, now: datetime, signer: Vapid02 | None, extra_hosts: frozenset[str] | None) -> Outcome:
    signer = signer or push.vapid_signer()
    ok = retry = gone = 0
    last_error = retry_error = ""
    results: list[tuple[UUID, str]] = []
    for s in p.subs:
        res, err = push.send_push(s, p.payload, topic=push.topic_for(s.auth, d.tag or str(d.id)), urgency=d.priority,
                                  ttl=PUSH_TTL[d.priority], signer=signer, extra_hosts=extra_hosts)
        results.append((s.id, res))
        if res == "ok":
            ok += 1
            continue
        last_error = err
        if res == "gone":
            gone += 1
        elif res != "rejected":
            retry += 1
            retry_error = err
    with engine.begin() as conn:  # Abos nach dem Senden in eigener Transaktion pflegen
        for sid, res in results:
            if res == "ok":
                conn.execute(text("UPDATE push_subscription SET last_success_at = :n, failures = 0 WHERE id = :i"),
                             {"n": now, "i": sid})
            elif res == "gone":
                conn.execute(text("DELETE FROM push_subscription WHERE id = :i"), {"i": sid})
            elif res == "rejected":
                conn.execute(text("""DELETE FROM push_subscription WHERE id = :i AND failures + 1 >= :max"""),
                             {"i": sid, "max": SUB_MAX_FAILURES})
                conn.execute(text("UPDATE push_subscription SET failures = failures + 1 WHERE id = :i"), {"i": sid})
        conn.execute(text("""UPDATE notification_delivery SET done_subs = done_subs || CAST(:done AS uuid[]),
                               sent_at = CASE WHEN :ok THEN coalesce(sent_at, :n) ELSE sent_at END WHERE id = :i"""),
                     {"done": [sid for sid, res in results if res in ("ok", "rejected")], "ok": ok > 0, "n": now,
                      "i": d.id})
    if retry:
        return Outcome("retry", error=retry_error)
    if ok:
        return Outcome("sent")
    if gone == len(p.subs):
        return Outcome("suppressed", "no_device", last_error)  # alle Abos waren erloschen und sind gelöscht
    return Outcome("failed", "rejected", last_error)


# ---------------------------------------------------------------- Mail


def _prepare_mail(conn: Connection, d) -> EmailMessage | Outcome:
    if not settings.smtp_host:
        return Outcome("suppressed", "mail_off")
    to = conn.execute(text("SELECT email FROM member WHERE id = :m"), {"m": d.member_id}).scalar()
    if not to:
        return Outcome("suppressed", "no_address")
    if d.rule_key == mail.DIGEST_KEY:  # Mail-Zusammenfassung (digest.py): Inhalt als JSON im Auftrag
        freq = conn.execute(text("SELECT digest FROM member_setting WHERE member_id = :m"), {"m": d.member_id}).scalar()
        if freq == "off":
            return Outcome("suppressed", "digest_off")
        # Titel steht schon in der Sprache der Person; die Hülle (Link, Fuß) folgt derselben Festlegung
        loc = member_locale(conn, d.member_id)
        data = json.loads(d.body or "{}")
        msg = mail.build_digest_mail(to=to, member_id=d.member_id, title=d.title, sections=data.get("sections", {}),
                                     locale=loc, heading=data.get("heading"), freq=data.get("freq"))
    else:
        loc = member_locale(conn, d.member_id)
        msg = mail.build_mail(to=to, member_id=d.member_id, rule_key=d.rule_key, title=d.title, body=d.body,
                              target_url=d.target_url, locale=loc, content=mail_content.compose(conn, d, loc))
    return msg


def _send_mail(msg: EmailMessage) -> Outcome:
    try:
        mail.send_mail(msg)
    except mail.MailPermanentError as e:
        return Outcome("failed", "rejected", str(e))
    except (smtplib.SMTPException, OSError) as e:
        return Outcome("retry", error=f"{type(e).__name__}: {e}"[:200])
    return Outcome("sent")


def deliver_once() -> int:
    n = deliver_due()
    if n:
        log.info("%d Zustellaufträge bearbeitet", n)
    return n
