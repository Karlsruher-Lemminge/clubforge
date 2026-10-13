"""Betriebswerkzeug: legt die erste Vereinsadmin-Person an (oder macht ein vorhandenes Mitglied zum Vereinsadmin).

Aufruf im Container mit Eigentümerrechten (siehe deploy/admin.sh):
  python -m clubforge.admin create-admin --email ada@example.org --first Ada --last Beispiel
Idempotent: Die Mitgliedszeile wird nach E-Mail-Adresse gefunden, `is_club_admin` und `status = active` werden gesetzt.
Die Anmeldung selbst (Zitadel-Nutzer) legt deploy/zitadel/create-admin.py an; beide verbinden sich über die E-Mail-Adresse
(`auth.match_member`).
"""

import argparse
import re
import sys

import psycopg

from .config import settings
from .ids import uuid7

_EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def create_admin(email: str, first: str, last: str) -> str:
    email = email.strip().lower()
    if not _EMAIL.match(email):
        raise SystemExit(f"Ungültige E-Mail-Adresse: {email}")
    first, last = first.strip(), last.strip()
    if not first or not last:
        raise SystemExit("Vor- und Nachname dürfen nicht leer sein")
    with psycopg.connect(host=settings.db_host, dbname=settings.db_name, user=settings.db_user,
                         password=settings.db_password) as conn:
        row = conn.execute(
            """INSERT INTO member (id, display_name, first_name, last_name, email, status, is_club_admin)
               VALUES (%s, %s, %s, %s, %s, 'active', true)
               ON CONFLICT (email) DO UPDATE
                 SET is_club_admin = true, status = 'active', updated_at = now()
               RETURNING id, (xmax = 0) AS created""",
            (uuid7(), f"{first} {last}", first, last, email)).fetchone()
        assert row is not None
    return f"{'angelegt' if row[1] else 'vorhanden, jetzt Vereinsadmin'}: {email} ({row[0]})"


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="clubforge.admin", description=__doc__.splitlines()[0])
    sub = p.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("create-admin", help="erste Vereinsadmin-Person anlegen")
    a.add_argument("--email", required=True)
    a.add_argument("--first", required=True, help="Vorname")
    a.add_argument("--last", required=True, help="Nachname")
    args = p.parse_args(argv)
    print(create_admin(args.email, args.first, args.last))
    return 0


if __name__ == "__main__":
    sys.exit(main())
