"""Signaturschlüssel (Ed25519) für Access-Tokens und das JWKS-Dokument (SPEC-v2 § 3.5), VAPID-Schlüssel für Web Push,
RSA-Schlüssel für ID-Token an Apps (`oidc`).

PowerSync prüft die Tokens über /api/v1/auth/jwks.json (EdDSA wird unterstützt)."""

import base64
import errno
import hashlib
import os
import re
import secrets
import time
from collections.abc import Callable
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

from cryptography.fernet import Fernet
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, rsa
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from .config import settings


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


class KeyMissing(RuntimeError):
    """Schlüssel fehlt, und dieser Prozess darf ihn nicht anlegen (Worker, tests: /keys nur lesend)."""


def _load_or_create(path: Path, pem: Callable[[], bytes]) -> bytes:
    """Liest den Schlüssel oder legt ihn atomar an. Die Temp-Datei hat einen eigenen Namen je Versuch: eine nach einem
    Absturz liegengebliebene blockiert nichts. Ohne Schreibrecht (Worker, tests) `KeyMissing`; anlegen darf nur die
    API (beim Start)."""
    if not path.exists():
        tmp = path.with_suffix(f".{os.getpid()}.{secrets.token_hex(4)}.tmp")
        try:
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        except OSError as e:
            if e.errno not in (errno.EROFS, errno.EACCES, errno.EPERM):
                raise
            raise KeyMissing(f"Schlüssel {path} fehlt, und {path.parent} ist nur lesbar; die API legt ihn beim Start "
                             "an") from e
        try:
            with os.fdopen(fd, "wb") as f:
                f.write(pem())
            try:
                os.link(tmp, path)  # atomar; bei parallelem Start gewinnt der erste
            except FileExistsError:
                pass
        finally:
            tmp.unlink(missing_ok=True)
    return path.read_bytes()


def _pkcs8(key) -> bytes:
    return key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                             serialization.NoEncryption())


@lru_cache
def signing_key() -> tuple[Ed25519PrivateKey, str]:
    path = Path(settings.key_dir) / "signing-ed25519.pem"
    key = serialization.load_pem_private_key(
        _load_or_create(path, lambda: _pkcs8(Ed25519PrivateKey.generate())), password=None)
    assert isinstance(key, Ed25519PrivateKey)
    raw = key.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    kid = _b64(hashlib.sha256(raw).digest())[:16]
    return key, kid


def jwks() -> dict:
    key, kid = signing_key()
    raw = key.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    return {"keys": [{"kty": "OKP", "crv": "Ed25519", "x": _b64(raw), "kid": kid, "alg": "EdDSA", "use": "sig"}]}


@lru_cache
def vapid_key() -> ec.EllipticCurvePrivateKey:
    """VAPID-Schlüssel (P-256) für Web Push (RFC 8292), liegt wie der Signaturschlüssel im Schlüsselverzeichnis. Die
    API legt ihn beim Start an; der Worker liest nur (ohne Abo gibt es nichts zu senden, Abos entstehen erst mit dem
    öffentlichen Schlüssel der API)."""
    path = Path(settings.key_dir) / "vapid-p256.pem"
    key = serialization.load_pem_private_key(
        _load_or_create(path, lambda: _pkcs8(ec.generate_private_key(ec.SECP256R1()))), password=None)
    assert isinstance(key, ec.EllipticCurvePrivateKey)
    return key


def vapid_public_b64(key: ec.EllipticCurvePrivateKey | None = None) -> str:
    """Öffentlicher Schlüssel als unkomprimierter Punkt, base64url (applicationServerKey im Browser)."""
    pub = (key or vapid_key()).public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    return _b64(pub)


# ---------------------------------------------------------------- ID-Token für Apps (RS256)

# OpenID Connect verlangt RS256, und manche Apps können nichts anderes. Ein Wechsel braucht deshalb mehrere Schlüssel:
# Apps merken sich das JWKS, ein neuer unterschreibt erst nach einem Tag, der alte bleibt eine Woche länger darin.
OIDC_ACTIVE_AFTER, OIDC_KEEP = 86400, 7 * 86400
_OIDC_FILE = re.compile(r"oidc-rsa-(\d+)\.pem")
_OIDC_CACHE_S = 60
_oidc_cache: tuple[float, list["RsaKey"]] | None = None


@dataclass(frozen=True)
class RsaKey:
    since: int  # Unix-Zeit aus dem Dateinamen, 0 beim ersten
    kid: str
    key: rsa.RSAPrivateKey
    path: Path

    def jwk(self) -> dict:
        n = self.key.public_key().public_numbers()
        return {"kty": "RSA", "use": "sig", "alg": "RS256", "kid": self.kid, "e": _b64(_int(n.e)),
                "n": _b64(_int(n.n))}


