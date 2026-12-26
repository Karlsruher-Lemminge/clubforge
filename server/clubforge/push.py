"""Web Push (SPEC.md F-NOT-01, SPEC-v2 § 3.3/3.6): Geräte-Abos der Browser und der Versand per VAPID (RFC 8292).

REST (online, Profil › Geräte): `GET /api/v1/push/vapid-key` (öffentlich),
`POST/GET/DELETE /api/v1/me/push-subscriptions`.
Die Abos stehen in `push_subscription` (Migration 0011), nur für die Person selbst lesbar und nicht im Sync.

Ein Abo-Endpunkt ist eine vom Client gelieferte URL, an die der Server später POSTet. Damit daraus kein Weg ins interne
Netz wird (SSRF), sind nur die Push-Dienste der Browser (`ALLOWED_HOSTS`) und das Push-Gateway des Projekts
(`CF_PUSH_GATEWAY`, Desktop-App) erlaubt, nur `https` auf Port 443, keine Weiterleitungen. Tests dürfen über
`CF_PUSH_EXTRA_HOSTS` einen eigenen Empfänger zusätzlich erlauben.
"""

import base64
import binascii
import hashlib
import json
import logging
import re
import time
from functools import lru_cache
from types import SimpleNamespace
from typing import Annotated, Literal
from urllib.parse import urlsplit
from uuid import UUID

import httpx
from cryptography.hazmat.primitives import serialization
from fastapi import APIRouter, Header
from py_vapid import Vapid02
from pydantic import BaseModel, ConfigDict, Field
from pywebpush import WebPushException, webpush
from sqlalchemy import text

from . import keys, netguard
from .auth import CurrentPrincipal
from .config import push_extra_hosts, settings
from .db import tx
from .errors import Problem
from .ids import uuid7

router = APIRouter(prefix="/api/v1")
log = logging.getLogger("clubforge.push")

# Push-Dienste der Browser (Chrome/Edge/Android, Firefox, Safari/iOS, Windows)
ALLOWED_HOSTS = ("fcm.googleapis.com", "android.googleapis.com")
ALLOWED_SUFFIXES = (".push.services.mozilla.com", ".push.apple.com", ".notify.windows.com")

HOST = re.compile(r"[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})*")
TOTAL_S = 20.0  # Gesamtfrist einer Zustellung samt Antwort
MAX_ANSWER = 4096  # von der Antwort zählt nur der Status

PushOutcome = Literal["ok", "gone", "rejected", "retry"]


def gateway_host(gateway: str | None = None) -> str | None:
    """Host des Push-Gateways (`CF_PUSH_GATEWAY`), nur bei https ohne eigenen Port; sonst keiner."""
    try:
        u = urlsplit(settings.push_gateway if gateway is None else gateway)
        if u.scheme != "https" or u.port not in (None, 443) or u.username or u.password:
            return None
        return (u.hostname or "").lower() or None
    except ValueError:
        return None


def via_gateway(url: str) -> bool:
    """Hängt das Abo am Push-Gateway (App, Desktop)? Alle anderen sind Browser."""
    host = gateway_host()
    return host is not None and (urlsplit(url).hostname or "").lower() == host


def endpoint_allowed(url: str, extra: frozenset[str] | None = None, gateway: str | None = None) -> bool:
    """Darf der Server an diese Adresse POSTen? Nur bekannte Push-Dienste und das eigene Push-Gateway per https (Port
    443). `gateway` ersetzt in Tests `CF_PUSH_GATEWAY`."""
    if len(url) > 1000:
        return False
    try:
        u = urlsplit(url)
        host = (u.hostname or "").lower()
        port = u.port
    except ValueError:
        return False
    # Der Host streng nach Zeichen: `https://ziel.example\\.push.apple.com` endet für `urlsplit` richtig, beim Verbinden
    # gälte aber `ziel.example`
    if u.username or u.password or not HOST.fullmatch(host) or u.fragment or re.search(r"[\\\s\x00-\x1f\x7f]", url):
        return False
    extra = push_extra_hosts() if extra is None else extra
    if f"{host}:{port}" in extra:  # nur Tests: eigener Empfänger, auch http
        return u.scheme in ("http", "https")
    if u.scheme != "https" or port not in (None, 443):
        return False
    return host in ALLOWED_HOSTS or host.endswith(ALLOWED_SUFFIXES) or host == gateway_host(gateway)


