#!/usr/bin/env bash
# Vereinsmarke setzen oder ändern: Name, Logo, Favicon, Farben und Begriffe. Schreibt deploy/.env, legt Logo-Dateien unter
# deploy/branding/ ab und startet nur die betroffenen Dienste neu (API, Worker, Zitadel-Anmeldeseite). Die Web-App und die
# native App lesen die Werte zur Laufzeit aus dem Instanz-Manifest; die Anmeldeseite von Zitadel bekommt dieselben Farben
# und Logos. Ein neues Image oder ein Neubau ist nicht nötig.
#
#   deploy/branding.sh --club "Radtreff Beispiel" --logo https://example.org/logo-weiss.svg \
#                      --logo-light ./logo-dunkel.svg --primary '#117733' --dark '#0a2a14' --accent '#88ccaa'
#
# Optionen (alle optional; nur angegebene Werte ändern sich):
#   --club NAME            Vereinsname        --short-name NAME   Kurzname (Standard: Vereinsname)
#   --logo QUELLE          Logo für dunklen Grund (weiß/hell), Datei oder https-Adresse, SVG/PNG/WebP/JPEG, höchstens 2 MB
#   --logo-light QUELLE    Logo für hellen Grund (dunkel), z. B. auf der Anmeldeseite im hellen Modus
#   --favicon QUELLE       Symbol für den Browser-Tab; ohne Angabe gilt das Logo für hellen Grund bzw. das Logo
#   --primary #rrggbb      Hauptfarbe (Schaltflächen, Links)     --dark #rrggbb    Kopfzeile und dunkler Grund
#   --accent #rrggbb       Akzent auf dunklem Grund              --signal #rrggbb  Ungelesen-Zähler
#   --primary-dark #rrggbb Hauptfarbe im dunklen Modus (Standard: Akzent)
#   --group-one WORT --group-other WORT --group-gender m|f|n   Begriff für Gruppen, z. B. Team / Teams / n (Standard: Gruppe / Gruppen / f)
#   --no-apply             nur .env und Dateien schreiben, nichts neu starten
# QUELLE: Pfad zu einer Datei, https-Adresse oder /branding/<datei> (liegt schon in deploy/branding/).
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

club="" short="" logo="" logo_light="" favicon="" primary="" dark="" accent="" signal="" primary_dark=""
g_one="" g_other="" g_gender="" apply=1
while [ $# -gt 0 ]; do
	case "$1" in
	--no-apply) apply=0; shift; continue ;;
	-h | --help) sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
	--club | --short-name | --logo | --logo-light | --favicon | --primary | --dark | --accent | --signal | --primary-dark | --group-one | --group-other | --group-gender) ;;
	*) die "Unbekannte Option: $1 (siehe --help)" ;;
	esac
	[ $# -ge 2 ] || die "Wert für $1 fehlt"
	case "$1" in
	--club) club="$2" ;; --short-name) short="$2" ;; --logo) logo="$2" ;; --logo-light) logo_light="$2" ;; --favicon) favicon="$2" ;;
	--primary) primary="$2" ;; --dark) dark="$2" ;; --accent) accent="$2" ;; --signal) signal="$2" ;; --primary-dark) primary_dark="$2" ;;
	--group-one) g_one="$2" ;; --group-other) g_other="$2" ;; --group-gender) g_gender="$2" ;;
	esac
	shift 2
done
need_env

