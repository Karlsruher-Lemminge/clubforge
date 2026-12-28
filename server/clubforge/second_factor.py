"""Zweiter Schritt beim Anmelden: Passkey (WebAuthn) oder Code aus einer Authenticator-App (TOTP, RFC 6238).

Jeder Anmeldeweg legt wie bisher eine Sitzung an. Hat die Person einen zweiten Schritt, taugt diese Sitzung nur zum
Bestätigen (`auth.current` lehnt mit `second_factor_required` ab, das Zugangstoken gilt nicht für den Sync), bis
`session.second_factor_at` steht. Pflicht ist er für Vereins-Admins, dazu je Vereinsrolle oder für alle (`club_setting`
„sign_in“). Wer muss und noch keinen hat, darf ihn sieben Tage lang verschieben; danach geht es erst weiter, wenn er
eingerichtet ist. Einrichten geht immer, die Frist sperrt also niemanden aus.

Verlorenes Gerät: Ersatzcode, sonst Zurücksetzen durch einen anderen Vereins-Admin oder auf dem Server
(`python -m clubforge.admin second-factor-reset`). Beides beendet die Sitzungen und startet die Frist neu.

Passkeys gelten für die Adresse der Instanz. App und Desktop laufen nicht unter ihr und öffnen dafür eine Seite im
System-Browser (`/browser`). Deren Ergebnis kommt als versiegelter Code an die App zurück und zählt erst, wenn dieselbe
Sitzung ihn mit ihrem PKCE-Prüfwert einlöst: Ein untergeschobener Link bestätigt so keine fremde Anmeldung."""

import base64
import hashlib
import hmac
import json
import re
import secrets
import struct
import time
from datetime import UTC, datetime, timedelta
from typing import Any, Literal
from urllib.parse import quote, urlencode, urlsplit
from uuid import UUID

import segno
from cryptography.fernet import Fernet, InvalidToken
from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import Connection, text
from webauthn import (
    generate_authentication_options,
    generate_registration_options,
    options_to_json,
    verify_authentication_response,
    verify_registration_response,
)
from webauthn.helpers import base64url_to_bytes
from webauthn.helpers.exceptions import WebAuthnException
from webauthn.helpers.structs import (
    AuthenticatorSelectionCriteria,
    AuthenticatorTransport,
    PublicKeyCredentialDescriptor,
    ResidentKeyRequirement,
    UserVerificationRequirement,
)

from . import audit, authz, club_config, keys
from .auth import GRACE, AnyPrincipal, CurrentPrincipal, Principal, end_login_tickets, require_fresh_login
from .config import settings
from .db import tx
from .errors import Problem
from .i18n import t as t_
from .ids import uuid7
from .login_broker import _b64, _with_query, make_client
from .login_email import over_limit, page, request_locale
from .outbox import emit

router = APIRouter(prefix="/api/v1/auth/second-factor")
admin_router = APIRouter(prefix="/api/v1/admin/second-factor")

STEP_S = 30
CHALLENGE_TTL = timedelta(minutes=5)
BROWSER_TTL_S = 300
RETURN_TTL_S = 120
# Den ersten zweiten Schritt richtet ein, wer sich gerade angemeldet hat, auch wenn der Anbieter dabei nicht neu gefragt
# hat: Direkt nach der ersten Anmeldung kommt die Aufforderung, und die soll nicht gleich zur nächsten Anmeldung führen
RECENT = timedelta(hours=1)
CODES = 10
ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"  # ohne 0, 1, I, O
MAX_FACTORS = 10


# ---------------------------------------------------------------- Bausteine


def _box(purpose: str) -> Fernet:
    return Fernet(keys.derived_fernet_key(f"second-factor-{purpose}"))


def totp(secret: bytes, step: int) -> str:
    """RFC 6238 mit SHA-1, 30 Sekunden und sechs Stellen: die einzige Fassung, die jede App kann."""
    h = hmac.new(secret, struct.pack(">Q", step), hashlib.sha1).digest()
    at = h[-1] & 15
    return f"{(struct.unpack('>I', h[at:at + 4])[0] & 0x7FFFFFFF) % 1_000_000:06d}"


