"""Legt in Zitadel die Anmeldung der ersten Vereinsadmin-Person an (Einmalpasswort, Änderung beim ersten Login erzwungen).

Läuft im Container des Dienstes zitadel-bootstrap (siehe deploy/admin.sh), nutzt dessen Umgebung und das Dienstkonto-PAT.
Aufruf: python /create-admin.py [--no-password] <email> <vorname> <nachname>
--no-password: Konto ohne Passwort (Anmeldung nur über einen zusätzlich verknüpften Identitätsanbieter).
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
    no_pw = "--no-password" in sys.argv
    args = [a for a in sys.argv[1:] if a != "--no-password"]
    if len(args) != 3:
        print(__doc__, file=sys.stderr)
        return 2
    email, given, family = args[0].strip().lower(), args[1].strip(), args[2].strip()
    token = open(f"{BOOT}/admin.pat").read().strip()
    org_id = json.load(open(f"{BOOT}/oidc.json"))["org_id"]
    password = "" if no_pw else one_time_password()
    body = {
        "username": email,
        "organization": {"orgId": org_id},
        "profile": {"givenName": given, "familyName": family, "preferredLanguage": "de"},
        "email": {"email": email, "isVerified": True},
    }
    if not no_pw:
        body["password"] = {"password": password, "changeRequired": True}
    status, out = call("POST", "/v2/users/human", token, body)
    if status == 409 or "already exists" in json.dumps(out).lower():
        print(f"Zitadel: {email} existiert bereits, nichts geändert", file=sys.stderr)
        return 0
    if status >= 300:
        print(f"Zitadel lehnt ab ({status}): {json.dumps(out)[:400]}", file=sys.stderr)
        return 1
    print(f"Zitadel: Nutzer angelegt ({out.get('userId', '?')})", file=sys.stderr)
    if password:
        print(password)
    return 0


if __name__ == "__main__":
    sys.exit(main())
