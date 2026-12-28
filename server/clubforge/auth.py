"""Login und Sitzungen (SPEC-v2 § 3.5).

- Wie sich eine Person ausweist, entscheidet die Login-Vermittlung (`login_broker.py`, SPEC-anmeldung): Web bekommt
  danach eine Sitzung im Cookie, App und Desktop ein rotierendes Refresh-Token.
- Beide bekommen kurzlebige Access-Tokens (EdDSA, 5 min) für API und PowerSync.
"""

import hashlib
import json
import logging
import re
import secrets
import time
from contextlib import nullcontext
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from functools import lru_cache
from typing import Annotated, Any, Literal
from uuid import UUID

import jwt
from fastapi import APIRouter, Depends, Header, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlalchemy import Connection, text

from . import app_limits, keys
from .config import settings
from .db import tx
from .errors import Problem
from .ids import uuid7

router = APIRouter(prefix="/api/v1/auth")
log = logging.getLogger(__name__)

# `__Host-`: Der Browser nimmt das Cookie nur mit Secure, Path=/ und ohne Domain an. Ein Geschwister-Host (anderer
# Dienst des Vereins unter derselben Domain) kann es damit nicht setzen und niemandem eine Sitzung unterschieben.
SESSION_COOKIE = "__Host-cf_session"
# Name bis 0.7. Wird noch gelesen und umgeschrieben; solange das so ist, gilt der Schutz nur halb.
LEGACY_SESSION_COOKIE = "cf_session"
OIDC_COOKIE = "cf_oidc"
FRESH_LOGIN = timedelta(minutes=10)
# `session.idp_auth_at`, wenn der Anbieter kein `auth_time` nennt und clubforge keine neue Anmeldung verlangt hatte
# (`fresh`): Seine Sitzung kann beliebig alt sein, die Anmeldung zählt deshalb nie als frisch. NULL heißt dagegen: Link
# per Mail, oder verlangt und ohne Angabe.
IDP_AUTH_UNKNOWN = datetime(1970, 1, 1, tzinfo=UTC)
GRACE = timedelta(days=7)  # so lange darf man einen verlangten zweiten Schritt verschieben (second_factor.py)
APP_DELETION_GRACE = timedelta(days=30)  # Bedenkzeit, wie lifecycle.ANONYMIZE_AFTER
IDT_COOKIE = "cf_idt"  # `<weg>|<ID-Token>` als id_token_hint fürs Abmelden beim Anbieter (nur Web, HttpOnly)


# ---------------------------------------------------------------- OIDC-Konfiguration


@lru_cache
def oidc() -> dict:
    """Zugang zu Zitadel aus dem Bootstrap (nur mit Compose-Profil `zitadel`; sonst OSError)."""
    if not settings.zitadel_enabled:
        raise FileNotFoundError("Zitadel ist aus (Compose-Profil zitadel)")
    with open(settings.oidc_bootstrap) as f:
        return json.load(f)


# ---------------------------------------------------------------- Sitzungen


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


PLATFORMS = frozenset({"ios", "android", "macos", "windows", "linux", "web"})
_VERSION = re.compile(r"\d{1,4}\.\d{1,4}\.\d{1,4}(-[0-9A-Za-z.]{1,20})?")


def client_info(app_version: Any = None, platform: Any = None, os_major: Any = None) -> dict:
    """Angaben der App zu Version, Plattform und Hauptversion des Betriebssystems (Entwurf Diagnose § 3.1). Was nicht
    passt, zählt als nicht angegeben: Eine Anmeldung oder ein Refresh darf daran nie scheitern."""
    return {"app_version": app_version if isinstance(app_version, str) and _VERSION.fullmatch(app_version) else None,
            "platform": platform if isinstance(platform, str) and platform in PLATFORMS else None,
            "os_major": os_major if type(os_major) is int and 0 < os_major < 1000 else None}


