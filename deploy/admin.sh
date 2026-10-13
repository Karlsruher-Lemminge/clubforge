#!/usr/bin/env bash
# Legt die erste Vereinsadmin-Person an: Mitgliedszeile in der Datenbank (Vereinsadmin) und Anmeldung in Zitadel
# (Einmalpasswort, das beim ersten Login geändert werden muss). Der Stack muss laufen.
# Aufruf: deploy/admin.sh <e-mail> <vorname> <nachname>
# Weitere Personen kommen später aus der Mitgliederquelle bzw. werden in der App eingeladen; dieses Skript ist der Start.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

[ $# -eq 3 ] || { sed -n '2,5p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }
email="$1" first="$2" last="$3"
need_env
need_cmd docker
dc ps --status running --services 2>/dev/null | grep -qx zitadel-api || die "Der Stack läuft nicht (docker compose up -d in deploy/)"

log "Mitglied anlegen …"
dc run --rm -T --no-deps migrate python -m clubforge.admin create-admin --email "$email" --first "$first" --last "$last"

log "Anmeldung in Zitadel anlegen …"
set +e
password="$(dc run --rm -T --no-deps -v "$DEPLOY_DIR/zitadel/create-admin.py:/create-admin.py:ro" \
	zitadel-bootstrap python /create-admin.py "$email" "$first" "$last")"
rc=$?
set -e
[ $rc -eq 0 ] || die "Zitadel-Nutzer konnte nicht angelegt werden"

echo
echo "Fertig. Anmeldung unter: $(app_origin)"
echo "  Benutzername: $email"
if [ -n "$password" ]; then
	echo "  Einmalpasswort: $password   (wird beim ersten Login geändert; nirgends gespeichert)"
else
	echo "  Die Anmeldung bestand schon; das Passwort ist unverändert."
fi
