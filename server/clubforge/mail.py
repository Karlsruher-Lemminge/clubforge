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
from email import policy
from email.message import EmailMessage
from email.utils import formatdate, make_msgid
from functools import lru_cache
from pathlib import Path
from urllib.parse import quote
from uuid import UUID

from fastapi import APIRouter
from fastapi.responses import HTMLResponse, PlainTextResponse
from jinja2 import Environment, FileSystemLoader, select_autoescape
from sqlalchemy import text

from . import club_config
from .config import settings
from .db import tx
from .errors import Problem
from .ids import stable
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


def unsubscribe_token(member_id: UUID, rule_key: str) -> str:
    payload = f"{member_id}.{rule_key}".encode()
    return base64.urlsafe_b64encode(payload).decode().rstrip("=") + "." + _mac(payload)


def read_unsubscribe_token(token: str) -> tuple[UUID, str]:
    """Prüft Signatur und Mailtyp. Fehler: `Problem` 400, ohne Hinweis darauf, was genau nicht stimmt."""
    bad = Problem(400, "invalid_token", "Der Link ist ungültig")
    try:
        raw, mac = token.split(".", 1)
        payload = base64.urlsafe_b64decode(raw + "=" * (-len(raw) % 4))
        member, key = payload.decode().split(".", 1)
        ok = hmac.compare_digest(mac, _mac(payload))
        who = UUID(member)
    except (ValueError, UnicodeDecodeError):
        raise bad from None
    if not ok or (key not in BY_KEY and key != DIGEST_KEY):
        raise bad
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
def rule_label(key: str) -> str:
    """Beschriftung einer Regel mit den Begriffen des Vereins (wie in den Einstellungen der App)."""
    t = club_config.terms(club_config.cached())
    return fmt(BY_KEY[key].label, t["group"], t)


FORCED_TEXT = ("Mails zu Neuigkeiten, die der Verein als „Wichtig“ markiert, gehen an alle in der Zielgruppe "
               "und lassen sich nicht abbestellen.")


@router.post("/unsubscribe")
def unsubscribe(t: str) -> PlainTextResponse:
    """Ein-Klick-Abmeldung (RFC 8058): das Mailprogramm schickt `List-Unsubscribe=One-Click` als Formular."""
    member, key = read_unsubscribe_token(t)
    if key == DIGEST_KEY:
        _stop_mail(member, key)
        return PlainTextResponse(f"Abgemeldet: {DIGEST_LABEL}")
    if BY_KEY[key].mail_forced:
        return PlainTextResponse(FORCED_TEXT)
    _stop_mail(member, key)
    return PlainTextResponse(f"Abgemeldet: {rule_label(key)}")


@router.get("/unsubscribe")
def unsubscribe_page(t: str) -> HTMLResponse:
    """Wer den Link im Browser öffnet, bestätigt mit einem Knopf; ein bloßes Öffnen (Vorschau, Virenscanner) ändert
    nichts."""
    _, key = read_unsubscribe_token(t)
    label = DIGEST_LABEL if key == DIGEST_KEY else rule_label(key)
    if key != DIGEST_KEY and BY_KEY[key].mail_forced:
        return HTMLResponse(
            '<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width">'
            "<title>Mails abbestellen</title>"
            '<body style="font-family:sans-serif;max-width:32rem;margin:2rem auto;padding:0 1rem">'
            f"<h1>Mails abbestellen</h1><p>{html.escape(FORCED_TEXT)}</p>"
            "<p>Alle anderen Mails stellst du in der App unter Profil › Benachrichtigungen ein.</p></body></html>")
    return HTMLResponse(
        '<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width">'
        "<title>Mails abbestellen</title>"
        '<body style="font-family:sans-serif;max-width:32rem;margin:2rem auto;padding:0 1rem">'
        f"<h1>Mails abbestellen</h1><p>Keine Mails mehr zu „{html.escape(label)}“?</p>"
        f'<form method="post" action="/api/v1/notifications/unsubscribe?t={quote(t)}">'
        '<button type="submit" style="font-size:1rem;padding:.6rem 1rem">Abbestellen</button></form>'
        "<p>Du kannst das jederzeit in der App unter Profil › Benachrichtigungen ändern.</p></body></html>")


# ---------------------------------------------------------------- Aufbau und Versand


@lru_cache
def _env() -> Environment:
    return Environment(loader=FileSystemLoader(Path(__file__).parent / "templates"),
                       autoescape=select_autoescape(["html"]), trim_blocks=True, lstrip_blocks=True)


def _one_line(s: str, n: int) -> str:
    return re.sub(r"\s+", " ", s).strip()[:n]


# Mails mit dem ganzen Text („Wichtig“, F-NEWS-02); sonst gekürzt mit Hinweis auf die App
FULL_TEXT = {"news_important"}
BODY_MAX, FULL_TEXT_MAX = 1000, 10_000


def _mail_body(rule_key: str, body: str | None) -> str:
    b = (body or "").strip()
    if rule_key in FULL_TEXT:
        return b[:FULL_TEXT_MAX]
    return b if len(b) <= BODY_MAX else b[:BODY_MAX].rstrip() + " … weiter in der App"


