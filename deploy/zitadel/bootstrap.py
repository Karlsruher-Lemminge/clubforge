"""Richtet Zitadel ein: Projekt, OIDC-Apps (Web/BFF und Native), SMTP und fiktive Testpersonen.

Läuft als einmaliger Container nach dem Start von Zitadel. Idempotent: Ergebnis liegt in
/zitadel/bootstrap/oidc.json; existiert die Datei, entfällt die Einrichtung von Projekt, Apps und Testpersonen.
Neue Hostnamen (APP_ORIGIN, LOGIN_ORIGIN) gleicht jeder Lauf ab: fehlende Rückleitungen der Apps kommen dazu, der
Aussteller in oidc.json und die Adresse der Anmeldeseite (Feature loginV2) folgen LOGIN_ORIGIN.
Das Erscheinungsbild der Anmeldeseite (Label-Policy, Logo, Schrift, Sprache) wird bei jedem Lauf abgeglichen
und nur neu gesetzt, wenn sich die Konfiguration geändert hat (Marker branding.sha256). Ebenso der Mailversand von
Zitadel (Einladungen, Codes, Passwort vergessen): derselbe SMTP-Zugang wie für die App (CF_SMTP_*, Marker smtp.sha256
als HMAC mit CF_SECRET_KEY).
Nur Standardbibliothek, damit der Container ohne pip auskommt.
"""

import hashlib
import hmac
import json
import os
import sys
import time
import urllib.error
import urllib.request
import uuid
from urllib.parse import urlsplit

BOOT = "/zitadel/bootstrap"
OUT = f"{BOOT}/oidc.json"
# Öffentliche Adressen; hinter einem Reverse-Proxy eigene Namen ohne Port (siehe compose.yaml)
APP_ORIGIN = os.environ["APP_ORIGIN"].rstrip("/")
LOGIN_ORIGIN = os.environ["LOGIN_ORIGIN"].rstrip("/")
HOST = urlsplit(APP_ORIGIN).hostname
LOGIN_HOST = urlsplit(LOGIN_ORIGIN).hostname
# Rückleitung der nativen App je Instanz (SPEC-plattform § 5.2). Die ältere Form org.clubforge.app:/oauth/<host>
# bleibt zusätzlich erlaubt, damit installierte Apps weiter anmelden können.
LEGACY_NATIVE_REDIRECT = f"org.clubforge.app:/oauth/{HOST}"
NATIVE_REDIRECT = os.environ.get("NATIVE_REDIRECT_URI") or LEGACY_NATIVE_REDIRECT
NATIVE_REDIRECTS = list(dict.fromkeys([NATIVE_REDIRECT, LEGACY_NATIVE_REDIRECT]))
NATIVE_LOGOUT_REDIRECTS = [f"{u}/logout" for u in NATIVE_REDIRECTS]
API = "http://zitadel-api:8080"
TEST_PASSWORD = os.environ.get("TEST_USER_PASSWORD", "")
# Im Produktivbetrieb (BOOTSTRAP_TEST_USERS=false) entstehen keine Testpersonen; die erste Admin-Person legt admin.sh an
TEST_USERS = os.environ.get("BOOTSTRAP_TEST_USERS", "true").lower() != "false"

# Erscheinungsbild der Anmeldeseite (ein Produkt, Branding pro Verein; Standard sind die Clubforge-Farben).
# Dateien liegen unter /branding (deploy/branding); leer = nicht setzen.
BRAND_DIR = "/branding"
BRAND_MARKER = f"{BOOT}/branding.sha256"


def _brand(name: str, *fallbacks: str) -> str:
    """BRAND_* hat Vorrang; sonst die Vereinsmarke (CLUB_*), sonst der Standard (letzter Wert)."""
    for v in (os.environ.get(name, ""), *fallbacks):
        if v:
            return v
    return ""


def _club_file(name: str) -> str:
    """Dateiname unter /branding aus einem CLUB_*-Pfad (/branding/<datei>); leer, wenn nicht gesetzt oder nicht lokal."""
    v = os.environ.get(name, "")
    f = v[len("/branding/"):] if v.startswith("/branding/") else ""
    return f if f and "/" not in f and os.path.exists(f"{BRAND_DIR}/{f}") else ""


