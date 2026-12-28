"""OpenID Connect für Apps des Vereins: Anmelden mit Code und PKCE, ID-Token, `userinfo`, Abmelden.

- Fehler an App oder Rückleitung zeigt clubforge selbst. Eine Weiterleitung wäre genau dann offen für alle. Verglichen
  wird zeichengleich.
- Eine Zustimmung braucht es nicht, die App hat der Verein eingetragen. Vor der ersten Anmeldung steht ein Hinweis,
  welche Angaben hinausgehen, und erneut, sobald eine dazukommt. Mehr als dort stand geht nie hinaus (`cf_oidc_claims`).
- Freigabe, Sitzung und App prüft jeder Schritt neu: `authorize`, `token` und `userinfo`.
- Jede App weist sich mit einem Geheimnis aus. PKCE ist Pflicht; für Software, die es nicht kann, schaltet es der Admin
  je App ab.
- `iss` ist nicht die Adresse des Vereins, sondern der eigene Pfad: So greift kein MCP-Client nach dieser Beschreibung
  und keine App nach der für Assistenten (personal/oauth.py)."""

import base64
import hashlib
import json
import re
import secrets
import time
from dataclasses import asdict, dataclass, replace
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import parse_qs, quote, unquote_plus, urlencode, urlsplit
from uuid import UUID

import jwt
from cryptography.fernet import Fernet, InvalidToken
from fastapi import APIRouter, Request, Response
from fastapi.responses import JSONResponse, RedirectResponse
from pydantic import BaseModel
from sqlalchemy import Connection, text
from starlette.concurrency import run_in_threadpool

from .. import access, audit, auth, club_config, keys
from ..db import tx
from ..errors import Problem
from ..forms import MAX_FORM, Refused, own_origin, proves, read_form, single
from ..i18n import request_locale
from ..i18n import t as tr
from ..ids import uuid7
from ..integrations import token_hash
from ..login_email import _client_ip, over_limit, page
from ..personal import RIGHT_LABEL
from . import BASE, CLAIMS, MODULE, SCOPE_OF, api, issuer

AUTHORIZE, CONFIRM = f"{BASE}/authorize", f"{BASE}/authorize/confirm"
LOGOUT, LOGOUT_CONFIRM = f"{BASE}/logout", f"{BASE}/logout/confirm"
ACCESS_PREFIX = "cfa_"
CODE_TTL, ACCESS_TTL, ID_TOKEN_TTL_S = timedelta(seconds=60), timedelta(minutes=5), 600
NOTICE_TTL_S, WAIT_TTL_S = 600, 900
CONSENT_WAIT_S = 1.0  # so lange muss eine Zustimmung mindestens zu sehen sein
MAX_QUERY = 2500  # wartet verschlüsselt in einem Cookie, und mehr als 4 KB nimmt kein Browser
MAX_LOGOUT = 8000
WAITING = "__Host-cf_oidc_wait"  # Anfrage, die auf die Anmeldung wartet, mit ihrem Beginn
SCOPES = ("openid", *SCOPE_OF.values())
NO_STORE = {"Cache-Control": "no-store", "Pragma": "no-cache"}

router = APIRouter(include_in_schema=False)


def available(conn: Connection) -> bool:
    return club_config.modules(club_config.load(conn))[MODULE]


def _on() -> bool:
    with tx() as conn:
        return available(conn)


# ---------------------------------------------------------------- Beschreibung


@router.get(f"{BASE}/.well-known/openid-configuration")
def discovery() -> JSONResponse:
    with tx() as conn:
        if not available(conn):
            raise Problem(404, "not_found", "Dieser Verein ist kein Anmeldedienst für Apps")
        acts = api.on(conn)  # Apps dürfen im Namen der Person handeln
    base = issuer()
    return JSONResponse({
        "issuer": base, "authorization_endpoint": f"{base}/authorize", "token_endpoint": f"{base}/token",
        "userinfo_endpoint": f"{base}/userinfo", "jwks_uri": f"{base}/jwks.json",
        "end_session_endpoint": f"{base}/logout", "scopes_supported": [*SCOPES, *(api.SCOPES if acts else ())],
        "response_types_supported": ["code"], "response_modes_supported": ["query"],
        "grant_types_supported": ["authorization_code", *(["refresh_token"] if acts else [])],
        "subject_types_supported": ["pairwise"],
        "id_token_signing_alg_values_supported": ["RS256"], "code_challenge_methods_supported": ["S256"],
        "token_endpoint_auth_methods_supported": ["client_secret_basic", "client_secret_post"],
        "claims_supported": ["iss", "sub", "aud", "exp", "iat", "auth_time", "nonce", "sid", "name", "email",
                             "email_verified", "roles", "groups", "external_id"],
        "prompt_values_supported": ["none", "login", "consent", "select_account"],
        "claims_parameter_supported": False, "request_parameter_supported": False,
        "request_uri_parameter_supported": False, "authorization_response_iss_parameter_supported": True,
        "backchannel_logout_supported": True, "backchannel_logout_session_supported": True},
        headers={"Cache-Control": "public, max-age=300"})


