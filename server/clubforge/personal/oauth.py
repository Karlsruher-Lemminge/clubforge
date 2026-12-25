"""Assistenten über eine Anmeldeseite verbinden (Entwurf 0.9 § 6, Migration 0062). Anmeldeserver ist clubforge selbst.

Ablauf nach OAuth 2.1 und der MCP-Spezifikation 2026-07-28: `/mcp` antwortet ohne Zugang mit 401 und nennt die
Beschreibungen unter `/.well-known`. Der Assistent schickt die Person zu `authorize`; sie meldet sich an wie immer,
stimmt zu, und `token` tauscht den Einmal-Code gegen ein Paar Token.

- Eine Registrierung gibt es nicht. Ein Assistent weist sich mit einer Adresse aus (`client_id`), unter der seine
  Angaben liegen (Client ID Metadata Document). Der Verein legt fest, welche Server das sein dürfen; abgerufen wird nur
  von dort, nur für Angemeldete und nur durch `netguard`.
- Zurück geht es nur an eine Adresse aus diesen Angaben, zeichengleich. Allein auf dem eigenen Gerät (`localhost`) ist
  der Port frei (RFC 8252 § 7.3), und nur mit eigenem Schalter: Dort kann jedes Programm zuhören.
- Fehler an Programm oder Rückleitung zeigt clubforge selbst. Eine Weiterleitung wäre genau dann offen für alle.
- Token sind Zufall und gelten nur an `/mcp`, nie an der übrigen API: Mit den signierten Token der App haben sie nichts
  gemein. Zugang 1 Stunde, Erneuerung 90 Tage und einmal; ein zweiter Gebrauch beendet die Verbindung. Einzige
  Ausnahme: 30 Sekunden Nachsicht für eine verlorene Antwort (`cf_oauth_refresh`).
- Zustimmen verlangt eine frische Anmeldung wie ein neuer Key (`auth.login_age`), beim Öffnen und beim Bestätigen.
- Schaltet der Verein Modul oder MCP ab, ruht die Verbindung nur. Nimmt er den Server des Assistenten aus der Liste oder
  schaltet er Programme auf dem eigenen Gerät ab, endet sie (`club_config.end_unlisted`)."""

import base64
import hashlib
import hmac
import json
import re
import secrets
import threading
import time
from dataclasses import dataclass
from datetime import timedelta
from typing import Annotated, Literal
from urllib.parse import parse_qs, parse_qsl, quote, urlencode, urlsplit
from uuid import UUID

import httpcore
import httpx
from cryptography.fernet import Fernet, InvalidToken
from fastapi import APIRouter, Header, Request, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse, RedirectResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy import Connection, text

from .. import access, audit, auth, club_config, keys, netguard
from ..config import oauth_extra_hosts, settings
from ..db import tx
from ..errors import Problem, say
from ..i18n import request_locale
from ..i18n import t as tr
from ..ids import uuid7
from ..integrations import token_hash
from ..link_preview import clean
from ..login_email import _client_ip, over_limit, page
from ..outbox import emit
from . import MODULE, RIGHT_LABEL, RIGHTS, Right, target
from .principal import KEY_PREFIX, PER_MINUTE, Personal, RateLimited, current_personal

ACCESS_PREFIX, REFRESH_PREFIX = "cfo_", "cfr_"
ACCESS_TTL, REFRESH_TTL, CODE_TTL = timedelta(hours=1), timedelta(days=90), timedelta(seconds=60)
CONSENT_TTL_S, CONSENT_WAIT_S = 600, 1.0  # so lange gilt die Seite; so lange muss sie mindestens zu sehen sein
MAX_CONNECTIONS = 10
MAX_DOCUMENT, FETCH_S = 16_384, 5.0
MAX_QUERY, MAX_FORM = 3000, 8000
AUTHORIZE = "/api/v1/oauth/authorize"
TOKEN = "/api/v1/oauth/token"
PENDING = "__Host-cf_oauth"  # Anfrage, die auf die Anmeldung wartet

router = APIRouter(include_in_schema=False)


def resource() -> str:
    return f"{settings.public_url}/mcp"