_dark = os.environ.get("CLUB_DARK", "")
BRAND_COLORS = {
    "primaryColor": _brand("BRAND_PRIMARY", os.environ.get("CLUB_PRIMARY", ""), "#095291"),
    "warnColor": _brand("BRAND_WARN", "#b3261e"),
    "backgroundColor": _brand("BRAND_BACKGROUND", "#f4f7fb"),
    "fontColor": _brand("BRAND_FONT_COLOR", _dark, "#021934"),
    "primaryColorDark": _brand("BRAND_PRIMARY_DARK", os.environ.get("CLUB_PRIMARY_DARK", ""), os.environ.get("CLUB_ACCENT", ""), "#76cae5"),
    "warnColorDark": _brand("BRAND_WARN_DARK", "#ff8a80"),
    "backgroundColorDark": _brand("BRAND_BACKGROUND_DARK", _dark, "#021934"),
    "fontColorDark": _brand("BRAND_FONT_COLOR_DARK", "#ffffff"),
}
# Asset-Pfad -> Dateiname unter /branding (Logo für hellen und dunklen Grund, Icon, Schrift). Ohne BRAND_*-Angabe
# kommen sie aus der Vereinsmarke: CLUB_LOGO_LIGHT (heller Grund), CLUB_LOGO (dunkler Grund), CLUB_FAVICON (Icon).
BRAND_ASSETS = {
    "logo": _brand("BRAND_LOGO", _club_file("CLUB_LOGO_LIGHT")),
    "logo/dark": _brand("BRAND_LOGO_DARK", _club_file("CLUB_LOGO")),
    "icon": _brand("BRAND_ICON", _club_file("CLUB_FAVICON"), _club_file("CLUB_LOGO_LIGHT")),
    "icon/dark": _brand("BRAND_ICON_DARK", _club_file("CLUB_FAVICON"), _club_file("CLUB_LOGO")),
    "font": _brand("BRAND_FONT"),
}
BRAND_LANGUAGE = os.environ.get("BRAND_LANGUAGE", "de")

# Fiktive Testpersonen; die E-Mail-Adressen passen zu den Personas im Testverein (server/clubforge/seed.py)
PERSONAS = [
    ("ada.admin@example.org", "Ada", "Admin"),
    ("tom.trainer@example.org", "Tom", "Trainer"),
    ("mia.mitglied@example.org", "Mia", "Mitglied"),
    ("pia.privat@example.org", "Pia", "Privat"),
    ("ole.offline@example.org", "Ole", "Offline"),
    ("eva.extern@example.org", "Eva", "Extern"),
]


def call(method: str, path: str, token: str, body: dict | None = None, unchanged_ok: bool = False) -> dict:
    req = urllib.request.Request(
        API + path,
        method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "Accept": "application/json",
            # Zitadel ordnet Anfragen der Instanz über den Host zu
            "Host": LOGIN_HOST,
            "X-Forwarded-Proto": "https",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        text = e.read().decode()
        # Zitadel meldet „nichts geändert“ als Fehler (400, code 9, z. B. INST-DS3rq); beim erneuten Anwenden ist das ok
        if unchanged_ok and e.code == 400 and '"code":9' in text.replace(" ", ""):
            return {}
        raise RuntimeError(f"{method} {path} -> {e.code}: {text[:500]}") from None


def upload(path: str, token: str, filename: str) -> None:
    """Lädt eine Datei als multipart/form-data in die Assets-API (Feld „file“)."""
    data = open(f"{BRAND_DIR}/{filename}", "rb").read()
    ctype = {"svg": "image/svg+xml", "png": "image/png", "ttf": "font/ttf", "woff2": "font/woff2"}.get(
        filename.rsplit(".", 1)[-1].lower(), "application/octet-stream"
    )
    boundary = uuid.uuid4().hex
    body = (
        f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{os.path.basename(filename)}"\r\n'
        f"Content-Type: {ctype}\r\n\r\n"
    ).encode() + data + f"\r\n--{boundary}--\r\n".encode()
    req = urllib.request.Request(
        f"{API}/assets/v1/instance/policy/label/{path}",
        method="POST",
        data=body,
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": f"multipart/form-data; boundary={boundary}",
            "Host": LOGIN_HOST,
            "X-Forwarded-Proto": "https",
        },
    )
    try:
        urllib.request.urlopen(req, timeout=30).read()
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"POST assets {path} -> {e.code}: {e.read().decode()[:500]}") from None


