"""Instanz-Manifest (SPEC-plattform § 5.1): öffentlich, ohne Login, ohne Mitgliederdaten.

Die App lädt es unter `/.well-known/clubforge.json`, um einen Verein zu verbinden (Name, Farben, Anmeldung,
Endpunkte). Der Instanz-Host ist der Vertrauensanker; deshalb nur Werte aus der Server-Konfiguration: die
Vereinskonfiguration aus dem Admin-Bereich (Datenbank) vor den Startwerten aus der Umgebung (SPEC-plattform § 4.2)."""

import hashlib
import json

from fastapi import APIRouter, Request, Response

from . import club_config, club_font, faces, login_broker, push_gateway
from .config import CLUBFORGE_INK, SERVER_VERSION, Club, Settings, settings
from .login_broker import AUTH_MIN_APP_VERSION

router = APIRouter()

SCHEMA = 1
# Spiegel von FONT_SETS in packages/core/src/clubs.ts
FONT_SETS = {"fjalla-lato": {"heading": "Fjalla One", "body": "Lato"},
             "bigshoulders-barlow": {"heading": "Big Shoulders", "body": "Barlow Semi Condensed"}}


def _url(base: str, value: str) -> str | None:
    if not value:
        return None
    return base.rstrip("/") + value if value.startswith("/") else value


def _terms(cfg: dict, club: Club) -> dict[str, str]:
    """Begriffe als `<begriff>.one/other/gender/compound` (die App bildet daraus Artikel und Fälle)."""
    out: dict[str, str] = {}
    for key, g in club_config.terms(cfg, club).items():
        out |= {f"{key}.one": g.one, f"{key}.other": g.other, f"{key}.gender": g.gender}
        if g.compound_override:
            out[f"{key}.compound"] = g.compound_override
    return out


def club_names(club: Club, brand: dict) -> tuple[str, str]:
    """Name und Kurzname: Marke aus dem Admin-Bereich vor CLUB_*; ein dort gesetzter Name ersetzt auch den alten
    Kurznamen aus der Umgebung (auch fürs Web-App-Manifest, webapp.py)."""
    name = brand.get("name") or club.name
    return name, brand.get("short_name") or (club.short_name if not brand.get("name") else name)


def _version_max(a: str, b: str) -> str:
    def key(v: str) -> tuple[int, ...]:
        return tuple(int(x) for x in v.split(".") if x.isdigit())
    return a if key(a) >= key(b) else b


def header_dark(brand: dict, club: Club) -> str:
    """Leisten im Dunkeln. Ohne eigene Angabe die dunkle Farbe des Vereins, etwas tiefer (core: `headerDark`), nicht
    die Tinte von clubforge. Eine Farbe aus der Verwaltung gilt vor den Werten der Umgebung."""
    if brand.get("header_dark"):
        return brand["header_dark"]
    if club.header_dark and not brand.get("dark"):
        return club.header_dark
    dark = brand.get("dark") or club.dark
    if dark == CLUBFORGE_INK:
        return dark
    return "#" + "".join(f"{int(int(dark[i:i + 2], 16) * 0.65 + 0.5):02x}" for i in (1, 3, 5))


