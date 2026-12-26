#!/usr/bin/env bash
# Prüft in deploy/check.sh den Stand der Sync-Konfiguration ohne Docker und ohne Stack: Eine Kopie des Skripts läuft gegen
# nachgestellte Programme. Alles andere ist in Ordnung, auch das Lebenszeichen von PowerSync, damit das Ergebnis nur daran hängt;
# den Stand aus dem Sync-Speicher liefert je Abfrage die nächste Zeile aus $STATES (die letzte wiederholt sich).
set -euo pipefail
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
failed=0
check() { if eval "$2"; then echo "ok    $1"; else echo "FEHLER $1"; failed=1; fi; }

mkdir "$tmp/bin" "$tmp/deploy"
cp "$repo/deploy/check.sh" "$repo/deploy/lib.sh" "$tmp/deploy/"
cat >"$tmp/bin/docker" <<'STUB'
#!/usr/bin/env bash
case "$*" in
*powersync.sync_rules*)
	echo x >>"$ASKED"
	line="$(sed -n "$(wc -l <"$ASKED" | tr -d ' ')p" "$STATES")"
	[ -n "$line" ] || line="$(tail -n 1 "$STATES")"
	[ "$line" != fehlt ] || exit 1 # Tabelle gibt es noch nicht
	printf '%s\n' $line ;;
*"--status running --services"*) printf '%s\n' postgres powersync api worker pdfrender caddy ;;
*compose.project=clubforge-plugin-kasse*) echo "$DIENST" ;;
*"ps -a --format"*) echo "migrate exited 0" ;;
esac
STUB
cat >"$tmp/bin/curl" <<'STUB'
#!/usr/bin/env bash
while [ $# -gt 0 ]; do
	[ "$1" != -o ] || echo '{"endpoints": {"api": "https://app.example.org", "sync": "https://sync.example.org"}, "methods": [{"id": "email"}]}' >"$2"
	shift
done
printf 200
STUB
cat >"$tmp/bin/openssl" <<'STUB'
#!/usr/bin/env bash
[ "$1" != x509 ] || printf 'notAfter=Jan  1 00:00:00 2100 GMT\nissuer=CN = Test\n'
STUB
printf '#!/bin/sh\nprintf "Kopf\\n/dev/x 100 50 50 50%%%% /\\n"\n' >"$tmp/bin/df"
printf '#!/bin/sh\nexit 0\n' >"$tmp/bin/sleep"
chmod +x "$tmp/bin/"*
printf 'APP_ORIGIN=https://app.example.org\nSYNC_ORIGIN=https://sync.example.org\nBACKUP_AGE_RECIPIENT=age1test\nBACKUP_DIR=%s\n' "$tmp/backup" >"$tmp/deploy/.env"

run() { # run <Stände, einer je Abfrage, getrennt durch |> [Optionen …]: Ausgabe in $tmp/out, Exit-Code in $rc, Abfragen in $asked
	printf '%s\n' "$1" | tr '|' '\n' >"$tmp/states"
	: >"$tmp/asked"
	shift
	rc=0
	LC_ALL=C PATH="$tmp/bin:$PATH" STATES="$tmp/states" ASKED="$tmp/asked" bash "$tmp/deploy/check.sh" --no-dns "$@" >"$tmp/out" 2>&1 || rc=$?
	asked="$(wc -l <"$tmp/asked" | tr -d ' ')"
}
good() { [ "$rc" = 0 ] && grep -q "Ergebnis: in Ordnung" "$tmp/out" && grep -q '\[ OK \].*Sync-Konfiguration aktiv' "$tmp/out"; }
error() { [ "$rc" = 1 ] && grep -q "Ergebnis: 1 Fehler" "$tmp/out" && grep -q "\[FEHLER\].*$1" "$tmp/out"; }

run ACTIVE
check "aktiv: in Ordnung" 'good && [ "$asked" = 1 ]'
run "ACTIVE PROCESSING"
check "neue Fassung in Arbeit, alte bedient weiter: in Ordnung" good
run PROCESSING
check "Speicher im Aufbau: Fehler, obwohl das Lebenszeichen antwortet" '! good && error "noch auf" && grep -q "\[ OK \].*Sync (https://sync.example.org)" "$tmp/out"'
run "fehlt|PROCESSING|PROCESSING|ACTIVE" --wait 60
check "--wait wartet, bis die Konfiguration aktiv ist" 'good && [ "$asked" = 4 ]'
run PROCESSING --wait 10
check "--wait gibt nach der Frist auf" 'error "noch auf" && [ "$asked" = 3 ]'
run ERRORED
check "Replikation abgebrochen: Fehler" 'error "keine Änderungen mehr"'
run fehlt
check "kein Sync-Speicher: Fehler" 'error "keine Sync-Konfiguration"'

mkdir -p "$tmp/deploy/plugins/kasse" && : >"$tmp/deploy/plugins/kasse/compose.env"
DIENST=running run ACTIVE
check "Dienst eines Plugins läuft" 'good && grep -q "\[ OK \].*Plugin kasse" "$tmp/out"'
DIENST=restarting run ACTIVE
check "Dienst eines Plugins fällt aus: nur eine Warnung" 'good && grep -q "\[WARNUNG\].*Plugin kasse.*restarting" "$tmp/out"'

[ "$failed" = 0 ] || { echo "--- letzte Ausgabe"; cat "$tmp/out"; exit 1; }
