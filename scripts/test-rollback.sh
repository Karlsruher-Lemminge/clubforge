#!/usr/bin/env bash
# Prüft deploy/update.sh ohne Docker und ohne Stack: Eine Kopie von deploy/ läuft gegen ein nachgestelltes `docker`, das
# seine Aufrufe mitschreibt.
# - Web-Sitzungen beim Zurückgehen von 0.8 auf 0.7: beendet mit dem Zeitpunkt des Updates, noch mit dem alten Image, vor
#   dem Umschalten; ein Fehler dabei hält das Zurückgehen nicht auf.
# - Migration dazwischen: ohne --downgrade oder --with-backup ändert die Rückkehr nichts; ein unbekannter Stand hält sie nicht auf.
# - Scheitert etwas nach dem Umschalten, nennt das Skript die Handgriffe (dann liegt schon das alte Skript da).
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
[ -z "$BREAK" ] || case "$*" in *"$BREAK"*) exit 1 ;; esac
case "$*" in
"compose version --short") echo 2.30.0 ;;
"compose config --services") [ "$SERVICES" = kaputt ] && exit 1; printf '%s\n' $SERVICES ;;
*"alembic current"*) [ -z "$NOW" ] || echo "$NOW (head)" ;;
*"alembic downgrade"*) [ "$NOW" != "" ] ;;
*"psql "*"kind = 'video'"*) [ "$VIDEOS" = kaputt ] && exit 1; echo "$VIDEOS" ;;
*end-web-sessions*) [ "${FAIL:-0}" = 0 ] && echo 7 ;;
create*) echo cid ;;
"cp "*) for d; do :; done; cp -R "$DEPLOY_SRC/." "$d" ;;
esac
STUB
cat >"$tmp/bin/mv" <<'STUB'
#!/usr/bin/env bash
for d; do :; done
case "$BREAK:$d" in env:*/.env) exit 1 ;; esac
exec /bin/mv "$@"
STUB
printf '#!/bin/sh\ncase "$BREAK:$1" in tar:-x*) exit 2 ;; esac\nexec %s "$@"\n' "$(command -v tar)" >"$tmp/bin/tar"
chmod +x "$tmp/bin/"*
mkdir "$tmp/backup"