def create_session(member_id: UUID, kind: str, device: str | None = None, platform: str | None = None,
                   app_version: str | None = None, os_major: int | None = None,
                   idp_auth_at: datetime | None = None, conn: Connection | None = None) -> tuple[UUID, str]:
    """`conn`: Beim Anmelden in der Transaktion, die `login_broker.check_member_may_login` aufgerufen hat."""
    sid = uuid7()
    token = secrets.token_urlsafe(32)
    now = datetime.now(UTC)
    with nullcontext(conn) if conn else tx() as conn:
        conn.execute(
            text("""INSERT INTO session (id, member_id, kind, token_hash, device_name, platform, app_version,
                                         os_major, expires_at, max_expires_at, idp_auth_at)
                    VALUES (:id, :m, :k, :h, :d, :p, :v, :os, :exp, :max, :idp)"""),
            {"id": sid, "m": member_id, "k": kind, "h": _hash(token), "d": device, "p": platform,
             "v": app_version, "os": os_major, "exp": now + timedelta(days=settings.session_idle_days),
             "max": now + timedelta(days=settings.session_max_days), "idp": idp_auth_at},
        )
        # erste Anmeldung festhalten (Migration 0047): erst danach sehen andere die Person, wenn der Verein das will
        conn.execute(text("SELECT cf_note_login(:m)"), {"m": member_id})
    return sid, f"{sid}.{token}"


def end_login_tickets(conn: Connection, member_id: UUID) -> int:
    """Macht angefangene Anmeldungen der Person ungültig: Einmal-Codes der App, Link und Code per Mail, Verknüpfen,
    Plugin-Seiten. Wer den Zugang beendet, ändert oder sperrt vorher ihre Zeile in `member`; Anmeldungen warten darauf
    (`login_broker.check_member_may_login`). Reihenfolge überall: `member`, `session`, `login_ticket`."""
    return conn.execute(text("DELETE FROM login_ticket WHERE member_id = :m AND used_at IS NULL"),
                        {"m": member_id}).rowcount


def login_age(conn: Connection, session_id: UUID | None) -> Literal["fresh", "session", "provider"]:
    """Ist die Anmeldung frisch genug für etwas, das den Zugang dauerhaft erweitert (Key, Anmeldeweg)?

    Die Sitzung muss noch gelten und höchstens zehn Minuten alt sein; Verlängern zählt nicht. Hat der Anbieter gesagt,
    wann er die Person selbst angemeldet hat (`auth_time`), darf auch das höchstens zehn Minuten her sein, sonst
    `provider`. Sagt er nichts, zählt die Anmeldung nur, wenn clubforge eine neue verlangt hatte (`IDP_AUTH_UNKNOWN`);
    sonst `session`, denn der Anbieter wurde gar nicht darum gebeten. Verlangt heißt nicht befolgt: Übergeht ein
    Anbieter die Bitte und nennt kein `auth_time`, fällt das nicht auf. Der Link per Mail hat kein `auth_time`."""
    s = conn.execute(text("""SELECT created_at > now() - :max AS session,
                                    coalesce(idp_auth_at = :unknown, false) AS unknown,
                                    coalesce(idp_auth_at > now() - :max, true) AS provider
                             FROM session WHERE id = :s AND revoked_at IS NULL"""),
                     {"s": session_id, "max": FRESH_LOGIN, "unknown": IDP_AUTH_UNKNOWN}).one_or_none()
    if s is None or not s.session or s.unknown:
        return "session"
    return "fresh" if s.provider else "provider"


def fresh_login(conn: Connection, session_id: UUID | None) -> bool:
    return login_age(conn, session_id) == "fresh"


def require_fresh_login(conn: Connection, session_id: UUID | None) -> None:
    """Bei Abläufen mit mehreren Schritten beim Start und beim Abschluss aufrufen."""
    age = login_age(conn, session_id)
    if age == "session":
        raise Problem(403, "login_required",
                      "Melde dich dafür neu an. Klappt es danach nicht, melde dich mit dem Link per Mail an oder "
                      "aktualisiere die App.")
    if age == "provider":
        raise Problem(403, "login_required", "Dein Anbieter hat dich nicht neu anmelden lassen. Melde dich dort ab und "
                                             "danach hier neu an, oder nimm den Link per Mail.")


def hold_account(conn: Connection, session_id: UUID) -> None:
    """Vor dem Anlegen von etwas, das ohne Sitzung weiter gilt (Key, Anmeldeweg): Sperre, Austritt, Konto-Löschung und
    „Alle Sitzungen beenden“ warten dann auf diese Transaktion und beenden auch das Neue (Migration 0057). Braucht
    `app.member_id`."""
    if not conn.execute(text("SELECT cf_hold_account(:s)"), {"s": session_id}).scalar():
        raise Problem(403, "login_required",
                      "Melde dich dafür neu an. Klappt es danach nicht, melde dich mit dem Link per Mail an oder "
                      "aktualisiere die App.")


