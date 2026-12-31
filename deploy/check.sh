#!/usr/bin/env bash
# Gesundheitsprüfung: Image und Version, DNS, Zertifikat, alle drei Endpunkte, Instanz-Manifest, Version, Dienste, Backup, Anhänge, Karten und semantische Suche (falls eingerichtet), Platte.
# Aufruf: deploy/check.sh [--wait SEKUNDEN] [--no-dns]
#   --wait N    bis zu N Sekunden auf die Erreichbarkeit warten (nach der Installation: Zertifikat und Zitadel brauchen Zeit)
#   --no-dns    DNS-Vergleich überspringen (z. B. im Testaufbau ohne öffentliche Namen)
# Umgebungsvariablen für Tests: CHECK_RESOLVE_IP=127.0.0.1 (alle Namen lokal auflösen), CHECK_INSECURE=1 (Zertifikat nicht
# prüfen, z. B. selbstsigniert), CHECK_SERVER_IP=<ipv4> (öffentliche Adresse dieses Servers, sonst Abfrage bei ipify).
# Exit-Code 0 = alles in Ordnung (Warnungen erlaubt), 1 = mindestens ein Fehler.
set -uo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

wait_s=0 do_dns=1
while [ $# -gt 0 ]; do
	case "$1" in
	--wait) wait_s="${2:?Sekunden fehlen}"; shift ;;
	--no-dns) do_dns=0 ;;
	-h | --help) sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
	*) die "Unbekannte Option: $1" ;;
	esac
	shift
done
need_env
need_cmd curl openssl

fails=0 warns=0
ok() { printf '  [ OK ]    %s\n' "$*"; }
bad() { printf '  [FEHLER]  %s\n' "$*"; fails=$((fails + 1)); }
hint() { printf '  [WARNUNG] %s\n' "$*"; warns=$((warns + 1)); }
section() { printf '\n%s\n' "$*"; }

app="$(app_origin)" sync="$(sync_origin)" login=""
! zitadel_on || login="$(login_origin)"
host_of() { local h="${1#*://}"; h="${h%%/*}"; printf '%s' "${h%%:*}"; }
port_of() { local h="${1#*://}"; h="${h%%/*}"; case "$h" in *:*) printf '%s' "${h##*:}" ;; *) printf '443' ;; esac; }
app_h="$(host_of "$app")" sync_h="$(host_of "$sync")" login_h="$(host_of "$login")"

curl_opts=(-sS -m 15)
[ -z "${CHECK_INSECURE:-}" ] || curl_opts+=(-k)
body="$(mktemp)"
trap 'rm -f "$body"' EXIT
# fetch <url>: setzt $code (000 = keine Verbindung) und $err, Antworttext in $body
fetch() {
	local u="$1" h p opts=("${curl_opts[@]}")
	if [ -n "${CHECK_RESOLVE_IP:-}" ]; then h="$(host_of "$u")"; p="$(port_of "$u")"; opts+=(--resolve "$h:$p:$CHECK_RESOLVE_IP"); fi
	err="$(curl "${opts[@]}" -o "$body" -w '%{http_code}' "$u" 2>&1 >"$body.code")" || true
	code="$(cat "$body.code" 2>/dev/null || echo 000)"
	rm -f "$body.code"
}

probe() { # probe <Beschriftung> <URL> <erwarteter Code-Bereich: Regex>
	local n=0
	while :; do
		fetch "$2"
		if [[ "$code" =~ ^($3)$ ]]; then ok "$1 ($code)"; return 0; fi
		n=$((n + 5))
		[ "$n" -le "$wait_s" ] || break
		sleep 5
	done
	if [ "$code" = 000 ]; then bad "$1: keine Verbindung ($(printf '%s' "$err" | tr '\n' ' ' | cut -c1-120))"; else bad "$1: Antwort $code"; fi
	return 1
}

