#!/usr/bin/env bash
# Prüft deploy/backup.sh ohne Docker und ohne Stack (nachgestelltes `docker` und `age`): Daten eines Plugin-Dienstes, die
# sich nicht lesen lassen oder zu groß sind, verhindern das Backup des Vereins nicht.
set -euo pipefail
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
failed=0
check() { if eval "$2"; then echo "ok    $1"; else echo "FEHLER $1"; failed=1; fi; }

mkdir "$tmp/bin"
cat >"$tmp/bin/docker" <<'STUB'
#!/usr/bin/env bash
case "$*" in
*plugin-kaputt_daten*) echo halb; exit 1 ;;
*plugin-riesig_daten*) head -c 3000000 /dev/zero ;;
*plugin-zettel_daten*) echo zettel ;;
*"compose config --services"*) exit 1 ;;
*) echo inhalt ;;
esac
STUB
cat >"$tmp/bin/age" <<'STUB'
#!/usr/bin/env bash
while [ $# -gt 0 ]; do [ "$1" = -o ] && out="$2"; shift; done
cat >"$out"
STUB
chmod +x "$tmp/bin/"*
cp -R "$repo/deploy" "$tmp/deploy"
printf '#!/bin/sh\nexit 0\n' >"$tmp/deploy/powersync-compact.sh"
printf 'BACKUP_AGE_RECIPIENT=age1test\nBACKUP_PLUGIN_MAX_MB=1\n' >"$tmp/deploy/.env"
mkdir -p "$tmp/deploy/branding"
for p in kaputt riesig zettel; do mkdir -p "$tmp/deploy/plugins/$p" && : >"$tmp/deploy/plugins/$p/compose.env"; done
rc=0
PATH="$tmp/bin:$PATH" bash "$tmp/deploy/backup.sh" --no-upload --out "$tmp/out" >"$tmp/log" 2>&1 || rc=$?
dir="$(echo "$tmp"/out/clubforge-*)"
check "läuft durch" '[ "$rc" = 0 ]'
for f in clubforge.dump api-keys.tar config.tar plugin-zettel.tar; do check "$f gesichert" '[ -s "$dir/$f.age" ]'; done
for p in kaputt riesig; do
	check "$p: keine halbe Datei" '[ ! -e "$dir/plugin-$p.tar.age" ]'
	check "$p: gemeldet" 'grep -q "WARNUNG: .*$p" "$tmp/log"'
done
check "Ausgelassenes steht im Verzeichnis" 'grep -qx "missing_plugin_data=kaputt riesig" "$dir/MANIFEST.txt"'
check "Verzeichnis und Zeitpunkt" '[ -s "$dir/MANIFEST.txt" ] && [ -s "$tmp/out/.last-success" ]'
[ "$failed" = 0 ] || cat "$tmp/log"
exit $failed