def available(conn: Connection) -> dict[str, dict] | None:
    """Einstellungen des Vereins, solange Assistenten sich verbinden dürfen, sonst None."""
    cfg = club_config.load(conn)
    return cfg if club_config.modules(cfg)[MODULE] and club_config.mcp_on(cfg) else None


# ---------------------------------------------------------------- Beschreibungen


def challenge(*, invalid: bool) -> str:
    """`WWW-Authenticate` an `/mcp`; den Weg zur Anmeldeseite nennt es nur, wenn es ihn gibt."""
    parts = ['error="invalid_token"'] if invalid else []
    with tx() as conn:
        if available(conn) is not None:
            parts += [f'resource_metadata="{settings.public_url}/.well-known/oauth-protected-resource/mcp"',
                      f'scope="{" ".join(RIGHTS)}"']
    return "Bearer " + ", ".join(parts) if parts else "Bearer"


def _described(body: dict) -> JSONResponse:
    with tx() as conn:
        if available(conn) is None:
            raise Problem(404, "not_found", "Assistenten können sich mit diesem Verein nicht verbinden")
    return JSONResponse(body, headers={"Cache-Control": "no-store"})


@router.get("/.well-known/oauth-protected-resource")
@router.get("/.well-known/oauth-protected-resource/mcp")
def protected_resource() -> JSONResponse:
    return _described({"resource": resource(), "authorization_servers": [settings.public_url],
                       "scopes_supported": list(RIGHTS), "bearer_methods_supported": ["header"]})


@router.get("/.well-known/oauth-authorization-server")
def authorization_server() -> JSONResponse:
    return _described({
        "issuer": settings.public_url, "authorization_endpoint": settings.public_url + AUTHORIZE,
        "token_endpoint": settings.public_url + TOKEN, "response_types_supported": ["code"],
        "response_modes_supported": ["query"], "grant_types_supported": ["authorization_code", "refresh_token"],
        "code_challenge_methods_supported": ["S256"], "token_endpoint_auth_methods_supported": ["none"],
        "scopes_supported": list(RIGHTS), "client_id_metadata_document_supported": True,
        "authorization_response_iss_parameter_supported": True})


# ---------------------------------------------------------------- Der Assistent und seine Rückleitung


class Refused(Exception):
    """Anfrage, die nirgendwohin zurückgeleitet wird: `kind` ist die Seite aus dem Katalog `oauth_page`."""

    def __init__(self, kind: str, status: int = 400, **values: str) -> None:
        super().__init__(kind)
        self.kind, self.status, self.values = kind, status, values


class Document(BaseModel):
    """Angaben des Assistenten. Nur öffentliche Programme: Ein Geheimnis könnte clubforge nicht prüfen."""

    model_config = ConfigDict(extra="ignore")
    client_id: str
    client_name: str = Field(min_length=1)
    redirect_uris: list[str] = Field(min_length=1, max_length=50)
    token_endpoint_auth_method: Literal["none"] = "none"
    client_secret: None = None


@dataclass(frozen=True)
class Client:
    id: str
    host: str
    name: str
    redirect_uris: tuple[str, ...]


# ASCII ohne Leerraum, Anführungszeichen, Backslash und Fragment: Alles andere lesen Browser und Python womöglich
# verschieden
_HTTPS = re.compile(r"https://([a-z0-9.-]+)(?::443)?(/[!$-\[\]-~]*)?")
_LOCAL = re.compile(r"http://(localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?(/[!$-\[\]-~]*)?")
_cache: dict[str, tuple[float, Client]] = {}
_cache_lock = threading.Lock()


def client_host(client_id: str) -> str:
    """Server aus der Adresse des Programms, nach ihrer Form (Client ID Metadata Document § 3)."""
    problem = netguard.url_problem(client_id, oauth_extra_hosts())
    if problem or not client_id.isascii() or "\\" in client_id or "#" in client_id:
        raise Refused("client")
    u = urlsplit(client_id)
    if len(u.path) < 2 or any(p in (".", "..") for p in u.path.lower().replace("%2e", ".").split("/")):
        raise Refused("client")
    return (u.hostname or "").lower()