# Der Sync-Dienst antwortet schon, während er seinen Speicher noch aufbaut (nach restore.sh, nach der Installation).
# Geräte bekommen bis dahin „No sync config available“; erst eine Sync-Konfiguration im Stand ACTIVE bedient sie.
probe_sync_config() {
	local n=0 st
	case "$(envget COMPOSE_FILE)" in *compose.mongo.yaml*) return 0 ;; esac # Lasttest: Speicher liegt in MongoDB
	while :; do
		st="$(dc exec -T postgres psql -U postgres -d powersync_storage -Atc \
			"SELECT DISTINCT state FROM powersync.sync_rules WHERE state IN ('ACTIVE', 'ERRORED', 'PROCESSING')" </dev/null 2>/dev/null | tr '\n' ' ')"
		case " $st" in *" ACTIVE "*) ok "Sync-Konfiguration aktiv, Geräte können abgleichen"; return 0 ;; esac
		n=$((n + 5))
		[ "$n" -le "$wait_s" ] || break
		sleep 5
	done
	case " $st" in
	*" ERRORED "*) bad "Sync: PowerSync übernimmt keine Änderungen mehr (docker compose logs powersync)" ;;
	*" PROCESSING "*) bad "Sync: PowerSync baut den Sync-Speicher noch auf, Geräte gleichen bis dahin nicht ab (später erneut prüfen oder --wait 600)" ;;
	*) bad "Sync: keine Sync-Konfiguration aktiv (docker compose logs powersync)" ;;
	esac
	return 1
}

section "Image und Version"
if image_mode; then
	ok "Image $(image_name):$(envget CLUBFORGE_VERSION)"
else
	ok "Entwicklungsinstallation: Image wird aus dem Quelltext gebaut (Version $(installed_version))"
fi
run_img="$(dc ps --format '{{.Image}}' api 2>/dev/null | head -n 1)"
[ -z "$run_img" ] || ok "api läuft mit $run_img"

section "Dienste ($(project))"
want="postgres powersync api worker pdfrender caddy"
! zitadel_on || want="$want zitadel-api zitadel-login"
case ",$(envget COMPOSE_PROFILES)," in *,s3,*) want="$want s3" ;; esac
! video_on || want="$want video"
running="$(dc ps --status running --services 2>/dev/null)"
for s in $want; do
	if printf '%s\n' "$running" | grep -qx "$s"; then ok "$s läuft"; else bad "$s läuft nicht (docker compose ps -a in deploy/)"; fi