@dataclass(frozen=True)
class Principal:
    member_id: UUID
    session_id: UUID
    # App-Konto gelöscht, 30 Tage Bedenkzeit (Migration 0050): Die Sitzung taugt nur zum Wiederherstellen (`current`)
    app_deletion_at: datetime | None = None
    # App-Sperre: Die Sitzung taugt nur dazu, das App-Konto zu löschen (`current`)
    app_blocked: bool = False
    # Zweiter Schritt (second_factor.py): `verify` = noch bestätigen, `setup` = Pflicht und Frist vorbei; bis dahin
    # taugt die Sitzung nur dafür (`current`). Nur mit Frist: `second_factor_due`, dann hält nichts auf
    second_factor: Literal["verify", "setup"] | None = None
    second_factor_due: datetime | None = None


# Zu `session s`: hat die Person einen zweiten Schritt, muss sie einen haben, bis wann darf sie warten
SECOND_FACTOR = """s.second_factor_at,
    EXISTS (SELECT 1 FROM second_factor f WHERE f.member_id = s.member_id AND f.confirmed_at IS NOT NULL) AS sf_has,
    cf_second_factor_required(s.member_id) AS sf_required,
    (SELECT g.due_at FROM second_factor_grace g WHERE g.member_id = s.member_id) AS sf_due"""


def second_factor_state(conn: Connection, r: Any) -> dict:
    """Aus einer Zeile mit `SECOND_FACTOR`. Die Frist beginnt, wenn die Person die App das erste Mal mit Pflicht
    benutzt, und verfällt mit der Pflicht."""
    if r.sf_has:
        return {"second_factor": None if r.second_factor_at else "verify"}
    if not r.sf_required:
        if r.sf_due is not None:
            conn.execute(text("DELETE FROM second_factor_grace WHERE member_id = :m"), {"m": r.member_id})
        return {}
    due = r.sf_due
    if due is None:
        due = conn.execute(text("""INSERT INTO second_factor_grace (member_id, due_at) VALUES (:m, :d)
                                   ON CONFLICT (member_id) DO UPDATE SET due_at = second_factor_grace.due_at
                                   RETURNING due_at"""),
                           {"m": r.member_id, "d": datetime.now(UTC) + GRACE}).scalar_one()
    return {"second_factor_due": due} if due > datetime.now(UTC) else {"second_factor": "setup"}


