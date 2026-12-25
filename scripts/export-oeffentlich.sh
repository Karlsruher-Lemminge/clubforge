#!/usr/bin/env bash
# Stand für das öffentliche Repo: der committete Stand ohne Historie, in einen leeren Ordner, danach geprüft.
#   CF_PRIVATE_WORDS=<Datei mit verbotenen Wörtern> scripts/export-oeffentlich.sh <leerer Ordner> [Commit]
# Veröffentlicht nichts. Bei Funden endet das Skript mit 1, der Ordner bleibt zum Ansehen liegen. Braucht gitleaks.
# Nur für Tests: CF_EXPORT_NO_WORDS=1 lässt die Wörter weg, CF_EXPORT_NO_GITLEAKS=1 die Suche nach Zugängen.
set -euo pipefail

# Interne Planung bleibt im bisherigen Repo
EXCLUDE=(docs/superpowers)

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
fail() { echo "$1" >&2; exit 2; }

[ $# -ge 1 ] || fail "Aufruf: scripts/export-oeffentlich.sh <leerer Ordner> [Commit]"
REF="$(git -C "$ROOT" rev-parse --verify --quiet "${2:-HEAD}^{commit}")" || fail "Commit ${2:-HEAD} gibt es nicht"
[ -n "${CF_EXPORT_NO_WORDS:-}" ] || [ -s "${CF_PRIVATE_WORDS:-}" ] ||
	fail "CF_PRIVATE_WORDS muss eine Datei mit Wörtern nennen, die nicht hinausdürfen (eines je Zeile)"
[ -n "${CF_EXPORT_NO_GITLEAKS:-}" ] || command -v gitleaks >/dev/null || fail "gitleaks fehlt (brew install gitleaks)"
mkdir -p "$1"
OUT="$(cd "$1" && pwd -P)"
[ -z "$(ls -A "$OUT")" ] || fail "$OUT ist nicht leer. Es wird nichts gelöscht"
case "$OUT/" in "$(cd "$ROOT" && pwd -P)/"*) fail "Der Zielordner muss außerhalb dieses Repos liegen" ;; esac

[ -z "$(git -C "$ROOT" status --porcelain)" ] || echo "Hinweis: Nicht committete Änderungen sind nicht dabei"
SKIP=()
for p in "${EXCLUDE[@]}"; do SKIP+=(":(exclude)$p"); done
git -C "$ROOT" archive "$REF" -- . "${SKIP[@]}" | tar -x -C "$OUT"
# Die Vergleichslinks zeigen auf Tags, die es ohne Historie nicht gibt; die Überschriften „## [x.y.z]“ bleiben
sed -E '/^\[[^]]+\]: .*\/(compare|releases\/tag)\//d' "$OUT/CHANGELOG.md" >"$OUT/CHANGELOG.md.neu"
mv "$OUT/CHANGELOG.md.neu" "$OUT/CHANGELOG.md"

bad=0
for p in "${EXCLUDE[@]}"; do
	[ ! -e "$OUT/$p" ] || { echo "$p ist im Export" >&2; bad=1; }
	if grep -rnF --exclude=export-oeffentlich.sh --exclude=public-check.py --exclude=.gitignore -- "$p" "$OUT" >&2; then echo "Verweise auf $p, das es dort nicht gibt" >&2; bad=1; fi
done
words=()
[ -z "${CF_EXPORT_NO_WORDS:-}" ] || words=(--no-words)
# Aus dem Export heraus: So zählt auch, ob die Prüfung selbst dort läuft
python3 "$OUT/scripts/public-check.py" ${words[@]+"${words[@]}"} "$OUT" || bad=1
if [ -z "${CF_EXPORT_NO_GITLEAKS:-}" ]; then
	gitleaks dir "$OUT" --no-banner --redact -v -c "$OUT/.gitleaks.toml" || bad=1
fi
find "$OUT" -name __pycache__ -type d -prune -exec rm -rf {} +

echo "Stand ${REF:0:8}, Version $(cat "$OUT/VERSION"), in $OUT"
[ "$bad" = 0 ] || { echo "Funde, so nicht veröffentlichen" >&2; exit 1; }
echo "Keine Funde. Vor dem Veröffentlichen trotzdem ansehen"
