"""Anmeldung per Link und Code an eine Adresse aus der Mitgliederquelle (SPEC-anmeldung § 4.2).

- `start` antwortet immer gleich (202): Ob eine Adresse bekannt ist, erfährt niemand. Eine Mail gibt es nur, wenn die
  Adresse aus einer erlaubten Quelle zu genau einem aktiven, nicht gesperrten Mitglied gehört, und nur an diese Adresse.
- Grenzen zählen jede Anfrage (`login_attempt`), nicht nur Treffer, sonst verriete `429` die Mitgliedschaft.
- Link und Code gelten 15 Minuten, einmal, gespeichert nur als Hash. Der Link öffnet eine Seite mit Knopf: Mailprogramme
  rufen Links vorab auf, eingelöst wird erst mit dem Formular (POST).
- Der Code allein beweist den Zugang zur Mail und funktioniert auf jedem Gerät (falsche Codes zählen je Adresse).
"""

import hashlib
import hmac
import ipaddress
import logging
import secrets
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Literal
from urllib.parse import parse_qs, urlencode
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Request, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import HTMLResponse, JSONResponse
from jinja2 import Environment, FileSystemLoader, select_autoescape
from pydantic import BaseModel, Field
from sqlalchemy import Connection, text

from . import club_config, club_font, mail
from .auth import NativeSessionOut, _hash, create_session
from .club_font import CUSTOM_FONT
from .config import settings
from .db import tx
from .errors import Problem
from .i18n import request_locale
from .i18n import t as tr
from .ids import uuid7
from .login_broker import (
    Client,
    ProviderCfg,
    check_member_may_login,
    confirm_email,
    make_client,
    native_return_url,
    native_session_out,
    set_session_cookie,
    usable,
    use_ticket,
    web_session_response,
)
from .member_source import mail_key, normalize_email

router = APIRouter(prefix="/api/v1/auth")
log = logging.getLogger(__name__)

TICKET_TTL = timedelta(minutes=15)
# (Art, Zeitraum, Höchstzahl): Anfragen je Adresse und IP, falsche Codes je Adresse
LIMITS = {
    "email": [(timedelta(minutes=15), 3), (timedelta(days=1), 10)],
    "ip": [(timedelta(hours=1), 30)],
    "code": [(timedelta(minutes=15), 5), (timedelta(days=1), 20)],
    # Zweiter Schritt (second_factor.py): Codes je Person
    "second_factor": [(timedelta(minutes=15), 5), (timedelta(days=1), 50)],
    # Ersatzcodes haben 40 Bit und zählen für sich: Wer nur den ersten Schritt kennt, soll sie nicht mit sperren können
    "second_factor_backup": [(timedelta(minutes=15), 40), (timedelta(days=1), 400)],
    # Assistenten verbinden (personal/oauth.py): Anfragen je Person, abgelehnte Token-Anfragen je IP (Anbieter bündeln
    # viele Personen hinter wenigen Adressen), Erneuerungen je Verbindung
    "oauth_authorize": [(timedelta(minutes=15), 30)],
    "oauth_denied": [(timedelta(minutes=15), 100)],
    "oauth_refresh": [(timedelta(hours=1), 60)],
    # clubforge als Anmeldedienst (oidc/provider.py): Anmeldungen je Person, abgelehnte Anfragen je IP
    "oidc_authorize": [(timedelta(minutes=15), 60)],
    "oidc_denied": [(timedelta(minutes=15), 100)],
    # Öffentliche Formulare der Plugins (plugins/public_form.py): je Anschluss und je Formular
    "form_ip": [(timedelta(hours=1), 10), (timedelta(days=1), 30)],
    "form": [(timedelta(hours=1), 60), (timedelta(days=1), 200)],
}
# Eine interne Adresse gehört dem eigenen Proxy (CF_TRUSTED_PROXIES fehlt) oder Docker (IPv6): Dahinter stehen alle
IP_KINDS = {"ip", "oauth_denied", "oidc_denied", "form_ip"}
SHARED_FACTOR = 10
PAGE_CSP = ("default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; font-src 'self'; base-uri 'none'; "
            "form-action 'self'; frame-ancestors 'none'")


def _key(value: str) -> str:
    return hashlib.sha256(f"{settings.secret_key}|{value}".encode()).hexdigest()