def _load_session(raw: str, rotate: bool, client: dict | None = None,
                  touch: bool = True) -> tuple[Principal, str | None]:
    """Prüft ein Sitzungstoken `<sid>.<secret>`. Mit rotate wird ein neues Secret ausgegeben;
    ein verbrauchtes Secret beendet die Sitzung (Erkennung gestohlener Refresh-Tokens), außer dem direkt vorigen:
    Reißt die Verbindung ab, bevor die Antwort ankommt, kennt das Gerät nur dieses. `client` (client_info)
    aktualisiert Version und Plattform in derselben Anweisung; fehlt eine Angabe, bleibt der alte Wert.
    Ohne touch bleibt die Sitzung unverändert, also auch ohne Zeitpunkt der letzten Nutzung."""
    try:
        sid_s, secret = raw.split(".", 1)
        sid = UUID(sid_s)
    except ValueError:
        raise Problem(401, "invalid_session") from None
    fail: Problem | None = None
    with tx() as conn:
        s = conn.execute(
            text(f"""SELECT s.*, m.status AS member_status, m.app_blocked_at, m.app_deletion_at, {SECOND_FACTOR}
                    FROM session s JOIN member m ON m.id = s.member_id
                    WHERE s.id = :id FOR UPDATE OF s"""), {"id": sid}
        ).one_or_none()
        h = _hash(secret)
        now = datetime.now(UTC)
        revoke_reason = None
        if s is None:
            fail = Problem(401, "invalid_session")
        elif s.revoked_at is not None:
            fail = Problem(401, "session_revoked", s.revoked_reason or "")
        elif rotate and h not in (s.token_hash, s.prev_token_hash):
            # Ein verbrauchtes Secret zeigt ein kopiertes Refresh-Token: Sitzung beenden. Auch nach einem Diebstahl des
            # vorigen: Es macht das ausgegebene ungültig, und wer das vorlegt, landet hier.
            # Die Sitzungs-ID allein kennt nur, wer ein Token dieser Sitzung hatte.
            revoke_reason = "token_reuse"
        elif not rotate and s.token_hash != h:
            fail = Problem(401, "invalid_session")
        elif s.expires_at < now or s.max_expires_at < now:
            fail = Problem(401, "session_expired")
        elif s.member_status != "active":
            revoke_reason = "member_inactive"
        elif s.app_blocked_at is not None and s.created_at <= s.app_blocked_at:
            # nur Sitzungen von vor der Sperre; wer sich danach anmeldet, kann noch das App-Konto löschen
            revoke_reason = "app_blocked"
        if revoke_reason:
            # Widerruf wird festgeschrieben, bevor der Fehler die Anfrage beendet
            conn.execute(text("UPDATE session SET revoked_at = now(), revoked_reason = :r WHERE id = :id"),
                         {"id": sid, "r": revoke_reason})
            fail = Problem(401, "session_revoked", revoke_reason)
        if fail is None:
            new_raw = None
            seen = """app_version = coalesce(:app_version, app_version), platform = coalesce(:platform, platform),
                      os_major = coalesce(:os_major, os_major)"""
            params = {**(client or client_info()), "id": sid,
                      "exp": min(now + timedelta(days=settings.session_idle_days), s.max_expires_at)}
            if rotate:
                new_secret = secrets.token_urlsafe(32)
                conn.execute(text(f"""UPDATE session SET prev_token_hash = :prev, token_hash = :h, {seen},
                                      last_used_at = now(), expires_at = :exp WHERE id = :id"""),
                             {**params, "prev": h, "h": _hash(new_secret)})
                new_raw = f"{sid}.{new_secret}"
            elif touch:
                conn.execute(text(f"UPDATE session SET {seen}, last_used_at = now(), expires_at = :exp WHERE id = :id"),
                             params)
            principal = Principal(s.member_id, sid, s.app_deletion_at, s.app_blocked_at is not None,
                                  **second_factor_state(conn, s))
    if fail is not None:
        raise fail
    return principal, new_raw


def _legacy_cookies(request: Request) -> list[str]:
    """Alle verschiedenen Werte unter dem alten Namen. `request.cookies` kennt nur den letzten; ein zweiter kommt etwa
    von einem Geschwister-Host, der das Cookie für die ganze Domain setzt."""
    out: list[str] = []
    for line in request.headers.getlist("cookie"):
        for part in line.split(";"):
            name, _, value = part.strip().partition("=")
            value = value.strip().strip('"')
            if name == LEGACY_SESSION_COOKIE and value not in out:
                out.append(value)
    return out


def _live_session(raw: str) -> Principal | None:
    """Noch gültige Sitzung hinter einem Cookie, ohne sie zu verlängern."""
    sid_s, _, secret = raw.partition(".")
    try:
        sid = UUID(sid_s)
    except ValueError:
        return None
    with tx() as conn:
        member = conn.execute(
            text("""SELECT member_id FROM session WHERE id = :id AND token_hash = :h AND revoked_at IS NULL
                      AND expires_at > now() AND max_expires_at > now()"""), {"id": sid, "h": _hash(secret)}).scalar()
    return Principal(member, sid) if member else None


