#!/usr/bin/env bash
# Prüft deploy/update.sh ohne Docker und ohne Stack: Eine Kopie von deploy/ läuft gegen ein nachgestelltes `docker`, das
# seine Aufrufe mitschreibt.
# - Web-Sitzungen beim Zurückgehen von 0.8 auf 0.7: beendet mit dem Zeitpunkt des Updates, noch mit dem alten Image, vor
#   dem Umschalten; ein Fehler dabei hält das Zurückgehen nicht auf.
# - Migration dazwischen: ohne --downgrade oder --with-backup ändert die Rückkehr nichts; ein unbekannter Stand hält sie nicht auf.
# - Neustart nach Update und Rückkehr (Image und Git): auch PowerSync und Caddy, nach der Datenbank, nur vorhandene Dienste.
set -euo pipefail
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
failed=0
check() { if eval "$2"; then echo "ok    $1"; else echo "FEHLER $1"; failed=1; fi; }

mkdir "$tmp/bin"
cat >"$tmp/bin/docker" <<'STUB'
#!/usr/bin/env bash
version="$(sed -n 's/^CLUBFORGE_VERSION=//p' "$DEPLOY/.env")"
echo "[$version] $*" >>"$CALLS"
case "$*" in
"compose version --short") echo 2.30.0 ;;
"compose config --services") [ "$SERVICES" = kaputt ] && exit 1; printf '%s\n' $SERVICES ;;
*"alembic current"*) [ -z "$NOW" ] || echo "$NOW (head)" ;;
*"alembic downgrade"*) [ "$NOW" != "" ] ;;
*end-web-sessions*) [ "${FAIL:-0}" = 0 ] && echo 7 ;;
create*) echo cid ;;
"cp "*) for d; do :; done; cp -R "$DEPLOY_SRC/." "$d" ;;
esac
STUB
chmod +x "$tmp/bin/docker"

