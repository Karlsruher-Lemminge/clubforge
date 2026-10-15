#!/usr/bin/env bash
# Wartungsfenster ankündigen (F-ADM-10): Die Apps synchronisieren es vorher und zeigen ab 48 Stunden vorher einen Hinweis,
# während der Wartung „Wartungsarbeiten im Gange“, auch ohne Verbindung. Der Stack muss laufen.
#   deploy/maintenance.sh add --start "2026-10-20 22:00" --end "2026-10-20 23:00" [--message "…"] [--notify]
#   deploy/maintenance.sh list
#   deploy/maintenance.sh cancel <id>     absagen
#   deploy/maintenance.sh close <id>      vorzeitig beenden (Ende auf jetzt)
#   deploy/maintenance.sh extend <id> [--minutes 30]   verlängern (ab dem bisherigen Ende bzw. ab jetzt)
# Zeiten in Vereinszeit (Europe/Berlin), dazu now und relative Angaben wie +10m oder +2h. --notify: Eintrag in der Glocke
# für alle Mitglieder. --by E-MAIL (vor dem Befehl): als diese Vereins-Admin-Person, sonst die erste aktive.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

if [ $# -eq 0 ] || [ "$1" = "-h" ] || [ "$1" = "--help" ]; then sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'; exit 0; fi
need_env
need_cmd docker
dc ps --status running --services 2>/dev/null | grep -qx postgres || die "Der Stack läuft nicht (docker compose up -d in deploy/)"
dc run --rm -T --no-deps migrate python -m clubforge.maintenance "$@"
