"""Anmeldeseite von Zitadel nach der Vereinsmarke aus dem Admin-Bereich (Brief Admin B, SPEC-plattform § 5.1).

Consumer `login_branding`: Ändert sich der Schlüssel `brand` in club_setting, setzt der Worker die Label-Policy der
Zitadel-Instanz neu (Farben, Logos, Icon) und aktiviert sie. Dieselbe Abbildung wie deploy/zitadel/bootstrap.py, nur
mit der Vereinskonfiguration vor den CLUB_*-Werten. Den Zugang liefert das Admin-PAT aus dem Volume
zitadel-bootstrap (im Worker nur lesend eingehängt); fehlt es, bleibt die Anmeldeseite unverändert und
deploy/branding.sh ist der Weg. Logos, die der Admin-Bereich entfernt, bleiben auf der Anmeldeseite stehen, bis
branding.sh sie ersetzt.
"""

import logging
import os
import uuid
from urllib.parse import urlsplit

import httpx
from sqlalchemy import Connection, text

from . import club_config
from .config import settings

log = logging.getLogger("clubforge.login_branding")

API = os.environ.get("CF_ZITADEL_API", "http://zitadel-api:8080")
PAT = os.environ.get("CF_ZITADEL_PAT", "/zitadel/bootstrap/admin.pat")
# Standardwerte wie in bootstrap.py (dort über BRAND_* änderbar)
FIXED = {"warnColor": "#b3261e", "backgroundColor": "#f4f7fb", "warnColorDark": "#ff8a80",
         "fontColorDark": "#ffffff"}
# Zitadel nimmt für Logos und Icons nur Bilder an, die es selbst ausliefern kann
UPLOADABLE = {"image/png", "image/jpeg", "image/svg+xml", "image/webp"}


def policy(brand: dict) -> tuple[dict, dict[str, str]]:
    """Label-Policy (Farben) und Asset-Pfad → sha256 aus der Vereinsmarke; Farben ohne Eintrag aus CLUB_*."""
    c = settings.club
    pick = lambda key, env: brand.get(key) or env  # noqa: E731
    colors = {
        **FIXED,
        "primaryColor": pick("primary", c.primary),
        "fontColor": pick("dark", c.dark),
        "backgroundColorDark": pick("dark", c.dark),
        "primaryColorDark": brand.get("primary_dark") or c.primary_dark or pick("accent", c.accent),
    }
    assets = {
        "logo": brand.get("logo_light"),
        "logo/dark": brand.get("logo"),
        "icon": brand.get("favicon") or brand.get("logo_light"),
        "icon/dark": brand.get("favicon") or brand.get("logo"),
    }
    return colors, {k: v for k, v in assets.items() if v}


def _token() -> str | None:
    try:
        with open(PAT) as f:
            return f.read().strip() or None
    except OSError:
        return None


def _login_host() -> str:
    origin = os.environ.get("CF_LOGIN_ORIGIN", "")
    return urlsplit(origin).hostname or settings.host


def apply(conn: Connection) -> bool:
    """Setzt die Label-Policy nach der aktuellen Vereinsmarke; False, wenn kein Zugang zu Zitadel eingerichtet ist."""
    token = _token()
    if not token:
        return False
    colors, assets = policy(club_config.load(conn).get("brand") or {})
    # Zitadel ordnet Anfragen der Instanz über den Host zu
    headers = {"Authorization": f"Bearer {token}", "Host": _login_host(), "X-Forwarded-Proto": "https"}
    with httpx.Client(base_url=API, headers=headers, timeout=30) as http:
        r = http.put("/admin/v1/policies/label",
                     json={**colors, "hideLoginNameSuffix": True, "disableWatermark": True,
                           "themeMode": "THEME_MODE_AUTO"})
        # Zitadel meldet „nichts geändert“ als Fehler (400, code 9)
        if r.status_code == 400 and '"code":9' in r.text.replace(" ", ""):
            pass
        else:
            r.raise_for_status()
        for path, sha in assets.items():
            row = conn.execute(text("SELECT content_type, data FROM club_asset WHERE sha256 = :s"), {"s": sha}).first()
            if row is None or row.content_type not in UPLOADABLE:
                continue
            ext = row.content_type.split("/")[1].split("+")[0]
            files = {"file": (f"{uuid.uuid4().hex}.{ext}", bytes(row.data), row.content_type)}
            http.post(f"/assets/v1/instance/policy/label/{path}", files=files).raise_for_status()
        http.post("/admin/v1/policies/label/_activate", json={}).raise_for_status()
    return True


def consume(conn: Connection, ev) -> None:
    """Consumer `login_branding`. Nie eine Ausnahme werfen: Der Verteiler wiederholt sonst denselben Stapel."""
    if ev.type != "ClubConfigChanged" or (ev.payload or {}).get("key") != "brand":
        return
    try:
        if apply(conn):
            log.info("Anmeldeseite nach der Vereinsmarke aktualisiert")
        else:
            log.info("Anmeldeseite unverändert: kein Zugang zu Zitadel (%s)", PAT)
    except (httpx.HTTPError, OSError) as e:
        log.warning("Anmeldeseite nicht aktualisiert: %s", e)