# ---------------------------------------------------------------- REST


def _b64d(v: str) -> bytes:
    return base64.urlsafe_b64decode(v + "=" * (-len(v) % 4))


class SubKeys(BaseModel):
    p256dh: str = Field(max_length=100)
    auth: str = Field(max_length=30)


class SubscribeIn(BaseModel):
    """Form von `PushSubscription.toJSON()`; `expirationTime` u. Ä. werden ignoriert."""

    model_config = ConfigDict(extra="ignore")

    endpoint: str = Field(max_length=1000)
    keys: SubKeys
    device_name: str | None = Field(default=None, max_length=80)


def device_name_from(ua: str | None) -> str:
    """Kurzer Anzeigename aus dem User-Agent („Firefox auf Linux“); die Person kann ihn nicht ändern, nur löschen."""
    ua = ua or ""
    browser = next((n for p, n in (("Edg/", "Edge"), ("OPR/", "Opera"), ("Firefox/", "Firefox"), ("Chrome/", "Chrome"),
                                    ("Safari/", "Safari")) if p in ua), "Browser")
    systems = (("iPhone", "iPhone"), ("iPad", "iPad"), ("Android", "Android"), ("Windows", "Windows"),
               ("Mac OS X", "macOS"), ("Linux", "Linux"))
    system = next((n for p, n in systems if p in ua), None)
    return f"{browser} auf {system}" if system else browser


@router.get("/push/vapid-key")
def get_vapid_key() -> dict:
    return {"public_key": keys.vapid_public_b64()}


@router.post("/me/push-subscriptions", status_code=201)
def subscribe(body: SubscribeIn, p: CurrentPrincipal, user_agent: Annotated[str | None, Header()] = None) -> dict:
    if not endpoint_allowed(body.endpoint):
        raise Problem(422, "invalid_endpoint", "Dieser Push-Dienst wird nicht unterstützt")
    try:
        p256dh, auth = _b64d(body.keys.p256dh), _b64d(body.keys.auth)
    except (binascii.Error, ValueError):
        raise Problem(422, "invalid_keys", "Schlüssel ungültig") from None
    if len(p256dh) != 65 or p256dh[0] != 4 or len(auth) != 16:
        raise Problem(422, "invalid_keys", "Schlüssel ungültig")
    ua = (user_agent or "")[:300] or None
    name = (body.device_name or "").strip() or device_name_from(ua)
    with tx(p.member_id) as conn:
        sid = conn.execute(
            text("SELECT cf_push_subscribe(:id, :ep, :k, :a, :ua, :n)"),
            {"id": uuid7(), "ep": body.endpoint, "k": body.keys.p256dh, "a": body.keys.auth, "ua": ua,
             "n": name}).scalar_one()
    return {"id": str(sid), "device_name": name}


@router.get("/me/push-subscriptions")
def list_subscriptions(p: CurrentPrincipal) -> list[dict]:
    with tx(p.member_id) as conn:
        rows = conn.execute(text("""SELECT id, endpoint, device_name, user_agent, created_at, last_success_at
                                    FROM push_subscription ORDER BY created_at, id""")).all()
    return [{"id": str(r.id), "endpoint": r.endpoint, "device_name": r.device_name, "user_agent": r.user_agent,
             "created_at": r.created_at.isoformat(timespec="milliseconds").replace("+00:00", "Z"),
             "last_success_at": r.last_success_at and r.last_success_at.isoformat(timespec="milliseconds").replace(
                 "+00:00", "Z")} for r in rows]


@router.delete("/me/push-subscriptions/{sub_id}")
def unsubscribe(sub_id: UUID, p: CurrentPrincipal) -> dict:
    with tx(p.member_id) as conn:
        n = conn.execute(text("DELETE FROM push_subscription WHERE id = :i"), {"i": sub_id}).rowcount
    if not n:
        raise Problem(404, "not_found", "Gerät nicht gefunden")
    return {"ok": True}  # mit Inhalt, damit der Client der App (fetchJson) die Antwort lesen kann


# ---------------------------------------------------------------- Versand


