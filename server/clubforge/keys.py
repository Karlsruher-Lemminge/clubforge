"""Signaturschlüssel (Ed25519) für Access-Tokens und das JWKS-Dokument (SPEC-v2 § 3.5), VAPID-Schlüssel für Web Push.

PowerSync prüft die Tokens über /api/v1/auth/jwks.json (EdDSA wird unterstützt)."""

import base64
import errno
import hashlib
import os
import secrets
from collections.abc import Callable
from functools import lru_cache
from pathlib import Path

from cryptography.fernet import Fernet
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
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
