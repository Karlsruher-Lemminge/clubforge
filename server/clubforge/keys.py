"""Signaturschlüssel (Ed25519) für Access-Tokens und das JWKS-Dokument (SPEC-v2 § 3.5), VAPID-Schlüssel für Web Push.

PowerSync prüft die Tokens über /api/v1/auth/jwks.json (EdDSA wird unterstützt)."""

import base64
import errno
import hashlib
import os
from functools import lru_cache
from pathlib import Path

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from .config import settings


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


@lru_cache
def signing_key() -> tuple[Ed25519PrivateKey, str]:
    path = Path(settings.key_dir) / "signing-ed25519.pem"
    if not path.exists():
        key = Ed25519PrivateKey.generate()
        pem = key.private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
        )
        tmp = path.with_suffix(".tmp")
        try:
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        except OSError as e:
            if e.errno not in (errno.EROFS, errno.EACCES):
                raise
            # z. B. der tests-Container (/keys nur lesend): den Schlüssel legt die API an, beim ersten Abruf von
            # /api/v1/auth/jwks.json
            raise RuntimeError(f"Signaturschlüssel {path} fehlt, und {path.parent} ist nur lesbar; die API legt ihn "
                               "beim ersten Abruf von /api/v1/auth/jwks.json an") from e
        with os.fdopen(fd, "wb") as f:
            f.write(pem)
        try:
            os.link(tmp, path)  # atomar; bei parallelem Start gewinnt der erste
        except FileExistsError:
            pass
        tmp.unlink()
    key = serialization.load_pem_private_key(path.read_bytes(), password=None)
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
    """VAPID-Schlüssel (P-256) für Web Push (RFC 8292), liegt wie der Signaturschlüssel im Schlüsselverzeichnis."""
    path = Path(settings.key_dir) / "vapid-p256.pem"
    if not path.exists():
        key = ec.generate_private_key(ec.SECP256R1())
        pem = key.private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
        )
        tmp = path.with_suffix(f".{os.getpid()}.tmp")
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "wb") as f:
            f.write(pem)
        try:
            os.link(tmp, path)  # atomar; bei parallelem Start (API und Worker) gewinnt der erste
        except FileExistsError:
            pass
        tmp.unlink()
    key = serialization.load_pem_private_key(path.read_bytes(), password=None)
    assert isinstance(key, ec.EllipticCurvePrivateKey)
    return key


def vapid_public_b64(key: ec.EllipticCurvePrivateKey | None = None) -> str:
    """Öffentlicher Schlüssel als unkomprimierter Punkt, base64url (applicationServerKey im Browser)."""
    pub = (key or vapid_key()).public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    return _b64(pub)