def _matching_step(secret: bytes, code: str, now: float) -> int | None:
    """Der laufende Code, der davor und der danach: Uhren gehen nicht gleich."""
    current = int(now) // STEP_S
    hit = None
    for step in (current - 1, current, current + 1):
        if hmac.compare_digest(totp(secret, step), code):
            hit = step
    return hit


def _code_hash(member_id: UUID, code: str) -> str:
    return hmac.new(settings.secret_key.encode(), f"second-factor|{member_id}|{code}".encode(), "sha256").hexdigest()


def new_codes(conn: Connection, member_id: UUID) -> list[str]:
    """Neue Ersatzcodes; die alten gelten nicht mehr. Lesbar nur in dieser Antwort."""
    out = ["".join(secrets.choice(ALPHABET) for _ in range(8)) for _ in range(CODES)]
    conn.execute(text("DELETE FROM second_factor_code WHERE member_id = :m"), {"m": member_id})
    for c in out:
        conn.execute(text("INSERT INTO second_factor_code (member_id, code_hash) VALUES (:m, :h)"),
                     {"m": member_id, "h": _code_hash(member_id, c)})
    return [f"{c[:4]}-{c[4:]}" for c in out]


def _factors(conn: Connection, member_id: UUID) -> list[Any]:
    return list(conn.execute(text("""SELECT id, kind, name, credential_id, transports, created_at, last_used_at
                                     FROM second_factor WHERE member_id = :m AND confirmed_at IS NOT NULL
                                     ORDER BY created_at"""), {"m": member_id}))


def _lock(conn: Connection, member_id: UUID) -> None:
    """Zwei Anfragen derselben Person nacheinander: Codes gelten einmal, der letzte zweite Schritt bleibt."""
    conn.execute(text("SELECT id FROM member WHERE id = :m FOR NO KEY UPDATE"), {"m": member_id})


def _passed(conn: Connection, session_id: UUID) -> None:
    conn.execute(text("UPDATE session SET second_factor_at = now() WHERE id = :s"), {"s": session_id})


def _device(request: Request) -> str:
    ua = request.headers.get("user-agent", "")
    for mark, name in (("iPhone", "iPhone"), ("iPad", "iPad"), ("Android", "Android"), ("Macintosh", "Mac"),
                       ("Windows", "Windows"), ("Linux", "Linux")):
        if mark in ua:
            return name
    return "Passkey"


# ---------------------------------------------------------------- Stand


@router.get("")
def status(p: AnyPrincipal) -> dict:
    """Auch für Sitzungen, die noch bestätigen oder einrichten müssen. Namen der Geräte erst danach."""
    pending = p.second_factor == "verify"
    with tx(p.member_id) as conn:
        rows = _factors(conn, p.member_id)
        left = conn.execute(text("SELECT count(*) FROM second_factor_code WHERE member_id = :m AND used_at IS NULL"),
                            {"m": p.member_id}).scalar()
        required = conn.execute(text("SELECT cf_second_factor_required(:m)"), {"m": p.member_id}).scalar()
        may = not pending and _may_set_up(conn, p, bool(rows))
    return {"state": p.second_factor or ("ask" if p.second_factor_due else "ok"), "due_at": p.second_factor_due,
            "required": bool(required), "fresh": may, "kinds": sorted({r.kind for r in rows}),
            "codes_left": left if rows else 0,
            "methods": [] if pending else [
                {"id": str(r.id), "kind": r.kind, "name": r.name, "created_at": r.created_at,
                 "last_used_at": r.last_used_at} for r in rows]}


def _may_set_up(conn: Connection, p: Principal, has: bool) -> bool:
    try:
        _check_set_up(conn, p, has)
    except Problem:
        return False
    return True