done
# Dienste von Plugins (deploy/plugin.sh): eigene Compose-Projekte. Fällt einer aus, läuft clubforge ohne ihn weiter
for f in "$DEPLOY_DIR"/plugins/*/compose.env; do
	[ -e "$f" ] || continue
	p="$(basename "$(dirname "$f")")"
	st="$(docker ps -a --filter "label=com.docker.compose.project=$(project)-plugin-$p" --filter label=com.docker.compose.service=dienst --format '{{.State}}' 2>/dev/null)"
	if [ "$st" = running ]; then ok "Plugin $p: Dienst läuft"; else hint "Plugin $p: Dienst läuft nicht (${st:-kein Container}; deploy/plugin.sh start)"; fi
done
once="migrate"
! zitadel_on || once="$once prepare zitadel-init zitadel-bootstrap"
for s in $once; do
	st="$(dc ps -a --format '{{.Service}} {{.State}} {{.ExitCode}}' 2>/dev/null | awk -v s="$s" '$1==s')"
	case "$st" in
	*"exited 0") ok "$s: einmaliger Lauf erfolgreich" ;;
	"") hint "$s: kein Container (noch nicht gelaufen?)" ;;
	*) bad "$s: $st" ;;
	esac
done

if [ "$do_dns" = 1 ] && [ -z "${CHECK_RESOLVE_IP:-}" ]; then
	section "DNS"
	srv4="${CHECK_SERVER_IP:-$(curl -4 -sS -m 6 https://api.ipify.org 2>/dev/null || true)}"
	srv6="$(curl -6 -sS -m 6 https://api64.ipify.org 2>/dev/null || true)"
	[[ "$srv6" == *:* ]] || srv6=""
	[ -n "$srv4" ] || hint "Eigene IPv4-Adresse nicht ermittelbar (kein Zugriff auf api.ipify.org); Vergleich entfällt"
	for h in "$app_h" "$sync_h" ${login_h:+"$login_h"}; do
		a="$(getent ahostsv4 "$h" 2>/dev/null | awk '{print $1}' | sort -u | tr '\n' ' ')"
		aaaa="$(getent ahostsv6 "$h" 2>/dev/null | awk '{print $1}' | sort -u | tr '\n' ' ')"
		if [ -z "$a" ] && [ -z "$aaaa" ]; then bad "$h: kein DNS-Eintrag"; continue; fi
		if [ -n "$a" ] && [ -n "$srv4" ]; then
			case " $a" in *" $srv4 "*) ok "$h → A $a" ;; *) bad "$h → A $a, dieser Server ist $srv4" ;; esac
		elif [ -n "$a" ]; then hint "$h → A $a (nicht verglichen)"
		else hint "$h hat keinen A-Eintrag (nur IPv6)"; fi
		if [ -n "$aaaa" ]; then
			if [ -n "$srv6" ]; then
				case " $aaaa" in *" $srv6 "*) ok "$h → AAAA $aaaa" ;; *) bad "$h → AAAA $aaaa zeigt nicht auf diesen Server ($srv6): Let's Encrypt prüft bevorzugt über IPv6" ;; esac
			else
				hint "$h hat AAAA $aaaa, dieser Server hat keine ermittelbare IPv6-Adresse: AAAA-Eintrag entfernen oder IPv6 prüfen"
			fi
		fi
	done
fi

section "Zertifikat"
for o in "$app" "$sync" ${login:+"$login"}; do
	h="$(host_of "$o")"
	[ -z "${seen:-}" ] || case " $seen " in *" $h "*) continue ;; esac
	seen="${seen:-} $h"
	target="${CHECK_RESOLVE_IP:-$h}:$(port_of "$o")"
	cert="$(openssl s_client -connect "$target" -servername "$h" </dev/null 2>/dev/null | openssl x509 -noout -enddate -issuer 2>/dev/null)" || cert=""
	if [ -z "$cert" ]; then bad "$h: kein Zertifikat abrufbar ($target)"; continue; fi
	end="$(printf '%s\n' "$cert" | sed -n 's/^notAfter=//p')"
	issuer="$(printf '%s\n' "$cert" | sed -n 's/^issuer=//p')"
	if openssl s_client -connect "$target" -servername "$h" -verify_return_error -verify_hostname "$h" </dev/null >/dev/null 2>&1; then
		days="$(( ( $(date -d "$end" +%s 2>/dev/null || date -j -f '%b %e %T %Y %Z' "$end" +%s) - $(date +%s) ) / 86400 ))"
		if [ "$days" -lt 7 ]; then bad "$h: Zertifikat läuft in $days Tagen ab ($issuer)"
		elif [ "$days" -lt 21 ]; then hint "$h: Zertifikat läuft in $days Tagen ab, Erneuerung prüfen ($issuer)"
		else ok "$h: gültig, noch $days Tage ($issuer)"; fi
	elif [ -n "${CHECK_INSECURE:-}" ]; then
		hint "$h: Zertifikat nicht vertrauenswürdig (CHECK_INSECURE gesetzt)"
	else
		case "$issuer" in
		*STAGING* | *Staging*) bad "$h: Zertifikat von der Let's-Encrypt-Testumgebung (ACME_CA in .env zurücksetzen, Caddy-Daten leeren)" ;;
		*) bad "$h: Zertifikat nicht vertrauenswürdig oder falscher Name ($issuer)" ;;
		esac
	fi
done

section "Endpunkte"
probe "App (${app})" "$app/" '200'
probe "API bereit (/api/v1/readyz)" "$app/api/v1/readyz" '200'
if probe "Instanz-Manifest (/.well-known/clubforge.json)" "$app/.well-known/clubforge.json" '200'; then
	if command -v jq >/dev/null 2>&1; then
		if jq -e '.endpoints.api and .endpoints.sync' "$body" >/dev/null 2>&1; then ok "Manifest enthält api- und sync-Adresse"; else bad "Manifest ohne endpoints.api/sync"; fi
		msync="$(jq -r '.endpoints.sync // empty' "$body" 2>/dev/null)"
		[ -z "$msync" ] || [ "${msync%/}" = "${sync%/}" ] || bad "Manifest nennt Sync-Adresse $msync, erwartet $sync"
	else
		if grep -q '"sync"' "$body"; then ok "Manifest enthält eine sync-Adresse (jq fehlt, nur grob geprüft)"; else bad "Manifest ohne sync-Adresse"; fi
	fi
fi
fetch "$app/api/v1/version"
case "$code" in
200) ok "Version: $(tr -d '\n' <"$body" | cut -c1-120)" ;;
404) hint "Version: /api/v1/version fehlt (ältere Programmversion)" ;;
*) bad "Version: Antwort $code" ;;
esac
probe "Sync (${sync})" "$sync/probes/liveness" '2[0-9][0-9]|404'
probe_sync_config
if [ -n "$login" ]; then
	probe "Anmeldung (${login}/ui/v2/login/)" "$login/ui/v2/login/" '200|30[0-9]'
	if probe "OIDC-Konfiguration" "$login/.well-known/openid-configuration" '200'; then
		iss="$(sed -n 's/.*"issuer"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$body" | head -n 1)"
		if [ "${iss%/}" = "${login%/}" ]; then ok "Aussteller (issuer) stimmt: $iss"
		else bad "Aussteller $iss weicht von $login ab (nach einem Wechsel des Hostnamens: docker compose up -d, siehe docs/betrieb/fehlerbehebung.md)"; fi
	fi
fi
# Anmeldewege der Instanz (SPEC-anmeldung): ohne einen nutzbaren Weg kommt niemand hinein
if probe "Anmeldewege" "$app/api/v1/auth/config" '200'; then
	ids="$(grep -o '"id"[[:space:]]*:[[:space:]]*"[a-z0-9-]*"' "$body" | sed 's/.*"\([a-z0-9-]*\)"$/\1/' | tr '\n' ' ')"
	if [ -n "$ids" ]; then ok "Anmeldewege: $ids"
	else bad "Kein Anmeldeweg nutzbar (Mailversand einrichten: CF_SMTP_HOST, oder einen Anbieter unter Verwaltung › Anmeldung)"; fi
fi
if [ "$(envget TLS_MODE)" = acme ]; then
	code="$(curl "${curl_opts[@]}" ${CHECK_RESOLVE_IP:+--resolve "$app_h:80:$CHECK_RESOLVE_IP"} -o /dev/null -w '%{http_code}' "http://$app_h/" 2>/dev/null)" || code=000
	case "$code" in
	30[1278]) ok "Port 80 leitet auf HTTPS weiter ($code)" ;;
	*) hint "Port 80: Antwort $code (für Let's Encrypt muss Port 80 von außen erreichbar sein; Firewall des Anbieters prüfen)" ;;
	esac
fi

section "Backup"
bdir="$(envget BACKUP_DIR /var/backups/clubforge)"
if [[ "$(envget BACKUP_AGE_RECIPIENT)" == age1* ]]; then
	ok "Schlüssel für Backups eingetragen"
else
	bad "BACKUP_AGE_RECIPIENT fehlt: es werden keine Backups geschrieben"
fi
if [ -f "$bdir/.last-success" ]; then
	age_h="$(( ( $(date +%s) - $(date -r "$bdir/.last-success" +%s) ) / 3600 ))"
	if [ "$age_h" -le 36 ]; then ok "Letztes erfolgreiches Backup vor $age_h h"; else bad "Letztes erfolgreiches Backup vor $age_h h (erwartet täglich)"; fi
	last="$(find "$bdir" -maxdepth 1 -type d -name 'clubforge-*' | sort | tail -n 1)"
	lost="$(sed -n 's/^missing_plugin_data=//p' "$last/MANIFEST.txt" 2>/dev/null)"
	[ -z "$lost" ] || hint "Im letzten Backup fehlen die Daten der Plugin-Dienste: $lost (BACKUP_PLUGIN_MAX_MB, docs/plugins/betrieb.md)"
else
	hint "Noch kein Backup gelaufen ($bdir/.last-success fehlt): deploy/backup.sh ausführen"
fi
if [ -f "$DEPLOY_DIR/.last-compact" ]; then
	age_h="$(( ( $(date +%s) - $(date -r "$DEPLOY_DIR/.last-compact" +%s) ) / 3600 ))"
	if [ "$age_h" -le 72 ]; then ok "Sync-Speicher zuletzt vor $age_h h verdichtet"; else hint "Sync-Speicher seit $age_h h nicht verdichtet (läuft nach dem Backup; deploy/powersync-compact.sh)"; fi
else
	hint "Sync-Speicher noch nie verdichtet: deploy/powersync-compact.sh ausführen (danach täglich nach dem Backup)"
fi
[ ! -e /root/clubforge-backup-key.txt ] || hint "/root/clubforge-backup-key.txt liegt noch auf dem Server: in den Passwortmanager kopieren und löschen"

section "Anhänge (Object Storage)"
if [ -z "$(envget CF_S3_ENDPOINT)" ]; then
	echo "  [ INFO ]  Anhänge: nicht eingerichtet (CF_S3_ENDPOINT leer; alles andere läuft, die App blendet die Knöpfe aus)"
else
	s3_out="$(dc exec -T api python -m clubforge.storage check 2>&1)" && s3_rc=0 || s3_rc=$?
	s3_msg="$(printf '%s' "$s3_out" | tail -n 1 | cut -c1-160)"
	case "$s3_rc" in
	0) ok "Anhänge: Testobjekt in $(envget CF_S3_BUCKET) geschrieben, gelesen und gelöscht" ;;
	2) hint "Anhänge: Server meldet \"nicht eingerichtet\" trotz CF_S3_ENDPOINT (Zugangsdaten vollständig? docker compose up -d --force-recreate api worker)" ;;
	*) bad "Anhänge: Prüfung fehlgeschlagen: ${s3_msg:-keine Ausgabe} (docs/betrieb/anhaenge.md)" ;;
	esac
	# Lebenszeichen des isolierten Dienstes, gesehen vom Worker (gemeinsames Volume)
	if dc exec -T worker python -c 'from clubforge.files import pdfrender_ready; raise SystemExit(0 if pdfrender_ready() else 1)' >/dev/null 2>&1; then
		ok "PDF-Vorschau: pdfrender antwortet"
	else
		bad "PDF-Vorschau: pdfrender antwortet nicht (docker compose up -d pdfrender; ohne ihn gibt es keine PDF-Vorschau)"
	fi
	if ! video_on; then
		echo "  [ INFO ]  Videos im Chat: nicht eingerichtet (deploy/videos.sh)"
	elif dc exec -T worker python -c 'from clubforge.videoconv import ready; raise SystemExit(0 if ready() else 1)' >/dev/null 2>&1; then
		ok "Videos im Chat: Dienst video antwortet"
	else
		bad "Videos im Chat: Dienst video antwortet nicht (docker compose up -d video; ohne ihn bietet die App keine Videos an)"
	fi
fi

section "Karten"
maps_path="$(envget CF_MAPS_PMTILES)"
if [ -z "$maps_path" ]; then
	echo "  [ INFO ]  Karten: keine Region geladen (deploy/maps.sh; die App zeigt Strecken ohne Hintergrund)"
else
	maps_url="$maps_path"
	case "$maps_url" in /*) maps_url="$(app_origin)$maps_url" ;; esac
	opts=("${curl_opts[@]}")
	if [ -n "${CHECK_RESOLVE_IP:-}" ]; then opts+=(--resolve "$(host_of "$maps_url"):$(port_of "$maps_url"):$CHECK_RESOLVE_IP"); fi
	maps_code="$(curl "${opts[@]}" -H 'Range: bytes=0-6' -o /dev/null -w '%{http_code}' "$maps_url" 2>/dev/null)" || maps_code=000
	if [ "$maps_code" = 206 ]; then
		ok "Karten: Kacheldatei mit Range-Requests erreichbar (Build $(envget CF_MAPS_BUILD '?'))"
	else
		bad "Karten: $maps_url antwortet $maps_code statt 206 (Volume maps-data leer? deploy/maps.sh, docs/betrieb/karten.md)"
	fi
fi

section "Semantische Suche"
if [ -z "$(envget CF_EMBEDDINGS_URL)" ]; then
	echo "  [ INFO ]  Semantische Suche: nicht eingerichtet (deploy/embeddings.sh; die Suche findet nach Wörtern)"
else
	# im Worker: er sieht alle Zeilen (BYPASSRLS) und zählt, was noch ohne Vektor ist
	emb_out="$(dc exec -T worker python -m clubforge.embeddings check 2>&1)" && emb_rc=0 || emb_rc=$?
	emb_msg="$(printf '%s' "$emb_out" | tail -n 1 | cut -c1-160)"
	case "$emb_rc" in
	0) ok "Semantische Suche: $emb_msg" ;;
	*) bad "Semantische Suche: ${emb_msg:-keine Ausgabe} (docker compose up -d embeddings; docs/betrieb/suche.md)" ;;
	esac
fi

section "Platte"
used="$(df -P / | awk 'NR==2 {gsub("%",""); print $5}')"
if [ "$used" -ge 95 ]; then bad "Wurzeldateisystem zu ${used} % belegt"
elif [ "$used" -ge 85 ]; then hint "Wurzeldateisystem zu ${used} % belegt"
else ok "Wurzeldateisystem zu ${used} % belegt"; fi
for f in "$DEPLOY_DIR"/plugins/*/compose.env; do  # die Volumes haben keine eigene Grenze
	[ -e "$f" ] || continue
	p="$(basename "$(dirname "$f")")"
	mb="$(docker run --rm --network none -v "$(project)-plugin-${p}_daten:/v:ro" "$TOOLS_IMAGE" du -sm /v 2>/dev/null | cut -f1)"
	if [ "${mb:-0}" -gt "$(envget BACKUP_PLUGIN_MAX_MB 2048)" ]; then hint "Plugin $p: Daten belegen $mb MB (mehr, als das Backup sichert)"; fi
done

echo
if [ "$fails" -gt 0 ]; then echo "Ergebnis: $fails Fehler, $warns Warnungen"; exit 1; fi
echo "Ergebnis: in Ordnung ($warns Warnungen)"
