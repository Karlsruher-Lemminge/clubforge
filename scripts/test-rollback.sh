#!/usr/bin/env bash
# Prüft deploy/update.sh --rollback ohne Docker und ohne Stack: Eine Kopie von deploy/ läuft gegen ein nachgestelltes
# `docker`, das seine Aufrufe mitschreibt. Es geht um die Web-Sitzungen beim Zurückgehen von 0.8 auf 0.7: beendet mit dem
# Zeitpunkt des Updates, noch mit dem alten Image, vor dem Umschalten; ein Fehler dabei hält das Zurückgehen nicht auf.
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
*"alembic current"*) echo "0058 (head)" ;;
*end-web-sessions*) [ "${FAIL:-0}" = 0 ] && echo 7 ;;
create*) echo cid ;;
"cp "*) for d; do :; done; cp -R "$DEPLOY_SRC/." "$d" ;;
esac
STUB
chmod +x "$tmp/bin/docker"

run() { # run <jetzt> <zurück auf> [FAIL]: Rollback in einer frischen Kopie; Ausgabe in $tmp/out, Aufrufe in $tmp/calls
	rm -rf "$tmp/deploy" "$tmp/src" "$tmp/calls"
	mkdir "$tmp/deploy"
	(cd "$repo" && git ls-files -z deploy | xargs -0 tar -cf -) | tar -xf - -C "$tmp"
	printf '#!/bin/sh\nexit 0\n' >"$tmp/deploy/check.sh"
	cp -R "$tmp/deploy" "$tmp/src"
	printf 'CLUBFORGE_IMAGE=registry.example.org/clubforge\nCLUBFORGE_VERSION=%s\nCOMPOSE_FILE=compose.yaml\n' "$1" >"$tmp/deploy/.env"
	printf 'prev_version=%s\nprev_alembic=0058\nbackup=\n' "$2" >"$tmp/deploy/.update-state"
	touch -t 202612201030 "$tmp/deploy/.update-state"
	since="$(date -r "$tmp/deploy/.update-state" +%s)" # 2026-12-20 10:30 Ortszeit
	rc=0
	PATH="$tmp/bin:$PATH" CALLS="$tmp/calls" DEPLOY="$tmp/deploy" DEPLOY_SRC="$tmp/src" FAIL="${3:-0}" \
		bash "$tmp/deploy/update.sh" --rollback </dev/null >"$tmp/out" 2>&1 || rc=$?
}
has() { grep -qF -- "$1" "$tmp/$2"; }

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
[ "$failed" = 0 ] || { echo "--- letzte Ausgabe"; cat "$tmp/out"; }
exit "$failed"