def build_manifest(s: Settings, methods: list[dict], cfg: dict | None = None,
                   push_transports: list[str] | None = None) -> dict:
    """Reine Funktion aus Konfiguration, Vereinskonfiguration (`club_config.load`), Anmeldewegen
    (`login_broker.methods`, SPEC-anmeldung § 5) und den Transporten des Push-Gateways (`push_gateway.py`)."""
    cfg = cfg or {}
    b = cfg.get("brand") or {}
    c = s.club

    def asset(key: str, env: str) -> str | None:
        return f"{s.public_url.rstrip('/')}/api/v1/branding/{b[key]}" if b.get(key) else _url(s.public_url, env)

    def color(key: str, env: str) -> str:
        return b.get(key) or env

    logo = asset("logo", c.logo)
    legal = club_config.legal(cfg, s)
    font = club_font.effective(b, c)
    custom = club_font.manifest_entry(s.public_url)
    name, short_name = club_names(c, b)
    return {
        "schema": SCHEMA,
        "server_version": SERVER_VERSION,
        # Ältere Apps prüfen die Version zuerst: ohne den Ablauf der Login-Vermittlung bitten sie um ein Update
        "min_app_version": _version_max(c.min_app_version, AUTH_MIN_APP_VERSION),
        "club": {
            "name": name,
            "short_name": short_name,
            "app_name": name,
            "locale_default": "de",
            "locales": ["de", "en"],
            "timezone": s.tz,
            "logo": logo,
            "favicon": asset("favicon", c.favicon),
            "wordmark": {"light": asset("logo_light", c.logo_light), "dark": logo},
        },
        "theme": {
            "light": {"primary": color("primary", c.primary), "navy": color("dark", c.dark),
                      "accent": color("accent", c.accent), "signal": color("signal", c.signal)},
            "dark": {"primary": color("primary_dark", c.primary_dark) or color("accent", c.accent),
                     "navy": header_dark(b, c), "accent": color("accent", c.accent),
                     "signal": b.get("signal_dark") or b.get("signal") or c.signal_dark,
                     "background": color("dark", c.dark)},
            # Ältere Apps kennen `custom` nicht und zeigen das Standardpaar
            "fonts": {"set": font, **(FONT_SETS.get(font) or {"heading": custom["name"], "body": custom["name"]})},
            # Schrift der Instanz (club_font.py), auch wenn ein anderes Paar gilt: Die Verwaltung bietet sie damit an
            **({"custom_font": custom} if custom else {}),
            "scheme": b.get("scheme") or c.scheme,
            # Ältere Apps kennen das Feld nicht und folgen bei `choice` dem Gerät
            "scheme_default": b.get("scheme_default") or c.scheme_default,
        },
        "terms": {"de": _terms(cfg, c)},
        "auth": {"methods": methods, "redirect_uri_native": s.native_redirect_uri},
        "endpoints": {"api": f"{s.public_url.rstrip('/')}/api/v1", "sync": s.sync_url.rstrip("/"),
                      # Push-Gateway der Desktop-App (SPEC-desktop § 2.3); ohne Eintrag gibt es dort keine Mitteilungen
                      **({"push_gateway": s.push_gateway} if s.push_gateway else {})},
        # Handys, die das Gateway erreicht (`apns`, `fcm`); die App blendet Mitteilungen sonst aus
        **({"push_gateway_transports": push_transports or []} if s.push_gateway else {}),
        "modules": [m for m, on in club_config.modules(cfg, c).items() if on],
        # Module, die dieser Server technisch nicht anbieten kann (Anhänge ohne S3); der Admin-Bereich zeigt den Grund
        "unavailable": sorted(club_config.unavailable(s)),
        # Anhänge, Bilder und Strecken nur mit Object Storage (CF_S3_*); ohne blendet die App alle Knöpfe dafür aus
        "attachments": s.s3.enabled,
        # Eigenes Bild je Gruppe (F-RUD-05 AK5): ältere Server lehnen es ab, die App bietet es nur mit dieser Angabe an
        "group_images": s.s3.enabled,
        # Gesicht im Profilbild finden (F-MEM-04): ohne schlägt die App keinen Ausschnitt vor und gibt keinen Hinweis
        "face_check": s.s3.enabled and faces.available(),
        "read_receipts": True,  # der Server kennt sie (ab 0.8.15); ob sie an sind, steht in der Konfiguration
        # Adresse der Mitgliederverwaltung für die Hinweise vor der Anmeldung
        "member_office": (cfg.get("member_office") or {}).get("email"),
        "maps": _maps(s),
        # Semantische Suche (F-SRCH-02): Der Server hat einen Embedding-Dienst; ob der Verein ihn nutzt, steht in
        # der Vereinskonfiguration (`search.semantic`)
        "semantic_search": s.embeddings.enabled,
        # Datenschutz und Impressum: Verwaltung (`legal`) vor den Startwerten CF_LEGAL_*
        "legal": {
            "privacy": {"de": legal["privacy_url"] or _url(s.public_url, "/privacy")},
            "imprint": legal["imprint_url"] or None,
            "account_deletion": legal["account_deletion_url"] or _url(s.public_url, "/delete-account"),
        },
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
    m = build_manifest(settings, login_broker.methods(), club_config.cached(),
                       push_gateway.poller.transports())
    body = json.dumps(m, ensure_ascii=False, separators=(",", ":")).encode()
    etag = '"' + hashlib.sha256(body).hexdigest()[:32] + '"'
    headers = {"ETag": etag, "Cache-Control": "public, max-age=300", "Access-Control-Allow-Origin": "*"}
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers=headers)
    return Response(body, media_type="application/json", headers=headers)
