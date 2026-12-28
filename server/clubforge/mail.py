"""Mail (SPEC.md F-NOT-01/03): Aufbau, Versand per SMTP und die Abmeldung mit einem Klick.

Jede Mail trägt `List-Unsubscribe` mit `List-Unsubscribe-Post` (RFC 8058): Das Mailprogramm schickt ein POST an eine
Adresse mit signiertem Token (Person und Mailtyp), ohne Anmeldung. Das stellt die Mail für diesen Typ ab
(`notification_pref.mail = false`); wieder einschalten geht in der App. Für die Mail-Zusammenfassung (`digest`,
F-NOT-01) stellt sie `member_setting.digest` auf „aus“. Der Absender ist eine feste Adresse ohne
Antwortziel (`Reply-To` fehlt absichtlich).
"""

import base64
import hashlib
import hmac
import html
import logging
import re
import smtplib
import ssl
from datetime import UTC, date, datetime
from email import policy
from email.message import EmailMessage
from email.utils import formatdate, make_msgid
from functools import lru_cache
from pathlib import Path
from urllib.parse import quote
from uuid import UUID

from fastapi import APIRouter, Query
from fastapi.responses import HTMLResponse, PlainTextResponse
from jinja2 import Environment, FileSystemLoader, select_autoescape
from sqlalchemy import text

from . import club_config
from .config import settings
from .db import tx
from .errors import Problem
from .i18n import member_locale, t
from .ids import stable
from .mail_look import LOGO_CID, Content, clock, day, lang, look, one_line, para, say, tile, warning
from .notify_rules import BY_KEY
from .terms import fmt

router = APIRouter(prefix="/api/v1/notifications")
DIGEST_KEY, DIGEST_LABEL = "digest", "Mail-Zusammenfassung"  # wie digest.RULE_KEY/LABEL (ohne Importschleife)
log = logging.getLogger("clubforge.mail")


# ---------------------------------------------------------------- Abmelde-Token


def _mac(payload: bytes) -> str:
    if not settings.secret_key:
        raise RuntimeError("CF_SECRET_KEY fehlt")
    key = hashlib.sha256(b"clubforge-unsubscribe|" + settings.secret_key.encode()).digest()
    return base64.urlsafe_b64encode(hmac.new(key, payload, hashlib.sha256).digest()).decode().rstrip("=")


# Ein Abmelde-Link gilt 13 Monate ab Versand (Review 2026-10): Mail-Anbieter erwarten, dass der Ein-Klick-Link auch in
# älteren Mails funktioniert. Links ohne Datum (vor dieser Änderung verschickt) gelten bis LEGACY_UNTIL.
UNSUB_TTL_DAYS = 396
LEGACY_UNTIL = date(2027, 12, 1)


def unsubscribe_token(member_id: UUID, rule_key: str, today: date | None = None) -> str:
    day = (today or datetime.now(UTC).date()).toordinal()
    payload = f"{member_id}.{rule_key}.{day}".encode()
    return base64.urlsafe_b64encode(payload).decode().rstrip("=") + "." + _mac(payload)


def read_unsubscribe_token(token: str, today: date | None = None) -> tuple[UUID, str]:
    """Prüft Signatur, Mailtyp und Alter. Fehler: `Problem` 400 ohne Hinweis darauf, was genau nicht stimmt; ein
    abgelaufener, sonst gültiger Link 410 mit dem Weg über die App."""
    bad = Problem(400, "invalid_token", "Der Link ist ungültig")
    try:
        raw, mac = token.split(".", 1)
        payload = base64.urlsafe_b64decode(raw + "=" * (-len(raw) % 4))
        parts = payload.decode().split(".")
        member, key = parts[0], parts[1]
        issued = date.fromordinal(int(parts[2])) if len(parts) == 3 else None
        if len(parts) > 3:
            raise ValueError
        ok = hmac.compare_digest(mac.encode(), _mac(payload).encode())
        who = UUID(member)
    except (ValueError, IndexError, UnicodeDecodeError, OverflowError):
        raise bad from None
    if not ok or (key not in BY_KEY and key != DIGEST_KEY):
        raise bad
    today = today or datetime.now(UTC).date()
    if (issued is None and today > LEGACY_UNTIL) or (issued and (today - issued).days > UNSUB_TTL_DAYS):
        raise Problem(410, "link_expired",
                      "Der Link ist abgelaufen. Mails stellst du in der App unter Ich › Benachrichtigungen ein.")
    return who, key


