#!/usr/bin/env bash
# Kartenkacheln laden (SPEC.md § 8.8): ein Ausschnitt der Protomaps-Basemap (OpenStreetMap, ODbL) als eine PMTiles-Datei,
# dazu Schriften und Symbole. Alles landet im Volume maps-data, Caddy liefert es unter /maps/ aus (Range-Requests).
# Danach kennt die App die Karte über das Instanz-Manifest; Geräte laden nichts von fremden Servern.
#
#   deploy/maps.sh --region bw|de|de-alpen      vordefinierte Region (Größe siehe docs/betrieb/karten.md)
#   deploy/maps.sh --bbox 8.3,48.9,8.5,49.1     eigenes Rechteck: min_lon,min_lat,max_lon,max_lat
# Optionen: --maxzoom N (Standard 15 = volle Auflösung, 14 spart rund die Hälfte), --build JJJJMMTT (Standard: neuester
# Build), --dry-run (nur Größe ermitteln), --force (vorhandene Karte ersetzen), --remove (Karte entfernen, App zeigt
# Strecken wieder ohne Hintergrund).
# Aktualisieren (halbjährlich empfohlen): dieselbe Region mit --force erneut laden. update.sh lässt die Karte unberührt.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

# per Digest gepinnt (Index über alle Plattformen): ein neu geschobenes Tag ändert nichts
PMTILES_IMAGE="protomaps/go-pmtiles:v1.31.2@sha256:06574f01f55a78f78f887bc7ebf729a5c093c0d6e17d9876300cfcb0758b59d3"
BUILDS_URL="https://build-metadata.protomaps.dev/builds.json"
TILES_URL="https://build.protomaps.com"
# Schriften und Symbole für den Stil aus @protomaps/basemaps (Glyphen „Noto Sans …“, Sprites v4), fester Stand
ASSETS_COMMIT="028c18f713baecad011301ff7a69acc39bcc2ae7"
ASSETS_URL="https://codeload.github.com/protomaps/basemaps-assets/tar.gz/$ASSETS_COMMIT"
# Prüfsumme des Tarballs: GitHub erzeugt ihn für einen Commit in der Praxis bytegleich. Weicht sie ab, erst upstream
# prüfen (Commit, Archiv) und dann hier erneuern, nicht blind übernehmen.
ASSETS_SHA256="57e40e8c512bd8042d0a3a251f19d0d1c8523ad963c666c3c6643bada4dc92d0"
FONTS=("Noto Sans Regular" "Noto Sans Medium" "Noto Sans Italic")

region="" bbox="" maxzoom="" build="" dry=0 force=0 remove=0
while [ $# -gt 0 ]; do
	case "$1" in
	--region) region="${2:?Region fehlt}"; shift ;;
	--bbox) bbox="${2:?Rechteck fehlt}"; shift ;;
	--maxzoom) maxzoom="${2:?Zoomstufe fehlt}"; shift ;;
	--build) build="${2:?Build fehlt}"; shift ;;
	--dry-run) dry=1 ;;
	--force) force=1 ;;
	--remove) remove=1 ;;
	-h | --help) sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
	*) die "Unbekannte Option: $1" ;;
	esac
	shift
done
need_env
need_cmd docker curl

vol="$(project)_maps-data"
# im Volume als root arbeiten (busybox), Caddy liest nur
in_vol() { docker run --rm -i -v "$vol:/maps" "$TOOLS_IMAGE" sh -euc "$1"; }

if [ "$remove" = 1 ]; then
	docker volume inspect "$vol" >/dev/null 2>&1 && in_vol 'rm -rf /maps/basemap*.pmtiles /maps/fonts /maps/sprites'
	envset CF_MAPS_PMTILES ""
	envset CF_MAPS_BUILD ""
	dc up -d api >/dev/null
	log "Karte entfernt; die App zeigt Strecken ohne Hintergrund."
	exit 0
fi

case "$region" in
"") ;;
bw) bbox="7.5,47.5,10.5,49.8" ;;          # Baden-Württemberg
de) bbox="5.8,47.2,15.1,55.1" ;;          # Deutschland
de-alpen) bbox="5.8,45.8,16.9,55.1" ;;    # Deutschland und Alpenraum (SPEC.md § 8.8)
*) die "Unbekannte Region: $region (bw, de, de-alpen oder --bbox)" ;;
esac
[ -n "$bbox" ] || die "Region fehlt: --region bw|de|de-alpen oder --bbox min_lon,min_lat,max_lon,max_lat"
[[ "$bbox" =~ ^-?[0-9.]+,-?[0-9.]+,-?[0-9.]+,-?[0-9.]+$ ]] || die "Ungültiges Rechteck: $bbox"
[ -z "$maxzoom" ] || [[ "$maxzoom" =~ ^([0-9]|1[0-5])$ ]] || die "Ungültige Zoomstufe: $maxzoom (0–15)"
[ -z "$build" ] || [[ "$build" =~ ^[0-9]{8}$ ]] || die "Ungültiger Build: $build (JJJJMMTT)"