@router.get(f"{BASE}/jwks.json")
def jwks() -> JSONResponse:
    """Auch bei ausgeschaltetem Modul: Abmeldungen gehen weiter hinaus und müssen prüfbar bleiben."""
    return JSONResponse(keys.oidc_jwks(), headers={"Cache-Control": "public, max-age=3600"})


# ---------------------------------------------------------------- Anmeldung


@dataclass(frozen=True)
class Asked:
    """Geprüfte Anfrage; der Hinweis trägt sie verschlüsselt zurück, gebunden an die Sitzung."""

    client_id: str
    redirect_uri: str
    state: str
    nonce: str | None
    challenge: str | None
    scope: str
    api: tuple[str, ...] = ()  # Rechte an der persönlichen API, um die es geht (`api.wanted`)


class Back(Exception):
    """Fehler, den die App erfährt (RFC 6749 § 4.1.2.1)"""

    def __init__(self, error: str, detail: str = "") -> None:
        super().__init__(error)
        self.error, self.detail = error, detail


def _app(client_id: str) -> Any:
    with tx() as conn:
        app = conn.execute(text("SELECT * FROM cf_oidc_app(:c)"), {"c": client_id}).one_or_none()
    if app is None or not app.enabled:
        raise Refused("client")
    return app


def _go(back: str, **params: str) -> Response:
    """Zurück zur App, immer mit `iss` (RFC 9207): Sie erkennt daran, wer ihr antwortet."""
    query = urlencode({**{k: v for k, v in params.items() if v}, "iss": issuer()})
    r = RedirectResponse(f"{back}{'&' if '?' in back else '?'}{query}", status_code=303,
                         headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"})
    r.delete_cookie(WAITING, path="/", secure=True, httponly=True, samesite="lax")
    return r


def _refused(request: Request, e: Refused) -> Response:
    return page(request, e.kind, e.status, template="oidc_page",
                detail=tr(request_locale(request), f"oidc_page.{e.kind}.detail", "", **e.values))


def _session(request: Request) -> auth.Principal | None:
    p = auth.page_principal(request)
    if p and p.second_factor:  # noch nicht fertig angemeldet: Die Anmeldeseite fragt danach und führt hierher zurück
        return None
    try:
        return p and auth.current(p)
    except Problem:
        raise Refused("no_access", 403) from None


def _box(purpose: str) -> Fernet:
    return Fernet(keys.derived_fernet_key(f"oidc-{purpose}"))


def _open(purpose: str, raw: str, ttl: int) -> dict | None:
    try:
        return json.loads(_box(purpose).decrypt(raw.encode(), ttl=ttl))
    except (InvalidToken, ValueError):
        return None


def _to_login(query: str, started: float | None, *, again: bool, consent: bool = False) -> Response:
    """Zur Anmeldung und danach zurück. Die Anfrage wartet im Cookie. `again`: Die App verlangt eine neue Anmeldung; das
    steht auch in der Adresse, damit die Seite den Anbieter gleich darum bittet. Entscheiden tut `_signed_in`.
    `consent`: clubforge selbst verlangt sie, weil die Person der App etwas erlauben soll (`auth.login_age`)."""
    path = urlencode({"next": AUTHORIZE, **({"again": "1"} if again else {})}, quote_via=quote, safe="/")
    r = RedirectResponse(f"/login?{path}", status_code=303, headers={"Cache-Control": "no-store"})
    waiting = json.dumps({"q": query, "at": started or time.time(), "again": again, "consent": consent})
    r.set_cookie(WAITING, _box("wait").encrypt(waiting.encode()).decode(), max_age=WAIT_TTL_S, httponly=True,
                 secure=True, samesite="lax", path="/")
    return r


@dataclass(frozen=True)
class Fresh:
    """Was die App an die Anmeldung stellt: `prompt=login` oder `max_age` in Sekunden"""

    login: bool = False
    max_age: int | None = None


def _signed_in(conn: Connection, session: UUID, want: Fresh, started: float | None) -> bool:
    """Genügt die Anmeldung? Sagt der Anbieter nicht, wann er die Person selbst angemeldet hat, zählt sie nie als
    neu."""
    s = conn.execute(text("SELECT created_at, idp_auth_at FROM session WHERE id = :s"), {"s": session}).one()
    if not want.login and want.max_age is None:
        return True
    if s.idp_auth_at == auth.IDP_AUTH_UNKNOWN:
        return False
    at = s.idp_auth_at or s.created_at
    # Seit dieser Anfrage neu angemeldet, auch beim Anbieter; eine Minute für dessen Uhr
    if started is not None and s.created_at.timestamp() >= started and at.timestamp() >= started - 60:
        return True
    return not want.login and (datetime.now(UTC) - at).total_seconds() <= (want.max_age or 0)


def _auth_time(conn: Connection, session: UUID) -> datetime:
    s = conn.execute(text("SELECT created_at, idp_auth_at FROM session WHERE id = :s"), {"s": session}).one()
    return s.created_at if s.idp_auth_at in (None, auth.IDP_AUTH_UNKNOWN) else s.idp_auth_at


def _check(a: dict[str, str], app: Any) -> tuple[Asked, Fresh, set[str]]:
    """Anfrage einer bekannten App mit geprüfter Rückleitung; Fehler erfährt die App."""
    for field in ("request", "request_uri", "registration"):
        if field in a:
            raise Back(f"{field}_not_supported")
    if a.get("response_type") != "code":
        raise Back("unsupported_response_type" if a.get("response_type") else "invalid_request")
    if a.get("response_mode", "query") != "query":
        raise Back("invalid_request", "only response_mode=query")
    wanted = a.get("scope", "").split()
    if "openid" not in wanted:
        raise Back("invalid_scope", "scope must contain openid")
    challenge = a.get("code_challenge")
    if challenge is not None or "code_challenge_method" in a or app.require_pkce:
        if a.get("code_challenge_method") != "S256" or not re.fullmatch(r"[A-Za-z0-9_-]{43}", challenge or ""):
            raise Back("invalid_request", "PKCE with S256 is required")
    elif not a.get("nonce"):  # ohne beides merkte die App nicht, dass ihr jemand einen fremden Code unterschiebt
        raise Back("invalid_request", "nonce or PKCE is required")
    prompt = set(a.get("prompt", "").split())
    if prompt - {"none", "login", "consent", "select_account"} or ("none" in prompt and len(prompt) > 1):
        raise Back("invalid_request", "unknown prompt")
    if not re.fullmatch(r"\d{1,9}", a.get("max_age", "0")):
        raise Back("invalid_request", "max_age must be a number")
    asked = Asked(a["client_id"], a["redirect_uri"], a.get("state", ""), a.get("nonce"), challenge,
                  " ".join(s for s in SCOPES if s in wanted), tuple(s for s in api.SCOPES if s in wanted))
    # clubforge kennt keine Auswahl zwischen Konten: Wer sie verlangt, bekommt die Anmeldung
    return asked, Fresh(bool(prompt & {"login", "select_account"}), int(a["max_age"]) if "max_age" in a else None), \
        prompt


def _authorize(request: Request) -> Response:
    if not _on():
        raise Refused("off", 404)
    query, started = request.url.query, None
    if not query:  # Rückkehr von der Anmeldung
        waiting = _open("wait", request.cookies.get(WAITING, ""), WAIT_TTL_S)
        if waiting is None:
            raise Refused("start_again")
        query, started = waiting["q"], waiting["at"]
    try:
        a = single(query, MAX_QUERY)
    except ValueError:
        raise Refused("client") from None
    app = _app(a.get("client_id", ""))
    if a.get("redirect_uri") not in app.redirect_uris:
        raise Refused("redirect", name=app.name)
    try:
        asked, want, prompt = _check(a, app)
        return _continue(request, app, asked, want, prompt, a.get("id_token_hint"), query, started)
    except Back as e:
        return _go(a["redirect_uri"], error=e.error, error_description=e.detail, state=a.get("state", ""))


def _continue(request: Request, app: Any, asked: Asked, want: Fresh, prompt: set[str], hint: str | None, query: str,
              started: float | None) -> Response:
    silent = "none" in prompt
    try:
        p = _session(request)
    except Refused:
        if silent:
            raise Back("access_denied") from None
        raise
    if p is None:
        if silent:
            raise Back("login_required")
        return _to_login(query, started, again=want.login or want.max_age is not None)
    with tx(p.member_id) as conn:
        if not _signed_in(conn, p.session_id, want, started):
            if silent:
                raise Back("login_required")
            return _to_login(query, started, again=True)
        limited = over_limit(conn, "oidc_authorize", str(p.member_id))
        allowed = access.may_use(conn, access.APP, p.member_id, app.id)
        rights = api.wanted(conn, app.id, " ".join(asked.api))
        recent = auth.fresh_login(conn, p.session_id)
        s = conn.execute(text("""SELECT subject, seen_claims, ask_again, api_rights FROM oidc_subject
                                 WHERE app_id = :a AND member_id = :m"""),
                         {"a": app.id, "m": p.member_id}).one_or_none()
    if limited:
        raise Back("temporarily_unavailable") if silent else Refused("too_often", 429)
    if not allowed:
        raise Back("access_denied") if silent else Refused("not_granted", 403, name=app.name)
    if hint is not None:
        known = _hinted(hint)
        if known is None or known["aud"] != asked.client_id or s is None or known["sub"] != s.subject:
            raise Back("login_required")  # gemeint ist jemand anderes
    # Ohne PKCE nimmt niemand Rechte mit, auch wenn die Verwaltung es der App sonst erlässt
    if rights and asked.challenge is None:
        raise Back("invalid_request", "PKCE with S256 is required for api scopes")
    asked = replace(asked, api=tuple(rights))
    # An einer neuen Adresse zählt auch die alte Erlaubnis nicht
    agreed = set() if s is None or s.ask_again or "consent" in prompt else set(s.api_rights)
    ask = tuple(r for r in rights if r not in agreed)
    if s is None or s.ask_again or not set(app.claims) <= set(s.seen_claims) or "consent" in prompt or ask:
        if silent:
            raise Back("consent_required")
        if ask and not recent:
            return _to_login(query, started, again=True, consent=True)
        return _notice(request, p, app, asked, first=s is None, moved=s is not None and s.ask_again, ask=ask)
    return _issue(p, app.id, asked)


@router.get(AUTHORIZE)
def authorize(request: Request) -> Response:
    try:
        return _authorize(request)
    except Refused as e:
        return _refused(request, e)


@router.post(AUTHORIZE)
async def authorize_post(request: Request) -> Response:
    """Eine App darf die Anfrage auch als Formular schicken (OIDC Core § 3.1.2.1). Von einer fremden Seite aus fehlt
    dabei das Cookie (SameSite), deshalb noch einmal als Aufruf der Seite."""
    body = await read_form(request)
    if not body or len(body) > MAX_QUERY:
        return _refused(request, Refused("client"))
    try:
        query = urlencode(single(body, MAX_QUERY))
    except ValueError:
        return _refused(request, Refused("client"))
    return RedirectResponse(f"{AUTHORIZE}?{query}", status_code=303, headers={"Cache-Control": "no-store"})


class PendingOut(BaseModel):
    fresh: bool
    provider_stale: bool


@router.get(f"{BASE}/pending")
def pending(request: Request, p: auth.CurrentPrincipal) -> PendingOut:
    """Für die Web-App unter `/login`: Geht es mit dieser Anmeldung weiter, oder verlangt die wartende App eine neue?
    Entscheiden tut danach `authorize`."""
    waiting = _open("wait", request.cookies.get(WAITING, ""), WAIT_TTL_S)
    if waiting is None or not waiting["again"]:
        return PendingOut(fresh=True, provider_stale=False)
    try:
        a = single(waiting["q"], MAX_QUERY)
        _, want, _ = _check(a, _app(a.get("client_id", "")))
    except (ValueError, KeyError, Refused, Back):
        return PendingOut(fresh=True, provider_stale=False)  # den Fehler zeigt die Seite des Servers
    with tx() as conn:
        ok = _signed_in(conn, p.session_id, want, waiting["at"])
        if ok and waiting.get("consent"):
            ok = auth.fresh_login(conn, p.session_id)
        # eben erst hier angemeldet, und trotzdem nicht neu: Dann hat der Anbieter nicht neu gefragt
        at = conn.execute(text("SELECT created_at FROM session WHERE id = :s"), {"s": p.session_id}).scalar_one()
    return PendingOut(fresh=ok, provider_stale=not ok and at.timestamp() >= waiting["at"])


# ---------------------------------------------------------------- Hinweis


def _facts(conn: Connection, loc: str, app: Any) -> list[tuple[str, str]]:
    """Was hinausgeht, mit den eigenen Werten. Fehlt einer, steht das da: Die Angabe selbst ist trotzdem freigegeben."""
    mine = conn.execute(text("SELECT cf_oidc_preview(:a)"), {"a": app.id}).scalar() or {}

    def word(key: str) -> str:
        return tr(loc, f"oidc_page.notice.{key}", "")

    groups = conn.execute(text("SELECT name FROM rudel WHERE id = ANY(CAST(:i AS uuid[])) ORDER BY name"),
                          {"i": mine.get("groups", [])}).scalars().all()
    shown = {**mine, "roles": ", ".join(mine.get("roles", [])), "groups": ", ".join(groups)}
    group_word = club_config.term("group", club_config.load(conn), locale=loc).other
    return [(group_word if c == "groups" else word(c), str(shown.get(c) or word(f"no_{c}")))
            for c in CLAIMS if c in app.claims]


def _seen(p: auth.Principal, app: UUID) -> set[str]:
    with tx(p.member_id) as conn:
        return set(conn.execute(text("SELECT seen_claims FROM oidc_subject WHERE app_id = :a AND member_id = :m"),
                                {"a": app, "m": p.member_id}).scalar() or [])


def _notice(request: Request, p: auth.Principal, app: Any, asked: Asked, *, first: bool, moved: bool,
            ask: tuple[str, ...] = (), at: float | None = None) -> Response:
    """`ask`: Rechte an der API, die die Person noch erlauben muss; dafür hat die Seite einen eigenen Knopf. `at`: Sie
    kommt noch einmal, weil es zu schnell ging."""
    loc = request_locale(request)
    with tx(p.member_id) as conn:
        facts = _facts(conn, loc, app)
        cfg = club_config.load(conn)
        member = conn.execute(text("SELECT display_name FROM member WHERE id = :m"), {"m": p.member_id}).scalar_one()
    sealed = _box("notice").encrypt(json.dumps({"m": str(p.member_id), "s": str(p.session_id), "q": asdict(asked),
                                                "claims": list(app.claims), "ask": ask, "first": first, "moved": moved,
                                                "at": at or time.time()}).encode()).decode()
    u = urlsplit(asked.redirect_uri)
    # Chrome prüft auch die Weiterleitung nach dem Absenden gegen form-action; eine IPv6-Adresse kennt die CSP nicht
    target = "http:" if u.hostname == "::1" else f"{u.scheme}://{u.netloc}"
    csp = ("default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; font-src 'self'; base-uri 'none'; "
           f"form-action 'self' {target}; frame-ancestors 'none'")

    def word(key: str, **values: str) -> str:
        return tr(loc, f"oidc_page.notice.{key}", "", **values)

    terms = {"events": club_config.term("event", cfg, locale=loc).other,
             "groups": club_config.term("group", cfg, locale=loc).other}
    more = set(app.claims) - _seen(p, app.id)
    intro = "intro_moved" if moved else "intro_more" if more and not first else "intro_known" if not first \
        else "intro" if facts else "intro_bare"
    r = page(request, "notice", template="oidc_page", csp=csp, action=CONFIRM, sealed=sealed,
             intro=word(intro, name=app.name), facts=facts,
             signed_in=word("signed_in", member=member), target=word("target", host=u.netloc), cancel=word("cancel"),
             subject=word(f"subject{'' if facts else '_bare'}{'_api' if asked.api else ''}", name=app.name),
             rights=[(getattr(RIGHT_LABEL[r], loc), tr(loc, f"oauth_page.consent.help_{r}", "", **terms)) for r in ask],
             wants=word("wants", name=app.name), stop=word("stop", name=app.name), allow=word("allow"),
             only=word("only"), hint=word("too_fast") if at else "")
    r.headers["Referrer-Policy"] = "same-origin"  # sonst nennt das Formular `Origin: null`
    return r


@router.post(CONFIRM)
async def confirm(request: Request) -> Response:
    body = await read_form(request)
    try:
        return await run_in_threadpool(_confirm, request, body)
    except Refused as e:
        return _refused(request, e)


def _confirm(request: Request, body: str) -> Response:
    if not own_origin(request):
        raise Refused("expired", 403)
    if not _on():
        raise Refused("off", 404)
    p, form = _session(request), parse_qs(body)
    sealed = _open("notice", (form.get("request") or [""])[0], NOTICE_TTL_S)
    if sealed is None or p is None or (sealed["m"], sealed["s"]) != (str(p.member_id), str(p.session_id)):
        raise Refused("expired", 403)
    asked = Asked(**sealed["q"])
    app = _app(asked.client_id)
    if asked.redirect_uri not in app.redirect_uris:  # inzwischen ausgetragen
        raise Refused("redirect", name=app.name)
    decision, ask = form.get("decision"), set(sealed["ask"])
    if decision != ["continue"] and not (ask and decision == ["allow"]):
        return _go(asked.redirect_uri, error="access_denied", state=asked.state)
    allowed = ask and decision == ["allow"]
    if allowed and time.time() - sealed["at"] < CONSENT_WAIT_S:  # untergeschobener Doppelklick
        return _notice(request, p, app, asked, first=sealed["first"], moved=sealed["moved"], ask=tuple(sealed["ask"]),
                       at=sealed["at"])
    # „Nur anmelden“ lässt weg, was noch fehlt; was die Person früher erlaubt hat, bleibt
    asked = replace(asked, api=tuple(asked.api) if allowed else tuple(r for r in asked.api if r not in ask))
    with tx(p.member_id) as conn:
        if not access.may_use(conn, access.APP, p.member_id, app.id):
            raise Refused("not_granted", 403, name=app.name)
        # wie beim Öffnen der Seite: Wer an ein offenes Gerät kommt, soll nichts erlauben können
        if allowed and not auth.fresh_login(conn, p.session_id):
            raise Refused("expired", 403)
        conn.execute(text("""INSERT INTO oidc_subject AS s (app_id, member_id, subject, seen_claims)
                             VALUES (:a, :m, :s, CAST(:c AS text[]))
                             ON CONFLICT (app_id, member_id) DO UPDATE SET seen_at = now(), ask_again = false,
                               seen_claims = ARRAY(SELECT unnest(s.seen_claims)
                                                   UNION SELECT unnest(excluded.seen_claims) ORDER BY 1)"""),
                     {"a": app.id, "m": p.member_id, "s": secrets.token_urlsafe(18), "c": sorted(sealed["claims"])})
        if allowed or sealed["moved"]:
            most = api.wanted(conn, app.id, " ".join(api.PREFIX + r for r in asked.api)) if allowed else []
            kept = [] if sealed["moved"] else conn.execute(
                text("SELECT api_rights FROM oidc_subject WHERE app_id = :a AND member_id = :m"),
                {"a": app.id, "m": p.member_id}).scalar_one()
            conn.execute(text("""UPDATE oidc_subject SET api_rights = :r, api_told = false
                                 WHERE app_id = :a AND member_id = :m"""),
                         {"r": sorted({*kept, *most}), "a": app.id, "m": p.member_id})
            if allowed:
                audit.write(conn, p.member_id, "app.api_allow", "oidc_app", app.id, note=app.name,
                            after={"rights": most})
    return _issue(p, app.id, asked)


def _issue(p: auth.Principal, app: UUID, asked: Asked) -> Response:
    code = secrets.token_urlsafe(32)
    with tx(p.member_id) as conn:
        try:
            auth.hold_account(conn, p.session_id)  # Sperren: Reihenfolge wie `cf_oidc_connect`
        except Problem:  # eben abgemeldet, gesperrt oder ausgetreten
            raise Refused("expired", 403) from None
        conn.execute(text("""INSERT INTO oidc_code (id, code_hash, app_id, member_id, session_id, redirect_uri,
                                                    challenge, nonce, scope, api_rights, auth_time, expires_at)
                             VALUES (:i, :h, :a, :m, :s, :r, :c, :n, :sc, :api, :at, now() + :ttl)"""),
                     {"i": uuid7(), "h": token_hash(code), "a": app, "m": p.member_id, "s": p.session_id,
                      "r": asked.redirect_uri, "c": asked.challenge, "n": asked.nonce, "sc": asked.scope,
                      "api": list(asked.api),
                      "at": _auth_time(conn, p.session_id), "ttl": CODE_TTL})
    return _go(asked.redirect_uri, code=code, state=asked.state)


# ---------------------------------------------------------------- Token


class TokenError(Exception):
    """Antwort nach RFC 6749 § 5.2. `known`: Die App hat sich ausgewiesen; das ist kein Rateversuch und wird nie
    gebremst."""

    def __init__(self, error: str, status: int = 400, *, known: bool = False, basic: bool = False) -> None:
        super().__init__(error)
        self.error, self.status, self.known, self.basic = error, status, known, basic


@router.post(f"{BASE}/token")
async def token(request: Request) -> Response:
    body = await read_form(request)
    headers = dict(NO_STORE)
    try:
        return JSONResponse(await run_in_threadpool(_token, request, body), headers=headers)
    except TokenError as e:
        if e.basic:
            headers["WWW-Authenticate"] = 'Basic realm="clubforge"'
        if e.status in (429, 503):
            headers["Retry-After"] = "900"
        return JSONResponse({"error": e.error}, status_code=e.status, headers=headers)


def _token(request: Request, body: str) -> dict:
    if not _on():  # ruht nur
        raise TokenError("temporarily_unavailable", 503)
    try:
        try:
            f = single(body, MAX_FORM)
        except ValueError:
            raise TokenError("invalid_request") from None
        app = _client(request.headers.get("authorization"), f)
        return _exchange(app, f)
    except TokenError as e:
        if not e.known:
            ip = _client_ip(request)
            with tx() as conn:
                limited = over_limit(conn, "oidc_denied", ip, record=False)
                if not limited:
                    over_limit(conn, "oidc_denied", ip)
            if limited:
                raise TokenError("temporarily_unavailable", 429) from None
        raise


@dataclass(frozen=True)
class App:
    id: UUID
    client_id: str


def _client(header: str | None, f: dict[str, str]) -> App:
    """Wer fragt? Das Geheimnis steht in der Kopfzeile oder im Formular, nie in beiden (RFC 6749 § 2.3)."""
    basic = header is not None and header[:6].lower() == "basic "
    if basic and "client_secret" in f:
        raise TokenError("invalid_request")
    client_id, secret = f.get("client_id", ""), f.get("client_secret", "")
    if basic:
        try:
            name, _, word = base64.b64decode(header[6:].strip(), validate=True).decode("ascii").partition(":")
        except ValueError:
            raise TokenError("invalid_client", 401, basic=True) from None
        if client_id and client_id != unquote_plus(name):
            raise TokenError("invalid_request")
        client_id, secret = unquote_plus(name), unquote_plus(word)
    if "\x00" in client_id:
        raise TokenError("invalid_client", 401, basic=basic)
    with tx() as conn:
        app = conn.execute(text("SELECT cf_oidc_client(:c, :h)"), {"c": client_id, "h": token_hash(secret)}).scalar()
    if app is None:
        raise TokenError("invalid_client", 401, basic=basic)
    return App(app, client_id)


def _renew(app: App, f: dict[str, str]) -> dict:
    with tx() as conn:
        if not api.on(conn):  # ruht nur
            raise TokenError("temporarily_unavailable", 503, known=True)
        state, connection, answer = api.renew(conn, app.id, app.client_id, f.get("refresh_token", ""),
                                              ACCESS_PREFIX + secrets.token_urlsafe(32))
        # wirft und nimmt das Erneuern zurück: Das alte Token gilt weiter
        if state == "ok" and over_limit(conn, "oauth_refresh", str(connection)):
            raise TokenError("temporarily_unavailable", 429, known=True)
    if state != "ok":
        raise TokenError("invalid_grant", known=True)
    return answer


def _exchange(app: App, f: dict[str, str]) -> dict:
    if f.get("grant_type") == "refresh_token":
        return _renew(app, f)
    if f.get("grant_type") != "authorization_code":
        raise TokenError("unsupported_grant_type" if f.get("grant_type") else "invalid_request", known=True)
    # Eigene Transaktion: Verbraucht ist der Code auch dann, wenn danach etwas nicht stimmt
    with tx() as conn:
        c = conn.execute(text("SELECT * FROM cf_oidc_take_code(:a, :h)"),
                         {"a": app.id, "h": token_hash(f.get("code", ""))}).one_or_none()
        if c is not None and c.state == "reused" and c.login_id:
            audit.write(conn, None, "app.code_reuse", "oidc_app", app.id, before={"member_id": c.member_id})
    if c is None or c.state != "ok" or c.redirect_uri != f.get("redirect_uri"):
        raise TokenError("invalid_grant", known=True)
    verifier = f.get("code_verifier")
    # Ein Verifier ohne Herausforderung heißt: Jemand hat sie unterwegs entfernt (RFC 9700 § 4.8.2)
    if (verifier is not None) if c.challenge is None else not proves(verifier or "", c.challenge):
        raise TokenError("invalid_grant", known=True)
    raw, login = ACCESS_PREFIX + secrets.token_urlsafe(32), uuid7()
    with tx() as conn:
        made = conn.execute(text("SELECT * FROM cf_oidc_connect(:c, :l, :t, :ttl)"),
                            {"c": c.code_id, "l": login, "t": token_hash(raw), "ttl": ACCESS_TTL}).one_or_none()
        acts = api.connect(conn, login, raw) if made is not None else None
    if made is None:
        raise TokenError("invalid_grant", known=True)
    now = int(time.time())
    half = hashlib.sha256(raw.encode()).digest()[:16]
    claims = {**released(made.claims, made.scope), "iss": issuer(), "sub": made.subject, "aud": app.client_id,
              "iat": now, "exp": now + ID_TOKEN_TTL_S, "auth_time": int(made.auth_time.timestamp()), "sid": str(login),
              "at_hash": base64.urlsafe_b64encode(half).decode().rstrip("="),
              **({"nonce": made.nonce} if made.nonce is not None else {})}
    key = keys.oidc_signing_key()
    return {"access_token": raw, "token_type": "Bearer", "expires_in": int(ACCESS_TTL.total_seconds()),
            **(acts or {}), "scope": " ".join(filter(None, (made.scope, acts and acts["scope"]))),
            "id_token": jwt.encode(claims, key.key, algorithm="RS256", headers={"kid": key.kid})}


def released(claims: dict, scope: str) -> dict:
    """Name und Mail nur, wenn die App danach gefragt hat; Rollen, Gruppen und ID kennt OpenID Connect nicht, sie gehen
    immer mit, wenn der Verein sie eingeschaltet hat."""
    out = {k: v for k, v in claims.items() if SCOPE_OF.get(k, "openid") in scope.split()}
    if "email" not in out:
        out.pop("email_verified", None)
    return out


# ---------------------------------------------------------------- userinfo


@router.get(f"{BASE}/userinfo")
@router.post(f"{BASE}/userinfo")
async def userinfo(request: Request) -> Response:
    header = request.headers.get("authorization", "")
    raw = header[7:].strip() if header[:7].lower() == "bearer " else ""
    if not raw and request.method == "POST":  # RFC 6750 § 2.2
        raw = (parse_qs(await read_form(request)).get("access_token") or [""])[0]
    return await run_in_threadpool(_userinfo, raw)


def _userinfo(raw: str) -> Response:
    if not raw:
        return Response(status_code=401, headers={**NO_STORE, "WWW-Authenticate": "Bearer"})
    if not _on():
        return JSONResponse({"error": "temporarily_unavailable"}, status_code=503,
                            headers={**NO_STORE, "Retry-After": "900"})
    with tx() as conn:
        r = conn.execute(text("SELECT * FROM cf_oidc_userinfo(:t)"), {"t": token_hash(raw)}).one_or_none()
    if r is None:
        return JSONResponse({"error": "invalid_token"}, status_code=401,
                            headers={**NO_STORE, "WWW-Authenticate": 'Bearer error="invalid_token"'})
    return JSONResponse({**released(r.claims, r.scope), "sub": r.subject}, headers=NO_STORE)


# ---------------------------------------------------------------- Abmelden


def _hinted(raw: str) -> dict | None:
    """Angaben aus einem ID-Token dieses Servers, auch einem abgelaufenen. Ein Token zum Abmelden ist keines."""
    try:
        head = jwt.get_unverified_header(raw)
        key = next(k for k in keys.oidc_keys() if k.kid == head.get("kid"))
        if head.get("typ", "JWT") != "JWT":
            return None
        c = jwt.decode(raw, key.key.public_key(), algorithms=["RS256"], issuer=issuer(),
                       options={"verify_exp": False, "verify_aud": False, "require": ["sub", "aud", "sid"]})
        return {"sub": str(c["sub"]), "aud": str(c["aud"]), "sid": UUID(c["sid"])}
    except (jwt.PyJWTError, StopIteration, ValueError):
        return None


@router.get(LOGOUT)
def logout(request: Request) -> Response:
    """Abmelden von der App aus (RP-Initiated Logout). Mit gültigem ID-Token endet die Anmeldung an dieser App. Bei
    clubforge bleibt die Person angemeldet, bis sie selbst etwas anderes will: Dieselbe Sitzung gilt für den Verein."""
    try:
        f = single(request.url.query, MAX_LOGOUT)
    except ValueError:
        return _refused(request, Refused("client"))
    known = _hinted(f["id_token_hint"]) if f.get("id_token_hint") else None
    client_id = f.get("client_id") or (known or {}).get("aud")
    if known and known["aud"] != client_id:
        known = None
    with tx() as conn:
        app = conn.execute(text("SELECT * FROM cf_oidc_app(:c)"), {"c": client_id}).one_or_none()
        if app is not None and known:
            conn.execute(text("SELECT cf_oidc_logout(:a, :l, :s)"), {"a": app.id, "l": known["sid"],
                                                                     "s": known["sub"]})
    back = f.get("post_logout_redirect_uri")
    # ohne Beleg nicht weiterleiten (RP-Initiated Logout § 3): Den Link soll jemand anderes geschrieben haben können
    if back and (app is None or not known or back not in app.post_logout_redirect_uris):
        back = None
    if back and f.get("state"):
        back += f"{'&' if '?' in back else '?'}{urlencode({'state': f['state']})}"
    p = auth.page_principal(request)
    if p is None and back:
        return RedirectResponse(back, status_code=303, headers={"Cache-Control": "no-store"})
    loc = request_locale(request)
    name = app.name if app is not None else ""
    sealed = _box("logout").encrypt(json.dumps({"s": str(p.session_id), "back": back}).encode()).decode() if p else ""
    u = urlsplit(back or "")
    csp = ("default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; font-src 'self'; base-uri 'none'; "
           f"form-action 'self'{f' {u.scheme}://{u.netloc}' if back else ''}; frame-ancestors 'none'")
    kind = "logout" if known and app else "logout_ask" if p else "logout_none"
    r = page(request, kind, template="oidc_page", csp=csp, sealed=sealed,
             action=LOGOUT_CONFIRM, back=back, back_text=tr(loc, "oidc_page.logout.back", "", name=name),
             intro=tr(loc, "oidc_page.logout.intro", "", name=name) if known and app else "")
    r.headers["Referrer-Policy"] = "same-origin"
    return r


@router.post(LOGOUT)
async def logout_post(request: Request) -> Response:
    """Wie `authorize_post`: Das Cookie kommt erst beim Aufruf der Seite mit."""
    try:
        query = urlencode(single(await read_form(request, MAX_LOGOUT), MAX_LOGOUT))
    except ValueError:
        return _refused(request, Refused("client"))
    return RedirectResponse(f"{LOGOUT}?{query}", status_code=303, headers={"Cache-Control": "no-store"})


@router.post(LOGOUT_CONFIRM)
async def logout_confirm(request: Request) -> Response:
    body = await read_form(request)
    return await run_in_threadpool(_logout_confirm, request, body)


def _logout_confirm(request: Request, body: str) -> Response:
    p = auth.page_principal(request)
    sealed = _open("logout", (parse_qs(body).get("request") or [""])[0], NOTICE_TTL_S)
    if not own_origin(request) or sealed is None or p is None or sealed["s"] != str(p.session_id):
        return _refused(request, Refused("expired", 403))
    with tx() as conn:  # der Trigger meldet auch die anderen Apps ab, in die diese Sitzung führte (0071)
        conn.execute(text("UPDATE session SET revoked_at = now(), revoked_reason = 'logout' "
                          "WHERE id = :s AND revoked_at IS NULL"), {"s": p.session_id})
    r = RedirectResponse(sealed["back"] or "/", status_code=303, headers={"Cache-Control": "no-store"})
    auth.clear_session_cookies(r)
    r.delete_cookie(auth.IDT_COOKIE, path="/api/v1/auth")
    return r