def _check_set_up(conn: Connection, p: Principal, has: bool) -> None:
    if p.second_factor == "verify":
        raise Problem(403, "second_factor_required", "Bestätige zuerst deine Anmeldung")
    if has:
        require_fresh_login(conn, p.session_id)
    elif not conn.execute(text("SELECT 1 FROM session WHERE id = :s AND revoked_at IS NULL AND created_at > :t"),
                          {"s": p.session_id, "t": datetime.now(UTC) - RECENT}).first():
        raise Problem(403, "login_required", "Melde dich dafür neu an.")


# ---------------------------------------------------------------- Bestätigen


class CodeIn(BaseModel):
    code: str = Field(min_length=6, max_length=20)


@router.post("/verify", status_code=204)
def verify(body: CodeIn, p: AnyPrincipal) -> Response:
    """Code aus der App (sechs Ziffern) oder Ersatzcode."""
    code = re.sub(r"[\s-]", "", body.code).upper()
    app = re.fullmatch(r"[0-9]{6}", code)
    kind = "second_factor" if app else "second_factor_backup"
    with tx() as conn:  # vor dem Vergleich gezählt und festgeschrieben, wie beim Code per Mail
        limited = over_limit(conn, kind, str(p.member_id), record=False)
        if not limited:
            over_limit(conn, kind, str(p.member_id))
    if limited:
        raise Problem(429, "rate_limited", "Zu viele Versuche. Bitte warte ein paar Minuten.")
    with tx() as conn:
        _lock(conn, p.member_id)
        ok = _use_totp(conn, p.member_id, code) if app else _use_code(conn, p, code)
        if ok:
            _passed(conn, p.session_id)
            _forget_attempts(conn, p.member_id)
    if not ok:
        raise Problem(400, "invalid_code", "Der Code stimmt nicht oder ist abgelaufen")
    return Response(status_code=204)


def _forget_attempts(conn: Connection, member_id: UUID) -> None:
    from .login_email import _key

    conn.execute(text("DELETE FROM login_attempt WHERE kind LIKE 'second_factor%' AND key_hash = :k"),
                 {"k": _key(str(member_id))})


def _use_totp(conn: Connection, member_id: UUID, code: str) -> bool:
    for r in conn.execute(text("""SELECT id, secret_enc, last_step FROM second_factor
                                  WHERE member_id = :m AND kind = 'totp' AND confirmed_at IS NOT NULL"""),
                          {"m": member_id}).all():
        step = _matching_step(_box("totp").decrypt(r.secret_enc.encode()), code, time.time())
        if step is not None and step > (r.last_step or 0):  # jeder Code gilt einmal
            conn.execute(text("UPDATE second_factor SET last_step = :s, last_used_at = now() WHERE id = :i"),
                         {"s": step, "i": r.id})
            return True
    return False


def _use_code(conn: Connection, p: Principal, code: str) -> bool:
    used = conn.execute(text("""UPDATE second_factor_code SET used_at = now()
                                WHERE member_id = :m AND code_hash = :h AND used_at IS NULL"""),
                        {"m": p.member_id, "h": _code_hash(p.member_id, code)}).rowcount
    if used:
        audit.write(conn, p.member_id, "second_factor.code_used", "member", p.member_id)
    return bool(used)


# ---------------------------------------------------------------- Passkeys


def _rp() -> tuple[str, str]:
    u = urlsplit(settings.public_url)
    return u.hostname or "", f"{u.scheme}://{u.netloc}"


def _descriptors(rows: list[Any]) -> list[PublicKeyCredentialDescriptor]:
    known = {t.value for t in AuthenticatorTransport}
    return [PublicKeyCredentialDescriptor(id=bytes(r.credential_id),
                                          transports=[AuthenticatorTransport(t) for t in r.transports if t in known])
            for r in rows if r.kind == "passkey"]