def session_cookie(request: Request) -> str | None:
    """Sitzung aus dem Cookie. Das alte zählt nur, wenn es das neue nicht gibt: auch neben einem ungültigen neuen nicht,
    sonst ließe sich über den alten Namen weiter eine Sitzung unterschieben.

    Hat sich unter dem alten Namen später eine andere Person angemeldet, zählt keines: 0.7 kennt das neue nicht und
    lässt es liegen. Nach einer Rückkehr und erneut 0.8 wäre sonst die Person von davor angemeldet, nicht die letzte.
    Nur später (UUIDv7 der Sitzung): Ein altes Cookie, das ein Geschwister-Host für die Domain setzt, können wir nicht
    löschen; nach der nächsten Anmeldung ist das neue jünger und gilt wieder.

    Aus dem Rahmen eines Plugins gilt keines; die Prüfung sitzt hier, damit kein Leser des Cookies sie vergisst."""
    raw = request.cookies.get(SESSION_COOKIE)
    legacy = request.cookies.get(LEGACY_SESSION_COOKIE)
    if raw or legacy:
        own_context(request)
    if raw is None:
        return legacy
    others = [x for x in _legacy_cookies(request) if x != raw]
    if others and (mine := _live_session(raw)):
        for x in others:
            other = _live_session(x)
            if other and other.member_id != mine.member_id and other.session_id > mine.session_id:
                return None
    return raw


def set_session_cookie(resp: Response, raw: str) -> None:
    resp.set_cookie(SESSION_COOKIE, raw, max_age=settings.session_max_days * 86400, httponly=True, secure=True,
                    samesite="lax", path="/")
    resp.delete_cookie(LEGACY_SESSION_COOKIE, path="/", secure=True, httponly=True, samesite="lax")


def clear_session_cookies(resp: Response) -> None:
    """Auch das Löschen braucht Secure: Ohne verwirft der Browser die Zeile für `__Host-` still, das Cookie bliebe."""
    for name in (SESSION_COOKIE, LEGACY_SESSION_COOKIE):
        resp.delete_cookie(name, path="/", secure=True, httponly=True, samesite="lax")


def session_principal(sid: UUID) -> Principal | None:
    """Zu wem eine gültige Sitzung gehört, sonst None."""
    with tx() as conn:
        r = conn.execute(
            text(f"""SELECT s.member_id, m.app_deletion_at, m.app_blocked_at IS NOT NULL AS blocked, {SECOND_FACTOR}
                    FROM session s JOIN member m ON m.id = s.member_id
                    WHERE s.id = :id AND s.revoked_at IS NULL AND m.status = 'active'
                      AND (m.app_blocked_at IS NULL OR s.created_at > m.app_blocked_at)
                      AND s.expires_at > now() AND s.max_expires_at > now()"""),
            {"id": sid}
        ).first()
        if r is None:
            return None
        return Principal(r.member_id, sid, r.app_deletion_at, r.blocked, **second_factor_state(conn, r))


# ---------------------------------------------------------------- Access-Tokens


def issue_access_token(p: Principal) -> tuple[str, int]:
    key, kid = keys.signing_key()
    now = int(time.time())
    exp = now + settings.access_token_ttl_s
    token = jwt.encode(
        {"sub": str(p.member_id), "sid": str(p.session_id), "aud": ["api"] if p.second_factor else ["api", "powersync"],
         "iss": settings.public_url, "iat": now, "exp": exp},
        key, algorithm="EdDSA", headers={"kid": kid},
    )
    return token, exp


def verify_access_token(token: str) -> Principal:
    key, _ = keys.signing_key()
    try:
        claims = jwt.decode(token, key.public_key(), algorithms=["EdDSA"], audience="api",
                            issuer=settings.public_url)
    except jwt.ExpiredSignatureError:
        raise Problem(401, "token_expired") from None
    except jwt.PyJWTError as e:
        raise Problem(401, "invalid_token", str(e)) from None
    p = session_principal(UUID(claims["sid"]))
    if p is None or p.member_id != UUID(claims["sub"]):
        raise Problem(401, "session_revoked")
    return p


def _foreign_context(request: Request) -> bool:
    """Kommt die Anfrage aus einem fremden Zusammenhang, etwa aus dem Rahmen eines Plugins? WebKit schickt das Cookie
    auch dann mit, und über eine Weiterleitung erreicht ein Paket selbst mit CSP die API (ADR 0004). Erlaubt bleibt der
    Aufruf der Seite selbst (Links aus Mails); navigiert ein Rahmen, steht in `Sec-Fetch-Dest` `iframe`."""
    h = request.headers
    if h.get("sec-fetch-site") != "cross-site" and h.get("origin") != "null":
        return False
    return h.get("sec-fetch-mode") != "navigate" or h.get("sec-fetch-dest") != "document"


