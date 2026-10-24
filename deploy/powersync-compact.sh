#!/usr/bin/env bash
# Verdichtet den Sync-Speicher von PowerSync: überholte Einträge (geänderte und gelöschte Zeilen) fallen weg, Geräte
# laden beim ersten Abgleich nur noch den aktuellen Stand. Ohne das wächst jeder Bucket mit jeder Änderung; im Testverein
# lud ein neues Gerät vorher 60 statt 19 MB. Läuft im Betrieb, Geräte merken nichts.
# Aufruf: deploy/powersync-compact.sh      (täglich am Ende von backup.sh, siehe docs/betrieb/backups.md)
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

case "${1:-}" in
-h | --help) sed -n '2,5p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
"") ;;
*) die "Unbekannte Option: $1" ;;
esac

need_env
need_cmd docker
log "PowerSync-Speicher verdichten …"
out="$(dc run --rm -T --no-deps powersync compact 2>&1)" || {
	printf '%s\n' "$out" | tail -n 5 >&2
	die "PowerSync compact fehlgeschlagen"
}
printf '%s\n' "$out" | grep -q "Successfully compacted" || {
	printf '%s\n' "$out" | tail -n 5 >&2
	die "PowerSync compact ohne Erfolgsmeldung beendet"
}
date -u +%Y-%m-%dT%H:%M:%SZ >"$DEPLOY_DIR/.last-compact"
log "PowerSync-Speicher verdichtet"
