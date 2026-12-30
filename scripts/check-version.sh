#!/usr/bin/env bash
# Prüft, dass alle Stellen die Version aus VERSION tragen. Optional: Tag als Argument (z. B. v0.1.0).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
V="$(tr -d '[:space:]' <VERSION)"
fail=0
check() { # Beschreibung, Ist
  if [[ "$2" != "$3" ]]; then echo "ABWEICHUNG $1: '$2' statt '$3'" >&2; fail=1; fi
}
check "server/clubforge/_version.py" "$(sed -nE 's/^VERSION = "(.*)"/\1/p' server/clubforge/_version.py)" "$V"
check "server/pyproject.toml" "$(grep -m1 '^version = ' server/pyproject.toml | sed -E 's/^version = "(.*)"/\1/')" "$V"
check "server/uv.lock" "$(grep -A1 '^name = "clubforge-server"$' server/uv.lock | sed -nE 's/^version = "(.*)"/\1/p')" "$V"
for f in package.json packages/core/package.json apps/mobile/package.json apps/desktop/package.json; do
  check "$f" "$(node -p "require('./$f').version || ''")" "$V"
done
check "apps/desktop/src-tauri/Cargo.toml" "$(grep -m1 '^version = ' apps/desktop/src-tauri/Cargo.toml | sed -E 's/^version = "(.*)"/\1/')" "$V"
check "apps/desktop/src-tauri/Cargo.lock" "$(grep -A1 '^name = "clubforge-desktop"$' apps/desktop/src-tauri/Cargo.lock | sed -nE 's/^version = "(.*)"/\1/p')" "$V"
check "apps/desktop/src-tauri/tauri.conf.json" "$(node -p "require('./apps/desktop/src-tauri/tauri.conf.json').version")" "../package.json"
check "site/version.json" "$(node -p "require('./site/version.json').version")" "$V"
check "README Badge" "$(sed -nE 's#.*badge/Version-([0-9.]+)-.*#\1#p' README.md)" "$V"
check "README Abschnitt Versionen" "$(sed -nE 's#^Aktuelle Version: \*\*([0-9.]+)\*\*.*#\1#p' README.md)" "$V"
IFS=. read -r MA MI PA <<<"$V"
CODE=$((MA * 10000 + MI * 100 + PA))
check "app.json version" "$(node -p "require('./apps/mobile/app.json').expo.version")" "$V"
check "app.json ios.buildNumber" "$(node -p "require('./apps/mobile/app.json').expo.ios.buildNumber")" "$CODE"
check "app.json android.versionCode" "$(node -p "require('./apps/mobile/app.json').expo.android.versionCode")" "$CODE"
if [[ -n "${1:-}" ]]; then check "Tag" "${1#v}" "$V"; fi
check "server/clubforge/release_notes.json (Was ist neu)" "$(node -p "require('./server/clubforge/release_notes.json')[0].version")" "$V"
# Versionsseite der Projektwebseite (aus CHANGELOG.md erzeugt, eingecheckt)
python3 scripts/site-versionen.py --check || fail=1
if ((fail)); then echo "Versionen uneinheitlich: scripts/set-version.sh $V ausführen." >&2; exit 1; fi
echo "Versionen einheitlich: $V"