services="postgres migrate api worker pdfrender web powersync caddy"
now=0058 # Stand der Datenbank, den alembic meldet; leer: nicht feststellbar
before=0058 # Stand vor dem Update in .update-state
update() { # update <deploy-Ordner> <Optionen …>: Ausgabe in $tmp/out, Aufrufe in $tmp/calls
	local dir="$1"
	shift
	rc=0
	PATH="$tmp/bin:$PATH" CALLS="$tmp/calls" DEPLOY="$dir" DEPLOY_SRC="$tmp/src" FAIL="${fail:-0}" SERVICES="$services" NOW="$now" \
		bash "$dir/update.sh" "$@" </dev/null >"$tmp/out" 2>&1 || rc=$?
}
run() { # run <jetzt> <zurück auf> [FAIL] [Optionen …]: in einer frischen Kopie, ohne Optionen --rollback
	rm -rf "$tmp/deploy" "$tmp/src" "$tmp/calls"
	: >"$tmp/calls"
	mkdir "$tmp/deploy"
	(cd "$repo" && git ls-files -z deploy | xargs -0 tar -cf -) | tar -xf - -C "$tmp"
	printf '#!/bin/sh\nexit 0\n' >"$tmp/deploy/check.sh"
	cp -R "$tmp/deploy" "$tmp/src"
	printf 'CLUBFORGE_IMAGE=registry.example.org/clubforge\nCLUBFORGE_VERSION=%s\nCOMPOSE_FILE=compose.yaml\n' "$1" >"$tmp/deploy/.env"
	printf 'prev_version=%s\nprev_alembic=%s\nbackup=/backups/vorher\n' "$2" "$before" >"$tmp/deploy/.update-state"
	touch -t 202612201030 "$tmp/deploy/.update-state"
	since="$(date -r "$tmp/deploy/.update-state" +%s)" # 2026-12-20 10:30 Ortszeit
	rm -rf "$tmp/stand" && cp -Rp "$tmp/deploy" "$tmp/stand"
	fail="${3:-0}"
	shift $(($# < 3 ? $# : 3))
	[ $# -gt 0 ] || set -- --rollback
	update "$tmp/deploy" "$@"
}
has() { grep -qF -- "$1" "$tmp/$2"; }
line() { grep -nF -- "$1" "$tmp/calls" | tail -n 1 | cut -d: -f1; }
recreated() { sed -n 's/.*compose up -d --force-recreate //p' "$tmp/calls" | tr ' ' '\n' | sort | xargs; } # neu angelegte Dienste
after() { [ -n "$(line "$1")" ] && [ "$(line "--force-recreate")" -gt "$(line "$1")" ]; }

run 0.8.0 0.7.0
check "0.8.0 → 0.7.0 läuft durch" '[ $rc = 0 ] && grep -q "^CLUBFORGE_VERSION=0.7.0" "$tmp/deploy/.env"'
check "… beendet die Sitzungen seit dem Update, noch mit 0.8.0" 'has "[0.8.0] compose run --rm -T --no-deps migrate python -m clubforge.admin end-web-sessions --since $since" calls'
check "… meldet Zahl und Zeitpunkt und warnt" 'has "Web-Sitzungen beendet: 7, benutzt seit 2026-12-20 10:30" out && has "neu anmelden" out'
check "… warnt vor dem nächsten Update" 'has "Vor dem nächsten Update auf 0.8" out'

run 0.8.0 0.7.0 1
check "Fehler beim Beenden: warnt, geht trotzdem zurück" '[ $rc = 0 ] && has "ließen sich nicht beenden" out && grep -q "^CLUBFORGE_VERSION=0.7.0" "$tmp/deploy/.env"'

for pair in "0.8.1-abc1234 0.7.0-def5678" "0.10.0 0.7.1"; do
	run ${pair% *} ${pair#* }
	check "$pair beendet" '[ $rc = 0 ] && has end-web-sessions calls'
done
for pair in "0.8.1 0.8.0" "0.9.0 0.8.0" "0.7.1 0.7.0"; do
	run ${pair% *} ${pair#* }
	check "$pair lässt die Sitzungen in Ruhe" '[ $rc = 0 ] && ! has end-web-sessions calls && ! has "neu anmelden" out'
done

all="api caddy pdfrender powersync worker"
untouched() { # keine Datei geändert, und außer Lesen kein Aufruf
	diff -r "$tmp/stand" "$tmp/deploy" >/dev/null && [ ! "$tmp/deploy/.update-state" -nt "$tmp/stand/.update-state" ] &&
		! grep -qvE 'compose version --short|alembic current' "$tmp/calls"
}
before=0047
run 0.8.0 0.7.0
check "Migration dazwischen: Rückkehr bricht ab und nennt beide Wege" '[ $rc != 0 ] && has "--rollback --downgrade" out && has "--rollback --with-backup" out && has "/backups/vorher" out'
check "… und hat nichts verändert (Dateien, Sitzungen, Dienste)" untouched
run 0.8.0 0.7.0 0 --rollback --with-backup
check "--with-backup schaltet um, lässt die Datenbank stehen und nennt restore.sh" '[ $rc = 0 ] && grep -q "^CLUBFORGE_VERSION=0.7.0" "$tmp/deploy/.env" && ! has "alembic downgrade" calls && tail -n 3 "$tmp/out" | grep -q "restore.sh --identity SCHLÜSSEL /backups/vorher"'
check "… startet die alte Version nicht gegen die neuere Datenbank" '! has "compose up" calls'
run 0.8.0 0.7.0 0 --rollback --with-backup --downgrade
check "--with-backup und --downgrade zusammen: abgelehnt, nichts verändert" '[ $rc != 0 ] && untouched'
now=""
run 0.8.0 0.7.0
check "Stand der Datenbank nicht feststellbar: warnt und geht zurück" '[ $rc = 0 ] && has "nicht feststellen" out && has "restore.sh" out && [ "$(recreated)" = "$all" ]'
run 0.8.0 0.7.0 0 --rollback --downgrade
check "… --downgrade scheitert: bleibt auf der neuen Version und nennt den anderen Weg" '[ $rc != 0 ] && has "--with-backup" out && grep -q "^CLUBFORGE_VERSION=0.8.0" "$tmp/deploy/.env"'
now=0058 before=""
run 0.8.0 0.7.0
check "Stand vor dem Update unbekannt: warnt und geht zurück" '[ $rc = 0 ] && has "nicht feststellen" out && [ "$(recreated)" = "$all" ]'
before=0058 now=0047
run 0.8.0 0.7.0
check "Datenbank schon älter (Backup eingespielt): geht zurück" '[ $rc = 0 ] && [ "$(recreated)" = "$all" ]'
now=0058
run 0.8.0 "" 0 --version 0.9.0 --no-backup
check "Update legt auch PowerSync und Caddy neu an, nach der Migration" '[ $rc = 0 ] && [ "$(recreated)" = "$all" ] && after "[0.9.0] compose run --rm -T migrate"'
run 0.9.0 0.8.0
check "Rückkehr legt auch PowerSync und Caddy neu an" '[ $rc = 0 ] && [ "$(recreated)" = "$all" ]'
sed -i.bak 's/^prev_alembic=.*/prev_alembic=0047/' "$tmp/deploy/.update-state"
printf 'CLUBFORGE_IMAGE=registry.example.org/clubforge\nCLUBFORGE_VERSION=0.9.0\nCOMPOSE_FILE=compose.yaml\n' >"$tmp/deploy/.env"
: >"$tmp/calls"
update "$tmp/deploy" --rollback --downgrade
check "… mit --downgrade erst nach dem Zurücksetzen der Datenbank" '[ $rc = 0 ] && [ "$(recreated)" = "$all" ] && after "alembic downgrade 0047"'
check "… das macht noch das neue Image, das alte kennt die Migrationen nicht" 'has "[0.9.0] compose run --rm -T migrate alembic downgrade 0047" calls'

services="postgres migrate api worker web powersync powersync-sync"
run 0.8.0 "" 0 --version 0.9.0 --no-backup
check "PowerSync aufgeteilt, eigener Caddy: nur vorhandene Dienste, beide PowerSync" '[ $rc = 0 ] && [ "$(recreated)" = "api powersync powersync-sync worker" ]'
services=kaputt
run 0.8.0 "" 0 --version 0.9.0 --no-backup
check "Compose nennt keine Dienste: Update bricht ab statt still nichts neu zu starten" '[ $rc != 0 ] && ! has "Update abgeschlossen" out'
services="postgres migrate api worker pdfrender web powersync caddy"

# Entwickler-Installation per Git
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
g() { git -C "$tmp/origin" -c user.name=Test -c user.email=test@example.org "$@"; }
mkdir "$tmp/origin"
cp -R "$tmp/src" "$tmp/origin/deploy"
echo 0.8.0 >"$tmp/origin/VERSION"
g init -q && g add -A && g commit -qm eins
git clone -q "$tmp/origin" "$tmp/klon" 2>/dev/null
echo 0.9.0 >"$tmp/origin/VERSION"
g commit -qam zwei && g tag v0.9.0
printf 'COMPOSE_FILE=compose.yaml\n' >"$tmp/klon/deploy/.env"
: >"$tmp/calls"
update "$tmp/klon/deploy" --ref v0.9.0 --no-backup
check "Git: Update legt auch PowerSync und Caddy neu an, nach der Migration" '[ $rc = 0 ] && [ "$(recreated)" = "$all" ] && after "compose run --rm -T migrate"'
: >"$tmp/calls"
sed -i.bak 's/^prev_alembic=.*/prev_alembic=0047/' "$tmp/klon/deploy/.update-state"
head="$(git -C "$tmp/klon" rev-parse HEAD)"
update "$tmp/klon/deploy" --rollback
check "Git: Migration dazwischen, Rückkehr bricht ab und ändert nichts" '[ $rc != 0 ] && has "--with-backup" out && [ "$(git -C "$tmp/klon" rev-parse HEAD)" = "$head" ] && ! grep -qvE "compose version --short|alembic current" "$tmp/calls"'
update "$tmp/klon/deploy" --rollback --with-backup
check "Git: --with-backup schaltet um und nennt restore.sh" '[ $rc = 0 ] && grep -q 0.8.0 "$tmp/klon/VERSION" && tail -n 3 "$tmp/out" | grep -q restore.sh && ! has "compose up" calls'
git -C "$tmp/klon" checkout -q "$head"
: >"$tmp/calls"
update "$tmp/klon/deploy" --rollback --downgrade
check "Git: Rückkehr auch, Datenbank vor dem Wechsel des Images" '[ $rc = 0 ] && [ "$(recreated)" = "$all" ] && grep -q 0.8.0 "$tmp/klon/VERSION" && [ "$(line "alembic downgrade 0047")" -lt "$(line "tag clubforge:rollback")" ]'
[ "$failed" = 0 ] || { echo "--- letzte Ausgabe"; cat "$tmp/out"; }
exit "$failed"