def _unsub_member(token: str) -> tuple[UUID, str]:
    """Token lesen; nur aktive Mitglieder (sonst dieselbe Antwort wie bei einem falschen Link)."""
    who, key = read_unsubscribe_token(token)
    with tx(who) as conn:
        active = conn.execute(text("SELECT status = 'active' FROM member WHERE id = :m"), {"m": who}).scalar()
    if not active:
        raise Problem(400, "invalid_token", "Der Link ist ungültig")
    return who, key


def unsubscribe_url(member_id: UUID, rule_key: str) -> str:
    return f"{settings.public_url}/api/v1/notifications/unsubscribe?t={quote(unsubscribe_token(member_id, rule_key))}"


def _stop_mail(member_id: UUID, rule_key: str) -> None:
    with tx(member_id) as conn:
        if rule_key == DIGEST_KEY:
            conn.execute(
                text("""INSERT INTO member_setting (id, member_id, digest) VALUES (:id, :m, 'off')
                        ON CONFLICT (member_id) DO UPDATE SET digest = 'off', updated_at = now()"""),
                {"id": stable("member_setting", member_id), "m": member_id})
            return
        conn.execute(
            text("""INSERT INTO notification_pref (id, member_id, event_type, mail) VALUES (:id, :m, :k, false)
                    ON CONFLICT (member_id, event_type) DO UPDATE SET mail = false, updated_at = now()"""),
            {"id": stable("notification_pref", member_id, rule_key), "m": member_id, "k": rule_key})


# Mails einer Regel mit `mail_forced` (Neuigkeit „Wichtig“, SPEC.md § 5 „✓ (immer)“) lassen sich nicht abbestellen.
# Der Kopf `List-Unsubscribe` bleibt trotzdem (Vorgabe der Mail-Anbieter); die Abmeldung erklärt das, statt eine
# Einstellung zu speichern, die nichts bewirkt.
def rule_label(key: str, locale: str | None = None) -> str:
    """Beschriftung einer Regel mit den Begriffen des Vereins (wie in den Einstellungen der App).
    Englisch nur mit `locale="en"`; sonst der deutsche Satz mit Fällen."""
    if locale == "en":
        template = t("en", f"rules.{key}", BY_KEY[key].label)
        terms = club_config.terms(club_config.cached(), locale="en")
        return fmt(template, terms["group"], terms)
    terms = club_config.terms(club_config.cached())
    return fmt(BY_KEY[key].label, terms["group"], terms)


def _member_lang(member_id: UUID) -> str:
    with tx(member_id) as conn:
        return member_locale(conn, member_id)


FORCED_TEXT = ("Mails zu Neuigkeiten, die der Verein als „Wichtig“ markiert, gehen an alle in der Zielgruppe "
               "und lassen sich nicht abbestellen.")
FORCED_KEY = "Mails über einen neuen Zugang für Programme schützen dein Konto und lassen sich nicht abbestellen."
FORCED_IDENTITY = "Mails über neue und entfernte Anmeldewege schützen dein Konto und lassen sich nicht abbestellen."


def _forced(key: str, locale: str | None) -> str:
    if key in ("personal_key_created", "assistant_connected"):
        return t(locale, "mail.forced_key", FORCED_KEY)
    if key == "identity_changed":
        return t(locale, "mail.forced_identity", FORCED_IDENTITY)
    return t(locale, "mail.forced", FORCED_TEXT)


def _unsub_copy(locale: str | None, label: str, key: str) -> dict[str, str]:
    return {
        "lang": "en" if locale == "en" else "de",
        "title": t(locale, "mail.unsub_title", "Mails abbestellen"),
        "forced": _forced(key, locale),
        "other": t(locale, "mail.unsub_other",
                   "Alle anderen Mails stellst du in der App unter Ich › Benachrichtigungen ein."),
        "question": t(locale, "mail.unsub_question", "Keine Mails mehr zu „{label}“?", label=label),
        "button": t(locale, "mail.unsub_button", "Abbestellen"),
        "change": t(locale, "mail.unsub_change",
                    "Du kannst das jederzeit in der App unter Ich › Benachrichtigungen ändern."),
    }