def _options(conn: Connection, member_id: UUID, session_id: UUID, purpose: str) -> dict:
    rows = _factors(conn, member_id)
    rp_id, _ = _rp()
    if purpose == "verify":
        if not any(r.kind == "passkey" for r in rows):
            raise Problem(409, "no_passkey", "Für dein Konto gibt es keinen Passkey")
        o: Any = generate_authentication_options(rp_id=rp_id, allow_credentials=_descriptors(rows),
                                                 user_verification=UserVerificationRequirement.PREFERRED)
    else:
        name = conn.execute(text("SELECT display_name FROM member WHERE id = :m"), {"m": member_id}).scalar() or ""
        club = (club_config.cached().get("brand") or {}).get("name") or settings.club_name
        o = generate_registration_options(
            rp_id=rp_id, rp_name=club, user_id=member_id.bytes, user_name=name, user_display_name=name,
            exclude_credentials=_descriptors(rows), authenticator_selection=AuthenticatorSelectionCriteria(
                resident_key=ResidentKeyRequirement.PREFERRED, user_verification=UserVerificationRequirement.PREFERRED))
    conn.execute(text("""INSERT INTO second_factor_challenge (session_id, purpose, challenge, expires_at)
                         VALUES (:s, :p, :c, :e) ON CONFLICT (session_id) DO UPDATE
                         SET purpose = excluded.purpose, challenge = excluded.challenge,
                             expires_at = excluded.expires_at"""),
                 {"s": session_id, "p": purpose, "c": o.challenge, "e": datetime.now(UTC) + CHALLENGE_TTL})
    return json.loads(options_to_json(o))


def _challenge(session_id: UUID, purpose: str) -> bytes:
    """Verbraucht die Aufgabe in eigener Transaktion, auch wenn die Antwort darauf falsch ist."""
    with tx() as conn:
        c = conn.execute(text("""DELETE FROM second_factor_challenge WHERE session_id = :s AND purpose = :p
                                 RETURNING challenge, expires_at"""), {"s": session_id, "p": purpose}).one_or_none()
    if c is None or c.expires_at < datetime.now(UTC):
        raise Problem(400, "passkey_failed", "Das hat zu lange gedauert. Bitte versuche es noch einmal.")
    return bytes(c.challenge)


def _check_passkey(conn: Connection, member_id: UUID, credential: dict, challenge: bytes) -> None:
    rp_id, origin = _rp()
    try:
        raw = base64url_to_bytes(str(credential.get("id", "")))
        r = conn.execute(text("""SELECT id, public_key, sign_count FROM second_factor
                                 WHERE member_id = :m AND kind = 'passkey' AND credential_id = :c"""),
                         {"m": member_id, "c": raw}).one_or_none()
        if r is None:
            raise KeyError("credential")
        v = verify_authentication_response(
            credential=credential, expected_challenge=challenge, expected_rp_id=rp_id, expected_origin=origin,
            credential_public_key=bytes(r.public_key), credential_current_sign_count=r.sign_count)
    except (WebAuthnException, ValueError, KeyError, TypeError) as e:
        raise Problem(400, "passkey_failed", "Der Passkey hat nicht geklappt. Bitte versuche es noch einmal.") from e
    conn.execute(text("UPDATE second_factor SET sign_count = :n, last_used_at = now() WHERE id = :i"),
                 {"n": v.new_sign_count, "i": r.id})


def _new_passkey(credential: dict, challenge: bytes) -> dict:
    rp_id, origin = _rp()
    try:
        v = verify_registration_response(credential=credential, expected_challenge=challenge, expected_rp_id=rp_id,
                                         expected_origin=origin)
    except (WebAuthnException, ValueError, KeyError, TypeError) as e:
        raise Problem(400, "passkey_failed", "Der Passkey hat nicht geklappt. Bitte versuche es noch einmal.") from e
    found = (credential.get("response") or {}).get("transports")
    known = {t.value for t in AuthenticatorTransport}
    return {"credential_id": v.credential_id, "public_key": v.credential_public_key, "sign_count": v.sign_count,
            "transports": [t for t in found if t in known] if isinstance(found, list) else []}


class OptionsIn(BaseModel):
    purpose: Literal["verify", "register"]