def apply_branding(token: str) -> None:
    """Setzt Sprache und Label-Policy der Instanz und aktiviert sie; nur bei geänderter Konfiguration."""
    digest = hashlib.sha256()
    digest.update(json.dumps([BRAND_COLORS, BRAND_LANGUAGE, sorted(BRAND_ASSETS.items())]).encode())
    for name in sorted(f for f in BRAND_ASSETS.values() if f):
        digest.update(open(f"{BRAND_DIR}/{name}", "rb").read())
    want = digest.hexdigest()
    if os.path.exists(BRAND_MARKER) and open(BRAND_MARKER).read().strip() == want:
        print("Branding unverändert")
        return
    call("PUT", f"/admin/v1/languages/default/{BRAND_LANGUAGE}", token, unchanged_ok=True)
    call(
        "PUT",
        "/admin/v1/policies/label",
        token,
        {**BRAND_COLORS, "hideLoginNameSuffix": True, "disableWatermark": True, "themeMode": "THEME_MODE_AUTO"},
        unchanged_ok=True,
    )
    for path, filename in BRAND_ASSETS.items():
        if filename:
            upload(path, token, filename)
    call("POST", "/admin/v1/policies/label/_activate", token, {})
    with open(BRAND_MARKER, "w") as f:
        f.write(want)
    print("Branding gesetzt")


SMTP_MARKER = f"{BOOT}/smtp.sha256"
SMTP_DESCRIPTION = "clubforge"


def smtp_config() -> dict | None:
    """SMTP-Konfiguration für Zitadel aus CF_SMTP_* und CF_MAIL_FROM („Name <adresse>“); ohne Host None."""
    host = os.environ.get("CF_SMTP_HOST", "")
    if not host:
        return None
    sender = os.environ.get("CF_MAIL_FROM", "")
    name, _, addr = sender.rpartition("<")
    addr = addr.rstrip(">").strip() or f"noreply@{HOST}"
    return {
        "senderAddress": addr,
        "senderName": name.strip().strip('"') or os.environ.get("CF_CLUB_NAME", "") or "Clubforge",
        "host": f"{host}:{os.environ.get('CF_SMTP_PORT', '1025')}",
        "user": os.environ.get("CF_SMTP_USER", ""),
        "password": os.environ.get("CF_SMTP_PASSWORD", ""),
        "tls": os.environ.get("CF_SMTP_SECURITY", "none") != "none",
        "description": SMTP_DESCRIPTION,
    }


def smtp_marker(cfg: dict) -> str:
    """Marker gegen unnötiges Neusetzen. HMAC statt Hash: Der Marker liegt im Volume, das auch API und Worker lesen,
    und ein kurzes SMTP-Passwort ließe sich aus einem ungesalzenen Hash erraten. Ohne CF_SECRET_KEY kein Marker."""
    key = os.environ.get("CF_SECRET_KEY", "")
    if not key:
        return ""
    return hmac.new(key.encode(), json.dumps(cfg, sort_keys=True).encode(), hashlib.sha256).hexdigest()


def apply_smtp(token: str) -> None:
    """Mailversand von Zitadel einrichten (sonst gehen Einladungen und Codes nirgends hin); nur bei Änderung."""
    cfg = smtp_config()
    if cfg is None:
        print("SMTP für Zitadel nicht eingerichtet (CF_SMTP_HOST leer)")
        if os.path.exists(SMTP_MARKER):  # auch einen alten, ungesalzenen Marker nicht liegen lassen
            os.remove(SMTP_MARKER)
        return
    want = smtp_marker(cfg)
    if want and os.path.exists(SMTP_MARKER) and open(SMTP_MARKER).read().strip() == want:
        print("SMTP unverändert")
        return
    for old in call("POST", "/admin/v1/smtp/_search", token, {}).get("result") or []:
        if old.get("description") == SMTP_DESCRIPTION:
            if old.get("state") == "SMTP_CONFIG_ACTIVE":
                call("POST", f"/admin/v1/smtp/{old['id']}/_deactivate", token, {})
            call("DELETE", f"/admin/v1/smtp/{old['id']}", token)
    new = call("POST", "/admin/v1/smtp", token, cfg)
    call("POST", f"/admin/v1/smtp/{new['id']}/_activate", token, {})
    with open(SMTP_MARKER, "w") as f:
        f.write(want)  # ohne Schlüssel leer: nächster Lauf setzt neu
    print("SMTP für Zitadel gesetzt:", cfg["host"])