@router.post("/unsubscribe")
def unsubscribe(token: str = Query(alias="t")) -> PlainTextResponse:
    """Ein-Klick-Abmeldung (RFC 8058): das Mailprogramm schickt `List-Unsubscribe=One-Click` als Formular."""
    member, key = _unsub_member(token)
    loc = _member_lang(member)
    if key == DIGEST_KEY:
        _stop_mail(member, key)
        label = t(loc, "mail.digest_label", DIGEST_LABEL)
        return PlainTextResponse(t(loc, "mail.unsub_done", "Abgemeldet: {label}", label=label))
    if BY_KEY[key].mail_forced:
        return PlainTextResponse(_forced(key, loc))
    _stop_mail(member, key)
    return PlainTextResponse(t(loc, "mail.unsub_done", "Abgemeldet: {label}", label=rule_label(key, loc)))


@router.get("/unsubscribe")
def unsubscribe_page(token: str = Query(alias="t")) -> HTMLResponse:
    """Wer den Link im Browser öffnet, bestätigt mit einem Knopf; ein bloßes Öffnen (Vorschau, Virenscanner) ändert
    nichts."""
    member, key = _unsub_member(token)
    loc = _member_lang(member)
    label = t(loc, "mail.digest_label", DIGEST_LABEL) if key == DIGEST_KEY else rule_label(key, loc)
    copy = _unsub_copy(loc, label, key)
    if key != DIGEST_KEY and BY_KEY[key].mail_forced:
        return HTMLResponse(
            f'<!doctype html><html lang="{copy["lang"]}"><meta charset="utf-8">'
            '<meta name="viewport" content="width=device-width">'
            f"<title>{html.escape(copy['title'])}</title>"
            '<body style="font-family:sans-serif;max-width:32rem;margin:2rem auto;padding:0 1rem">'
            f"<h1>{html.escape(copy['title'])}</h1><p>{html.escape(copy['forced'])}</p>"
            f"<p>{html.escape(copy['other'])}</p></body></html>")
    return HTMLResponse(
        f'<!doctype html><html lang="{copy["lang"]}"><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width">'
        f"<title>{html.escape(copy['title'])}</title>"
        '<body style="font-family:sans-serif;max-width:32rem;margin:2rem auto;padding:0 1rem">'
        f"<h1>{html.escape(copy['title'])}</h1><p>{html.escape(copy['question'])}</p>"
        f'<form method="post" action="/api/v1/notifications/unsubscribe?t={quote(token)}">'
        f'<button type="submit" style="font-size:1rem;padding:.6rem 1rem">{html.escape(copy["button"])}</button></form>'
        f"<p>{html.escape(copy['change'])}</p></body></html>")


# ---------------------------------------------------------------- Aufbau und Versand


@lru_cache
def _env() -> Environment:
    return Environment(loader=FileSystemLoader(Path(__file__).parent / "templates"),
                       autoescape=select_autoescape(["html"]), trim_blocks=True, lstrip_blocks=True)


# Mails mit dem ganzen Text („Wichtig“, F-NEWS-02); sonst gekürzt mit Hinweis auf die App
FULL_TEXT = {"news_important"}
BODY_MAX, FULL_TEXT_MAX = 1000, 10_000


def _mail_body(rule_key: str, body: str | None, locale: str | None = None) -> str:
    b = (body or "").strip()
    if rule_key in FULL_TEXT:
        return b[:FULL_TEXT_MAX]
    if len(b) <= BODY_MAX:
        return b
    return b[:BODY_MAX].rstrip() + t(locale, "mail.more", " … weiter in der App")


def _button(path: str, locale: str | None) -> str:
    """Der Knopf sagt, was sich öffnet."""
    if path.startswith("/events/"):
        return say(locale, "mail.view_event", "{^event.one} ansehen")
    if path.startswith("/news/"):
        return t(locale, "mail.view_news", "Neuigkeit ansehen")
    if path.startswith("/chats/"):
        return t(locale, "mail.view_chat", "Chat ansehen")
    return t(locale, "common.open", "In der App öffnen")


