"""Betriebswerkzeug: legt die erste Vereinsadmin-Person (oder weitere Mitglieder) an.

Aufruf im Container mit Eigentümerrechten (siehe deploy/admin.sh):
  python -m clubforge.admin create-admin  --email ada@example.org --first Ada --last Beispiel
  python -m clubforge.admin create-member --email tom@example.org --first Tom --last Beispiel
Idempotent: Die Mitgliedszeile wird nach E-Mail-Adresse gefunden. `create-admin` setzt `is_club_admin` und
`status = active`, `create-member` lässt vorhandene Zeilen unverändert. Die Anmeldung selbst (Zitadel-Nutzer) legt
deploy/zitadel/create-admin.py an; beide verbinden sich über die E-Mail-Adresse (`auth.match_member`). Ist eine
Mitgliederquelle eingerichtet (easyVerein, CSV), kommen die Mitglieder von dort; der erste Abgleich verknüpft die hier
angelegten Personen über ihre Adresse.
"""

import argparse
import re
import sys

import psycopg

from .config import settings
from .ids import stable, uuid7
from .member_source import normalize_email

_EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def create_person(email: str, first: str, last: str, admin: bool) -> str:
    email = normalize_email(email) or email.strip().lower()
    if not _EMAIL.match(email):
        raise SystemExit(f"Ungültige E-Mail-Adresse: {email}")
    first, last = first.strip(), last.strip()
    if not first or not last:
        raise SystemExit("Vor- und Nachname dürfen nicht leer sein")
    with psycopg.connect(host=settings.db_host, dbname=settings.db_name, user=settings.db_user,
                         password=settings.db_password) as conn:
        # Zuordnung wie beim Login über alle Adressen (member_email); geteilte Adressen sind hier kein Fall
        found = conn.execute("""SELECT DISTINCT member_id FROM member_email WHERE email_normalized = %s""",
                             (email,)).fetchall()
        if len(found) > 1:
            raise SystemExit(f"Adresse {email} gehört mehreren Mitgliedern; bitte in der Mitgliederquelle klären")
        if found:
            mid, created = found[0][0], False
            if admin:
                conn.execute("UPDATE member SET is_club_admin = true, status = 'active', deactivated_at = NULL, "
                             "updated_at = now() WHERE id = %s", (mid,))
        else:
            mid, created = uuid7(), True
            conn.execute("""INSERT INTO member (id, display_name, first_name, last_name, email, status, is_club_admin)
                            VALUES (%s, %s, %s, %s, %s, 'active', %s)""",
                         (mid, f"{first} {last}", first, last, email, admin))
            conn.execute("""INSERT INTO member_email (id, member_id, email_normalized, source, priority)
                            VALUES (%s, %s, %s, 'manual', 1)""", (stable("member_email", mid, email), mid, email))
    state = "angelegt" if created else ("vorhanden, jetzt Vereinsadmin" if admin else "vorhanden, unverändert")
    return f"{state}: {email} ({mid})"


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