# Felder der OIDC-Konfiguration, die beim Aktualisieren unverändert bleiben müssen (PUT ersetzt die Konfiguration)
OIDC_KEEP = ("responseTypes", "grantTypes", "appType", "authMethodType", "devMode", "accessTokenType",
             "idTokenRoleAssertion", "idTokenUserinfoAssertion", "clockSkew", "additionalOrigins",
             "skipNativeAppSuccessPage")


def ensure_redirects(token: str, project_id: str, name: str, want: list[str], want_logout: list[str],
                     strict: bool = False) -> None:
    """Trägt Rückleitungen in eine App einer bestehenden Einrichtung nach (nur Ergänzen, nie Entfernen). Mit strict
    wird der Entwicklungsmodus ausgeschaltet (ältere Einrichtungen hatten ihn an der nativen App)."""
    found = call("POST", f"/management/v1/projects/{project_id}/apps/_search", token,
                 {"queries": [{"nameQuery": {"name": name, "method": "TEXT_QUERY_METHOD_EQUALS"}}]})
    apps = found.get("result") or []
    if not apps:
        print(f"App {name} nicht gefunden – Rückleitungen unverändert")
        return
    app_id = apps[0]["id"]
    cfg = call("GET", f"/management/v1/projects/{project_id}/apps/{app_id}", token)["app"]["oidcConfig"]
    redirects = list(cfg.get("redirectUris", []))
    logouts = list(cfg.get("postLogoutRedirectUris", []))
    want_r = [u for u in want if u not in redirects]
    want_l = [u for u in want_logout if u not in logouts]
    dev = strict and bool(cfg.get("devMode"))
    if not want_r and not want_l and not dev:
        print(f"Rückleitungen der App {name} unverändert")
        return
    body = {k: cfg[k] for k in OIDC_KEEP if k in cfg}
    if strict:
        body["devMode"] = False
    body["redirectUris"] = redirects + want_r
    body["postLogoutRedirectUris"] = logouts + want_l
    call("PUT", f"/management/v1/projects/{project_id}/apps/{app_id}/oidc_config", token, body)
    print(f"Rückleitungen der App {name} ergänzt:", want_r + want_l, "(Entwicklungsmodus aus)" if dev else "")


def ensure_native_redirects(token: str, project_id: str) -> None:
    ensure_redirects(token, project_id, "native", NATIVE_REDIRECTS, NATIVE_LOGOUT_REDIRECTS, strict=True)


def ensure_web_redirects(token: str, project_id: str) -> None:
    """Neuer APP_ORIGIN (anderer Hostname): Rückleitung und Abmeldung der Web-App kommen dazu, die alten bleiben."""
    ensure_redirects(token, project_id, "web", [f"{APP_ORIGIN}/api/v1/auth/callback"], [f"{APP_ORIGIN}/"])


def ensure_login_v2(token: str) -> None:
    """Die Adresse der Anmeldeseite setzt ZITADEL_DEFAULTINSTANCE_* nur beim Anlegen der Instanz; danach steht sie im
    Feature loginV2 der Instanz und zeigte nach einem Hostwechsel weiter auf den alten Namen."""
    want = f"{LOGIN_ORIGIN}/ui/v2/login/"
    have = call("GET", "/v2/features/instance", token).get("loginV2") or {}
    if have.get("baseUri") == want:
        return
    call("PUT", "/v2/features/instance", token, {"loginV2": {"required": True, "baseUri": want}})
    print("Anmeldeseite angepasst:", have.get("baseUri"), "->", want)


def write_result(result: dict) -> None:
    tmp = OUT + ".tmp"
    with open(tmp, "w") as f:
        json.dump(result, f, indent=2)
    os.chmod(tmp, 0o640)
    os.chown(tmp, 10001, 10001)  # Benutzer clubforge in api/worker (Dockerfile); enthält das Client-Secret
    os.replace(tmp, OUT)


