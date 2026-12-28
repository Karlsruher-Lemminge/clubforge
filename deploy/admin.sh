#!/usr/bin/env bash
# Legt eine Person an: Mitgliedszeile in der Datenbank und einen ersten Zugang. Ohne Zitadel (Standard, SPEC-anmeldung)
# ist das ein Anmelde-Link (15 Minuten, einmal; danach meldet sich die Person per Link aus der Mail oder über einen
# eingerichteten Anbieter an). Mit Zitadel (Profil zitadel) zusätzlich ein Konto dort mit Einmalpasswort, das beim
# ersten Login geändert werden muss. Der Stack muss laufen.
# Aufruf: deploy/admin.sh [--member] [--no-password] <e-mail> <vorname> <nachname>
#         deploy/admin.sh --link <e-mail>     (nur Notzugang: Anmelde-Link ohne Mail für ein aktives Mitglied)
#         deploy/admin.sh --reset-second-factor <e-mail>     (Gerät verloren und kein anderer Vereins-Admin da)
#   --no-password: Zitadel-Konto ohne Passwort (Anmeldung nur über verknüpften Identitätsanbieter)
#   ohne --member: Vereinsadmin (für die erste Person); mit --member: normales Mitglied
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

usage() { sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }
need_env
need_cmd docker
running() { dc ps --status running --services 2>/dev/null | grep -qx "$1"; }
running api || die "Der Stack läuft nicht (docker compose up -d in deploy/)"
link() { dc exec -T api python -m clubforge.admin login-link --email "$1"; }

if [ "${1:-}" = "--link" ]; then
	[ $# -eq 2 ] || usage
	link "$2"
	exit 0
fi

if [ "${1:-}" = "--reset-second-factor" ]; then
	[ $# -eq 2 ] || usage
	dc exec -T api python -m clubforge.admin second-factor-reset --email "$2"
	exit 0
fi

cmd=create-admin nopw=()
while [ $# -gt 3 ] || [ "${1:-}" = "--member" ] || [ "${1:-}" = "--no-password" ]; do
	case "$1" in
	--member) cmd=create-member ;;
	--no-password) nopw=(--no-password) ;;
	*) break ;;
	esac
	shift
done
[ $# -eq 3 ] || usage
email="$1" first="$2" last="$3"

log "Mitglied anlegen …"
dc run --rm -T --no-deps migrate python -m clubforge.admin "$cmd" --email "$email" --first "$first" --last "$last"

if ! running zitadel-api; then
	echo
	echo "Fertig. Anmeldung unter $(app_origin) mit „Link per Mail“ und der Adresse $email."
	echo "Ohne Mailversand oder für den ersten Zugang dieser Link (15 Minuten gültig, einmal):"
	echo "  $(link "$email")"
	exit 0
fi

log "Anmeldung in Zitadel anlegen …"
set +e
password="$(dc run --rm -T --no-deps -v "$DEPLOY_DIR/zitadel/create-admin.py:/create-admin.py:ro" \
	zitadel-bootstrap python /create-admin.py "${nopw[@]}" "$email" "$first" "$last")"
rc=$?
set -e
[ $rc -eq 0 ] || die "Zitadel-Nutzer konnte nicht angelegt werden"

echo
echo "Fertig. Anmeldung unter: $(app_origin)"
echo "  Benutzername: $email"
if [ -n "$password" ]; then
	echo "  Einmalpasswort: $password   (wird beim ersten Login geändert; nirgends gespeichert)"
else
	echo "  Kein Einmalpasswort ausgegeben (Anmeldung bestand schon oder --no-password)."
fi
