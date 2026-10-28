#!/usr/bin/env bash
# Setzt die Version überall konsistent. Quelle ist VERSION im Wurzelverzeichnis.
# Aufruf: scripts/set-version.sh <x.y.z>
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
V="${1:-}"
if [[ ! "$V" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]; then
  echo "Aufruf: $0 <x.y.z>   (SemVer ohne Zusätze)" >&2
  exit 2
fi
IFS=. read -r MA MI PA <<<"$V"
# iOS buildNumber / Android versionCode aus der Version, immer wachsend (Teile < 100): 0.1.0 -> 100
CODE=$((MA * 10000 + MI * 100 + PA))
if ((MI > 99 || PA > 99)); then echo "Minor und Patch müssen unter 100 bleiben (versionCode)." >&2; exit 2; fi

cd "$ROOT"
printf '%s\n' "$V" >VERSION
printf '"""Von scripts/set-version.sh geschrieben (Quelle: VERSION im Repo-Wurzelverzeichnis); nicht von Hand ändern."""\n\nVERSION = "%s"\n' "$V" >server/clubforge/_version.py
sed -i.bak -E '1,/^version = /s/^version = ".*"/version = "'"$V"'"/' server/pyproject.toml && rm server/pyproject.toml.bak
# uv.lock führt die Projektversion mit (sonst meldet `uv lock --check` eine Abweichung)
sed -i.bak -E '/^name = "clubforge-server"$/{n;s/^version = ".*"/version = "'"$V"'"/;}' server/uv.lock && rm server/uv.lock.bak
for f in package.json packages/core/package.json apps/mobile/package.json apps/desktop/package.json; do
  # nur die erste "version"-Zeile der obersten Ebene; Wurzel-package.json trägt bisher keine
  if grep -q '^  "version":' "$f"; then
    sed -i.bak -E 's/^  "version": ".*"/  "version": "'"$V"'"/' "$f" && rm "$f.bak"
  else
    sed -i.bak -E 's/^  "name": "(.*)",/  "name": "\1",\n  "version": "'"$V"'",/' "$f" && rm "$f.bak"
  fi
done
# Desktop-App: tauri.conf.json liest die Version aus apps/desktop/package.json; Cargo.toml und Cargo.lock tragen sie selbst
sed -i.bak -E '1,/^version = /s/^version = ".*"/version = "'"$V"'"/' apps/desktop/src-tauri/Cargo.toml && rm apps/desktop/src-tauri/Cargo.toml.bak
sed -i.bak -E '/^name = "clubforge-desktop"$/{n;s/^version = ".*"/version = "'"$V"'"/;}' apps/desktop/src-tauri/Cargo.lock && rm apps/desktop/src-tauri/Cargo.lock.bak
sed -i.bak -E 's#badge/Version-[0-9.]+-#badge/Version-'"$V"'-#; s#^Aktuelle Version: \*\*[0-9.]+\*\*#Aktuelle Version: **'"$V"'**#' README.md && rm README.md.bak
printf '{"version":"%s"}\n' "$V" >site/version.json
node -e '
const fs = require("fs"); const p = "apps/mobile/app.json"; const j = JSON.parse(fs.readFileSync(p, "utf8"));
j.expo.version = process.argv[1];
j.expo.ios = { ...j.expo.ios, buildNumber: process.argv[2] };
j.expo.android = { ...j.expo.android, versionCode: Number(process.argv[2]) };
fs.writeFileSync(p, JSON.stringify(j, null, 2) + "\n");
' "$V" "$CODE"
echo "Version $V (buildNumber/versionCode $CODE) gesetzt. Prüfen: scripts/check-version.sh"
