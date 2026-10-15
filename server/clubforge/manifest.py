"""Instanz-Manifest (SPEC-plattform § 5.1): öffentlich, ohne Login, ohne Mitgliederdaten.

Die App lädt es unter `/.well-known/clubforge.json`, um einen Verein zu verbinden (Name, Farben, Anmeldung,
Endpunkte). Der Instanz-Host ist der Vertrauensanker; deshalb nur Werte aus der Server-Konfiguration."""

import hashlib
import json

from fastapi import APIRouter, Request, Response

from .auth import oidc
from .config import SERVER_VERSION, Settings, settings

router = APIRouter()

SCHEMA = 1


def _url(base: str, value: str) -> str | None:
    if not value:
        return None
    return base.rstrip("/") + value if value.startswith("/") else value


def build_manifest(s: Settings, oidc: dict) -> dict:
    """Reine Funktion aus Konfiguration und OIDC-Einrichtung; kein Zugriff auf die Datenbank."""
    c = s.club
    logo = _url(s.public_url, c.logo)
    return {
        "schema": SCHEMA,
        "server_version": SERVER_VERSION,
        "min_app_version": c.min_app_version,
        "club": {
            "name": c.name,
            "short_name": c.short_name,
            "app_name": c.name,
            "locale_default": "de",
            "locales": ["de"],
            "timezone": s.tz,
            "logo": logo,
            "favicon": _url(s.public_url, c.favicon),
            "wordmark": {"light": _url(s.public_url, c.logo_light), "dark": logo},
        },
        "theme": {
            "light": {"primary": c.primary, "navy": c.dark, "accent": c.accent, "signal": c.signal},
            "dark": {"primary": c.primary_dark or c.accent, "navy": c.header_dark, "accent": c.accent,
                     "signal": c.signal_dark, "background": c.dark},
            "fonts": {"heading": "Fjalla One", "body": "Lato"},
        },
        "terms": {"de": {"group.one": c.group_one, "group.other": c.group_other, "group.gender": c.group.gender,
                        **({"group.compound": c.group_compound} if c.group_compound else {})}},
        "auth": {
            "issuer": oidc["issuer"],
            "client_id_native": oidc["native"]["client_id"],
            "redirect_uri_native": s.native_redirect_uri,
        },
        "endpoints": {"api": f"{s.public_url.rstrip('/')}/api/v1", "sync": s.sync_url.rstrip("/")},
        "modules": list(c.modules),
        # Anhänge, Bilder und Strecken nur mit Object Storage (CF_S3_*); ohne blendet die App alle Knöpfe dafür aus
        "attachments": s.s3.enabled,
        "maps": _maps(s),
    }


OSM_ATTRIBUTION = "© OpenStreetMap-Mitwirkende"


def _maps(s: Settings) -> dict | bool:
    """Kartenkacheln vom eigenen Server (SPEC.md § 8.8); `false` = Strecken ohne Hintergrundkarte."""
    m = s.maps
    if not m.enabled:
        return False
    assets = _url(s.public_url, m.assets)
    return {
        "pmtiles": _url(s.public_url, m.pmtiles),
        "glyphs": f"{assets}/fonts/{{fontstack}}/{{range}}.pbf",
        "sprite": f"{assets}/sprites/v4",
        "attribution": OSM_ATTRIBUTION,
        "attribution_url": "https://www.openstreetmap.org/copyright",
        "build": m.build or None,
    }


@router.get("/.well-known/clubforge.json", include_in_schema=False)
def well_known(request: Request) -> Response:
    body = json.dumps(build_manifest(settings, oidc()), ensure_ascii=False, separators=(",", ":")).encode()
    etag = '"' + hashlib.sha256(body).hexdigest()[:32] + '"'
    headers = {"ETag": etag, "Cache-Control": "public, max-age=300", "Access-Control-Allow-Origin": "*"}
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers=headers)
    return Response(body, media_type="application/json", headers=headers)
