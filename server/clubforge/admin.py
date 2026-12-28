"""Betriebswerkzeug: legt die erste Vereinsadmin-Person (oder weitere Mitglieder) an.

Aufruf im Container mit Eigentümerrechten (siehe deploy/admin.sh):
  python -m clubforge.admin create-admin  --email ada@example.org --first Ada --last Beispiel
  python -m clubforge.admin create-member --email tom@example.org --first Tom --last Beispiel
Im API-Container (braucht dessen öffentliche Adresse und Schlüssel):
  python -m clubforge.admin login-link --email ada@example.org
  python -m clubforge.admin second-factor-reset --email ada@example.org
Beim Zurückgehen von 0.8 auf 0.7 (ruft deploy/update.sh --rollback auf):
  python -m clubforge.admin end-web-sessions --since <Unix-Zeit des Updates>
Idempotent: Die Mitgliedszeile wird nach E-Mail-Adresse gefunden. `create-admin` setzt `is_club_admin` und
`status = active`, `create-member` lässt vorhandene Zeilen unverändert. Angemeldet wird über die Adresse (Link per
Mail, SPEC-anmeldung); `login-link` gibt als Notzugang einen Anmelde-Link aus, ohne Mail (15 Minuten, einmal). Ist eine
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
                             "app_deletion_at = NULL, "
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


def login_link(email: str) -> str:
    """Notzugang (SPEC-anmeldung § 4.3): Link für ein aktives Mitglied, ohne Mail und ohne Grenzen. Läuft im
    API-Container (öffentliche Adresse und Schlüssel), siehe deploy/admin.sh."""
    from .login_email import emergency_link

    url = emergency_link(email)
    if url is None:
        raise SystemExit(f"Kein aktives Mitglied mit der Adresse {email}")
    return url


def second_factor_reset(email: str) -> str:
    """Notzugang: entfernt den zweiten Schritt, beendet die Sitzungen und startet die Frist neu (second_factor.py).
    Für den Fall, dass kein anderer Vereins-Admin helfen kann."""
    from sqlalchemy import text

    from .db import tx
    from .second_factor import reset

    with tx() as conn:
        member = conn.execute(text("SELECT cf_email_login_member(:e, NULL)"),
                              {"e": normalize_email(email) or ""}).scalar()
        if member is None:
            raise SystemExit(f"Kein aktives Mitglied mit der Adresse {email}")
    with tx(member) as conn:
        had = reset(conn, member, None)
    return ("Zweiter Schritt entfernt, alle Geräte abgemeldet." if had else "Es war keiner eingerichtet.") + (
        " In den nächsten 7 Tagen geht die Anmeldung ohne ihn.")


def end_web_sessions(since: int) -> int:
    """Beendet die Web-Sitzungen, die seit `since` (Unix-Zeit) benutzt wurden, und gibt ihre Zahl zurück.

    Ihre Browser haben nur noch das Cookie von 0.8 (`auth.SESSION_COOKIE`). 0.7 liest es nicht und löscht es beim
    Abmelden nicht: Nach dem nächsten Update wäre die Person wieder angemeldet, obwohl sie sich abgemeldet hat.
    Sitzungen der Apps (`native`) und Browser, die seither nicht da waren, bleiben."""
    with psycopg.connect(host=settings.db_host, dbname=settings.db_name, user=settings.db_user,
                         password=settings.db_password) as conn:
        return conn.execute("""UPDATE session SET revoked_at = now(), revoked_reason = 'rollback'
                               WHERE kind = 'web' AND revoked_at IS NULL AND last_used_at >= to_timestamp(%s)""",
                            (since,)).rowcount


def rotate_oidc_key(at_once: bool) -> str:
    """Neuer Schlüssel für die Anmeldung an Apps. Läuft im API-Container, nur er darf in `/keys` schreiben."""
    from . import keys

    keys.drop_old_oidc_keys()
    new = keys.rotate_oidc_key(at_once=at_once)
    return (f"Neuer Schlüssel {new.kid}, alle alten sind gelöscht. Jetzt API und Worker neu starten, danach die "
            "Apps: Bis dahin unterschreibt der alte Schlüssel weiter" if at_once else
            f"Neuer Schlüssel {new.kid}: Er unterschreibt ab morgen, der alte verschwindet eine Woche danach beim "
            "nächsten Start der API")


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="clubforge.admin", description=__doc__.splitlines()[0])
    sub = p.add_subparsers(dest="cmd", required=True)
    for name, text in (("create-admin", "Vereinsadmin-Person anlegen"), ("create-member", "normales Mitglied anlegen")):
        a = sub.add_parser(name, help=text)
        a.add_argument("--email", required=True)
        a.add_argument("--first", required=True, help="Vorname")
        a.add_argument("--last", required=True, help="Nachname")
    a = sub.add_parser("login-link", help="Anmelde-Link ohne Mail ausgeben (Notzugang, 15 Minuten)")
    a.add_argument("--email", required=True)
    a = sub.add_parser("second-factor-reset", help="zweiten Schritt beim Anmelden zurücksetzen (Gerät verloren)")
    a.add_argument("--email", required=True)
    a = sub.add_parser("end-web-sessions", help="seit einem Zeitpunkt benutzte Web-Sitzungen beenden (Rollback)")
    a.add_argument("--since", required=True, type=int, help="Unix-Zeit in Sekunden")
    a = sub.add_parser("oidc-rotate-key", help="neuer Schlüssel für die Anmeldung an Apps (docs/betrieb/apps.md)")
    a.add_argument("--now", action="store_true", help="Notfall: sofort wechseln und alle alten löschen")
    args = p.parse_args(argv)
    if args.cmd == "oidc-rotate-key":
        print(rotate_oidc_key(args.now))
        return 0
    if args.cmd == "login-link":
        print(login_link(args.email))
        return 0
    if args.cmd == "second-factor-reset":
        print(second_factor_reset(args.email))
        return 0
    if args.cmd == "end-web-sessions":
        print(end_web_sessions(args.since))
        return 0
    print(create_person(args.email, args.first, args.last, admin=args.cmd == "create-admin"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