def _why(rule_key: str, locale: str | None) -> str:
    """Warum die Mail kommt, in einem Satz; für Regeln ohne eigenen Satz mit ihrer Beschriftung."""
    if rule_key == "occurrence_changed":
        return say(locale, "mail.why_changed",
                   "Diese Mail kommt, wenn sich {event.a.nom} mit deiner Antwort in den nächsten 48 Stunden ändert.")
    if rule_key == "occurrence_cancelled":
        return say(locale, "mail.why_cancelled", "Diese Mail kommt, wenn {event.a.nom} mit deiner Antwort ausfällt.")
    if rule_key == "waitlist_promoted":
        return t(locale, "mail.why_promoted", "Diese Mail kommt, wenn du von der Warteliste nachrückst.")
    if rule_key == "mention":
        return t(locale, "mail.why_mention", "Diese Mail kommt, wenn du eine Erwähnung oder Antwort einen Tag lang "
                 "nicht gelesen hast.")
    if rule_key == "news_important":
        return t(locale, "mail.why_important", "Wichtige Neuigkeiten schickt der Verein an alle in der Zielgruppe, "
                 "auch wenn Mails sonst aus sind.")
    if BY_KEY[rule_key].mail_forced:
        return t(locale, "mail.why_account", "Hinweise zu deinem Konto kommen immer.")
    return t(locale, "mail.because", "Du bekommst diese Mail, weil für „{rule}“ die Mail-Benachrichtigung an ist.",
             rule=rule_label(rule_key, locale))