def _code_hash(ticket_id: UUID, code: str) -> str:
    return hmac.new(settings.secret_key.encode(), f"{ticket_id}|{code}".encode(), hashlib.sha256).hexdigest()


_warned: list[str] = []  # einmal je Prozess


def _shared(ip: str) -> bool:
    try:
        if ipaddress.ip_network(ip).is_global:
            return False
    except ValueError:
        return False
    if not _warned:
        _warned.append(ip)
        log.warning("Anfragen kommen von der internen Adresse %s. Steht ein Reverse-Proxy vor Caddy, gehört "
                    "seine Adresse als CF_TRUSTED_PROXIES in deploy/.env, sonst teilen sich alle die Grenzen je "
                    "Anschluss", ip)
    return True


def over_limit(conn: Connection, kind: str, value: str, *, record: bool = True) -> bool:
    """Zählt (mit `record`) einen Versuch und meldet, ob eine Grenze überschritten ist. Die Sperre je Schlüssel
    hält gleichzeitige Anfragen auseinander."""
    k = _key(value)
    conn.execute(text("SELECT pg_advisory_xact_lock(hashtext(:k))"), {"k": f"login:{kind}:{k}"})
    now = datetime.now(UTC)
    hit = False
    factor = SHARED_FACTOR if kind in IP_KINDS and _shared(value) else 1
    for window, most in LIMITS[kind]:
        n = conn.execute(text("""SELECT count(*) FROM login_attempt
                                 WHERE kind = :kind AND key_hash = :k AND created_at > :t"""),
                         {"kind": kind, "k": k, "t": now - window}).scalar()
        hit = hit or n >= most * factor
    if record:
        conn.execute(text("INSERT INTO login_attempt (kind, key_hash) VALUES (:kind, :k)"), {"kind": kind, "k": k})
    return hit


def _client_ip(request: Request) -> str:
    """Anschluss für die Grenzen; bei IPv6 das /64, sonst hätte jeder Anschluss beliebig viele"""
    raw = request.client.host if request.client else "unknown"
    try:
        ip = ipaddress.ip_address(raw)
    except ValueError:
        return raw
    return str(ipaddress.ip_network(f"{ip}/64", strict=False)) if ip.version == 6 else raw


def email_sources(p: ProviderCfg) -> list[str] | None:
    s = p.settings.get("sources")
    return [str(x) for x in s] if isinstance(s, list) and s else None


def issue_ticket(conn: Connection, email: str | None, member_id: UUID, client: Client) -> tuple[str, str]:
    """Link-Token und Code einer Anfrage; ältere offene Anfragen bleiben gültig (sonst könnte jede:r fremde Links
    entwerten). Hält die Person fest, damit „Alle Sitzungen beenden“ auch eine gerade entstehende Anfrage trifft."""
    check_member_may_login(conn, member_id)
    tid, token, code = uuid7(), secrets.token_urlsafe(32), f"{secrets.randbelow(10**6):06d}"
    conn.execute(text("""INSERT INTO login_ticket (id, kind, token_hash, code_hash, email, member_id, provider, client,
                                                   challenge, state, redirect_uri, next, expires_at)
                         VALUES (:id, 'email', :h, :c, :e, :m, 'email', :k, :ch, :s, :r, :n, :exp)"""),
                 {"id": tid, "h": _hash(token), "c": _code_hash(tid, code), "e": email, "m": member_id,
                  "k": client.kind, "ch": client.challenge, "s": client.state, "r": client.redirect_uri,
                  "n": client.next, "exp": datetime.now(UTC) + TICKET_TTL})
    return token, code


def link_url(token: str) -> str:
    return f"{settings.public_url}/api/v1/auth/email/link?{urlencode({'t': token})}"


def _send(to: str, token: str, code: str, locale: str) -> None:
    try:
        mail.send_mail(mail.build_login_mail(to=to, url=link_url(token), code=code, locale=locale))
    except Exception as e:  # noqa: BLE001 – die Antwort ist längst raus; nur festhalten, ohne Adresse (SMTP nennt sie)
        log.warning("Login-Mail an eine Adresse nicht zugestellt (%s)", type(e).__name__)


class EmailStartIn(BaseModel):
    email: str = Field(min_length=3, max_length=320)
    client: Literal["web", "native"] = "web"
    next: str | None = Field(default=None, max_length=500)
    challenge: str | None = Field(default=None, max_length=128)
    state: str | None = Field(default=None, max_length=256)
    redirect_uri: str | None = Field(default=None, max_length=300)


