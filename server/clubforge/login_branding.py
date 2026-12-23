"""Anmeldeseite von Zitadel nach der Vereinsmarke aus dem Admin-Bereich (Brief Admin B, SPEC-plattform § 5.1).

Consumer `login_branding`: Ändert sich der Schlüssel `brand` in club_setting, setzt der Worker die Label-Policy der
Zitadel-Instanz neu (Farben, Logos, Icon) und aktiviert sie. Dieselbe Abbildung wie deploy/zitadel/bootstrap.py, nur
mit der Vereinskonfiguration vor den CLUB_*-Werten (Logos aus club_asset, nur Rasterbilder; sonst aus /branding wie
beim Bootstrap; ohne beides entfernt der Worker das Logo). BRAND_* aus der .env gelten nur über branding.sh. Den
Zugang liefert das Admin-PAT aus dem Volume zitadel-bootstrap (im Worker nur lesend eingehängt); fehlt es, bleibt die
Anmeldeseite unverändert und deploy/branding.sh ist der Weg. Läuft im langsamen Faden des Workers (worker.slow_loop).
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
# Aus der Verwaltung gehen nur Rasterbilder an Zitadel: Ein hochgeladenes SVG ist ein Dokument und würde auf der
# Anmeldeseite (Zitadels Domain) ausgeliefert. SVG-Dateien aus deploy/branding legt der Betrieb ab, die bleiben erlaubt.
UPLOADABLE = {"image/png", "image/jpeg", "image/webp"}
BY_EXT = {"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "svg": "image/svg+xml", "webp": "image/webp"}
BRAND_DIR = "/branding"
# Asset-Pfad zum Hochladen → Pfad zum Entfernen in der Admin-API
REMOVE = {"logo": "logo", "logo/dark": "logo_dark", "icon": "icon", "icon/dark": "icon_dark"}

Source = tuple[str, str]  # ("db", sha256) oder ("file", Pfad unter /branding)


def policy(brand: dict) -> tuple[dict, dict[str, list[Source]]]:
    """Label-Policy (Farben) und je Asset-Pfad die Kandidaten in Rangfolge: Vereinsmarke aus der DB, dann CLUB_*."""
    c = settings.club
    pick = lambda key, env: brand.get(key) or env  # noqa: E731
    colors = {
        **FIXED,
        "primaryColor": pick("primary", c.primary),
        "fontColor": pick("dark", c.dark),
        "backgroundColorDark": pick("dark", c.dark),
        "primaryColorDark": brand.get("primary_dark") or c.primary_dark or pick("accent", c.accent),
    }
    db = lambda *keys: [("db", brand[k]) for k in keys if brand.get(k)]  # noqa: E731
    env = lambda *vals: [("file", v) for v in vals if v.startswith(f"{BRAND_DIR}/")]  # noqa: E731
    assets = {
        "logo": db("logo_light") + env(c.logo_light),
        "logo/dark": db("logo") + env(c.logo),
        "icon": db("favicon", "logo_light") + env(c.favicon, c.logo_light),
        "icon/dark": db("favicon", "logo") + env(c.favicon, c.logo),
    }
    return colors, assets


def _load(conn: Connection, src: Source) -> tuple[bytes, str] | None:
    """Bilddaten und Typ einer Quelle; None, wenn es sie nicht gibt oder Zitadel sie nicht annimmt."""
    kind, ref = src
    if kind == "db":
        row = conn.execute(text("SELECT content_type, data FROM club_asset WHERE sha256 = :s"), {"s": ref}).first()
        return (bytes(row.data), row.content_type) if row and row.content_type in UPLOADABLE else None
    name = ref[len(BRAND_DIR) + 1:]
    ctype = BY_EXT.get(name.rsplit(".", 1)[-1].lower())
    if "/" in name or ".." in name or not ctype or not os.path.isfile(f"{BRAND_DIR}/{name}"):
        return None
    with open(f"{BRAND_DIR}/{name}", "rb") as f:
        return f.read(), ctype


def _token() -> str | None:
    if not settings.zitadel_enabled:
        return None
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
    # kurze Fristen: der Consumer läuft im Verteiler, ein hängendes Zitadel hielte sonst die Benachrichtigungen auf
    with httpx.Client(base_url=API, headers=headers, timeout=httpx.Timeout(10, connect=3)) as http:
        r = http.put("/admin/v1/policies/label",
                     json={**colors, "hideLoginNameSuffix": True, "disableWatermark": True,
                           "themeMode": "THEME_MODE_AUTO"})
        # Zitadel meldet „nichts geändert“ als Fehler (400, code 9)
        if not (r.status_code == 400 and '"code":9' in r.text.replace(" ", "")):
            r.raise_for_status()
        for path, sources in assets.items():
            found = next((d for d in (_load(conn, src) for src in sources) if d), None)
            if found is None:
                # nichts mehr hinterlegt: Logo entfernen (fehlt es schon, meldet Zitadel einen Fehler, das ist ok)
                http.delete(f"/admin/v1/policies/label/{REMOVE[path]}")
                continue
            data, ctype = found
            ext = ctype.split("/")[1].split("+")[0]
            files = {"file": (f"{uuid.uuid4().hex}.{ext}", data, ctype)}
            r = http.post(f"/assets/v1/instance/policy/label/{path}", files=files)
            if r.is_error:
                # z. B. ein Bild, das Zitadel nicht lesen kann (Prüfsumme): die übrigen Teile trotzdem setzen
                log.warning("Anmeldeseite: %s nicht übernommen (%s): %s", path, r.status_code, r.text[:200])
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
