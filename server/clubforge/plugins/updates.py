"""Neue Fassungen eines Plugins finden und holen (Manifest `update_url`, docs/plugins/betrieb.md#aktualisieren).

Unter `update_url` liegt eine kleine JSON-Datei mit `version`, `url` und `sha256` der neuesten Fassung. Gesucht wird
nur, wenn ein Vereins-Admin es verlangt oder die tägliche Suche einschaltet: Jede Anfrage verrät dem Anbieter, dass
dieser Server das Plugin benutzt. Geholt wird nur auf Knopfdruck, und die Datei geht denselben Weg wie eine
hochgeladene: Darf die Fassung mehr als bisher, wartet sie auf die Freigabe.

Die Adressen bestimmt der Anbieter, deshalb gilt der Schutz aus `netguard` für jeden Schritt, auch nach
Weiterleitungen."""

import hashlib
import json
import logging
import time
from datetime import UTC, datetime, timedelta
from typing import Annotated
from urllib.parse import urljoin

import httpx
from pydantic import BaseModel, ConfigDict, StringConstraints, ValidationError
from sqlalchemy import text

from .. import club_config, netguard
from ..config import SERVER_VERSION, webhook_extra_hosts
from ..db import engine
from ..errors import Problem
from .manifest import LongText, SemVer
from .package import MAX_ZIP

log = logging.getLogger("clubforge.plugins")
MAX_INFO = 20_000
MAX_HOPS = 3  # GitHub leitet Dateien einer Veröffentlichung weiter
TIMEOUT = httpx.Timeout(10.0, connect=5.0)
INFO_SECONDS, FILE_SECONDS = 20, 60
EVERY = timedelta(hours=24)


class Release(BaseModel):
    model_config = ConfigDict(extra="ignore")
    version: SemVer
    url: Annotated[str, StringConstraints(max_length=1000)]
    sha256: Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]
    min_clubforge: SemVer | None = None
    notes: LongText | None = None


class Unreachable(Exception):
    """Fester deutscher Satz (Englisch in locales/en/problems.json)"""


def number(v: str) -> tuple[int, ...]:
    core = v.split("+")[0].split("-")[0].split(".")
    return tuple(int(x) if x.isdigit() else 0 for x in core)


def fetch(url: str, limit: int, seconds: int, extra: frozenset[str] | None = None) -> bytes:
    extra = webhook_extra_hosts() if extra is None else extra
    netguard.deadline.at = time.monotonic() + seconds
    try:
        with netguard.client("clubforge-plugins/1", TIMEOUT, extra) as http:
            for _ in range(MAX_HOPS + 1):
                if netguard.url_problem(url, extra):
                    raise Unreachable("Die Adresse für Updates ist nicht erlaubt")
                with http.stream("GET", url) as r:
                    if r.is_redirect:
                        url = urljoin(url, r.headers.get("location", ""))
                        continue
                    if r.status_code != 200:
                        raise Unreachable("Unter der Adresse für Updates liegt nichts Lesbares")
                    got = bytearray()
                    for part in r.iter_raw():
                        got += part
                        if len(got) > limit:
                            raise Unreachable("Die Datei des Updates ist zu groß")
                    return bytes(got)
            raise Unreachable("Die Adresse für Updates leitet zu oft weiter")
    except netguard.Blocked:
        raise Unreachable("Die Adresse für Updates ist nicht erlaubt") from None
    except (httpx.HTTPError, httpx.InvalidURL):
        raise Unreachable("Die Adresse für Updates antwortet nicht") from None
    finally:
        netguard.deadline.at = None


def read(url: str, extra: frozenset[str] | None = None) -> Release:
    raw = fetch(url, MAX_INFO, INFO_SECONDS, extra)
    try:
        return Release.model_validate(json.loads(raw))
    except (ValueError, RecursionError, ValidationError):
        raise Unreachable("Unter der Adresse für Updates liegt nichts Lesbares") from None


def look(url: str, version: str) -> dict:
    """Gibt es etwas Neueres als `version`? Läuft außerhalb jeder Transaktion."""
    found, error = None, None
    try:
        r = read(url)
        if number(r.version) > number(version):
            found = r.model_dump(mode="json", exclude_none=True, exclude={"url", "sha256"})
            found["usable"] = r.min_clubforge is None or number(r.min_clubforge) <= number(SERVER_VERSION)
    except Unreachable as e:
        error = str(e)
    return {"found": found, "error": error}


def note(conn, plugin, url: str, result: dict) -> None:
    """Nur, solange noch dieselbe Adresse gilt. Ein Fehler lässt einen bekannten Hinweis stehen."""
    conn.execute(text("""
        UPDATE plugin p SET update_checked_at = now(), update_error = :e,
          update_found = CASE WHEN CAST(:e AS text) IS NULL THEN CAST(:f AS jsonb) ELSE p.update_found END
        FROM plugin_version v WHERE p.id = :p AND v.id = p.active_version AND v.manifest->>'update_url' = :u"""),
                 {"p": plugin, "u": url, "e": result["error"],
                  "f": None if result["found"] is None else json.dumps(result["found"], ensure_ascii=False)})


def download(url: str, version: str) -> bytes:
    """Paket der Fassung, die der Admin gesehen hat; die Prüfsumme muss stimmen."""
    try:
        r = read(url)
        if r.version != version:
            raise Problem(409, "version_changed", "Inzwischen gibt es eine andere Fassung. Bitte neu ansehen")
        raw = fetch(r.url, MAX_ZIP, FILE_SECONDS)
    except Unreachable as e:
        raise Problem(502, "update_unreachable", str(e)) from None
    if hashlib.sha256(raw).hexdigest() != r.sha256:
        raise Problem(502, "update_mismatch", "Die Datei passt nicht zur angegebenen Prüfsumme. Es wurde nichts "
                                              "geändert")
    return raw


def daily(now: datetime | None = None) -> bool:
    """Ein fälliges Plugin prüfen (eigener Takt im Worker). `False`: nichts zu tun."""
    now = now or datetime.now(UTC)
    with engine.begin() as conn:
        if not club_config.modules(club_config.load(conn))["integrations"]:
            return False
        r = conn.execute(text("""
            SELECT p.id, v.version, v.manifest->>'update_url' AS url FROM plugin p
            JOIN plugin_version v ON v.id = p.active_version
            WHERE p.update_check AND p.status = 'enabled' AND v.manifest->>'update_url' IS NOT NULL
              AND (p.update_checked_at IS NULL OR p.update_checked_at < :old)
            ORDER BY p.update_checked_at NULLS FIRST LIMIT 1"""), {"old": now - EVERY}).one_or_none()
    if r is None:
        return False
    result = look(r.url, r.version)
    with engine.begin() as conn:
        note(conn, r.id, r.url, result)
        # auch wenn die Adresse inzwischen gewechselt hat: sonst käme dieselbe Zeile sofort wieder
        conn.execute(text("UPDATE plugin SET update_checked_at = now() WHERE id = :p"), {"p": r.id})
    return True