services="postgres migrate api worker pdfrender web powersync caddy"
now=0058 # Stand der Datenbank, den alembic meldet; leer: nicht feststellbar
before=0058 # Stand vor dem Update in .update-state
backup="$tmp/backup" # Backup in .update-state
image=registry.example.org/clubforge
videos=0 # Zahl der Videos in der Datenbank
break="" # Teil eines docker-Aufrufs, der scheitert; env: das Schreiben der .env, tar: das Entpacken
update() { # update <deploy-Ordner> <Optionen …>: Ausgabe in $tmp/out, Aufrufe in $tmp/calls
	local dir="$1"
	shift
	rc=0
	PATH="$tmp/bin:$PATH" CALLS="$tmp/calls" DEPLOY="$dir" DEPLOY_SRC="$tmp/src" FAIL="${fail:-0}" SERVICES="$services" NOW="$now" VIDEOS="$videos" BREAK="$break" \
		bash "$dir/update.sh" "$@" </dev/null >"$tmp/out" 2>&1 || rc=$?
}
run() { # run <jetzt> <zurück auf> [FAIL] [Optionen …]: in einer frischen Kopie, ohne Optionen --rollback
	rm -rf "$tmp/deploy" "$tmp/src" "$tmp/calls"
	: >"$tmp/calls"
	mkdir "$tmp/deploy"
	(cd "$repo" && git ls-files -z deploy | xargs -0 tar -cf -) | tar -xf - -C "$tmp"
	printf '#!/bin/sh\nexit 0\n' >"$tmp/deploy/check.sh"
	cp -R "$tmp/deploy" "$tmp/src"
	printf 'CLUBFORGE_IMAGE=%s\nCLUBFORGE_VERSION=%s\nCOMPOSE_FILE=compose.yaml\n' "$image" "$1" >"$tmp/deploy/.env"
	printf 'prev_version=%s\nprev_alembic=%s\nbackup=%s\n' "$2" "$before" "$backup" >"$tmp/deploy/.update-state"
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
steps() { # die drei Handgriffe, mit den Diensten in $1
	has "docker compose run --rm --no-deps web" out && grep -q "docker compose up -d$" "$tmp/out" && has "docker compose up -d --force-recreate $1" out
}
untouched() { # keine Datei geändert, und außer Lesen kein Aufruf
	diff -r "$tmp/stand" "$tmp/deploy" >/dev/null && [ ! "$tmp/deploy/.update-state" -nt "$tmp/stand/.update-state" ] &&
		! grep -qvE 'compose version --short|alembic current' "$tmp/calls"
}
before=0047
run 0.8.0 0.7.0
check "Migration dazwischen: Rückkehr bricht ab und nennt beide Wege" '[ $rc != 0 ] && has "--rollback --downgrade" out && has "--rollback --with-backup" out && has "$backup" out'
check "… und hat nichts verändert (Dateien, Sitzungen, Dienste)" untouched
run 0.8.0 0.7.0 0 --rollback --with-backup
check "--with-backup schaltet um, lässt die Datenbank stehen und nennt restore.sh" '[ $rc = 0 ] && grep -q "^CLUBFORGE_VERSION=0.7.0" "$tmp/deploy/.env" && ! has "alembic downgrade" calls && tail -n 3 "$tmp/out" | grep -q "restore.sh --identity SCHLÜSSEL $backup"'
check "… startet die alte Version nicht gegen die neuere Datenbank" '! has "compose up" calls'
check "… beendet keine Sitzungen (das Backup bringt sie zurück) und warnt nicht wegen des Backups" '! has end-web-sessions calls && ! has "Backup fehlt" out'
backup="$tmp/weg"
run 0.8.0 0.7.0 0 --rollback --with-backup
check "--with-backup, Backup nicht da: warnt deutlich, schaltet trotzdem um" '[ $rc = 0 ] && has "Backup fehlt" out && has "$tmp/weg" out && grep -q "^CLUBFORGE_VERSION=0.7.0" "$tmp/deploy/.env"'
backup=""
run 0.8.0 0.7.0 0 --rollback --with-backup
check "… ebenso nach einem Update ohne Backup" '[ $rc = 0 ] && has "Backup fehlt" out'
backup="$tmp/backup"
run 0.8.0 0.7.0 0 --rollback --downgrade
check "--downgrade beendet die Sitzungen danach, aber noch mit 0.8.0" '[ $rc = 0 ] && has "[0.8.0] compose run --rm -T --no-deps migrate python -m clubforge.admin end-web-sessions" calls && [ "$(line end-web-sessions)" -gt "$(line "alembic downgrade 0047")" ]'
break="alembic downgrade"
run 0.8.0 0.7.0 0 --rollback --downgrade
check "--downgrade scheitert auf halbem Weg: nennt den Weg nach vorn, Sitzungen und Version bleiben" '[ $rc != 0 ] && has "docker compose run --rm migrate" out && ! has end-web-sessions calls && grep -q "^CLUBFORGE_VERSION=0.8.0" "$tmp/deploy/.env"'
break=""
run 0.8.0 0.7.0 0 --rollback --with-backup --downgrade
check "--with-backup und --downgrade zusammen: abgelehnt, nichts verändert" '[ $rc != 0 ] && untouched'
now=""
run 0.8.0 0.7.0
check "Stand der Datenbank nicht feststellbar: warnt und geht zurück" '[ $rc = 0 ] && has "nicht feststellen" out && has "restore.sh" out && [ "$(recreated)" = "$all" ]'
run 0.8.0 0.7.0 0 --rollback --downgrade
check "… --downgrade scheitert: bleibt auf der neuen Version und nennt den anderen Weg" '[ $rc != 0 ] && has "--with-backup" out && grep -q "^CLUBFORGE_VERSION=0.8.0" "$tmp/deploy/.env"'
run 0.8.0 0.7.0 0 --rollback --with-backup
check "… --with-backup startet auch dann nichts und nennt restore.sh" '[ $rc = 0 ] && ! has "compose up" calls && tail -n 3 "$tmp/out" | grep -q "restore.sh --identity"'
break="up -d --remove-orphans"
run 0.8.0 0.7.0
check "… alte Version startet nicht: am Ende steht das Backup" '[ $rc != 0 ] && steps "api worker pdfrender powersync caddy" && tail -n 1 "$tmp/out" | grep -qF "./restore.sh --identity SCHLÜSSEL $backup"'
break=""
now=0058 before=""
run 0.8.0 0.7.0
check "Stand vor dem Update unbekannt: warnt und geht zurück" '[ $rc = 0 ] && has "nicht feststellen" out && [ "$(recreated)" = "$all" ]'
before=0058 now=0047
run 0.8.0 0.7.0
check "Datenbank schon älter (Backup eingespielt): geht zurück" '[ $rc = 0 ] && [ "$(recreated)" = "$all" ]'
now=0058
run 0.8.0 0.7.0 0 --rollback --with-backup
check "--with-backup ohne Migration dazwischen: gewöhnliche Rückkehr" '[ $rc = 0 ] && [ "$(recreated)" = "$all" ] && has end-web-sessions calls'

for break in "--no-deps web" "up -d --remove-orphans" "up -d --force-recreate"; do
	run 0.8.0 0.7.0
	check "„$break“ scheitert nach dem Umschalten: nennt die Handgriffe" '[ $rc != 0 ] && steps "api worker pdfrender powersync caddy" && ! has "CLUBFORGE_VERSION=" out'
done
services="postgres migrate api worker web powersync"
run 0.8.0 0.7.0
check "… nur mit vorhandenen Diensten" 'steps "api worker powersync" && ! grep -q "force-recreate.*caddy" "$tmp/out"'
services="postgres migrate api worker pdfrender web powersync caddy"
break=env image=docker.io/clubforgeapp/clubforge
run 0.7.0 0.6.1
check "Abbruch zwischen Betriebsdateien und .env: nennt Version und Image-Namen" '[ $rc != 0 ] && has "CLUBFORGE_VERSION=0.6.1" out && has "CLUBFORGE_IMAGE=docker.io/cygnusbn/clubforge" out && steps "api worker pdfrender powersync caddy"'
image=registry.example.org/clubforge break=tar
run 0.8.0 0.7.0
check "Abbruch beim Übernehmen der Betriebsdateien: nennt auch das Entpacken" '[ $rc != 0 ] && has "docker run --rm --entrypoint tar registry.example.org/clubforge:0.7.0" out && has "CLUBFORGE_VERSION=0.7.0" out && steps "api worker pdfrender powersync caddy"'
break=env before=0047
run 0.8.0 0.7.0 0 --rollback --with-backup
check "… bei --with-backup: .env, dann restore.sh statt Start" '[ $rc != 0 ] && has "CLUBFORGE_VERSION=0.7.0" out && has "restore.sh --identity" out && ! has "force-recreate" out'
before=0047 break="cp cid"
run 0.8.0 0.7.0 0 --rollback --downgrade
check "Downgrade geklappt, Auspacken gescheitert: nennt beide Richtungen" '[ $rc != 0 ] && has "noch einmal aufrufen" out && has "docker compose run --rm migrate" out && grep -q "^CLUBFORGE_VERSION=0.8.0" "$tmp/deploy/.env"'
before=0058
run 0.8.0 0.7.0
check "Abbruch vor dem Umschalten: denselben Befehl wiederholen, Betriebsdateien unverändert" '[ $rc != 0 ] && has "noch einmal aufrufen" out && ! has "force-recreate" out && ! has "--rm migrate" out && diff -r "$tmp/stand" "$tmp/deploy" >/dev/null'
break=""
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

# Videos (ab 0063) löscht das Zurücksetzen
before=0054 now=0064 videos=4
run 0.8.1 0.8.0
check "Videos: der Abbruch sagt schon bei --downgrade, dass sie verloren gehen" '[ $rc != 0 ] && has "Videos im Chat werden dabei endgültig gelöscht" out && untouched'
run 0.8.1 0.8.0 0 --rollback --downgrade
check "… --downgrade nennt die Zahl, bevor es zurücksetzt" '[ $rc = 0 ] && has "Videos im Chat: 4." out && [ "$(line "kind = ")" -lt "$(line "alembic downgrade 0054")" ]'
run 0.8.1 0.8.0 0 --rollback --with-backup
check "… --with-backup setzt nichts zurück und warnt nicht" '[ $rc = 0 ] && ! has "Videos im Chat:" out'
videos=kaputt
run 0.8.1 0.8.0 0 --rollback --downgrade
check "… Zahl nicht feststellbar: warnt allgemein und geht zurück" '[ $rc = 0 ] && has "Falls es Videos im Chat gibt" out'
videos=0
run 0.8.1 0.8.0 0 --rollback --downgrade
check "… ohne Videos kein Hinweis" '[ $rc = 0 ] && ! has "endgültig" out'
before=0063 videos=4
run 0.8.2 0.8.1 0 --rollback --downgrade
check "… bleibt die Datenbank bei Videos, kein Hinweis" '[ $rc = 0 ] && ! has "endgültig" out'
before=0058 now=0058 videos=0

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
break="--no-deps web"
update "$tmp/klon/deploy" --rollback --downgrade
check "Git: Fehler nach dem Umschalten nennt die Handgriffe samt Image" '[ $rc != 0 ] && steps "api worker pdfrender powersync caddy" && has "docker tag clubforge:rollback clubforge:dev" out'
break=""
git -C "$tmp/klon" checkout -q "$head"
now=0064 videos=4
update "$tmp/klon/deploy" --rollback --downgrade
check "Git: warnt ebenso vor dem Verlust der Videos" '[ $rc = 0 ] && has "Videos im Chat: 4." out'
now=0058 videos=0
git -C "$tmp/klon" checkout -q "$head"
: >"$tmp/calls"
update "$tmp/klon/deploy" --rollback --downgrade
check "Git: Rückkehr auch, Datenbank vor dem Wechsel des Images" '[ $rc = 0 ] && [ "$(recreated)" = "$all" ] && grep -q 0.8.0 "$tmp/klon/VERSION" && [ "$(line "alembic downgrade 0047")" -lt "$(line "tag clubforge:rollback")" ]'
check "Hinweise nennen Skripte einheitlich aus deploy/" '! grep -nE "(warn|die|echo) .*deploy/(restore|update|maintenance)\.sh" "$repo/deploy/update.sh"'
[ "$failed" = 0 ] || { echo "--- letzte Ausgabe"; cat "$tmp/out"; }
exit "$failed"