def _int(value: int) -> bytes:
    return value.to_bytes((value.bit_length() + 7) // 8, "big")


def _rsa_pem() -> bytes:
    return _pkcs8(rsa.generate_private_key(public_exponent=65537, key_size=3072))


def _read_rsa(path: Path, since: int) -> RsaKey:
    key = serialization.load_pem_private_key(path.read_bytes(), password=None)
    assert isinstance(key, rsa.RSAPrivateKey)
    der = key.public_key().public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
    return RsaKey(since, _b64(hashlib.sha256(der).digest())[:16], key, path)


def oidc_keys() -> list[RsaKey]:
    """Alle Schlüssel für ID-Token, ältester zuerst. Eine Minute gemerkt; einen Wechsel merkt
    jeder Prozess selbst."""
    global _oidc_cache
    now = time.monotonic()
    if _oidc_cache and _oidc_cache[0] > now:
        return _oidc_cache[1]
    folder = Path(settings.key_dir)
    found = [(int(m.group(1)), p) for p in folder.glob("oidc-rsa-*.pem") if (m := _OIDC_FILE.fullmatch(p.name))]
    if not found:
        first = folder / "oidc-rsa-0.pem"
        _load_or_create(first, _rsa_pem)
        found = [(0, first)]
    out = [_read_rsa(p, since) for since, p in sorted(found)]
    _oidc_cache = (now + _OIDC_CACHE_S, out)
    return out


def oidc_signing_key(at: float | None = None) -> RsaKey:
    """Der jüngste Schlüssel, den die Apps schon kennen können"""
    known = oidc_keys()
    due = [k for k in known if k.since <= (at or time.time()) - OIDC_ACTIVE_AFTER]
    return due[-1] if due else known[0]


def oidc_jwks() -> dict:
    return {"keys": [k.jwk() for k in oidc_keys()]}


def rotate_oidc_key(*, at_once: bool = False) -> RsaKey:
    """Neuer Schlüssel. `at_once`, wenn der alte in fremde Hände kam: Der neue unterschreibt sofort, alle alten
    sind weg.
    Eine App, die sich das JWKS gemerkt hat, lehnt Anmeldungen dann ab, bis sie es neu holt."""
    global _oidc_cache
    old = oidc_keys()
    since = int(time.time()) - (OIDC_ACTIVE_AFTER if at_once else 0)
    since = max(since, old[-1].since + 1)
    path = Path(settings.key_dir) / f"oidc-rsa-{since}.pem"
    _load_or_create(path, _rsa_pem)
    if at_once:
        for k in old:
            k.path.unlink(missing_ok=True)
    _oidc_cache = None
    return next(k for k in oidc_keys() if k.since == since)


def drop_old_oidc_keys() -> int:
    """Räumt Schlüssel weg, deren Nachfolger seit einer Woche unterschreibt (die API beim Start und beim Wechsel)."""
    global _oidc_cache
    known, now, gone = oidc_keys(), time.time(), 0
    for k, successor in zip(known, known[1:], strict=False):
        if successor.since <= now - OIDC_ACTIVE_AFTER - OIDC_KEEP:
            k.path.unlink(missing_ok=True)
            gone += 1
    if gone:
        _oidc_cache = None
    return gone


# ---------------------------------------------------------------- CF_SECRET_KEY


def check_secret_key(value: str | None = None) -> None:
    """Beim Start der API: CF_SECRET_KEY muss ein Fernet-Schlüssel sein. Ein leerer Wert ergäbe HMAC-Signaturen
    (Download-Links), die jeder nachrechnen kann."""
    v = settings.secret_key if value is None else value
    if not v:
        raise RuntimeError("CF_SECRET_KEY fehlt (deploy/gen-env.sh erzeugt ihn)")
    try:
        Fernet(v.encode())
    except (ValueError, TypeError) as e:
        raise RuntimeError("CF_SECRET_KEY ist kein gültiger Fernet-Schlüssel (32 Byte, base64url)") from e


def derived_fernet_key(purpose: str) -> bytes:
    """Eigener Fernet-Schlüssel je Zweck (HKDF aus CF_SECRET_KEY). Nur für neue Chiffrate: gespeicherte Geheimnisse
    (iCal, gcal, Webhooks, Mitgliederquelle) bleiben mit CF_SECRET_KEY verschlüsselt, sonst wären sie nicht mehr
    lesbar."""
    check_secret_key()
    raw = HKDF(algorithm=hashes.SHA256(), length=32, salt=None,
               info=f"clubforge-fernet|{purpose}".encode()).derive(base64.urlsafe_b64decode(settings.secret_key))
    return base64.urlsafe_b64encode(raw)