@router.post("/passkey/options")
def passkey_options(body: OptionsIn, p: AnyPrincipal) -> dict:
    with tx(p.member_id) as conn:
        if body.purpose == "register":
            _check_set_up(conn, p, _has(conn, p.member_id))
        return _options(conn, p.member_id, p.session_id, body.purpose)


class CredentialIn(BaseModel):
    credential: dict
    name: str | None = Field(default=None, max_length=60)


@router.post("/passkey/verify", status_code=204)
def passkey_verify(body: CredentialIn, p: AnyPrincipal) -> Response:
    challenge = _challenge(p.session_id, "verify")
    with tx() as conn:
        _check_passkey(conn, p.member_id, body.credential, challenge)
        _passed(conn, p.session_id)
    return Response(status_code=204)


@router.post("/passkey/register")
def passkey_register(body: CredentialIn, request: Request, p: AnyPrincipal) -> dict:
    found = _new_passkey(body.credential, _challenge(p.session_id, "register"))
    return _add(p, "passkey", (body.name or "").strip() or _device(request), found)


# ---------------------------------------------------------------- Einrichten


def _has(conn: Connection, member_id: UUID) -> bool:
    return bool(_factors(conn, member_id))


def _add(p: Principal, kind: str, name: str, values: dict) -> dict:
    """Neuer zweiter Schritt, für diese Sitzung gleich bestätigt. Mit dem ersten kommen die Ersatzcodes; die anderen
    Geräte der Person müssen ihn ab jetzt bestätigen."""
    with tx(p.member_id) as conn:
        _lock(conn, p.member_id)
        rows = _factors(conn, p.member_id)
        _check_set_up(conn, p, bool(rows))
        if len(rows) >= MAX_FACTORS:
            raise Problem(409, "too_many", "Mehr als zehn gehen nicht. Entferne zuerst einen.")
        if kind == "passkey" and conn.execute(text("SELECT 1 FROM second_factor WHERE credential_id = :c"),
                                              {"c": values["credential_id"]}).first():
            raise Problem(409, "passkey_exists", "Dieser Passkey ist schon eingerichtet")
        conn.execute(text("""INSERT INTO second_factor (id, member_id, kind, name, secret_enc, last_step, credential_id,
                                                        public_key, sign_count, transports, confirmed_at, last_used_at)
                             VALUES (:id, :m, :k, :n, :secret_enc, :last_step, :credential_id, :public_key, :sign_count,
                                     :transports, now(), now())"""),
                     {"id": uuid7(), "m": p.member_id, "k": kind, "n": name, "secret_enc": None, "last_step": None,
                      "credential_id": None, "public_key": None, "sign_count": 0, "transports": [], **values})
        _passed(conn, p.session_id)
        conn.execute(text("DELETE FROM second_factor_grace WHERE member_id = :m"), {"m": p.member_id})
        audit.write(conn, p.member_id, "second_factor.add", "member", p.member_id, after={"kind": kind, "name": name})
        emit(conn, "SecondFactorChanged", "member", p.member_id, p.member_id, {"change": "added", "kind": kind})
        return {"codes": None if rows else new_codes(conn, p.member_id)}


@router.post("/totp/start")
def totp_start(p: AnyPrincipal) -> dict:
    """Neuer Schlüssel für die Authenticator-App. Er steht versiegelt in der Antwort und kommt beim Bestätigen zurück;
    ein abgebrochenes Einrichten hinterlässt so nichts."""
    with tx(p.member_id) as conn:
        _check_set_up(conn, p, _has(conn, p.member_id))
        name = conn.execute(text("SELECT display_name FROM member WHERE id = :m"), {"m": p.member_id}).scalar() or ""
    secret = secrets.token_bytes(20)
    b32 = base64.b32encode(secret).decode()
    club = ((club_config.cached().get("brand") or {}).get("name") or settings.club_name).replace(":", " ")
    uri = (f"otpauth://totp/{quote(club)}:{quote(name)}?"
           f"{urlencode({'secret': b32, 'issuer': club}, quote_via=quote)}")
    sealed = _box("setup").encrypt(json.dumps({"s": str(p.session_id), "k": b32}).encode()).decode()
    qr = ["".join("1" if x else "0" for x in row) for row in segno.make(uri, error="m", micro=False).matrix]
    return {"secret": b32, "uri": uri, "qr": qr, "setup": sealed}


