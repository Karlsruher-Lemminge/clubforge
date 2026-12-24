#!/usr/bin/env bash
# Videos im Chat einrichten (F-CHAT-03 AK7): schaltet den Dienst `video` (Profil video) ein, der hochgeladene Videos
# umwandelt, und trägt ein, wie viele Kerne er höchstens bekommt. Danach lässt sich das Modul „Videos“ in
# Verwaltung › Module einschalten; Höchstdauer und Zahl der gleichzeitigen Umwandlungen stehen unter
# Verwaltung › Standardwerte. Braucht den Object Storage (CF_S3_*) und rund 450 MB für das Image.
#
#   deploy/videos.sh              einrichten; Kerne: höchstens zwei, einer bleibt für den Rest frei
#   deploy/videos.sh --cpus 1.5   einrichten mit eigener Grenze
#   deploy/videos.sh --remove     Dienst aus; vorhandene Videos bleiben abspielbar, neue gibt es nicht
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

cpus="" remove=0
while [ $# -gt 0 ]; do
	case "$1" in
	--cpus) cpus="${2:-}"; shift ;;
	--remove) remove=1 ;;
	-h | --help) sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
	*) die "Unbekannte Option: $1" ;;
	esac
	shift
done
need_env
need_cmd docker

profiles() { envget COMPOSE_PROFILES | tr ',' '\n' | grep -v '^$' || true; }

if [ "$remove" = 1 ]; then
	envset COMPOSE_PROFILES "$(profiles | grep -vx video | paste -sd, -)"
	dc --profile video rm -sf video >/dev/null 2>&1 || true
	log "Dienst video entfernt. Die App bietet keine Videos mehr an, vorhandene bleiben abspielbar."
	exit 0
fi

[ -n "$(envget CF_S3_ENDPOINT)" ] || die "Videos brauchen den Object Storage für Anhänge (CF_S3_*, docs/betrieb/anhaenge.md)"
have="$(docker info --format '{{.NCPU}}')"
[ -n "$cpus" ] || cpus="$(envget CF_VIDEO_CPUS)"
[ -n "$cpus" ] || cpus=$((have > 2 ? 2 : (have > 1 ? have - 1 : 1)))
[[ "$cpus" =~ ^[0-9]+(\.[0-9]+)?$ ]] || die "--cpus braucht eine Zahl, z. B. 2 oder 1.5"
awk -v c="$cpus" -v h="$have" 'BEGIN { exit !(c >= 0.1 && c <= h) }' || die "--cpus $cpus: dieser Server hat $have Kerne"

envset CF_VIDEO_CPUS "$cpus"
if image_mode; then
	dc --profile video pull -q video
	image_verify "$(image_name):$(envget CLUBFORGE_VERSION)-video" "$(envget CLUBFORGE_VERSION)"
else
	dc --profile video build video
fi
video_on || envset COMPOSE_PROFILES "$( (profiles; echo video) | paste -sd, -)"
dc up -d video >/dev/null
log "Dienst video läuft (höchstens $cpus von $have Kernen). Einschalten: Verwaltung › Module › Videos."