def ensure_issuer(result: dict) -> None:
    """Die API prüft Tokens gegen den gespeicherten Aussteller; nach neuem LOGIN_ORIGIN muss er mitziehen."""
    if result.get("issuer") == LOGIN_ORIGIN:
        return
    print("Aussteller angepasst:", result.get("issuer"), "->", LOGIN_ORIGIN)
    write_result({**result, "issuer": LOGIN_ORIGIN})


def wait_for_token() -> str:
    for _ in range(120):
        try:
            token = open(f"{BOOT}/admin.pat").read().strip()
            call("GET", "/auth/v1/users/me", token)
            return token
        except (OSError, RuntimeError, urllib.error.URLError) as e:
            print("warte auf Zitadel …", str(e)[:120], flush=True)
            time.sleep(5)
    sys.exit("Zitadel nicht erreichbar")


def main() -> None:
    token = wait_for_token()
    apply_branding(token)
    apply_smtp(token)
    if os.path.exists(OUT):
        result = json.load(open(OUT))
        ensure_native_redirects(token, result["project_id"])
        ensure_web_redirects(token, result["project_id"])
        ensure_issuer(result)
        ensure_login_v2(token)
        print("bereits eingerichtet:", OUT)
        return
    me = call("GET", "/auth/v1/users/me", token)
    org_id = me["user"]["details"]["resourceOwner"]

    project = call("POST", "/management/v1/projects", token, {"name": "Clubforge"})
    project_id = project["id"]

    app_base = APP_ORIGIN
    web = call(
        "POST",
        f"/management/v1/projects/{project_id}/apps/oidc",
        token,
        {
            "name": "web",
            "redirectUris": [f"{app_base}/api/v1/auth/callback"],
            "postLogoutRedirectUris": [f"{app_base}/"],
            "responseTypes": ["OIDC_RESPONSE_TYPE_CODE"],
            "grantTypes": ["OIDC_GRANT_TYPE_AUTHORIZATION_CODE", "OIDC_GRANT_TYPE_REFRESH_TOKEN"],
            "appType": "OIDC_APP_TYPE_WEB",
            "authMethodType": "OIDC_AUTH_METHOD_TYPE_BASIC",
            "accessTokenType": "OIDC_TOKEN_TYPE_JWT",
            "idTokenUserinfoAssertion": True,
        },
    )
    native = call(
        "POST",
        f"/management/v1/projects/{project_id}/apps/oidc",
        token,
        {
            "name": "native",
            "redirectUris": NATIVE_REDIRECTS,
            "postLogoutRedirectUris": NATIVE_LOGOUT_REDIRECTS,
            "responseTypes": ["OIDC_RESPONSE_TYPE_CODE"],
            "grantTypes": ["OIDC_GRANT_TYPE_AUTHORIZATION_CODE"],
            "appType": "OIDC_APP_TYPE_NATIVE",
            "authMethodType": "OIDC_AUTH_METHOD_TYPE_NONE",
            "accessTokenType": "OIDC_TOKEN_TYPE_JWT",
            "idTokenUserinfoAssertion": True,
            # Ohne Entwicklungsmodus: native Apps dürfen eigene URL-Schemata auch so (zitadel/oidc
            # validateAuthReqRedirectURINative), der Modus erlaubte zusätzlich Muster und http-Rückleitungen
            "devMode": False,
        },
    )

    users = []
    for email, given, family in PERSONAS if TEST_USERS else []:
        u = call(
            "POST",
            "/v2/users/human",
            token,
            {
                "username": email,
                "organization": {"orgId": org_id},
                "profile": {"givenName": given, "familyName": family, "preferredLanguage": "de"},
                "email": {"email": email, "isVerified": True},
                "password": {"password": TEST_PASSWORD, "changeRequired": False},
            },
        )
        users.append({"email": email, "user_id": u["userId"]})

    result = {
        "issuer": LOGIN_ORIGIN,
        "org_id": org_id,
        "project_id": project_id,
        "web": {"client_id": web["clientId"], "client_secret": web["clientSecret"]},
        "native": {"client_id": native["clientId"]},
        "users": users,
    }
    write_result(result)
    print("Zitadel eingerichtet:", json.dumps({k: v for k, v in result.items() if k != "web"}))


if __name__ == "__main__":
    main()