def own_context(request: Request) -> None:
    if _foreign_context(request):
        raise Problem(401, "foreign_context", "Die Anmeldung gilt nur in der App selbst")


def no_trace(request: Request) -> None:
    """Dependency vor `current`: Diese Anfrage schreibt die Sitzung nicht fort. Für den Zugang ohne Person
    (`plugins/anonymous.py`), sonst stünde neben der Sitzung, wann jemand ein anonymes Plugin geöffnet hat."""
    request.state.no_trace = True


def current_any(request: Request, authorization: Annotated[str | None, Header()] = None,
                x_cf_csrf: Annotated[str | None, Header()] = None) -> Principal:
    """Bearer-Token (App) oder Sitzungs-Cookie (Web). Schreibende Cookie-Anfragen brauchen den
    Header X-CF-CSRF, den ein fremder Ursprung ohne CORS nicht setzen kann. Nimmt auch Sitzungen gelöschter und
    gesperrter App-Konten an: nur für Token, Abmelden, Löschen und Wiederherstellen (Positivliste in
    test_app_account.py), alles andere nimmt `current`.

    `X-CF-Member` nennt die Person, die der Browser-Tab zeigt. Hat sich dort inzwischen jemand anderes angemeldet,
    gehört das Cookie nicht mehr dazu: nichts ausführen und nichts lesen, für alle Endpunkte. Ohne Kopfzeile (ältere
    Apps, App und Desktop) zählt nur die Sitzung. `/token` prüft bewusst nicht, dort erfährt der Tab, wem sie gehört."""
    p = _any_session(request, authorization, x_cf_csrf)
    # nicht als Parameter: Wer direkt aufruft, vergäße sie
    x_cf_member = request.headers.get("x-cf-member")
    if x_cf_member and x_cf_member.lower() != str(p.member_id):
        raise Problem(409, "wrong_member", "Diese Änderung gehört zu einer anderen Person")
    return p


def _any_session(request: Request, authorization: str | None, x_cf_csrf: str | None) -> Principal:
    if authorization and authorization.lower().startswith("bearer "):
        return verify_access_token(authorization[7:])
    raw = session_cookie(request)
    if raw:
        if request.method not in ("GET", "HEAD") and x_cf_csrf != "1":
            raise Problem(403, "csrf")
        principal, _ = _load_session(raw, rotate=False, touch=not getattr(request.state, "no_trace", False))
        return principal
    raise Problem(401, "unauthenticated")


def page_principal(request: Request) -> Principal | None:
    """Wer eine Seite des Servers im Browser aufruft, aus dem Cookie; None ohne gültige Sitzung. Ohne `X-CF-CSRF`: Ein
    Formular kann die Kopfzeile nicht senden, wer hiermit schreibt, braucht einen eigenen Schutz (personal/oauth.py)."""
    raw = session_cookie(request)
    if not raw:
        return None
    try:
        return _load_session(raw, rotate=False)[0]
    except Problem:
        return None


AnyPrincipal = Annotated[Principal, Depends(current_any)]


def confirmed(p: Principal) -> Principal:
    """Zweiter Schritt bestätigt oder keiner da"""
    if p.second_factor == "verify":
        raise Problem(403, "second_factor_required", "Bestätige zuerst deine Anmeldung")
    return p


def current(p: AnyPrincipal) -> Principal:
    if p.app_deletion_at is not None:
        raise Problem(403, "app_deletion_pending", "Dein App-Konto ist gelöscht. Du kannst es noch wiederherstellen.")
    if p.app_blocked:
        raise Problem(403, "app_blocked", "Der Zugang zur App ist gesperrt. Bitte wende dich an den Verein.")
    confirmed(p)
    if p.second_factor == "setup":
        raise Problem(403, "second_factor_setup", "Für deine Rolle ist ein zweiter Schritt beim Anmelden Pflicht. "
                                                  "Richte ihn zuerst ein.")
    app_limits.check("any", p.member_id)
    return p


CurrentPrincipal = Annotated[Principal, Depends(current)]


# ---------------------------------------------------------------- Endpunkte


@router.get("/jwks.json")
def get_jwks() -> dict:
    return keys.jwks()


def _local_path(path: str) -> bool:
    """Nur Pfade dieser App als Rücksprung, keine offenen Weiterleitungen („//fremd.example“)."""
    return path.startswith("/") and not path.startswith("//") and "\\" not in path