@router.post("/email/start", status_code=202)
def email_start(body: EmailStartIn, request: Request, background: BackgroundTasks) -> dict:
    p = usable("email", "email")
    client = make_client(body.client, body.next, body.challenge, body.state, body.redirect_uri)
    email = normalize_email(body.email) or ""
    if "@" not in email:
        raise Problem(422, "invalid_email", "Bitte gib eine E-Mail-Adresse ein")
    with tx() as conn:
        limited = over_limit(conn, "ip", _client_ip(request))
        # je Postfach, nicht je Schreibweise: Die Zuordnung kennt auch die anderen (`cf_mail_key`)
        limited = limited or over_limit(conn, "email", mail_key(email))
    if limited:
        raise Problem(429, "rate_limited", "Zu viele Anfragen. Bitte warte ein paar Minuten.")
    with tx() as conn:
        member = conn.execute(text("SELECT cf_email_login_member(:e, CAST(:s AS text[]))"),
                              {"e": email, "s": email_sources(p)}).scalar()
        if member is not None:
            token, code = issue_ticket(conn, email, member, client)
    if member is not None:
        background.add_task(_send, email, token, code, request_locale(request))
    return {"ok": True}


# ---------------------------------------------------------------- Link


def _env() -> Environment:
    return Environment(loader=FileSystemLoader(Path(__file__).parent / "templates"),
                       autoescape=select_autoescape(["html"]), trim_blocks=True, lstrip_blocks=True)


def page(request: Request, kind: str, status: int = 200, *, template: str = "login_page", csp: str = PAGE_CSP,
         locale: str | None = None, **ctx: object) -> HTMLResponse:
    """Seite im Design des Vereins; `template` ist Vorlage und Katalog zugleich."""
    loc = locale or request_locale(request)
    cfg = club_config.cached()
    brand = cfg.get("brand") or {}
    texts = {k: tr(loc, f"{template}.{kind}.{k}", "") for k in ("title", "body", "button")}
    html = _env().get_template(f"{template}.html").render(
        lang=loc, kind=kind, club=brand.get("name") or settings.club_name,
        primary=brand.get("primary") or settings.club.primary, texts=texts,
        again=tr(loc, "login_page.again"), code_hint=tr(loc, "login_page.code_hint"),
        font_css=club_font.font_face_css() if club_font.effective(brand, settings.club) == CUSTOM_FONT else "",
        font_family=club_font.manifest_entry(settings.public_url)["name"]
        if club_font.effective(brand, settings.club) == CUSTOM_FONT else None, **ctx)
    return HTMLResponse(html, status_code=status,
                        headers={"Content-Security-Policy": csp, "Cache-Control": "no-store",
                                 "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY"})


def _open_ticket(conn: Connection, token: str):
    return conn.execute(text("""SELECT * FROM login_ticket WHERE token_hash = :h AND kind = 'email'
                                AND used_at IS NULL AND expires_at > now()"""),
                        {"h": _hash(token)}).one_or_none()


@router.get("/email/link", include_in_schema=False)
def email_link_page(request: Request, t: str = "") -> Response:
    """Nur eine Seite mit Knopf: Mailprogramme und Virenscanner öffnen Links vorab."""
    with tx() as conn:
        ticket = _open_ticket(conn, t) if t else None
    if ticket is None:
        return page(request, "expired", 410)
    return page(request, "confirm_app" if ticket.client == "native" else "confirm", token=t)


@router.post("/email/link", include_in_schema=False)
async def email_link_post(request: Request) -> Response:
    # Eine fremde Seite darf niemanden in ein anderes Konto anmelden. Nicht über Origin: Die Seite sendet wegen
    # `no-referrer` selbst „null“. Der Link bleibt dabei gültig.
    if request.headers.get("sec-fetch-site", "same-origin") != "same-origin":
        return await run_in_threadpool(page, request, "expired", 403)
    # Formular selbst lesen (kein python-multipart nötig); nur das eine Feld, klein
    body = (await request.body())[:1000].decode("ascii", "replace")
    token = (parse_qs(body).get("t") or [""])[0][:200]
    return await run_in_threadpool(email_link_use, request, token)


