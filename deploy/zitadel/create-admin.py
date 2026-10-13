"""Legt in Zitadel die Anmeldung der ersten Vereinsadmin-Person an (Einmalpasswort, Änderung beim ersten Login erzwungen).

Läuft im Container des Dienstes zitadel-bootstrap (siehe deploy/admin.sh), nutzt dessen Umgebung und das Dienstkonto-PAT.
Aufruf: python /create-admin.py <email> <vorname> <nachname>
Gibt das Einmalpasswort einmal auf der Standardausgabe aus. Existiert die Person schon, passiert nichts (Exit 0, ohne Passwort).
Nur Standardbibliothek.
"""

import json
import os
import secrets
import string
import sys
import urllib.error
import urllib.request
from urllib.parse import urlsplit

API = "http://zitadel-api:8080"
BOOT = "/zitadel/bootstrap"
LOGIN_HOST = urlsplit(os.environ["LOGIN_ORIGIN"]).hostname


def call(method: str, path: str, token: str, body: dict | None = None) -> tuple[int, dict]:
    req = urllib.request.Request(
        API + path, method=method, data=json.dumps(body).encode() if body is not None else None,
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json", "Accept": "application/json",
                 "Host": LOGIN_HOST, "X-Forwarded-Proto": "https"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read() or b"{}")
        except ValueError:
            return e.code, {}


def one_time_password() -> str:
    # Zitadel-Standardrichtlinie: Groß-, Kleinbuchstabe, Ziffer und Symbol, mindestens 8 Zeichen
    pool = string.ascii_letters + string.digits
    core = "".join(secrets.choice(pool) for _ in range(16))
    return f"Aa1-{core}"


def main() -> int:
    if len(sys.argv) != 4:
        print(__doc__, file=sys.stderr)
        return 2
    email, given, family = sys.argv[1].strip().lower(), sys.argv[2].strip(), sys.argv[3].strip()
    token = open(f"{BOOT}/admin.pat").read().strip()
    org_id = json.load(open(f"{BOOT}/oidc.json"))["org_id"]
    password = one_time_password()
    status, out = call("POST", "/v2/users/human", token, {
        "username": email,
        "organization": {"orgId": org_id},
        "profile": {"givenName": given, "familyName": family, "preferredLanguage": "de"},
        "email": {"email": email, "isVerified": True},
        "password": {"password": password, "changeRequired": True},
    })
    if status == 409 or "already exists" in json.dumps(out).lower():
        print(f"Zitadel: {email} existiert bereits, nichts geändert", file=sys.stderr)
        return 0
    if status >= 300:
        print(f"Zitadel lehnt ab ({status}): {json.dumps(out)[:400]}", file=sys.stderr)
        return 1
    print(f"Zitadel: Nutzer angelegt ({out.get('userId', '?')})", file=sys.stderr)
    print(password)
    return 0


if __name__ == "__main__":
    sys.exit(main())
