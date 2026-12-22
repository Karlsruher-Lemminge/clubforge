"""Kopfzeilen für Dateien aus einem Plugin-Paket (Entwurf Plugin-System § 7.1, ADR 0004).

Die Trennung zwischen Plugin und App hängt an ihnen. Die Vorlage `headers.v1.json` ist zugleich das, was
`e2e/plugin-sandbox` in echten Browsern prüft; wer sie ändert, lässt den Versuch laufen.

- Quelle ist der Pfad der Paketfassung, nicht `'self'`: Der Rahmen hat keinen Ursprung, WebKit lädt mit `'self'`
  deshalb nichts, und in Chromium und Firefox erlaubte es den ganzen Host samt API und Diensten anderer Plugins.
- `Access-Control-Allow-Origin: *`: Module und Schriften lädt ein Rahmen ohne Ursprung nur so. Die Dateien sind
  öffentlich.
- `no-cache` mit `etag`: Die Richtlinie hängt an der Zustimmung des Admins und ändert sich bei gleicher Fassung. Aus
  dem Zwischenspeicher gälte ein entzogener Host weiter.
- Offen bleiben WebRTC in allen drei Browsern und `preconnect` in WebKit; keine CSP sperrt sie (ADR 0004)."""

import hashlib
import json
import re
from collections.abc import Collection, Mapping
from pathlib import Path
from urllib.parse import urlsplit

TEMPLATE: dict = json.loads((Path(__file__).parent / "headers.v1.json").read_text(encoding="utf-8"))

_ORIGIN = re.compile(r"https?://[a-z0-9.-]+(:[0-9]+)?")
_ID = re.compile(r"[a-z][a-z0-9-]{1,39}")
_VERSION = re.compile(r"[0-9]+\.[0-9]+\.[0-9]+")
_HOST = re.compile(r"[a-z0-9-]+(\.[a-z0-9-]+)*")


def own_hosts(*origins: str) -> frozenset[str]:
    return frozenset(h for o in origins if (h := urlsplit(o).hostname))


def etag(content: bytes, headers: Mapping[str, str]) -> str:
    """Starkes ETag über Inhalt und Kopfzeilen: Bei einem 304 behält der Browser die alte Richtlinie."""
    digest = hashlib.sha256(json.dumps(sorted(headers.items())).encode())
    digest.update(hashlib.sha256(content).digest())
    return f'"{digest.hexdigest()}"'


def package_headers(app_origin: str, sync_origin: str, plugin_id: str, version: str, *,
                    own_service: bool = False, connect_hosts: Collection[str] = ()) -> dict[str, str]:
    """Kopfzeilen für `/plugins/<id>/<version>/…`. `own_service`: Dienst als Container unter `/plugins/<id>/api/`;
    ein externer Dienst steht mit seinem Host in `connect_hosts`. Unerwartete Zeichen sind ein Fehler: Ein Semikolon
    oder Leerzeichen in einem Wert schriebe die Richtlinie um. Die eigenen Hosts sind nie ein Ziel, sie öffneten dem
    Paket API, Sync und die Dienste anderer Plugins; `approve` prüft dasselbe mit `own_hosts`."""
    if not (_ORIGIN.fullmatch(app_origin) and _ORIGIN.fullmatch(sync_origin) and _ID.fullmatch(plugin_id)
            and _VERSION.fullmatch(version) and all(_HOST.fullmatch(h) for h in connect_hosts)
            and not own_hosts(app_origin, sync_origin) & set(connect_hosts)):
        raise ValueError("Unzulässiger Wert für die Kopfzeilen eines Pakets")
    connect = [f"{app_origin}/plugins/{plugin_id}/api/"] if own_service else []
    connect += [f"https://{h}" for h in sorted(connect_hosts)]
    package = f"{app_origin}/plugins/{plugin_id}/{version}/"
    values = {"app": app_origin, "package": package, "connect": " ".join(connect)}

    def fill(v: str | list[str]) -> str:
        parts = v if isinstance(v, list) else [v]
        return "; ".join(re.sub(r"\{(\w+)\}", lambda m: values[m[1]], p).strip() for p in parts)

    return {k: fill(v) for k, v in TEMPLATE["package"].items()}