class TotpIn(CodeIn):
    setup: str = Field(max_length=1000)


@router.post("/totp/confirm")
def totp_confirm(body: TotpIn, p: AnyPrincipal) -> dict:
    try:
        d = json.loads(_box("setup").decrypt(body.setup.encode(), ttl=1800))
    except (InvalidToken, ValueError):
        d = {}
    if d.get("s") != str(p.session_id):
        raise Problem(400, "setup_expired", "Das hat zu lange gedauert. Bitte beginne noch einmal.")
    secret = base64.b32decode(d["k"])
    code = re.sub(r"\s", "", body.code)
    step = _matching_step(secret, code, time.time()) if re.fullmatch(r"[0-9]{6}", code) else None
    if step is None:
        raise Problem(400, "invalid_code", "Der Code stimmt nicht. Prüfe auch die Uhrzeit deines Geräts.")
    return _add(p, "totp", "Authenticator-App", {"secret_enc": _box("totp").encrypt(secret).decode(),
                                                 "last_step": step})


@router.post("/codes")
def codes(p: CurrentPrincipal) -> dict:
    with tx(p.member_id) as conn:
        _lock(conn, p.member_id)
        if not _has(conn, p.member_id):
            raise Problem(409, "no_second_factor", "Richte zuerst einen zweiten Schritt ein")
        require_fresh_login(conn, p.session_id)
        audit.write(conn, p.member_id, "second_factor.codes", "member", p.member_id)
        return {"codes": new_codes(conn, p.member_id)}


@router.delete("/{factor_id}", status_code=204)
def remove(factor_id: UUID, p: CurrentPrincipal) -> Response:
    with tx(p.member_id) as conn:
        _lock(conn, p.member_id)
        rows = _factors(conn, p.member_id)
        r = next((x for x in rows if x.id == factor_id), None)
        if r is None:
            raise Problem(404, "not_found", "Diesen zweiten Schritt gibt es nicht mehr")
        require_fresh_login(conn, p.session_id)
        if len(rows) == 1 and conn.execute(text("SELECT cf_second_factor_required(:m)"), {"m": p.member_id}).scalar():
            raise Problem(409, "second_factor_needed",
                          "Für deine Rolle ist ein zweiter Schritt Pflicht. Richte zuerst einen anderen ein.")
        conn.execute(text("DELETE FROM second_factor WHERE id = :i"), {"i": r.id})
        if len(rows) == 1:
            conn.execute(text("DELETE FROM second_factor_code WHERE member_id = :m"), {"m": p.member_id})
        audit.write(conn, p.member_id, "second_factor.remove", "member", p.member_id,
                    before={"kind": r.kind, "name": r.name})
        emit(conn, "SecondFactorChanged", "member", p.member_id, p.member_id, {"change": "removed", "kind": r.kind})
    return Response(status_code=204)


# ---------------------------------------------------------------- Seite im Browser für App und Desktop


class BrowserIn(OptionsIn):
    challenge: str = Field(min_length=43, max_length=128)
    state: str | None = Field(default=None, max_length=256)
    redirect_uri: str | None = Field(default=None, max_length=300)


@router.post("/browser")
def browser_start(body: BrowserIn, p: AnyPrincipal) -> dict:
    client = make_client("native", None, body.challenge, body.state, body.redirect_uri)
    if body.purpose == "register":
        with tx(p.member_id) as conn:
            _check_set_up(conn, p, _has(conn, p.member_id))
    t = _box("page").encrypt(json.dumps({"m": str(p.member_id), "s": str(p.session_id), "p": body.purpose,
                                         "c": client.challenge, "st": client.state,
                                         "r": client.redirect_uri}).encode()).decode()
    return {"url": f"{settings.public_url}/api/v1/auth/second-factor/browser?{urlencode({'t': t})}"}


