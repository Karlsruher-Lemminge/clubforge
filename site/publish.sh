#!/usr/bin/env bash
# Veröffentlicht den Inhalt von site/ im öffentlichen Repo cygnusb/clubforge-site (Branch main).
# Es wird frisch geklont und nur der Inhalt ersetzt, ein Force-Push ist nicht nötig.
# Aufruf: site/publish.sh [Repo-URL]
set -euo pipefail

SRC="$(cd "$(dirname "$0")" && pwd)"
REPO="${1:-git@github.com:cygnusb/clubforge-site.git}"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

REV="$(git -C "$SRC" rev-parse --short HEAD 2>/dev/null || echo unbekannt)"

if ! git clone --quiet --branch main "$REPO" "$WORK/repo" 2>/dev/null; then
  # Leeres Repo ohne Branch main
  git clone --quiet "$REPO" "$WORK/repo"
  git -C "$WORK/repo" checkout --quiet -B main
fi

# Inhalt ersetzen (ohne .git); publish.sh selbst gehört nicht auf die Webseite
find "$WORK/repo" -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf {} +
printf '{"version":"%s"}\n' "$(tr -d '[:space:]' <"$SRC/../VERSION")" >"$WORK/repo/version.json"
rsync -a --exclude publish.sh --exclude version.json --exclude '.DS_Store' "$SRC"/ "$WORK/repo"/
touch "$WORK/repo/.nojekyll"

cd "$WORK/repo"
git add -A
if git diff --cached --quiet; then
  echo "Keine Änderungen."
  exit 0
fi
git commit --quiet -m "site: Stand aus clubforge@$REV"
git push origin main
echo "Veröffentlicht: https://cygnusb.github.io/clubforge-site/"