class _Sender:
    """Was `webpush` von einer `requests`-Sitzung braucht, über `netguard`: verbindet nur zu öffentlichen Adressen,
    folgt keiner Weiterleitung und hält eine Gesamtfrist. Ein Ziel, das seine Antwort tröpfeln oder nie enden lässt,
    hielte sonst den einzigen Faden für Push und Mail fest."""

    def __init__(self, extra: frozenset[str]) -> None:
        self.http = netguard.client("clubforge-push/1", httpx.Timeout(10), extra)

    def post(self, url: str, data: bytes, headers: dict, timeout: float) -> SimpleNamespace:
        netguard.deadline.at = time.monotonic() + TOTAL_S
        try:
            with self.http.stream("POST", url, content=data, headers={k: str(v) for k, v in headers.items()},
                                  timeout=timeout) as r:
                body = b""
                for part in r.iter_raw(1024):
                    body += part
                    if len(body) >= MAX_ANSWER:
                        break
                return SimpleNamespace(status_code=r.status_code, reason=r.reason_phrase, headers=r.headers,
                                       text=body[:MAX_ANSWER].decode("utf-8", "replace"))
        finally:
            netguard.deadline.at = None


@lru_cache(maxsize=4)  # `extra` wechselt nur in Tests
def _sender(extra: frozenset[str]) -> _Sender:
    return _Sender(extra)


def topic_for(auth: str, tag: str) -> str:
    """Topic-Header (RFC 8030 § 5.4): höchstens 32 Zeichen aus dem base64url-Alphabet; gleiche Unterhaltung auf
    demselben Gerät = gleicher Wert, damit der Push-Dienst eine noch nicht ausgelieferte ältere Nachricht ersetzt.

    Das Auth-Geheimnis des Abos (`auth`) kennt nur das Gerät. Ohne es wäre der Wert bei allen Mitgliedern gleich, und
    Push-Dienst oder Gateway könnten daran Gruppen erkennen."""
    return base64.urlsafe_b64encode(hashlib.sha256(f"{auth}/{tag}".encode()).digest()).decode().rstrip("=")[:32]


def vapid_signer(key=None) -> Vapid02:
    pem = (key or keys.vapid_key()).private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
    return Vapid02.from_pem(pem)


def send_push(sub, payload: dict, *, topic: str | None = None, urgency: str = "normal", ttl: int = 6 * 3600,
              signer: Vapid02 | None = None, extra_hosts: frozenset[str] | None = None) -> tuple[PushOutcome, str]:
    """Eine Nachricht an ein Abo (`sub`: endpoint, p256dh, auth). Rückgabe: Ergebnis und Text für `last_error`.

    ok = angenommen; gone = Abo ungültig (404/410), löschen; rejected = dauerhaft abgelehnt (Schlüssel, Größe, VAPID);
    retry = später erneut (Netz, 429, 5xx)."""
    if not endpoint_allowed(sub.endpoint, extra_hosts):
        return "rejected", "Endpunkt nicht erlaubt"
    headers = {"Urgency": urgency}
    if topic:
        headers["Topic"] = topic
    data = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    extra = push_extra_hosts() if extra_hosts is None else extra_hosts
    if gateway := gateway_host():  # trägt der Betreiber ein, darf im eigenen Netz stehen
        extra |= {f"{gateway}:443"}
    try:
        webpush({"endpoint": sub.endpoint, "keys": {"p256dh": sub.p256dh, "auth": sub.auth}}, data=data,
                vapid_private_key=signer or vapid_signer(),
                vapid_claims={"sub": settings.vapid_subject or f"https://{settings.host}"}, ttl=ttl, headers=headers,
                timeout=10, requests_session=_sender(extra))
    except WebPushException as e:
        code = e.response.status_code if e.response is not None else None
        if code is None:
            return "rejected", re.sub(r"\s+", " ", str(e))[:200]  # Abo-Schlüssel oder Verschlüsselung unbrauchbar
        if code in (404, 410):
            return "gone", f"HTTP {code}"
        if code is not None and 400 <= code < 500 and code != 429:
            return "rejected", f"HTTP {code}"
        return "retry", f"HTTP {code}"
    except (httpx.HTTPError, netguard.Blocked, OSError) as e:
        return "retry", re.sub(r"\s+", " ", f"{type(e).__name__}: {e}")[:200]
    return "ok", ""
