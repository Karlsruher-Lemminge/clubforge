"""Richtet Zitadel für den Spike ein: Projekt, OIDC-Apps (Web/BFF und Native) und fiktive Testpersonen.

Läuft als einmaliger Container nach dem Start von Zitadel. Idempotent: Ergebnis liegt in
/zitadel/bootstrap/oidc.json; existiert die Datei, passiert nichts.
Nur Standardbibliothek, damit der Container ohne pip auskommt.
"""

import json
import os
import sys
import time
import urllib.error
import urllib.request
from urllib.parse import urlsplit

BOOT = "/zitadel/bootstrap"
OUT = f"{BOOT}/oidc.json"
# Öffentliche Adressen; hinter einem Reverse-Proxy eigene Namen ohne Port (siehe compose.yaml)
APP_ORIGIN = os.environ["APP_ORIGIN"].rstrip("/")
LOGIN_ORIGIN = os.environ["LOGIN_ORIGIN"].rstrip("/")
HOST = urlsplit(APP_ORIGIN).hostname
LOGIN_HOST = urlsplit(LOGIN_ORIGIN).hostname
API = "http://zitadel-api:8080"
TEST_PASSWORD = os.environ["TEST_USER_PASSWORD"]

# Fiktive Testpersonen; die E-Mail-Adressen passen zu den Personas im Testverein (server/clubforge/seed.py)
PERSONAS = [
    ("ada.admin@example.org", "Ada", "Admin"),
    ("tom.trainer@example.org", "Tom", "Trainer"),
    ("mia.mitglied@example.org", "Mia", "Mitglied"),
    ("pia.privat@example.org", "Pia", "Privat"),
    ("ole.offline@example.org", "Ole", "Offline"),
    ("eva.extern@example.org", "Eva", "Extern"),
]


def call(method: str, path: str, token: str, body: dict | None = None) -> dict:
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
        raise RuntimeError(f"{method} {path} -> {e.code}: {e.read().decode()[:500]}") from None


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
    if os.path.exists(OUT):
        print("bereits eingerichtet:", OUT)
        return
    token = wait_for_token()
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
            "redirectUris": [f"org.clubforge.app:/oauth/{HOST}"],
            "postLogoutRedirectUris": [f"org.clubforge.app:/oauth/{HOST}/logout"],
            "responseTypes": ["OIDC_RESPONSE_TYPE_CODE"],
            "grantTypes": ["OIDC_GRANT_TYPE_AUTHORIZATION_CODE"],
            "appType": "OIDC_APP_TYPE_NATIVE",
            "authMethodType": "OIDC_AUTH_METHOD_TYPE_NONE",
            "accessTokenType": "OIDC_TOKEN_TYPE_JWT",
            "idTokenUserinfoAssertion": True,
            # eigene URL-Schemata für native Apps
            "devMode": True,
        },
    )

    users = []
    for email, given, family in PERSONAS:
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
    tmp = OUT + ".tmp"
    with open(tmp, "w") as f:
        json.dump(result, f, indent=2)
    os.chmod(tmp, 0o640)
    os.chown(tmp, 10001, 10001)  # Benutzer clubforge in api/worker (server/Dockerfile); enthält das Client-Secret
    os.replace(tmp, OUT)
    print("Zitadel eingerichtet:", json.dumps({k: v for k, v in result.items() if k != "web"}))


if __name__ == "__main__":
    main()