def _max_age(header: str) -> float:
    """Wie lange die Angaben gelten: höchstens eine Stunde, ohne Angabe fünf Minuten."""
    if re.search(r"no-store|no-cache", header, re.I):
        return 0
    found = re.search(r"max-age=(\d{1,9})", header, re.I)
    return min(int(found.group(1)), 3600) if found else 300


def _download(client_id: str) -> tuple[bytes, float]:
    http = netguard.client("clubforge-oauth/1", httpx.Timeout(FETCH_S), oauth_extra_hosts(), max_connections=1)
    netguard.deadline.at = time.monotonic() + FETCH_S
    try:
        with http, http.stream("GET", client_id, headers={"Accept": "application/json"}) as r:
            kind = r.headers.get("content-type", "").split(";")[0].strip().lower()
            if r.status_code != 200 or not (kind == "application/json" or kind.endswith("+json")):
                raise ValueError("keine Angaben")
            data = b""
            for chunk in r.iter_raw(4096):
                data += chunk
                if len(data) > MAX_DOCUMENT:
                    raise ValueError("zu groß")
            return data, _max_age(r.headers.get("cache-control", ""))
    finally:
        netguard.deadline.at = None


def load_client(client_id: str) -> Client:
    """Angaben des Assistenten. Aufrufer prüfen vorher, ob der Verein den Server erlaubt. Fehler merkt sich niemand."""
    now = time.monotonic()
    with _cache_lock:
        if (hit := _cache.get(client_id)) and hit[0] > now:
            return hit[1]
    host = client_host(client_id)
    try:
        data, keep = _download(client_id)
        doc = Document.model_validate(json.loads(data))
    except (httpx.HTTPError, httpx.InvalidURL, httpcore.NetworkError, httpcore.TimeoutException,
            httpcore.ProtocolError, netguard.Blocked, OSError, ValueError, ValidationError, RecursionError):
        raise Refused("unreachable", 502, host=host) from None
    name = clean(doc.client_name, 60)
    if doc.client_id != client_id or not name:
        raise Refused("client")
    client = Client(client_id, host, name, tuple(doc.redirect_uris))
    with _cache_lock:
        if len(_cache) >= 100:
            _cache.clear()
        if keep:
            _cache[client_id] = (now + keep, client)
    return client


def check_redirect(uri: str, client: Client) -> None:
    """Steht die Rückleitung so in den Angaben des Assistenten? Ob der Verein sie zulässt, sagt `_check_allowed`."""
    if m := _LOCAL.fullmatch(uri):
        for listed in client.redirect_uris:
            known = _LOCAL.fullmatch(listed)
            if known and known.group(1, 3) == m.group(1, 3) and int(m.group(2) or 80) < 65536:
                return
    elif _HTTPS.fullmatch(uri) and uri in client.redirect_uris:
        return
    raise Refused("redirect")


LOCAL_HOSTS = ("localhost", "127.0.0.1", "::1")


def _check_allowed(cfg: dict[str, dict], host: str, back: str | None = None) -> None:
    """Was der Verein zulässt: den Server, der für den Assistenten bürgt, und den, an den es zurückgeht (`back`, sobald
    er feststeht). Dieselbe Regel hat `cf_oauth_listed` (Migration 0062) für das Beenden; ein Test vergleicht beide."""
    listed = club_config.assistants(cfg)
    if host not in listed:
        raise Refused("not_listed", 403, host=host)
    if back in LOCAL_HOSTS:
        if not club_config.local_assistants(cfg):
            raise Refused("local_off", 403)
    elif back is not None and back not in (host, *listed):
        raise Refused("redirect")


def _back_host(uri: str) -> str:
    return urlsplit(uri).hostname or ""


def _still_allowed(conn: Connection, host: str, redirect_uri: str) -> None:
    """Vor dem Schreiben noch einmal, abgestimmt mit einer gleichzeitigen Änderung der Liste: Was danach entsteht, hätte
    `end_unlisted` verpasst."""
    club_config.lock_assistants(conn, shared=True)
    _check_allowed(club_config.load(conn), host, _back_host(redirect_uri))


# ---------------------------------------------------------------- Zustimmung


@dataclass(frozen=True)
class Asked:
    """Geprüfte Anfrage; die Seite trägt sie verschlüsselt zurück, gebunden an die Sitzung."""

    client_id: str
    client_name: str
    client_host: str
    redirect_uri: str
    state: str
    challenge: str
    rights: tuple[str, ...]