def _page_ticket(raw: str) -> dict | None:
    try:
        return json.loads(_box("page").decrypt(raw.encode(), ttl=BROWSER_TTL_S))
    except (InvalidToken, ValueError):
        return None


@router.get("/browser", include_in_schema=False)
def browser_page(request: Request, t: str = "") -> Response:
    d = _page_ticket(t)
    if d is None:
        return page(request, "expired", 410, template="passkey_page")
    nonce, loc = secrets.token_urlsafe(16), request_locale(request)
    csp = (f"default-src 'none'; script-src 'nonce-{nonce}'; connect-src 'self'; style-src 'unsafe-inline'; "
           "img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
    r = page(request, d["p"], template="passkey_page", csp=csp, nonce=nonce, ticket=t,
             back=_with_query(d["r"], {"error": "passkey_cancelled", "state": d["st"]}),
             failed=t_(loc, "passkey_page.failed", ""), cancel=t_(loc, "passkey_page.cancel", ""))
    r.headers["Referrer-Policy"] = "no-referrer"
    return r


class PageIn(BaseModel):
    t: str = Field(max_length=3000)
    credential: dict | None = None


def _page_in(body: PageIn) -> dict:
    d = _page_ticket(body.t)
    if d is None:
        raise Problem(410, "passkey_failed", "Das hat zu lange gedauert. Bitte versuche es noch einmal.")
    return d


@router.post("/browser/options", include_in_schema=False)
def browser_options(body: PageIn) -> dict:
    d = _page_in(body)
    with tx() as conn:
        return _options(conn, UUID(d["m"]), UUID(d["s"]), d["p"])


@router.post("/browser/finish", include_in_schema=False)
def browser_finish(body: PageIn, request: Request) -> dict:
    d = _page_in(body)
    challenge = _challenge(UUID(d["s"]), d["p"])
    out = {"s": d["s"], "p": d["p"], "c": d["c"]}
    if d["p"] == "verify":
        with tx() as conn:
            _check_passkey(conn, UUID(d["m"]), body.credential or {}, challenge)
    else:
        found = _new_passkey(body.credential or {}, challenge)
        out |= {"n": _device(request), "k": {**found, "credential_id": _b64(found["credential_id"]),
                                             "public_key": _b64(found["public_key"])}}
    code = _box("return").encrypt(json.dumps(out).encode()).decode()
    return {"url": _with_query(d["r"], {"second_code": code, "state": d["st"]})}


class CompleteIn(BaseModel):
    code: str = Field(max_length=6000)
    code_verifier: str = Field(min_length=43, max_length=128)


@router.post("/browser/complete")
def browser_complete(body: CompleteIn, p: AnyPrincipal) -> dict:
    """Nur die Sitzung, die die Seite geöffnet hat, und nur mit ihrem Prüfwert."""
    try:
        d = json.loads(_box("return").decrypt(body.code.encode(), ttl=RETURN_TTL_S))
    except (InvalidToken, ValueError):
        d = {}
    if d.get("s") != str(p.session_id) or not secrets.compare_digest(
            _b64(hashlib.sha256(body.code_verifier.encode()).digest()), d.get("c") or ""):
        raise Problem(400, "passkey_failed", "Der Passkey hat nicht geklappt. Bitte versuche es noch einmal.")
    if d["p"] == "verify":
        with tx() as conn:
            _passed(conn, p.session_id)
        return {"codes": None}
    k = d["k"]
    return _add(p, "passkey", d["n"], {**k, "credential_id": base64url_to_bytes(k["credential_id"]),
                                       "public_key": base64url_to_bytes(k["public_key"])})


# ---------------------------------------------------------------- Verwaltung


def _admin(conn: Connection, p: Principal) -> None:
    if not authz.db_is_club_admin(conn, p.member_id):
        raise Problem(403, "forbidden", "Nur für Vereins-Admins")


@admin_router.get("")
def overview(p: CurrentPrincipal) -> dict:
    """Wie viele je Gruppe schon einen zweiten Schritt haben; geändert wird über `config.set` („sign_in“)."""
    with tx(p.member_id) as conn:
        _admin(conn, p)
        ready = "EXISTS (SELECT 1 FROM second_factor f WHERE f.member_id = m.id AND f.confirmed_at IS NOT NULL)"
        a = conn.execute(text(f"""SELECT count(*) FILTER (WHERE is_club_admin) AS admins,
                                         count(*) FILTER (WHERE is_club_admin AND {ready}) AS admins_ready,
                                         count(*) AS total, count(*) FILTER (WHERE {ready}) AS ready
                                  FROM member m WHERE status = 'active'""")).one()
        roles = conn.execute(text(f"""SELECT r.id, r.name, count(m.id) AS total,
                                             count(m.id) FILTER (WHERE {ready}) AS ready
                                      FROM club_role r LEFT JOIN member_role mr ON mr.club_role_id = r.id
                                      LEFT JOIN member m ON m.id = mr.member_id AND m.status = 'active'
                                      GROUP BY r.id, r.name ORDER BY r.name""")).all()
    return {"admins": {"total": a.admins, "ready": a.admins_ready}, "all": {"total": a.total, "ready": a.ready},
            "roles": [{"id": str(r.id), "name": r.name, "total": r.total, "ready": r.ready} for r in roles],
            "grace_days": GRACE.days}


def reset(conn: Connection, member_id: UUID, actor: UUID | None) -> bool:
    """Entfernt alles, beendet Sitzungen und Mitteilungen und startet die Frist neu. False: Es gab nichts zu
    entfernen. Ohne `actor` (Befehl auf dem Server) im Kontext der Person selbst."""
    _lock(conn, member_id)
    # vor der Frist: In dieser Reihenfolge fasst auch `auth._load_session` beides an
    conn.execute(text("""UPDATE session SET revoked_at = now(), revoked_reason = 'second_factor_reset'
                         WHERE member_id = :m AND revoked_at IS NULL"""), {"m": member_id})
    # Ein verlorenes Gerät soll auch keine Mitteilungen mehr zeigen
    conn.execute(text("SELECT cf_end_push(:m)" if actor else "DELETE FROM push_subscription WHERE member_id = :m"),
                 {"m": member_id})
    gone = conn.execute(text("DELETE FROM second_factor WHERE member_id = :m"), {"m": member_id}).rowcount
    conn.execute(text("DELETE FROM second_factor_code WHERE member_id = :m"), {"m": member_id})
    conn.execute(text("""INSERT INTO second_factor_grace (member_id, due_at) VALUES (:m, :d)
                         ON CONFLICT (member_id) DO UPDATE SET due_at = excluded.due_at"""),
                 {"m": member_id, "d": datetime.now(UTC) + GRACE})
    end_login_tickets(conn, member_id)
    audit.write(conn, actor, "second_factor.reset", "member", member_id)
    emit(conn, "SecondFactorChanged", "member", member_id, actor, {"change": "reset"})
    return bool(gone)


@admin_router.post("/{member_id}/reset", status_code=204)
def reset_member(member_id: UUID, p: CurrentPrincipal) -> Response:
    with tx(p.member_id) as conn:
        _admin(conn, p)
        if member_id == p.member_id:
            raise Problem(409, "own_account", "Deinen eigenen zweiten Schritt änderst du im Profil")
        require_fresh_login(conn, p.session_id)
        if not conn.execute(text("SELECT 1 FROM member WHERE id = :m AND status = 'active'"), {"m": member_id}).first():
            raise Problem(404, "not_found", "Mitglied nicht gefunden")
        reset(conn, member_id, p.member_id)
    return Response(status_code=204)
