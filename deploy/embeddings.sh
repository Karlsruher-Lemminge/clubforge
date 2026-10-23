#!/usr/bin/env bash
# Semantische Suche einrichten (F-SRCH-02, SPEC-v2 § 6): lädt das Modell multilingual-e5-small (ONNX, int8, rund
# 135 MB) mit geprüften Prüfsummen ins Volume embeddings-model, schaltet den Dienst `embeddings` (Profil embeddings)
# ein und trägt CF_EMBEDDINGS_URL für API und Worker ein. Danach rechnet der Worker die Vektoren nach und nach aus;
# Texte verlassen den Server nie. Abschalten für einen Verein geht auch in Verwaltung › Suche.
#
#   deploy/embeddings.sh            einrichten (nur, wenn noch kein Modell da ist)
#   deploy/embeddings.sh --force    Modell neu laden
#   deploy/embeddings.sh --remove   Dienst aus, Modell und Vektoren löschen; die Suche arbeitet wieder nur mit dem
#                                   Volltext
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

# fester Stand des Modells (Hugging Face, Xenova/multilingual-e5-small, MIT); Prüfsummen aus den LFS-Angaben des Commits
REPO_URL="https://huggingface.co/Xenova/multilingual-e5-small/resolve/761b726dd34fb83930e26aab4e9ac3899aa1fa78"
MODEL_SHA256="f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193"      # onnx/model_quantized.onnx
TOKENIZER_SHA256="0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39"  # tokenizer.json
DIR=/models/multilingual-e5-small

force=0 remove=0
while [ $# -gt 0 ]; do
	case "$1" in
	--force) force=1 ;;
	--remove) remove=1 ;;
	-h | --help) sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
	*) die "Unbekannte Option: $1" ;;
	esac
	shift
done
need_env
need_cmd docker curl

vol="$(project)_embeddings-model"
in_vol() { docker run --rm -i -v "$vol:/models" "$TOOLS_IMAGE" sh -euc "$1"; }
profiles() { envget COMPOSE_PROFILES | tr ',' '\n' | grep -v '^$' || true; }

if [ "$remove" = 1 ]; then
	envset CF_EMBEDDINGS_URL ""
	envset COMPOSE_PROFILES "$(profiles | grep -vx embeddings | paste -sd, -)"
	dc rm -sf embeddings >/dev/null 2>&1 || true
	docker volume inspect "$vol" >/dev/null 2>&1 && in_vol 'rm -rf /models/*'
	dc up -d api worker >/dev/null
	dc exec -T worker python -m clubforge.embeddings purge
	log "Semantische Suche entfernt; die Suche arbeitet nur mit dem Volltext."
	exit 0
fi

# das Volume legt Compose an (mit seinen Labels), noch ohne den Dienst zu starten
docker volume inspect "$vol" >/dev/null 2>&1 || dc --profile embeddings create embeddings >/dev/null
if [ "$force" = 0 ] && in_vol "test -s $DIR/model.onnx" 2>/dev/null; then
	log "Modell ist schon da (neu laden mit --force)."
else
	log "Modell laden (rund 135 MB) …"
	# load <Datei im Repo> <Ziel> <sha256>: über eine Zwischendatei, erst nach geprüfter Prüfsumme an Ort und Stelle
	load() {
		curl -fsSL "$REPO_URL/$1" | in_vol "
			mkdir -p $DIR && cat > $DIR/$2.tmp
			echo '$3  $DIR/$2.tmp' | sha256sum -c -s - || { rm -f $DIR/$2.tmp; echo 'Prüfsumme von $1 stimmt nicht' >&2; exit 1; }
			mv $DIR/$2.tmp $DIR/$2 && chmod a+r $DIR/$2"
	}
	load onnx/model_quantized.onnx model.onnx "$MODEL_SHA256"
	load tokenizer.json tokenizer.json "$TOKENIZER_SHA256"
fi

profiles | grep -qx embeddings || envset COMPOSE_PROFILES "$( (profiles; echo embeddings) | paste -sd, -)"
envset CF_EMBEDDINGS_URL "http://embeddings:8080"
dc up -d embeddings >/dev/null
dc up -d api worker >/dev/null
log "Semantische Suche eingerichtet. Der Worker rechnet die Vektoren im Hintergrund aus (stündlich nachgeholt);"
log "Treffer nach Bedeutung kommen dazu, sobald sie da sind. Abschalten für den Verein: Verwaltung › Suche."