def _go(back: str, **params: str) -> Response:
    """Zurück zum Assistenten, immer mit `iss` (RFC 9207): Er erkennt daran, wer ihm antwortet."""
    query = urlencode({**{k: v for k, v in params.items() if v}, "iss": settings.public_url})
    r = RedirectResponse(f"{back}{'&' if '?' in back else '?'}{query}", status_code=303,
                         headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"})
    r.delete_cookie(PENDING, path="/", secure=True, httponly=True, samesite="lax")
    return r


def _refused(request: Request, e: Refused) -> Response:
    loc = request_locale(request)
    return page(request, e.kind, e.status, template="oauth_page",
                detail=tr(loc, f"oauth_page.{e.kind}.detail", "", **e.values))


def _session(request: Request) -> auth.Principal | None:
    p = auth.page_principal(request)
    try:
        return p and auth.current(p)
    except Problem:
        raise Refused("no_access", 403) from None


def _single(query: str, limit: int) -> dict[str, str]:
    """Felder einer Anfrage; doppelte sind ungültig (OAuth 2.1 § 3.1)."""
    if len(query) > limit:
        raise ValueError
    pairs = parse_qsl(query, keep_blank_values=True, max_num_fields=40)
    out = dict(pairs)
    # Steuerzeichen erlaubt kein Feld (RFC 6749 Anhang A), ein Nullzeichen nähme die Datenbank nicht
    if len(out) != len(pairs) or any(re.search(r"[\x00-\x1f\x7f]", x) for pair in pairs for x in pair):
        raise ValueError
    return out


def _allowed(conn: Connection, member: UUID) -> list[Right]:
    return [r for r in RIGHTS if access.may_use(conn, target(r), member)]


def _box() -> Fernet:
    return Fernet(keys.derived_fernet_key("oauth-consent"))


def _consent(request: Request, p: auth.Principal, asked: Asked, *, hint: str = "", picked: tuple[str, ...] = ("read",),
             seen: dict | None = None) -> Response:
    """`seen`: Die Seite kommt mit einem Hinweis wieder; Zeitpunkt und Kennung bleiben."""
    loc = request_locale(request)
    with tx(p.member_id) as conn:
        cfg = club_config.load(conn)
        rights = [r for r in _allowed(conn, p.member_id) if r in asked.rights]
        member = conn.execute(text("SELECT display_name FROM member WHERE id = :m"), {"m": p.member_id}).scalar_one()
    if not rights:
        raise Refused("not_granted", 403)
    local = bool(_LOCAL.fullmatch(asked.redirect_uri))
    u = urlsplit(asked.redirect_uri)
    # eine IPv6-Adresse kennt die CSP nicht (CSP 3 § 2.3.1): dort nur das Schema
    target_ = "http:" if u.hostname == "::1" else f"{u.scheme}://{u.netloc}"
    words = {"events": club_config.term("event", cfg, locale=loc).other,
             "groups": club_config.term("group", cfg, locale=loc).other}
    sealed = _box().encrypt(json.dumps({
        "m": str(p.member_id), "s": str(p.session_id), "at": time.time(), "id": str(uuid7()), **(seen or {}),
        "q": asked.__dict__}).encode()).decode()

    def say_(key: str, **values: str) -> str:
        return tr(loc, f"oauth_page.consent.{key}", "", **values)

    # Chrome prüft auch die Weiterleitung nach dem Absenden gegen form-action
    csp = ("default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; font-src 'self'; base-uri 'none'; "
           f"form-action 'self' {target_}; frame-ancestors 'none'")
    r = page(request, "consent", 422 if hint else 200, template="oauth_page", csp=csp, sealed=sealed, action=AUTHORIZE,
             intro=say_("intro", name=asked.client_name), signed_in=say_("signed_in", member=member),
             facts=[(say_("program"), asked.client_host),
                    (say_("back"), "[::1]" if u.hostname == "::1" else u.hostname)],
             warning=say_("local") if local else "", hint=say_(hint) if hint else "", legend=say_("rights"),
             rights=[{"key": x, "label": getattr(RIGHT_LABEL[x], loc), "help": say_(f"help_{x}", **words),
                      "on": x in picked} for x in rights],
             provider=say_("provider", name=asked.client_name), deny=say_("deny"))
    r.headers["Referrer-Policy"] = "same-origin"  # sonst nennt das Formular `Origin: null`
    return r


def _to_login(query: str) -> Response:
    """Zur Anmeldung und danach zurück. Die Anfrage wartet im Cookie und wird dann von vorn geprüft; die Adresse nennt
    sie nicht. Ob die Anmeldung frisch genug ist, fragt die App selbst nach (`server-page.tsx`)."""
    r = RedirectResponse(f"/anmelden?{urlencode({'next': AUTHORIZE}, quote_via=quote, safe='/')}", status_code=303,
                         headers={"Cache-Control": "no-store"})
    r.set_cookie(PENDING, base64.urlsafe_b64encode(query.encode()).decode().rstrip("="), max_age=900, httponly=True,
                 secure=True, samesite="lax", path="/")
    return r


def _authorize(request: Request) -> Response:
    with tx() as conn:
        cfg = available(conn)
    if cfg is None:
        raise Refused("off", 404)
    query = request.url.query
    if not query:  # Rückkehr von der Anmeldung
        query = _unpack(request.cookies.get(PENDING))
        if not query:
            raise Refused("start_again")
        return RedirectResponse(f"{AUTHORIZE}?{query}", status_code=303, headers={"Cache-Control": "no-store"})
    try:
        a = _single(query, MAX_QUERY)
    except ValueError:
        raise Refused("client") from None
    host = client_host(a.get("client_id", ""))
    _check_allowed(cfg, host)
    p = _session(request)
    if p is None:
        return _to_login(query)
    with tx() as conn:
        if not auth.fresh_login(conn, p.session_id):
            return _to_login(query)
        limited = over_limit(conn, "oauth_authorize", str(p.member_id))
    if limited:
        raise Refused("too_often", 429)
    client = load_client(a["client_id"])
    back = a.get("redirect_uri", "")
    check_redirect(back, client)
    _check_allowed(cfg, host, _back_host(back))
    # Ab hier sind Programm und Rückleitung geprüft: Fehler erfährt der Assistent
    state = a.get("state", "")
    if a.get("response_type") != "code":
        return _go(back, error="unsupported_response_type", state=state)
    if a.get("code_challenge_method") != "S256" or not re.fullmatch(r"[A-Za-z0-9_-]{43}", a.get("code_challenge", "")):
        return _go(back, error="invalid_request", error_description="PKCE with S256 is required", state=state)
    if a.get("resource") != resource():
        return _go(back, error="invalid_target", state=state)
    wanted = a.get("scope", "").split()
    rights = tuple(r for r in RIGHTS if not wanted or r in wanted)  # ohne Angabe alles zur Auswahl
    if not rights:
        return _go(back, error="invalid_scope", state=state)
    return _consent(request, p, Asked(client.id, client.name, client.host, back, state, a["code_challenge"],
                                      rights))


def _unpack(cookie: str | None) -> str:
    try:
        query = base64.urlsafe_b64decode((cookie or "") + "=" * (-len(cookie or "") % 4)).decode("ascii")
    except ValueError:
        return ""
    return query if len(query) <= MAX_QUERY and query.isprintable() else ""


@router.get(AUTHORIZE)
def authorize(request: Request) -> Response:
    try:
        return _authorize(request)
    except Refused as e:
        return _refused(request, e)


async def _form(request: Request) -> str:
    """Formular selbst lesen, höchstens `MAX_FORM` Bytes."""
    data = b""
    async for chunk in request.stream():
        data += chunk
        if len(data) > MAX_FORM:
            return ""
    return data.decode("ascii", "replace")


@router.post(AUTHORIZE)
async def decide(request: Request) -> Response:
    body = await _form(request)
    try:
        return await run_in_threadpool(_decide, request, body)
    except Refused as e:
        return _refused(request, e)


def _decide(request: Request, body: str) -> Response:
    u = urlsplit(settings.public_url)
    if request.headers.get("origin", "").lower() != f"{u.scheme}://{u.netloc}".lower() \
            or request.headers.get("sec-fetch-site", "same-origin") != "same-origin":
        raise Refused("expired", 403)
    p = _session(request)
    form = parse_qs(body)
    try:
        sealed = json.loads(_box().decrypt((form.get("request") or [""])[0].encode(), ttl=CONSENT_TTL_S))
    except (InvalidToken, ValueError):
        raise Refused("expired") from None
    if p is None or (sealed["m"], sealed["s"]) != (str(p.member_id), str(p.session_id)):
        raise Refused("expired", 403)
    asked = Asked(**{**sealed["q"], "rights": tuple(sealed["q"]["rights"])})
    with tx() as conn:
        cfg = available(conn)
    if cfg is None:
        raise Refused("off", 404)
    _check_allowed(cfg, asked.client_host, _back_host(asked.redirect_uri))
    if form.get("decision") != ["allow"]:
        return _go(asked.redirect_uri, error="access_denied", state=asked.state)
    picked = tuple(r for r in asked.rights if r in form.get("right", []))
    seen = {k: sealed[k] for k in ("at", "id")}
    if time.time() - sealed["at"] < CONSENT_WAIT_S:  # untergeschobener Doppelklick
        return _consent(request, p, asked, hint="too_fast", picked=picked, seen=seen)
    if not picked:
        return _consent(request, p, asked, hint="pick_one", picked=(), seen=seen)
    # aus der Kennung der Seite: Ein Doppelklick bekommt denselben Code noch einmal, die Datenbank kennt nur den Hash
    code = base64.urlsafe_b64encode(hmac.digest(keys.derived_fernet_key("oauth-code"), sealed["id"].encode(),
                                                "sha256")).decode().rstrip("=")
    with tx(p.member_id) as conn:
        # Reihenfolge der Sperren: Migration 0062
        _still_allowed(conn, asked.client_host, asked.redirect_uri)
        room = conn.execute(text("SELECT cf_oauth_room(:p, :r, :n)"),
                            {"p": sealed["id"], "r": list(picked), "n": MAX_CONNECTIONS}).scalar_one()
        try:
            auth.hold_account(conn, p.session_id)
        except Problem:  # eben abgemeldet, gesperrt oder ausgetreten
            raise Refused("expired", 403) from None
        if not auth.fresh_login(conn, p.session_id):  # die Seite war offen, bis die Anmeldung zu alt war
            return _to_login(urlencode({"response_type": "code", "client_id": asked.client_id,
                                        "redirect_uri": asked.redirect_uri, "state": asked.state,
                                        "code_challenge": asked.challenge, "code_challenge_method": "S256",
                                        "resource": resource(), "scope": " ".join(asked.rights)}))
        if not set(picked) <= set(_allowed(conn, p.member_id)):
            raise Refused("not_granted", 403)
        if room == "used":
            raise Refused("used", 409)
        if room == "full":
            raise Refused("too_many", 409)
        if room == "ok":
            conn.execute(text("""INSERT INTO oauth_code (id, code_hash, member_id, client_id, client_name, redirect_uri,
                                                         redirect_host, challenge, resource, rights, expires_at)
                                 VALUES (:i, :h, :m, :c, :n, :u, :rh, :ch, :res, :r, now() + :ttl)"""),
                         {"i": sealed["id"], "h": token_hash(code), "m": p.member_id, "c": asked.client_id,
                          "n": asked.client_name, "u": asked.redirect_uri, "rh": _back_host(asked.redirect_uri),
                          "ch": asked.challenge, "res": resource(), "r": list(picked), "ttl": CODE_TTL})
    return _go(asked.redirect_uri, code=code, state=asked.state)


# ---------------------------------------------------------------- Token


class TokenError(Exception):
    """Antwort nach RFC 6749 § 5.2; `invalid_grant` heißt für den Assistenten: neu verbinden. `known`: Der Code oder das
    Token ist echt, nur nicht mehr brauchbar; das ist kein Rateversuch und wird nie gebremst."""

    def __init__(self, error: str, status: int = 400, retry_after: int | None = None, *, known: bool = False) -> None:
        super().__init__(error)
        self.error, self.status, self.retry_after, self.known = error, status, retry_after, known


@router.post(TOKEN)
async def token(request: Request) -> Response:
    body = await _form(request)
    headers = {"Cache-Control": "no-store", "Pragma": "no-cache"}
    try:
        return JSONResponse(await run_in_threadpool(_token, request, body), headers=headers)
    except TokenError as e:
        if e.retry_after:
            headers["Retry-After"] = str(e.retry_after)
        return JSONResponse({"error": e.error}, status_code=e.status, headers=headers)


def _token(request: Request, body: str) -> dict:
    with tx() as conn:
        cfg = available(conn)
    if cfg is None:  # ruht nur: das Token bleibt gültig, bis der Verein wieder einschaltet
        raise TokenError("temporarily_unavailable", 503, 3600)
    try:
        return _exchange(cfg, _single(body, MAX_FORM))
    except (TokenError, ValueError) as e:
        # Gebremst wird nur, was geraten sein kann: Hinter einer Adresse stehen bei Anbietern viele Personen. Einen Code
        # oder ein Token zu prüfen kostet einen Hash und einen Griff in den Index. Wessen Verbindung beendet ist, der
        # muss das auch dann erfahren, wenn andere die Grenze gefüllt haben: Bei 429 versuchte es der Assistent weiter,
        # statt zum Neuverbinden aufzufordern. Andere Status sind Grenze oder Pause, kein Fehler des Assistenten.
        if getattr(e, "status", 400) == 400 and not getattr(e, "known", False):
            ip = _client_ip(request)
            with tx() as conn:
                limited = over_limit(conn, "oauth_denied", ip, record=False)
                if not limited:
                    over_limit(conn, "oauth_denied", ip)
            if limited:
                raise TokenError("temporarily_unavailable", 429, 900) from None
        raise e if isinstance(e, TokenError) else TokenError("invalid_request") from None


def _exchange(cfg: dict[str, dict], f: dict[str, str]) -> dict:
    kind = f.get("grant_type")
    if kind not in ("authorization_code", "refresh_token"):
        raise TokenError("unsupported_grant_type" if kind else "invalid_request")
    client_id = f.get("client_id", "")
    try:
        host = client_host(client_id)
    except Refused:
        raise TokenError("invalid_client") from None
    # Ob der Server noch zugelassen ist, prüfen beide erst nach dem Nachschlagen: Mit ihm endeten seine Verbindungen,
    # und wer eine hatte, soll das erfahren
    if kind == "refresh_token":
        return _renew(cfg, f, client_id)
    return _first(f, client_id, listed=host in club_config.assistants(cfg))


def _pair() -> tuple[str, str]:
    return ACCESS_PREFIX + secrets.token_urlsafe(32), REFRESH_PREFIX + secrets.token_urlsafe(32)


def _answer(access_token: str, refresh_token: str, rights: list[str]) -> dict:
    return {"access_token": access_token, "token_type": "Bearer", "expires_in": int(ACCESS_TTL.total_seconds()),
            "refresh_token": refresh_token, "scope": " ".join(r for r in RIGHTS if r in rights)}


def _note_reuse(conn: Connection, connection: UUID, name: str, member: UUID) -> None:
    audit.write(conn, None, "assistant.reuse", "oauth_connection", connection,
                before={"name": name, "member_id": member})


def _first(f: dict[str, str], client_id: str, *, listed: bool) -> dict:
    # Eigene Transaktion: Verbraucht ist der Code auch dann, wenn danach etwas nicht stimmt
    with tx() as conn:
        c = conn.execute(text("SELECT * FROM cf_oauth_take_code(:h)"),
                         {"h": token_hash(f.get("code", ""))}).one_or_none()
        if c is not None and c.ended:
            _note_reuse(conn, c.ended, c.client_name, c.member_id)
    if c is None:
        raise TokenError("invalid_grant" if listed else "unauthorized_client")
    verifier = f.get("code_verifier", "")
    if c.state != "ok" or c.client_id != client_id or c.redirect_uri != f.get("redirect_uri") \
            or not re.fullmatch(r"[A-Za-z0-9._~-]{43,128}", verifier):
        raise TokenError("invalid_grant", known=True)
    proof = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    if not hmac.compare_digest(proof, c.challenge):
        raise TokenError("invalid_grant", known=True)
    if c.resource != resource() or f.get("resource") != c.resource:
        raise TokenError("invalid_target", known=True)
    (new, renew), cid = _pair(), uuid7()
    with tx() as conn:
        try:
            _still_allowed(conn, client_host(client_id), c.redirect_uri)
        except Refused:
            raise TokenError("unauthorized_client", known=True) from None
        made = conn.execute(text("SELECT * FROM cf_oauth_connect(:c, :i, :a, :r, :at, :rt, :n)"),
                            {"c": c.code_id, "i": cid, "a": token_hash(new), "r": token_hash(renew), "at": ACCESS_TTL,
                             "rt": REFRESH_TTL, "n": MAX_CONNECTIONS}).one_or_none()
        if made is None:
            raise TokenError("invalid_grant", known=True)
        # der Assistent handelt für die Person, die zugestimmt hat
        conn.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(made.member_id)})
        audit.write(conn, made.member_id, "assistant.connect", "oauth_connection", cid,
                    after={"name": made.client_name, "client_id": client_id, "rights": made.rights})
        emit(conn, "AssistantConnected", "oauth_connection", cid, made.member_id, {"member_id": made.member_id})
    return _answer(new, renew, made.rights)