def _message(to: str, content: Content, url: str, why: str, locale: str | None, *, button: str,
             stop: tuple[UUID, str] | None = None, optional: bool = False) -> EmailMessage:
    """Fertige Mail mit Text- und HTML-Fassung und dem Logo des Vereins. `stop`: Person und Mailtyp für
    `List-Unsubscribe`; `optional`: Der Fuß verlinkt Einstellungen und Abmeldung (nicht bei Mails, die immer kommen).

    Titel und Texte stammen teils von anderen Personen: Kopfzeilen bekommen sie nur einzeilig, im HTML werden sie
    maskiert."""
    style = look()
    unsubscribe = unsubscribe_url(*stop) if stop else None
    ctx = {
        "look": style, "logo_cid": LOGO_CID, "lang": lang(locale), "subject": one_line(content.subject, 120),
        "heading": one_line(content.heading, 200), "blocks": content.blocks, "after": content.after,
        "preheader": one_line(content.preheader or content.heading, 120),
        "button": content.button or button, "url": url, "why": why,
        "settings_url": settings.public_url + "/profile/notifications" if optional else None,
        "unsubscribe_url": unsubscribe,
        "words": {
            "settings": t(locale, "mail.settings", "Einstellungen ändern"),
            "or": t(locale, "mail.or", "oder"),
            "unsubscribe": t(locale, "mail.unsubscribe", "diese Mails abbestellen"),
            "imprint": t(locale, "mail.imprint", "Impressum"), "privacy": t(locale, "mail.privacy", "Datenschutz"),
            "before": t(locale, "mail.before", "bisher"),
        },
    }
    msg = EmailMessage(policy=policy.SMTP)
    msg["From"] = settings.mail_from
    msg["To"] = to
    msg["Subject"] = ctx["subject"]
    msg["Date"] = formatdate(localtime=False)
    msg["Message-ID"] = make_msgid(domain=_domain(settings.mail_from))
    msg["Auto-Submitted"] = "auto-generated"
    msg["X-Auto-Response-Suppress"] = "All"
    if unsubscribe:
        msg["List-Unsubscribe"] = f"<{unsubscribe}>"
        msg["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click"
    msg.set_content(_env().get_template("mail.txt").render(**ctx), cte="quoted-printable")
    msg.add_alternative(_env().get_template("mail.html").render(**ctx), subtype="html", cte="quoted-printable")
    if style.logo:
        page = msg.get_body(("html",))
        page.add_related(style.logo, "image", "png", cid=f"<{LOGO_CID}>", disposition="inline", filename="logo.png")
    # Beim Ausgeben keine Kopfzeilen umbrechen: Python kodiert sonst lange Wörter (die Abmelde-Adresse) als
    # „=?utf-8?q?…“, und kein Mailprogramm erkennt dann List-Unsubscribe. Der Inhalt ist schon quoted-printable.
    msg.policy = policy.SMTP.clone(max_line_length=None)
    return msg


def build_mail(*, to: str, member_id: UUID, rule_key: str, title: str, body: str | None, target_url: str | None,
               locale: str | None = None, content: Content | None = None) -> EmailMessage:
    """Eine Benachrichtigungs-Mail. `content` kommt aus `mail_content.compose`; ohne ihn stehen Titel und Text da."""
    path = target_url if target_url and target_url.startswith("/") else "/"
    if content is None:
        text_ = _mail_body(rule_key, body, locale)
        content = Content(f"{title}: {body}" if body else title, title, [para(text_)] if text_ else [],
                          preheader=body)
    return _message(to, content, settings.public_url + path, _why(rule_key, locale), locale,
                    button=_button(path, locale), stop=(member_id, rule_key), optional=not BY_KEY[rule_key].mail_forced)


def build_notice_mail(*, to: str, title: str, body: str, locale: str | None = None) -> EmailMessage:
    """Hinweis zum eigenen Konto (z. B. geänderte Anmelde-Adresse, SPEC-v2 § 7): keine Benachrichtigung der Matrix,
    deshalb ohne Abmelde-Link; der Fuß sagt, warum."""
    why = t(locale, "mail.notice_because",
            "Diese Mail informiert über eine Änderung an deinem Konto und lässt sich nicht abbestellen.")
    return _message(to, Content(title, title, warning(body, locale), preheader=body), settings.public_url + "/", why,
                    locale, button=t(locale, "common.open", "In der App öffnen"))


def build_login_mail(*, to: str, url: str, code: str, locale: str | None = None) -> EmailMessage:
    """Link und Code der Anmeldung (SPEC-anmeldung § 4.2); geht nur an die eingegebene Adresse. Der Code steht auch im
    Betreff: So ist er in der Mitteilung des Geräts zu lesen, ohne die Mail zu öffnen."""
    spaced = f"{code[:3]} {code[3:]}"
    hint = t(locale, "mail.login_hint", "Tipp ihn in der App ein. Bist du an diesem Gerät, geht es auch mit dem Knopf. "
             "Beides gilt 15 Minuten und nur einmal.")
    content = Content(t(locale, "mail.login_subject", "{code} ist dein Code", code=spaced),
                      t(locale, "mail.login_title", "Dein Code zum Anmelden"),
                      [{"kind": "code", "code": code, "label": t(locale, "mail.login_code", "Code")}, para(hint)],
                      preheader=hint)
    why = t(locale, "mail.login_because", "Jemand hat mit deiner Adresse eine Anmeldung angefordert. Warst du das "
            "nicht, musst du nichts tun. Gib den Code nie weiter.")
    return _message(to, content, url, why, locale, button=t(locale, "mail.login_open", "Hier anmelden"))


# ---------------------------------------------------------------- Zusammenfassung

DIGEST_SECTIONS = (  # Reihenfolge und Überschriften der Mail-Zusammenfassung (digest.collect)
    ("upcoming", "Deine nächsten 7 Tage"),
    ("new_events", "Neue Termine"),
    ("news", "Neuigkeiten"),
    ("rides", "Neue Mitfahrten"),
    ("polls", "Offene Umfragen"),
    ("unread", "Ungelesene Nachrichten"),
)


def _digest_item(key: str, item: dict, locale: str | None = None) -> dict:
    """Eintrag mit Zusatzzeile, Kalenderblatt und Marke; alles einzeilig (Texte stammen teils von anderen Personen).
    `at` (ISO) und `place` fehlen in Aufträgen von vor 0.9.0, dann steht die Zeit als Text (`when`) da."""
    at = datetime.fromisoformat(item["at"]) if item.get("at") else None
    when = ", ".join(x for x in (clock(at, locale), item.get("place")) if x) if at else item.get("when")
    out: dict = {"kind": "item", "title": one_line(item["title"], 120), "sub": None, "chip": None, "on": False,
                 "tile": tile(at, locale, off=bool(item.get("off"))) if at else None,
                 "date": day(at, locale) if at else None}
    if key == "upcoming":
        chip = t(locale, "digest.answer", "Antworten") if item.get("open") else item["status"]
        out |= {"sub": when, "chip": chip, "on": bool(item.get("going"))}
    elif key == "new_events":
        out["sub"] = when
    elif key == "news":
        out["sub"] = ": ".join(x for x in (item.get("author"), item.get("text")) if x)
    elif key == "rides":
        seats = t(locale, "digest.seat" if item["free"] == 1 else "digest.seats",
                  "Platz" if item["free"] == 1 else "Plätze")
        names = {"driver": item["driver"], "when": when, "free": item["free"], "seats": seats}
        if at:
            out["sub"] = t(locale, "digest.ride_at", "Abfahrt {when} mit {driver}, {free} {seats} frei", **names)
        else:
            out["sub"] = t(locale, "digest.ride_line", "{driver} fährt {when}, {free} {seats} frei", **names)
    elif key == "polls":
        until = f"{day(at, locale)}, {clock(at, locale)}" if at else item.get("until")
        out |= {"sub": t(locale, "digest.until", "bis {until}", until=until) if until else None, "tile": None,
                "date": None, "chip": t(locale, "digest.vote", "Abstimmen")}
    else:
        n = item["count"]
        out["sub"] = t(locale, "digest.unread_count",
                       "{count} neue Nachrichten" if n != 1 else "{count} neue Nachricht", count=n)
        if item.get("text"):
            out["sub"] += t(locale, "digest.unread_last", ", zuletzt {author}: {text}", author=item["author"],
                            text=item["text"])
    out["sub"] = one_line(out["sub"], 200) if out["sub"] else None
    path = str(item.get("url") or "")
    out["url"] = settings.public_url + (path if path.startswith("/") else "/")
    return out


def build_digest_mail(*, to: str, member_id: UUID, title: str, sections: dict[str, list[dict]],
                      locale: str | None = None, heading: str | None = None, freq: str | None = None) -> EmailMessage:
    """Mail-Zusammenfassung (F-NOT-01): Abschnitte mit Einträgen, jeder Eintrag verlinkt in die App."""
    blocks: list[dict] = []
    for key, name in DIGEST_SECTIONS:
        items = sections.get(key) or []
        if items and not (key == "upcoming" and heading):  # die Woche steht schon in der Überschrift
            blocks.append({"kind": "section", "text": t(locale, f"digest.{key}", name)})
        blocks += [_digest_item(key, it, locale) for it in items]
    if freq == "weekly":
        why = t(locale, "mail.digest_weekly", "Diese Übersicht kommt montags zwischen 7 und 8 Uhr.")
    elif freq == "daily":
        why = t(locale, "mail.digest_daily", "Diese Übersicht kommt jeden Morgen zwischen 7 und 8 Uhr.")
    else:
        why = t(locale, "mail.digest_because",
                "Du bekommst diese Zusammenfassung, weil die Mail-Zusammenfassung an ist.")
    content = Content(title, heading or title, blocks,
                      preheader=", ".join(" ".join(x for x in ((b["tile"] or {}).get("weekday"), b["title"]) if x)
                                          for b in blocks if b["kind"] == "item"))
    return _message(to, content, settings.public_url + ("/calendar" if sections.get("upcoming") else "/"), why, locale,
                    button=t(locale, "mail.view_week", "In der App ansehen"), stop=(member_id, DIGEST_KEY),
                    optional=True)


def _domain(addr: str) -> str:
    m = re.search(r"@([A-Za-z0-9.-]+)>?\s*$", addr)
    return m.group(1) if m else "localhost"


class MailPermanentError(Exception):
    """Der Server lehnt die Adresse oder die Mail dauerhaft ab (5xx); Wiederholen hilft nicht."""


def send_mail(msg: EmailMessage) -> None:
    """Über den konfigurierten SMTP-Server. Dauerhafte Ablehnung: `MailPermanentError`, sonst `OSError` bzw.
    `smtplib.SMTPException` (vorübergehend)."""
    ctx = ssl.create_default_context()
    smtp: smtplib.SMTP = (smtplib.SMTP_SSL(settings.smtp_host, settings.smtp_port, timeout=20, context=ctx)
                          if settings.smtp_security == "ssl" else smtplib.SMTP(settings.smtp_host, settings.smtp_port,
                                                                               timeout=20))
    try:
        if settings.smtp_security == "starttls":
            smtp.starttls(context=ctx)
        if settings.smtp_user:
            smtp.login(settings.smtp_user, settings.smtp_password)
        smtp.send_message(msg)
    except smtplib.SMTPRecipientsRefused as e:
        raise MailPermanentError(str(e)[:200]) from e
    except smtplib.SMTPResponseException as e:
        if 500 <= e.smtp_code < 600:
            raise MailPermanentError(f"{e.smtp_code} {e.smtp_error!r}"[:200]) from e
        raise
    finally:
        try:
            smtp.quit()
        except (smtplib.SMTPException, OSError):
            pass
