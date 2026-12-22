"""Kopfzeilen für Dateien aus einem Plugin-Paket (Entwurf Plugin-System § 7.1, ADR 0004).

Die Trennung zwischen Plugin und App hängt an ihnen. Die Vorlage `headers.v1.json` ist zugleich das, was
`e2e/plugin-sandbox` in echten Browsern prüft; wer sie ändert, lässt den Versuch laufen.

- Quelle ist der Pfad der Paketfassung, nicht `'self'`: Der Rahmen hat keinen Ursprung, WebKit lädt mit `'self'`
  deshalb nichts, und in Chromium und Firefox erlaubte es den ganzen Host samt API und Diensten anderer Plugins.
- `Access-Control-Allow-Origin: *`: Module und Schriften lädt ein Rahmen ohne Ursprung nur so. Die Dateien sind
  öffentlich.
- Offen bleibt WebRTC, das keine CSP der drei Browser sperrt (ADR 0004)."""

import json
import re
from collections.abc import Sequence
from pathlib import Path

TEMPLATE: dict = json.loads((Path(__file__).parent / "headers.v1.json").read_text(encoding="utf-8"))

_ORIGIN = re.compile(r"https?://[a-z0-9.-]+(:[0-9]+)?")
_ID = re.compile(r"[a-z][a-z0-9-]{1,39}")
_VERSION = re.compile(r"[0-9]+\.[0-9]+\.[0-9]+")
_HOST = re.compile(r"[a-z0-9.-]+")


def package_headers(app_origin: str, plugin_id: str, version: str, *, own_service: bool = False,
                    connect_hosts: Sequence[str] = ()) -> dict[str, str]:
    """Kopfzeilen für `/plugins/<id>/<version>/…`. `own_service`: Dienst als Container unter `/plugins/<id>/api/`;
    ein externer Dienst steht mit seinem Host in `connect_hosts`. Unerwartete Zeichen sind ein Fehler: Ein Semikolon
    oder Leerzeichen in einem Wert schriebe die Richtlinie um."""
    if not (_ORIGIN.fullmatch(app_origin) and _ID.fullmatch(plugin_id) and _VERSION.fullmatch(version)
            and all(_HOST.fullmatch(h) for h in connect_hosts)):
        raise ValueError("Unzulässiger Wert für die Kopfzeilen eines Pakets")
    connect = [f"{app_origin}/plugins/{plugin_id}/api/"] if own_service else []
    connect += [f"https://{h}" for h in connect_hosts]
    package = f"{app_origin}/plugins/{plugin_id}/{version}/"
    values = {"app": app_origin, "package": package, "connect": " ".join(connect)}

    def fill(v: str | list[str]) -> str:
        parts = v if isinstance(v, list) else [v]
        return "; ".join(re.sub(r"\{(\w+)\}", lambda m: values[m[1]], p).strip() for p in parts)

    return {k: fill(v) for k, v in TEMPLATE["package"].items()}