def _renew(cfg: dict[str, dict], f: dict[str, str], client_id: str) -> dict:
    if f.get("resource", resource()) != resource():
        raise TokenError("invalid_target")
    new, renew = _pair()
    with tx() as conn:
        t = conn.execute(text("SELECT * FROM cf_oauth_refresh(:h, :c, :res, :a, :r, :at, :rt)"),
                         {"h": token_hash(f.get("refresh_token", "")), "c": client_id, "res": resource(),
                          "a": token_hash(new), "r": token_hash(renew), "at": ACCESS_TTL,
                          "rt": REFRESH_TTL}).one_or_none()
        if t is not None and t.state == "ok":
            # wirft und nimmt das Erneuern zurück: Das alte Token gilt weiter
            if over_limit(conn, "oauth_refresh", str(t.connection_id)):
                raise TokenError("temporarily_unavailable", 429, 3600)
            try:
                _check_allowed(cfg, client_host(client_id), t.redirect_host)
            except Refused:
                raise TokenError("invalid_grant", known=True) from None
        elif t is not None and t.state == "reused":
            _note_reuse(conn, t.connection_id, t.client_name, t.member_id)
    if t is None or t.state != "ok":
        raise TokenError("invalid_grant", known=t is not None)
    return _answer(new, renew, t.rights)