def email_link_use(request: Request, t: str) -> Response:
    with tx() as conn:
        ticket = _open_ticket(conn, t) if t else None
        if ticket is None:
            return page(request, "expired", 410)
        try:
            check_member_may_login(conn, ticket.member_id)
        except Problem:
            return page(request, "expired", 403)
        if not use_ticket(conn, ticket.id):
            return page(request, "expired", 410)
        if ticket.email:
            confirm_email(conn, ticket.member_id, ticket.email)
        if ticket.client == "native":
            client = Client(kind="native", challenge=ticket.challenge, state=ticket.state,
                            redirect_uri=ticket.redirect_uri)
            return page(request, "open_app", app_url=native_return_url(conn, ticket.member_id, client, "email"))
        return web_session_response(conn, ticket.member_id, request, ticket.next or "/")


# ---------------------------------------------------------------- Code


class EmailCodeIn(BaseModel):
    email: str = Field(min_length=3, max_length=320)
    code: str = Field(min_length=6, max_length=6, pattern=r"^\d{6}$")


class NativeEmailIn(EmailCodeIn):
    device_name: str | None = Field(default=None, max_length=200)
    platform: str | None = Field(default=None, max_length=40)
    app_version: str | None = Field(default=None, max_length=40)
    os_major: Any = None


def _forget_attempt(conn: Connection, value: str) -> None:
    """Der richtige Code war kein Fehlversuch"""
    conn.execute(text("""DELETE FROM login_attempt WHERE ctid = (
                           SELECT ctid FROM login_attempt WHERE kind = 'code' AND key_hash = :k
                           ORDER BY created_at DESC LIMIT 1)"""), {"k": _key(value)})


def redeem_code[T](email_raw: str, code: str, done: Callable[[Connection, UUID], T]) -> T:
    """`done` legt die Sitzung an, in derselben Transaktion, die den Code verbraucht."""
    usable("email", "email")
    email = normalize_email(email_raw) or ""
    with tx() as conn:  # vor dem Vergleich gezählt und festgeschrieben: sonst kämen gleichzeitige Versuche durch
        limited = over_limit(conn, "code", mail_key(email), record=False)
        if not limited:
            over_limit(conn, "code", mail_key(email))
    if limited:
        raise Problem(429, "rate_limited", "Zu viele Versuche. Bitte warte ein paar Minuten.")
    with tx() as conn:
        rows = conn.execute(text("""SELECT id, code_hash, member_id FROM login_ticket
                                    WHERE email = :e AND kind = 'email' AND used_at IS NULL AND expires_at > now()"""),
                            {"e": email}).all()
        hit = None
        for r in rows:  # alle vergleichen, nicht beim ersten Treffer aufhören
            if hmac.compare_digest(_code_hash(r.id, code), r.code_hash or ""):
                hit = r
        if hit is not None:
            check_member_may_login(conn, hit.member_id)
            if use_ticket(conn, hit.id):
                confirm_email(conn, hit.member_id, email)
                _forget_attempt(conn, mail_key(email))
                return done(conn, hit.member_id)
    raise Problem(400, "invalid_code", "Der Code stimmt nicht oder ist abgelaufen")


@router.post("/email/verify")
def email_verify(body: EmailCodeIn, request: Request) -> Response:
    _, raw = redeem_code(body.email, body.code, lambda conn, m: create_session(
        m, "web", device=request.headers.get("user-agent", "")[:200], platform="web", conn=conn))
    resp = JSONResponse({"ok": True})
    set_session_cookie(resp, raw)
    return resp


@router.post("/native/email")
def native_email(body: NativeEmailIn) -> NativeSessionOut:
    return redeem_code(body.email, body.code, lambda conn, m: native_session_out(conn, m, body))


# ---------------------------------------------------------------- Notzugang


def emergency_link(email_raw: str) -> str | None:
    """Link für die Kommandozeile (`python -m clubforge.admin login-link`), ohne Mail und ohne Grenzen: für Admins
    einer Instanz ohne funktionierenden Mailversand. Nur für aktive Mitglieder."""
    email = normalize_email(email_raw) or ""
    with tx() as conn:
        member = conn.execute(text("SELECT cf_email_login_member(:e, NULL)"), {"e": email}).scalar()
        if member is None:
            return None
        token, _ = issue_ticket(conn, None, member, Client())  # ohne Mail beweist der Link die Adresse nicht
    return link_url(token)
