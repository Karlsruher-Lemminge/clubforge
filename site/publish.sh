#!/usr/bin/env bash
# Veröffentlicht den Inhalt von site/ im öffentlichen Repo Karlsruher-Lemminge/clubforge-site (Branch main).
# Es wird frisch geklont und nur der Inhalt ersetzt, ein Force-Push ist nicht nötig. Dazu kommen deploy/install.sh und
# seine SHA-256-Prüfsumme (install.sh.sha256) im Wurzelverzeichnis der Seite.
# Aufruf: site/publish.sh [Repo-URL]
set -euo pipefail

SRC="$(cd "$(dirname "$0")" && pwd)"
REPO="${1:-git@github.com:Karlsruher-Lemminge/clubforge-site.git}"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

REV="$(git -C "$SRC" rev-parse --short HEAD 2>/dev/null || echo unbekannt)"

# Die Versionsseite (site/versionen/) ist eingecheckt; sie muss zum CHANGELOG passen.
python3 "$SRC/../scripts/site-versionen.py" --check

# Entwürfe: Jede Zeile in site/ENTWUERFE (ohne #) ist ein Pfad unter site/, der nicht veröffentlicht wird. Freigeben:
# Zeile löschen und die mit „ENTWURF:“ auskommentierten Links wieder einkommentieren (grep -rn "ENTWURF:" site).
EXCLUDES=(--exclude publish.sh --exclude version.json --exclude '.DS_Store' --exclude ENTWUERFE)
if [[ -f "$SRC/ENTWUERFE" ]]; then
  while IFS= read -r line; do
    line="${line%%#*}"; line="${line//[[:space:]]/}"
    [[ -n "$line" ]] && EXCLUDES+=(--exclude "/$line")
  done <"$SRC/ENTWUERFE"
fi

if ! git clone --quiet --branch main "$REPO" "$WORK/repo" 2>/dev/null; then
  # Leeres Repo ohne Branch main
  git clone --quiet "$REPO" "$WORK/repo"
  git -C "$WORK/repo" checkout --quiet -B main
fi

# Inhalt ersetzen (ohne .git); publish.sh selbst gehört nicht auf die Webseite
find "$WORK/repo" -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf {} +
printf '{"version":"%s"}\n' "$(tr -d '[:space:]' <"$SRC/../VERSION")" >"$WORK/repo/version.json"
rsync -a "${EXCLUDES[@]}" "$SRC"/ "$WORK/repo"/
touch "$WORK/repo/.nojekyll"

# Installationsskript samt Prüfsumme: der einzige Weg zum Skript, der keinen Zugriff auf das (private) Code-Repository
# braucht. Gleiche Dateien hängen am GitHub-Release (release.yml).
cp "$SRC/../deploy/install.sh" "$WORK/repo/install.sh"
# Vorlage für cloud-init: der Einrichtungs-Assistent (einrichten/) füllt sie im Browser aus
cp "$SRC/../deploy/cloud-init.yaml" "$WORK/repo/cloud-init.yaml"
if command -v sha256sum >/dev/null 2>&1; then (cd "$WORK/repo" && sha256sum install.sh >install.sh.sha256); else (cd "$WORK/repo" && shasum -a 256 install.sh >install.sh.sha256); fi

cd "$WORK/repo"
git add -A
if git diff --cached --quiet; then
  echo "Keine Änderungen."
  exit 0
fi
git commit --quiet -m "site: Stand aus clubforge@$REV"
git push origin main
echo "Veröffentlicht: https://karlsruher-lemminge.github.io/clubforge-site/"