if [ -z "$build" ]; then
	build="$(curl -fsSL "$BUILDS_URL" | grep -oE '"key": *"[0-9]{8}\.pmtiles"' | grep -oE '[0-9]{8}' | sort | tail -n 1)" ||
		true
	[ -n "$build" ] || die "Neuester Protomaps-Build nicht ermittelbar ($BUILDS_URL); mit --build JJJJMMTT angeben"
fi
src="$TILES_URL/$build.pmtiles"
# Dateiname mit Build: Geräte und Caches sehen nach einem Wechsel eine neue Adresse, die alte Datei bleibt bis zum Umschalten
file="basemap-$build.pmtiles"
dst="/maps/$file.tmp"
[ "$dry" = 0 ] || dst=/tmp/probe.pmtiles
args=(extract "$src" "$dst" "--bbox=$bbox")
[ -z "$maxzoom" ] || args+=("--maxzoom=$maxzoom")

if [ "$dry" = 1 ]; then
	log "Größe ermitteln (Build $build, Rechteck $bbox${maxzoom:+, bis Zoom $maxzoom}) …"
	docker run --rm "$PMTILES_IMAGE" "${args[@]}" --dry-run 2>&1 |
		grep -E 'archive size' || die "pmtiles extract --dry-run fehlgeschlagen"
	exit 0
fi

docker volume inspect "$vol" >/dev/null 2>&1 || dc create caddy >/dev/null
if [ "$force" = 0 ] && [ -n "$(envget CF_MAPS_PMTILES)" ]; then
	die "Es gibt schon eine Karte (Build $(envget CF_MAPS_BUILD '?')). Ersetzen mit --force, entfernen mit --remove."
fi
in_vol 'rm -f /maps/*.tmp; rm -rf /tmp/a'  # Reste eines abgebrochenen Laufs

log "Kacheln laden: Build $build, Rechteck $bbox${maxzoom:+, bis Zoom $maxzoom} (kann je nach Region dauern) …"
docker run --rm -v "$vol:/maps" "$PMTILES_IMAGE" "${args[@]}"
in_vol "mv /maps/$file.tmp /maps/$file"

log "Schriften und Symbole laden …"
fonts=""
for f in "${FONTS[@]}"; do fonts="$fonts \"assets/fonts/$f\""; done
curl -fsSL "$ASSETS_URL" | in_vol "
	rm -rf /tmp/a && mkdir -p /tmp/a/assets && cat > /tmp/a/assets.tgz
	echo '$ASSETS_SHA256  /tmp/a/assets.tgz' | sha256sum -c -s - ||
		{ echo 'Prüfsumme der Schriften und Symbole stimmt nicht (ASSETS_SHA256 in maps.sh)' >&2; exit 1; }
	tar -xzf /tmp/a/assets.tgz -C /tmp/a/assets --strip-components=1
	cd /tmp/a && test -d assets/sprites/v4
	rm -rf /maps/fonts /maps/sprites && mkdir -p /maps/fonts /maps/sprites
	for d in $fonts; do cp -r \"\$d\" /maps/fonts/; done
	cp -r assets/sprites/v4 /maps/sprites/
	chmod -R a+rX /maps"

envset CF_MAPS_PMTILES "/maps/$file"
envset CF_MAPS_BUILD "$build"
dc up -d api >/dev/null
# erst nach dem Umschalten: ältere Karten (auch basemap.pmtiles ohne Build) entfernen
in_vol "for f in /maps/basemap*.pmtiles; do [ \"\$f\" = /maps/$file ] || rm -f \"\$f\"; done"
size="$(in_vol 'du -sh /maps | cut -f1')"
log "Karte bereit: $size im Volume $vol (Build $build). Die App zeigt sie nach dem nächsten Laden des Manifests."
echo "Namensnennung „© OpenStreetMap-Mitwirkende“ zeigt die App auf jeder Karte (Pflicht nach ODbL)."