# ---- Prüfen
for v in "$club" "$short" "$g_one" "$g_other"; do
	case "$v" in *\"* | *$'\n'* | *'$'* | *'\'*) die "Unzulässiges Zeichen (\" , \$, \\ oder Zeilenumbruch) in: $v" ;; esac
done
color() { # color <Name> <Wert>: prüft #rrggbb, gibt Kleinbuchstaben aus
	[[ "$2" =~ ^#[0-9a-fA-F]{6}$ ]] || die "$1: '$2' ist keine Farbe der Form #rrggbb"
	printf '%s' "$2" | tr 'A-F' 'a-f'
}
[ -z "$primary" ] || primary="$(color --primary "$primary")"
[ -z "$dark" ] || dark="$(color --dark "$dark")"
[ -z "$accent" ] || accent="$(color --accent "$accent")"
[ -z "$signal" ] || signal="$(color --signal "$signal")"
[ -z "$primary_dark" ] || primary_dark="$(color --primary-dark "$primary_dark")"
[ -z "$g_gender" ] || [[ "$g_gender" =~ ^[mfn]$ ]] || die "--group-gender: m, f oder n"

# Kontrast nach WCAG (Verhältnis zu Weiß); nur Hinweis, die App hellt/dunkelt Texte selbst auf AA nach
contrast_white() {
	local h="$1"
	LC_ALL=C awk -v r="$((16#${h:1:2}))" -v g="$((16#${h:3:2}))" -v b="$((16#${h:5:2}))" 'function lin(c) { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ^ 2.4 }
		BEGIN { L = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b); printf "%.1f", 1.05 / (L + 0.05) }'
}
if [ -n "$dark" ]; then
	c="$(contrast_white "$dark")"
	LC_ALL=C awk -v c="$c" 'BEGIN { exit !(c < 4.5) }' && warn "--dark $dark ist für weißen Text zu hell (Kontrast $c:1, empfohlen mindestens 4,5:1)"
fi
if [ -n "$primary" ]; then
	c="$(contrast_white "$primary")"
	LC_ALL=C awk -v c="$c" 'BEGIN { exit !(c < 3) }' && warn "--primary $primary ist für weißen Text auf Schaltflächen zu hell (Kontrast $c:1, empfohlen mindestens 3:1)"
fi

# ---- Dateien
BR="$DEPLOY_DIR/branding"
# svg_check <Datei>: dieselbe Positivliste wie der Upload im Admin-Bereich (clubforge/svg.py, defusedxml) im Image der
# Installation, ohne Netz. Eine Sperrliste (grep nach <script, on…=) ließe sich umgehen; das Logo liegt auf der App-Domain.
svg_check() {
	local img
	img="$(envget CLUBFORGE_IMAGE clubforge):$(envget CLUBFORGE_VERSION dev)"
	docker image inspect "$img" >/dev/null 2>&1 ||
		die "SVG-Prüfung braucht das Image $img (erst ziehen bzw. bauen) – oder das Logo als PNG/WebP angeben"
	chmod 644 "$1"
	docker run --rm --pull=never --network none --read-only --cap-drop ALL --security-opt no-new-privileges:true \
		-v "$1:/in.svg:ro" --entrypoint python "$img" -m clubforge.svg check /in.svg >/dev/null
}

# asset <Quelle> <Name ohne Endung>: legt die Datei als branding/<Name>.<Endung> ab und gibt /branding/<…> aus
asset() {
	local src="$1" base="$2" ext tmp dest
	case "$src" in
	/branding/*) [ -f "$BR/${src#/branding/}" ] || die "$src: Datei fehlt in deploy/branding/"; printf '%s' "$src"; return 0 ;;
	esac
	ext="$(printf '%s' "${src%%\?*}" | sed -n 's/.*\.\([A-Za-z]*\)$/\1/p' | tr 'A-Z' 'a-z')"
	case "$ext" in svg | png | webp | jpg | jpeg) ;; *) die "$src: nur SVG, PNG, WebP oder JPEG (Endung .svg/.png/.webp/.jpg)" ;; esac
	tmp="$(mktemp)"
	case "$src" in
	https://*) curl -fsSL -m 30 --max-filesize 2097152 -o "$tmp" "$src" || { rm -f "$tmp"; die "Download fehlgeschlagen: $src"; } ;;
	http://*) die "$src: nur https-Adressen" ;;
	*) [ -f "$src" ] || { rm -f "$tmp"; die "Datei nicht gefunden: $src"; }; cp "$src" "$tmp" ;;
	esac
	[ "$(wc -c <"$tmp")" -le 2097152 ] || { rm -f "$tmp"; die "$src: größer als 2 MB"; }
	case "$ext" in
	svg) svg_check "$tmp" || { rm -f "$tmp"; die "$src: SVG nicht zulässig (nur einfache Grafik ohne Skripte, Links, Ereignisse und Nachladen)"; } ;;
	png) [ "$(head -c 4 "$tmp" | od -An -tx1 | tr -d ' \n')" = 89504e47 ] || { rm -f "$tmp"; die "$src: keine PNG-Datei"; } ;;
	jpg | jpeg) [ "$(head -c 2 "$tmp" | od -An -tx1 | tr -d ' \n')" = ffd8 ] || { rm -f "$tmp"; die "$src: keine JPEG-Datei"; } ;;
	webp) [ "$(head -c 12 "$tmp" | tail -c 4)" = WEBP ] || { rm -f "$tmp"; die "$src: keine WebP-Datei"; } ;;
	esac
	mkdir -p "$BR"
	dest="$base.$ext"
	rm -f "$BR/$base".svg "$BR/$base".png "$BR/$base".webp "$BR/$base".jpg "$BR/$base".jpeg
	install -m 644 "$tmp" "$BR/$dest"
	rm -f "$tmp"
	printf '/branding/%s' "$dest"
}

# ---- Schreiben
set_env() { envset "$1" "$2"; }
# Dateien zuerst holen und prüfen: ein Fehler (die Funktion läuft in einer Subshell) bricht ab, bevor .env sich ändert
logo_v="" logo_light_v="" favicon_v=""
[ -z "$logo" ] || logo_v="$(asset "$logo" club-logo)" || exit 1
[ -z "$logo_light" ] || logo_light_v="$(asset "$logo_light" club-logo-light)" || exit 1
[ -z "$favicon" ] || favicon_v="$(asset "$favicon" club-favicon)" || exit 1
quoted() { printf '"%s"' "$1"; }
[ -z "$club" ] || set_env CLUB_NAME "$(quoted "$club")"
[ -z "$short" ] || set_env CLUB_SHORT_NAME "$(quoted "$short")"
[ -z "$logo" ] || set_env CLUB_LOGO "$logo_v"
[ -z "$logo_light" ] || set_env CLUB_LOGO_LIGHT "$logo_light_v"
if [ -n "$favicon" ]; then
	set_env CLUB_FAVICON "$favicon_v"
elif [ -z "$(envget CLUB_FAVICON)" ] || { [ "$(envget CLUB_FAVICON)" = /branding/clubforge-logo.svg ] && { [ -n "$logo_v" ] || [ -n "$logo_light_v" ]; }; }; then
	# Tab-Symbol aus dem Logo für hellen Grund (das weiße Logo wäre auf hellen Tabs unsichtbar), sonst aus dem Logo
	fav="$(envget CLUB_LOGO_LIGHT)"
	[ -n "$fav" ] || fav="$(envget CLUB_LOGO)"
	[ -z "$fav" ] || set_env CLUB_FAVICON "$fav"
fi
[ -z "$primary" ] || set_env CLUB_PRIMARY "$primary"
[ -z "$dark" ] || set_env CLUB_DARK "$dark"
[ -z "$accent" ] || set_env CLUB_ACCENT "$accent"
[ -z "$signal" ] || set_env CLUB_SIGNAL "$signal"
[ -z "$primary_dark" ] || set_env CLUB_PRIMARY_DARK "$primary_dark"
[ -z "$g_one" ] || set_env CLUB_GROUP_ONE "$(quoted "$g_one")"
[ -z "$g_other" ] || set_env CLUB_GROUP_OTHER "$(quoted "$g_other")"
[ -z "$g_gender" ] || set_env CLUB_GROUP_GENDER "$g_gender"
if [ -n "$logo" ] && [ -z "$logo_light" ] && [ -n "$(envget CLUB_LOGO_LIGHT)" ]; then
	warn "Das Logo für hellen Grund (CLUB_LOGO_LIGHT, Anmeldeseite im hellen Modus) bleibt das bisherige; ein neues mit --logo-light angeben"
fi
log "Vereinsmarke in deploy/.env gespeichert"

# ---- Anwenden
[ "$apply" = 1 ] || exit 0
if ! dc ps --status running --services 2>/dev/null | grep -qx api; then
	log "Der Stack läuft nicht: die Werte gelten beim nächsten Start (docker compose up -d in deploy/)"
	exit 0
fi
log "API und Worker neu starten (Instanz-Manifest, Mails) …"
dc up -d --no-deps --force-recreate api worker
if dc ps --status running --services 2>/dev/null | grep -qx zitadel-api; then
	log "Anmeldeseite (Zitadel) abgleichen …"
	dc run --rm -T --no-deps zitadel-bootstrap
	dc restart zitadel-login >/dev/null
fi
log "Fertig. Web-App und App lesen die neue Marke beim nächsten Laden; ein Browser-Cache kann sie bis zu 5 Minuten halten."
