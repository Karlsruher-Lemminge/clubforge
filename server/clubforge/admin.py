"""Betriebswerkzeug: legt die erste Vereinsadmin-Person (oder weitere Mitglieder) an.

Aufruf im Container mit Eigentümerrechten (siehe deploy/admin.sh):
  python -m clubforge.admin create-admin  --email ada@example.org --first Ada --last Beispiel
  python -m clubforge.admin create-member --email tom@example.org --first Tom --last Beispiel
Idempotent: Die Mitgliedszeile wird nach E-Mail-Adresse gefunden. `create-admin` setzt `is_club_admin` und
`status = active`, `create-member` lässt vorhandene Zeilen unverändert. Die Anmeldung selbst (Zitadel-Nutzer) legt
deploy/zitadel/create-admin.py an; beide verbinden sich über die E-Mail-Adresse (`auth.match_member`). Die Anbindung an
eine Mitgliederquelle (easyVerein) ersetzt das später.
"""

import argparse
import re
import sys

import psycopg

from .config import settings
from .ids import uuid7

_EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def create_person(email: str, first: str, last: str, admin: bool) -> str:
    email = email.strip().lower()
    if not _EMAIL.match(email):
        raise SystemExit(f"Ungültige E-Mail-Adresse: {email}")
    first, last = first.strip(), last.strip()
    if not first or not last:
        raise SystemExit("Vor- und Nachname dürfen nicht leer sein")
    with psycopg.connect(host=settings.db_host, dbname=settings.db_name, user=settings.db_user,
                         password=settings.db_password) as conn:
        on_conflict = "is_club_admin = true, status = 'active', updated_at = now()" if admin else "email = member.email"
        row = conn.execute(
            f"""INSERT INTO member (id, display_name, first_name, last_name, email, status, is_club_admin)
                VALUES (%s, %s, %s, %s, %s, 'active', %s)
                ON CONFLICT (email) DO UPDATE
                  SET {on_conflict}
                RETURNING id, (xmax = 0) AS created""",
            (uuid7(), f"{first} {last}", first, last, email, admin)).fetchone()
        assert row is not None
    state = "angelegt" if row[1] else ("vorhanden, jetzt Vereinsadmin" if admin else "vorhanden, unverändert")
    return f"{state}: {email} ({row[0]})"


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="clubforge.admin", description=__doc__.splitlines()[0])
    sub = p.add_subparsers(dest="cmd", required=True)
    for name, text in (("create-admin", "Vereinsadmin-Person anlegen"), ("create-member", "normales Mitglied anlegen")):
        a = sub.add_parser(name, help=text)
        a.add_argument("--email", required=True)
        a.add_argument("--first", required=True, help="Vorname")
        a.add_argument("--last", required=True, help="Nachname")
    args = p.parse_args(argv)
    print(create_person(args.email, args.first, args.last, admin=args.cmd == "create-admin"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
