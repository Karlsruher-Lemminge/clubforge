"""Zugang ohne Person für Plugins mit `identity: none` (Schnittstellen § 4): belegt dem Dienst, dass jemand aus dem
Verein schreibt, ohne zu sagen, wer.

Der Inhalt ist nur `aud` und `exp`, `exp` liegt auf einem festen Raster, und Ed25519 signiert Gleiches gleich: Alle im
selben Fenster bekommen dieselben Bytes. Nichts davon wird gespeichert oder protokolliert. Der Zugang lässt sich nicht
zurücknehmen; ein Dienst nimmt ihn bis zum Ablauf an."""

import time
from datetime import UTC, datetime

import jwt

from .. import keys

GRID_S = 3600


def audience(slug: str) -> str:
    return f"plugin-anonym:{slug}"


def issue(slug: str, now: float | None = None) -> tuple[str, datetime]:
    exp = int((time.time() if now is None else now) // GRID_S) * GRID_S + 2 * GRID_S
    key, kid = keys.signing_key()
    token = jwt.encode({"aud": audience(slug), "exp": exp}, key, algorithm="EdDSA", headers={"kid": kid})
    return token, datetime.fromtimestamp(exp, UTC)


def valid(slug: str, token: str) -> bool:
    key, _ = keys.signing_key()
    try:
        jwt.decode(token, key.public_key(), algorithms=["EdDSA"], audience=audience(slug),
                   options={"require": ["aud", "exp"]})
    except jwt.PyJWTError:
        return False
    return True