class TokenOut(BaseModel):
    token: str
    expires_at: int
    member_id: str
    endpoint: str
    # App-Konto gelöscht: Tag der endgültigen Löschung; die App zeigt dann nur „Konto wiederherstellen?“
    account_delete_at: datetime | None = None
    # App-Sperre: Die App zeigt nur den Hinweis und „App-Konto löschen“
    account_blocked: bool = False
    # Zweiter Schritt: `verify` oder `setup` hält alles andere auf, `ask` bittet nur darum (bis `second_factor_due`)
    second_factor: Literal["verify", "setup", "ask"] | None = None
    second_factor_due: datetime | None = None


def account_state(p: Principal) -> dict:
    return {"account_delete_at": account_delete_at(p), "account_blocked": p.app_blocked,
            "second_factor": p.second_factor or ("ask" if p.second_factor_due else None),
            "second_factor_due": p.second_factor_due}


def account_delete_at(p: Principal) -> datetime | None:
    return p.app_deletion_at + APP_DELETION_GRACE if p.app_deletion_at else None


@router.get("/token")
def token(request: Request, response: Response, authorization: Annotated[str | None, Header()] = None,
          x_cf_app_version: Annotated[str | None, Header()] = None) -> TokenOut:
    """Access-Token für die Web-App, nur über das Sitzungs-Cookie. Mit einem Bearer-Token ließe sich sonst aus einem
    abgegriffenen Access-Token eine endlose Kette neuer machen (die App erneuert über /refresh). Die Web-App nennt dabei
    ihre Version, wie die Apps beim Refresh. Weil das Web hier bei jedem Start vorbeikommt, bekommt ein Browser mit dem
    alten Cookie an dieser Stelle das neue; bei zwei verschiedenen alten nicht, sonst würde ein untergeschobenes
    dauerhaft. Welche Sitzung gilt, entscheidet wie in `current_any` allein `session_cookie`."""
    if authorization and authorization.lower().startswith("bearer "):
        raise Problem(403, "cookie_required", "Neue Zugangstoken gibt es nur mit der Sitzung im Browser")
    raw = session_cookie(request)
    if not raw:
        raise Problem(401, "unauthenticated")
    p, _ = _load_session(raw, rotate=False, client=client_info(x_cf_app_version, "web"))
    response.headers["Cache-Control"] = "no-store"
    if SESSION_COOKIE not in request.cookies and len(old := _legacy_cookies(request)) == 1:
        set_session_cookie(response, old[0])
    t, exp = issue_access_token(p)
    return TokenOut(token=t, expires_at=exp, member_id=str(p.member_id), endpoint=settings.sync_url,
                    **account_state(p))


class NativeSessionOut(TokenOut):
    refresh_token: str


class RefreshIn(BaseModel):
    refresh_token: str
    # ohne Typprüfung: Unpassendes verwirft client_info, statt die Person mit 422 auszusperren
    app_version: Any = None
    platform: Any = None
    os_major: Any = None


@router.post("/refresh")
def refresh(body: RefreshIn) -> NativeSessionOut:
    p, new_raw = _load_session(body.refresh_token, rotate=True,
                               client=client_info(body.app_version, body.platform, body.os_major))
    assert new_raw is not None
    t, exp = issue_access_token(p)
    return NativeSessionOut(token=t, expires_at=exp, member_id=str(p.member_id), endpoint=settings.sync_url,
                            refresh_token=new_raw, **account_state(p))


@router.post("/logout")
def logout(request: Request, p: AnyPrincipal) -> Response:
    with tx() as conn:
        conn.execute(text("UPDATE session SET revoked_at = now(), revoked_reason = 'logout' WHERE id = :id"),
                     {"id": p.session_id})
    from .live_location import end_all
    from .login_broker import end_session_url  # login_broker importiert auth

    with tx(p.member_id) as conn:
        end_all(conn, p.member_id)
    url = end_session_url(request.cookies.get(IDT_COOKIE))
    resp = JSONResponse({"end_session_url": url}) if url else Response(status_code=204)
    clear_session_cookies(resp)
    resp.delete_cookie(IDT_COOKIE, path="/api/v1/auth")
    return resp
