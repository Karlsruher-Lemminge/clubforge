"""Gemeinsames der Seiten und Endpunkte, die OAuth sprechen: Assistenten (personal/oauth.py) und Apps (oidc/)."""

import base64
import hashlib
import hmac
import re
from urllib.parse import parse_qsl, urlsplit

from fastapi import Request

from .config import settings

MAX_FORM = 8000


class Refused(Exception):
    """Anfrage, die nirgendwohin zurückgeleitet wird: `kind` ist die Seite aus dem Katalog der Vorlage."""

    def __init__(self, kind: str, status: int = 400, **values: str) -> None:
        super().__init__(kind)
        self.kind, self.status, self.values = kind, status, values


def single(query: str, limit: int) -> dict[str, str]:
    """Felder einer Anfrage; doppelte sind ungültig (OAuth 2.1 § 3.1)."""
    if len(query) > limit:
        raise ValueError
    pairs = parse_qsl(query, keep_blank_values=True, max_num_fields=40)
    out = dict(pairs)
    # Steuerzeichen erlaubt kein Feld (RFC 6749 Anhang A), ein Nullzeichen nähme die Datenbank nicht
    if len(out) != len(pairs) or any(re.search(r"[\x00-\x1f\x7f]", x) for pair in pairs for x in pair):
        raise ValueError
    return out


async def read_form(request: Request, limit: int = MAX_FORM) -> str:
    """Formular selbst lesen, höchstens `limit` Bytes."""
    data = b""
    async for chunk in request.stream():
        data += chunk
        if len(data) > limit:
            return ""
    return data.decode("ascii", "replace")


def own_origin(request: Request) -> bool:
    """Kommt das Formular von einer Seite dieses Servers?"""
    u = urlsplit(settings.public_url)
    return (request.headers.get("origin", "").lower() == f"{u.scheme}://{u.netloc}".lower()
            and request.headers.get("sec-fetch-site", "same-origin") == "same-origin")


def proves(verifier: str, challenge: str) -> bool:
    """PKCE mit S256 (RFC 7636 § 4.6)"""
    if not re.fullmatch(r"[A-Za-z0-9._~-]{43,128}", verifier):
        return False
    proof = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    return hmac.compare_digest(proof, challenge)