def build_mail(*, to: str, member_id: UUID, rule_key: str, title: str, body: str | None, target_url: str | None
               ) -> EmailMessage:
    """Eine Benachrichtigungs-Mail (Text und HTML). Titel und Text stammen teils aus Nachrichten anderer Personen:
    Kopfzeilen bekommen sie nur einzeilig, im HTML werden sie maskiert."""
    path = target_url if target_url and target_url.startswith("/") else "/"
    ctx = {
        "club": settings.club_name, "title": _one_line(title, 200), "body": _mail_body(rule_key, body),
        "open_label": "In der App ansehen" if rule_key in FULL_TEXT else "In der App öffnen",
        "preheader": _one_line(body or title, 120), "open_url": settings.public_url + path,
        "settings_url": settings.public_url + "/profil/benachrichtigungen",
        "unsubscribe_url": unsubscribe_url(member_id, rule_key),
        "rule_label": rule_label(rule_key),
    }
    msg = EmailMessage(policy=policy.SMTP)
    msg["From"] = settings.mail_from
    msg["To"] = to
    msg["Subject"] = _one_line(f"{title}: {body}" if body else title, 120)
    msg["Date"] = formatdate(localtime=False)
    msg["Message-ID"] = make_msgid(domain=_domain(settings.mail_from))
    msg["Auto-Submitted"] = "auto-generated"
    msg["X-Auto-Response-Suppress"] = "All"
    msg["List-Unsubscribe"] = f"<{ctx['unsubscribe_url']}>"
    msg["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click"
    msg.set_content(_env().get_template("mail.txt").render(**ctx), cte="quoted-printable")
    msg.add_alternative(_env().get_template("mail.html").render(**ctx), subtype="html", cte="quoted-printable")
    # Beim Ausgeben keine Kopfzeilen umbrechen: Python kodiert sonst lange Wörter (die Abmelde-Adresse) als
    # „=?utf-8?q?…“, und kein Mailprogramm erkennt dann List-Unsubscribe. Der Inhalt ist schon quoted-printable.
    msg.policy = policy.SMTP.clone(max_line_length=None)
    return msg


DIGEST_SECTIONS = (  # Reihenfolge und Überschriften der Mail-Zusammenfassung (digest.collect)
    ("upcoming", "Deine nächsten 7 Tage"),
    ("new_events", "Neue Termine"),
    ("news", "Neuigkeiten"),
    ("rides", "Neue Mitfahrten"),
    ("polls", "Offene Umfragen"),
    ("unread", "Ungelesene Nachrichten"),
)


def _digest_line(key: str, item: dict) -> tuple[str, str | None]:
    """Titel und Zusatzzeile eines Eintrags; alles einzeilig (Texte stammen teils von anderen Personen)."""
    if key == "upcoming":
        return _one_line(item["title"], 120), f"{item['when']} · {item['status']}"
    if key == "new_events":
        return _one_line(item["title"], 120), item["when"]
    if key == "news":
        return _one_line(item["title"], 120), " · ".join(x for x in (item.get("author"), item.get("text")) if x)
    if key == "rides":
        seats = "Platz" if item["free"] == 1 else "Plätze"
        return _one_line(item["title"], 120), f"{item['driver']} fährt {item['when']}, {item['free']} {seats} frei"
    if key == "polls":
        return _one_line(item["title"], 120), f"bis {item['until']}" if item.get("until") else None
    n = item["count"]
    sub = f"{n} neue {'Nachricht' if n == 1 else 'Nachrichten'}"
    if item.get("text"):
        sub += f" · {item['author']}: {item['text']}"
    return _one_line(item["title"], 120), sub


def build_digest_mail(*, to: str, member_id: UUID, title: str, sections: dict[str, list[dict]]) -> EmailMessage:
    """Mail-Zusammenfassung (F-NOT-01): Abschnitte mit Einträgen, jeder Eintrag verlinkt in die App."""
    groups = []
    for key, heading in DIGEST_SECTIONS:
        items = sections.get(key) or []
        if not items:
            continue
        rows = []
        for it in items:
            name, sub = _digest_line(key, it)
            path = str(it.get("url") or "")
            rows.append({"title": name, "sub": _one_line(sub, 200) if sub else None,
                         "url": settings.public_url + (path if path.startswith("/") else "/")})
        groups.append({"heading": heading, "entries": rows})
    ctx = {
        "club": settings.club_name, "title": _one_line(title, 200), "groups": groups,
        "preheader": " · ".join(g["heading"] for g in groups)[:120], "open_url": settings.public_url + "/",
        "settings_url": settings.public_url + "/profil/benachrichtigungen",
        "unsubscribe_url": unsubscribe_url(member_id, DIGEST_KEY),
    }
    msg = EmailMessage(policy=policy.SMTP)
    msg["From"] = settings.mail_from
    msg["To"] = to
    msg["Subject"] = _one_line(f"{settings.club_name}: {title}", 120)
    msg["Date"] = formatdate(localtime=False)
    msg["Message-ID"] = make_msgid(domain=_domain(settings.mail_from))
    msg["Auto-Submitted"] = "auto-generated"
    msg["X-Auto-Response-Suppress"] = "All"
    msg["List-Unsubscribe"] = f"<{ctx['unsubscribe_url']}>"
    msg["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click"
    msg.set_content(_env().get_template("digest.txt").render(**ctx), cte="quoted-printable")
    msg.add_alternative(_env().get_template("digest.html").render(**ctx), subtype="html", cte="quoted-printable")
    msg.policy = policy.SMTP.clone(max_line_length=None)  # siehe build_mail
    return msg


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
