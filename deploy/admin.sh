#!/usr/bin/env bash
# Legt eine Person an: Mitgliedszeile in der Datenbank und Anmeldung in Zitadel (Einmalpasswort, das beim ersten Login
# geändert werden muss). Der Stack muss laufen.
# Aufruf: deploy/admin.sh [--member] [--no-password] <e-mail> <vorname> <nachname>
#   --no-password: Konto ohne Passwort (Anmeldung nur über verknüpften Identitätsanbieter)
#   ohne --member: Vereinsadmin (für die erste Person); mit --member: normales Mitglied
# Bis die Anbindung an die Mitgliederquelle (easyVerein) steht, ist das der Weg, Mitglieder anzulegen.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

cmd=create-admin nopw=()
while [ $# -gt 3 ] || [ "${1:-}" = "--member" ] || [ "${1:-}" = "--no-password" ]; do
	case "$1" in
	--member) cmd=create-member ;;
	--no-password) nopw=(--no-password) ;;
	*) break ;;
	esac
	shift
done
[ $# -eq 3 ] || { sed -n '2,7p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }
email="$1" first="$2" last="$3"
need_env
need_cmd docker
dc ps --status running --services 2>/dev/null | grep -qx zitadel-api || die "Der Stack läuft nicht (docker compose up -d in deploy/)"

log "Mitglied anlegen …"
dc run --rm -T --no-deps migrate python -m clubforge.admin "$cmd" --email "$email" --first "$first" --last "$last"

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