# ---------------------------------------------------------------- Zugang zu /mcp


def current_assistant(response: Response, authorization: Annotated[str | None, Header()] = None) -> Personal:
    """Wer an `/mcp` handelt: ein Assistent mit Token oder ein Key. Nur hier zählen Token; `current_personal` kennt sie
    nicht, denn ausgestellt sind sie für `/mcp`."""
    raw = authorization[7:].strip() if authorization and authorization[:7].lower() == "bearer " else ""
    if not raw or raw.startswith(KEY_PREFIX):
        return current_personal(response, authorization)
    with tx() as conn:
        club_config.require_module(conn, MODULE)
        cfg = club_config.load(conn)
        c = conn.execute(text("SELECT * FROM cf_oauth_login(:h, :r)"),
                         {"h": token_hash(raw), "r": resource()}).one_or_none()
    if c is None:
        raise Problem(401, "invalid_token", "Dieser Zugang gilt nicht")
    if c.state != "ok":
        raise Problem(401, f"token_{c.state}",
                      "Dieser Zugang ist abgelaufen" if c.state == "expired" else "Diese Verbindung wurde getrennt")
    if c.used > PER_MINUTE:
        raise RateLimited("rate_limited", say("detail.personal_rate", "Höchstens {n} Anfragen pro Minute und Zugang",
                                              n=PER_MINUTE))
    try:
        _check_allowed(cfg, urlsplit(c.client_id).hostname or "", c.redirect_host)
    except Refused:
        raise Problem(403, "assistant_not_allowed", "Der Verein lässt diesen Assistenten nicht mehr zu. Wende dich an "
                                                    "die Vereins-Admins.") from None
    return Personal(c.member_id, frozenset(c.granted), "oauth", c.connection_id, c.name)
