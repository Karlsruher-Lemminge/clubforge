#!/usr/bin/env bash
# shellcheck disable=SC1111
# Erzeugt deploy/.env mit zufälligen Geheimnissen. Läuft auf dem Zielhost, die Datei wird nie eingecheckt.
#
# Testmodus (feste Ports 8443–8445, vorhandenes Zertifikat):
#   ./gen-env.sh <öffentlicher-hostname> [bind-ip]
# Produktivmodus (Hostnamen auf 443, Zertifikat von Let's Encrypt, siehe docs/betrieb/):
#   ./gen-env.sh --public --app app.example.org --sync sync.example.org [--login login.example.org] \
#                --email admin@example.org [--club "Mein Verein"] [--smtp-host …] [--age-recipient age1…]
#                [--s3-endpoint https://… --s3-region fsn1 --s3-bucket NAME --s3-access-key … --s3-prefix …]   (Anhänge, Secret Key in CF_S3_SECRET_KEY)
#                [--logo DATEI|https://… --logo-light … --favicon … --primary #rrggbb --dark … --accent … --signal …
#                 --short-name … --group-one Team --group-other Teams --group-gender n]   (Vereinsmarke, siehe branding.sh)
# Anhänge brauchen S3-kompatiblen Speicher (docs/betrieb/anhaenge.md). Testmodus: VaultS3 ist eingeschaltet, mit CF_S3=off nicht.
# Das Image kommt aus der Umgebung (install.sh setzt sie): CLUBFORGE_IMAGE (z. B. docker.io/clubforgeapp/clubforge) und
# CLUBFORGE_VERSION (z. B. 0.1.0). Ohne beides baut Compose das Image aus dem Quelltext (Entwicklung).
# Fehlende Angaben im Produktivmodus werden bei interaktivem Aufruf erfragt. Anmeldung (SPEC-anmeldung): ohne --login per
# Link aus der Mail und über Anbieter aus der Verwaltung (Google, Microsoft …); mit --login zusätzlich Zitadel unter
# diesem Namen (Profil zitadel). Der Testmodus hat Zitadel immer (Testpersonen mit Passwort für die E2E-Tests). Mit
# Zitadel lassen sich die Hostnamen später nicht mehr ändern (Zitadel legt seine Domain bei der ersten Initialisierung fest).
set -euo pipefail
cd "$(dirname "$0")"
if [ -e .env ]; then echo ".env existiert bereits – nichts geändert" >&2; exit 0; fi

brand_args=()
public=0 app_host="" sync_host="" login_host="" acme_email="" club_arg=""
smtp_host="" smtp_port="" smtp_user="" smtp_security="" smtp_from="" age_recipient="" bind="0.0.0.0"
s3_endpoint="" s3_region="" s3_bucket="" s3_access_key="" s3_prefix=""
if [[ "${1:-}" == --* ]]; then
	while [ $# -gt 0 ]; do
		opt="$1"
		case "$opt" in
		--public) public=1; shift; continue ;;
		--help | -h) sed -n '2,17p' "$0"; exit 0 ;;
		--app | --sync | --login | --email | --club | --smtp-host | --smtp-port | --smtp-user | --smtp-security | --smtp-from | --age-recipient | --bind-ip) ;;
		--s3-endpoint | --s3-region | --s3-bucket | --s3-access-key | --s3-prefix) ;;
		--short-name | --logo | --logo-light | --favicon | --primary | --dark | --accent | --signal | --primary-dark | --group-one | --group-other | --group-gender) ;;
		*) echo "Unbekannte Option: $opt" >&2; exit 2 ;;
		esac
		[ $# -ge 2 ] || { echo "Wert für $opt fehlt" >&2; exit 2; }
		val="$2"
		shift 2
		case "$opt" in
		--app) app_host="$val" ;;
		--sync) sync_host="$val" ;;
		--login) login_host="$val" ;;
		--email) acme_email="$val" ;;
		--club) club_arg="$val" ;;
		--smtp-host) smtp_host="$val" ;;
		--smtp-port) smtp_port="$val" ;;
		--smtp-user) smtp_user="$val" ;;
		--smtp-security) smtp_security="$val" ;;
		--smtp-from) smtp_from="$val" ;;
		--age-recipient) age_recipient="$val" ;;
		--bind-ip) bind="$val" ;;
		--s3-endpoint) s3_endpoint="$val" ;;
		--s3-region) s3_region="$val" ;;
		--s3-bucket) s3_bucket="$val" ;;
		--s3-access-key) s3_access_key="$val" ;;
		--s3-prefix) s3_prefix="$val" ;;
		# Vereinsmarke: Prüfung, Logo-Dateien und .env-Werte übernimmt branding.sh (siehe dort)
		--short-name | --logo | --logo-light | --favicon | --primary | --dark | --accent | --signal | --primary-dark | --group-one | --group-other | --group-gender)
			brand_args+=("$opt" "$val") ;;
		esac
	done
	[ "$public" = 1 ] || { echo "Optionen brauchen --public (Testmodus: gen-env.sh <hostname> [bind-ip])" >&2; exit 2; }
	ask() { # ask <Variable> <Frage>
		[ -n "${!1}" ] && return 0
		if [ -t 0 ]; then read -r -p "$2: " "$1"; fi
		[ -n "${!1}" ] || { echo "$2 fehlt (Option oder Eingabe nötig)" >&2; exit 2; }
	}
	ask app_host "Adresse der App (z. B. app.mein-verein.example)"
	ask sync_host "Adresse des Sync-Dienstes (z. B. sync.mein-verein.example)"
	ask acme_email "E-Mail-Adresse der Administration (für Let's Encrypt und Hinweise)"
	for h in "$app_host" "$sync_host" ${login_host:+"$login_host"}; do
		[[ "$h" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] ||
			{ echo "Ungültiger Hostname: $h (Kleinbuchstaben, ohne https:// und Pfad)" >&2; exit 2; }
	done
	[ "$app_host" != "$sync_host" ] || { echo "App und Sync brauchen verschiedene Hostnamen" >&2; exit 2; }
	[ -z "$login_host" ] || { [ "$app_host" != "$login_host" ] && [ "$sync_host" != "$login_host" ]; } ||
		{ echo "App, Sync und Anmeldung brauchen drei verschiedene Hostnamen" >&2; exit 2; }
	[[ "$acme_email" =~ ^[^[:space:]@\"]+@[^[:space:]@\"]+\.[^[:space:]@\"]+$ ]] ||
		{ echo "Ungültige E-Mail-Adresse: $acme_email" >&2; exit 2; }
	host="$app_host"
else
	host="${1:?Hostname fehlt, z. B. clubforge.example.org}"
	bind="${2:-0.0.0.0}"
	# Anpassungen des Testmodus laufen weiter über die Umgebung (CLUB_NAME=… ./gen-env.sh host)
fi
rnd() { head -c 48 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c "${1:-32}"; }
# Werte, die in Anführungszeichen landen, dürfen weder Anführungszeichen noch Zeilenumbrüche enthalten
for v in "$club_arg" "$smtp_from" "$smtp_user" "$smtp_host"; do
	case "$v" in *\"* | *$'\n'* | *'$'*) echo "Unzulässiges Zeichen (\" , \$ oder Zeilenumbruch) in: $v" >&2; exit 2 ;; esac
done
case "${CF_SMTP_PASSWORD:-}" in *\'* | *$'\n'*) echo "CF_SMTP_PASSWORD darf kein ' und keinen Zeilenumbruch enthalten" >&2; exit 2 ;; esac
case "${CF_S3_SECRET_KEY:-}" in *\'* | *\"* | *'$'* | *[[:space:]]*) echo "CF_S3_SECRET_KEY darf kein ', \", \$, Leerzeichen und keinen Zeilenumbruch enthalten" >&2; exit 2 ;; esac
# S3-Angaben landen unquotiert in der .env: nur Zeichen, die in Endpunkt, Region, Bucket, Schlüssel und Präfix vorkommen
if [ -n "$s3_endpoint" ]; then
	[[ "$s3_endpoint" =~ ^https?://[A-Za-z0-9.-]+(:[0-9]+)?$ ]] ||
		{ echo "Ungültiger --s3-endpoint: $s3_endpoint (https://host, ohne Pfad und Bucket)" >&2; exit 2; }
	[ -n "$s3_bucket" ] || { echo "--s3-endpoint braucht --s3-bucket" >&2; exit 2; }
	[ -n "$s3_access_key" ] || { echo "--s3-endpoint braucht --s3-access-key" >&2; exit 2; }
	[ -n "${CF_S3_SECRET_KEY:-}" ] || echo "Hinweis: CF_S3_SECRET_KEY ist leer; ohne Secret Key in der .env gibt es keine Anhänge" >&2
elif [ -n "$s3_region$s3_bucket$s3_access_key$s3_prefix${CF_S3_SECRET_KEY:-}" ]; then
	echo "S3-Angaben ohne --s3-endpoint" >&2; exit 2
fi
for v in "$s3_region" "$s3_bucket" "$s3_access_key" "$s3_prefix"; do
	[[ "$v" =~ ^[A-Za-z0-9._/-]*$ ]] || { echo "Unzulässiges Zeichen in der S3-Angabe: $v (erlaubt: Buchstaben, Ziffern, . _ - /)" >&2; exit 2; }
done
[ -z "$club_arg" ] || CLUB_NAME="$club_arg"
# Zitadel: im Testmodus immer, im Produktivmodus nur mit --login
zitadel=1
[ "$public" = 0 ] || [ -n "$login_host" ] || zitadel=0
image_lines="" registry_file=""
if [ -n "${CLUBFORGE_VERSION:-}" ]; then
	[[ "$CLUBFORGE_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?$ ]] ||
		{ echo "Ungültige CLUBFORGE_VERSION: $CLUBFORGE_VERSION (erwartet x.y.z)" >&2; exit 2; }
	image_lines="CLUBFORGE_IMAGE=${CLUBFORGE_IMAGE:-docker.io/clubforgeapp/clubforge}"$'\n'"CLUBFORGE_VERSION=${CLUBFORGE_VERSION}"
	[ "$public" = 0 ] || registry_file=":compose.registry.yaml"
fi
umask 077
{
	if [ "$public" = 1 ]; then
		cat <<EOF
# Produktivmodus: Caddy holt Zertifikate selbst (compose.public.yaml). Die Hostnamen sind nach dem ersten Start fest.
COMPOSE_PROJECT_NAME=clubforge
COMPOSE_FILE=compose.yaml:compose.public.yaml${registry_file}
TLS_MODE=acme
PUBLIC_HOST=${app_host}
APP_HOST=${app_host}
SYNC_HOST=${sync_host}
ACME_EMAIL=${acme_email}
APP_ORIGIN=https://${app_host}
SYNC_ORIGIN=https://${sync_host}
EOF
		if [ "$zitadel" = 1 ]; then
			cat <<EOF
# Zitadel als zusätzlicher Anmeldeweg (Profil zitadel, Anmeldeseite in Caddy)
COMPOSE_PROFILES=zitadel
CF_LOGIN_SITE=zitadel
LOGIN_HOST=${login_host}
LOGIN_ORIGIN=https://${login_host}
LOGIN_PUBLIC_PORT=443
EOF
		fi
		cat <<EOF
# von compose.yaml noch gelesen, im Produktivmodus ohne Wirkung auf die Erreichbarkeit
BIND_IP=${bind}
APP_PORT=443
SYNC_PORT=443
LOGIN_PORT=443
# Keine fiktiven Testpersonen in Zitadel (nur mit Profil zitadel)
BOOTSTRAP_TEST_USERS=false
# Zitadel-Verwaltung (Console, Management-API) nur von diesen Adressen (CIDR, durch Leerzeichen getrennt); Standard: alle
# CONSOLE_ALLOW="203.0.113.7/32"
# Steht ein eigener Reverse-Proxy vor Caddy: dessen Adresse, sonst zählen alle Personen als ein Anschluss
# CF_TRUSTED_PROXIES="172.18.0.1/32"
# Zum Ausprobieren ohne Ratenlimit: https://acme-staging-v02.api.letsencrypt.org/directory (Zertifikate nicht vertrauenswürdig)
# ACME_CA=
EOF
	else
		cat <<EOF
COMPOSE_PROJECT_NAME=clubforge
PUBLIC_HOST=${host}
BIND_IP=${bind}
APP_PORT=8443
SYNC_PORT=8444
LOGIN_PORT=8445
# Pfade zu Zertifikat (volle Kette) und Schlüssel auf dem Host
TLS_CERT=/usr/local/share/ca-certificates/${host}.crt
TLS_KEY=/etc/ssl/private/${host}.key
EOF
	fi
	cat <<EOF

# Fertiges Image aus der Registry (im Produktivmodus mit compose.registry.yaml); update.sh stellt die Version um, nie
# "latest" eintragen. Ohne diese Zeilen baut Compose das Image aus dem Quelltext (Git-Weg für Entwickler).
${image_lines}

POSTGRES_PASSWORD=$(rnd)
CF_OWNER_PASSWORD=$(rnd)
CF_API_PASSWORD=$(rnd)
CF_WORKER_PASSWORD=$(rnd)
CF_POWERSYNC_PASSWORD=$(rnd)
PS_STORAGE_PASSWORD=$(rnd)

EOF
	if [ "$zitadel" = 1 ]; then
		cat <<EOF

# Zitadel (Profil zitadel). Ohne diese Zeilen gibt es kein Zitadel; update.sh trägt sie nicht nach.
ZITADEL_MASTERKEY=$(rnd 32)
# Schlüssel für den Marker smtp.sha256 von zitadel-bootstrap (statt CF_SECRET_KEY, der dort nichts zu suchen hat)
ZITADEL_MARKER_KEY=$(rnd 40)
ZITADEL_ADMIN_PASSWORD=Adm-$(rnd 16)!1
LOGIN_SESSION_COOKIE_SECRET=$(rnd 40)
# Passwort aller fiktiven Testpersonen in Zitadel (nur Testbetrieb)
TEST_USER_PASSWORD=Test-$(rnd 12)!1
# schon im Format ab 0.7.0 (update.sh trägt das Profil nicht noch einmal ein)
CF_ZITADEL_MIGRATED=1
EOF
	fi
	cat <<EOF

# Erscheinungsbild der Anmeldeseite (optional, Standard: Clubforge-Farben ohne Logo, Sprache de).
# Dateien liegen in deploy/branding; Logo für hellen Grund dunkel, Logo für dunklen Grund hell.
# BRAND_PRIMARY=#095291
# BRAND_WARN=#b3261e
# BRAND_BACKGROUND=#f4f7fb
# BRAND_FONT_COLOR=#021934
# BRAND_PRIMARY_DARK=#76cae5
# BRAND_WARN_DARK=#ff8a80
# BRAND_BACKGROUND_DARK=#021934
# BRAND_FONT_COLOR_DARK=#ffffff
# BRAND_LOGO=mein-logo-dunkel.svg
# BRAND_LOGO_DARK=mein-logo-weiss.svg
# BRAND_ICON=mein-logo-dunkel.svg
# BRAND_ICON_DARK=mein-logo-weiss.svg
# BRAND_FONT=Lato_400Regular.ttf
# BRAND_LANGUAGE=de
# Nach Änderungen: docker compose run --rm zitadel-bootstrap && docker compose restart zitadel-login (die Login-App cached das Branding)

# Vereinsmarke. Der Server liefert sie im Instanz-Manifest, die Web-App und die native App lesen sie dort zur Laufzeit
# (dasselbe Image passt für jeden Verein). Nach einer Änderung: docker compose up -d --force-recreate api. Beim Erzeugen
# aus der Umgebung übernehmbar, z. B.
#   CLUB_NAME="Radtreff Beispiel" CLUB_LOGO=/branding/mein-logo-weiss.svg ./gen-env.sh host
# Logo (weiß, für dunklen Grund) und Favicon (SVG oder PNG) liegen in deploy/branding und werden unter /branding/
# ausgeliefert; sie bleiben bei Updates erhalten.
# Ohne Angabe: Name „Clubforge“, das clubforge-Logo und die clubforge-Farben (Tinte #1b1714, Ember #d9540c/#f26a1b).
# Schrift (CLUB_FONT): fjalla-lato (Standard) oder bigshoulders-barlow. Farbschema (CLUB_SCHEME): choice (jede Person
# wählt hell/dunkel), dark oder light (für alle festgelegt). Bei choice gibt CLUB_SCHEME_DEFAULT den Start für alle,
# die nichts gewählt haben: system (wie das Gerät, Standard), dark oder light. Beispiel einer Vereinsmarke in Blau,
# dunkel als Start, hell wählbar:
#   CLUB_PRIMARY=#095291 CLUB_DARK=#021934 CLUB_ACCENT=#76cae5 CLUB_SIGNAL=#e8590c CLUB_HEADER_DARK=#01101f
#   CLUB_SIGNAL_DARK=#ff8a4c CLUB_FONT=bigshoulders-barlow CLUB_SCHEME=choice CLUB_SCHEME_DEFAULT=dark
# Eigene Schrift des Vereins (gehört dem Verein, nie ins Repo oder Image): Dateien je Schnitt als .woff2 und .ttf unter
# deploy/branding/fonts (von Git ignoriert), hier ohne Endung. Erst dann bietet die Verwaltung die Schrift an
# (Verein › Marke); CLUB_FONT=custom macht sie zum Startwert. Titel ohne Angabe im fetten Schnitt, Größenfaktoren
# 0.5–1.5 (Standard 1). Für die Anmeldeseite zusätzlich BRAND_FONT=fonts/<text-schnitt>.ttf.
#   CLUB_CUSTOM_FONT="Vereinsschrift" CLUB_CUSTOM_FONT_REGULAR=fonts/regular CLUB_CUSTOM_FONT_BOLD=fonts/bold
CLUB_NAME="${CLUB_NAME:-Clubforge}"
CLUB_LOGO=${CLUB_LOGO:-/branding/clubforge-logo.svg}
CLUB_FAVICON=${CLUB_FAVICON:-/branding/clubforge-logo.svg}
CLUB_PRIMARY=${CLUB_PRIMARY:-}
CLUB_DARK=${CLUB_DARK:-}
CLUB_ACCENT=${CLUB_ACCENT:-}
CLUB_SIGNAL=${CLUB_SIGNAL:-}
# Dieselben Werte (plus die folgenden) liefert der Server im Instanz-Manifest /.well-known/clubforge.json, aus dem die
# native App Name, Logo, Farben und Begriffe lädt. Logo-Pfade mit „/“ am Anfang gelten relativ zur öffentlichen Adresse.
# Alle optional; leer = Standard (clubforge-Farben, Schrift fjalla-lato, Farbschema choice, Begriff „Gruppe“/„Gruppen“).
CLUB_SHORT_NAME=${CLUB_SHORT_NAME:-}
CLUB_LOGO_LIGHT=${CLUB_LOGO_LIGHT:-}
CLUB_PRIMARY_DARK=${CLUB_PRIMARY_DARK:-}
CLUB_HEADER_DARK=${CLUB_HEADER_DARK:-}
CLUB_SIGNAL_DARK=${CLUB_SIGNAL_DARK:-}
CLUB_FONT=${CLUB_FONT:-}
CLUB_CUSTOM_FONT="${CLUB_CUSTOM_FONT:-}"
CLUB_CUSTOM_FONT_DISPLAY=${CLUB_CUSTOM_FONT_DISPLAY:-}
CLUB_CUSTOM_FONT_REGULAR=${CLUB_CUSTOM_FONT_REGULAR:-}
CLUB_CUSTOM_FONT_BOLD=${CLUB_CUSTOM_FONT_BOLD:-}
CLUB_CUSTOM_FONT_DISPLAY_SCALE=${CLUB_CUSTOM_FONT_DISPLAY_SCALE:-}
CLUB_CUSTOM_FONT_BODY_SCALE=${CLUB_CUSTOM_FONT_BODY_SCALE:-}
CLUB_SCHEME=${CLUB_SCHEME:-}
CLUB_SCHEME_DEFAULT=${CLUB_SCHEME_DEFAULT:-}
CLUB_GROUP_ONE=${CLUB_GROUP_ONE:-}
CLUB_GROUP_OTHER=${CLUB_GROUP_OTHER:-}
CLUB_GROUP_GENDER=${CLUB_GROUP_GENDER:-}
CLUB_GROUP_COMPOUND=${CLUB_GROUP_COMPOUND:-}
# Kleinste App-Version, die dieser Server unterstützt (Manifest: min_app_version), und Startwert der Module (ohne
# Angabe alle an; danach schalten Vereins-Admins sie im Admin-Bereich)
# CF_MIN_APP_VERSION=0.1.0
# CF_MODULES=rides,polls,news,attachments,guests,direct_messages,directory,ical,link_previews
# Rückleitung der nativen App nach dem Login; Standard org.clubforge.app:/oauth/<PUBLIC_HOST ohne Port>
# NATIVE_REDIRECT_URI=
# Datenschutz (docs/betrieb/datenschutz.md): Kontakt und Anschrift füllen den Standardtext unter /datenschutz;
# eigene Seiten des Vereins ersetzen /datenschutz bzw. /konto-loeschen (Weiterleitung, Manifest „legal“)
CF_PRIVACY_CONTACT=${CF_PRIVACY_CONTACT:-}
CF_CLUB_ADDRESS=${CF_CLUB_ADDRESS:-}
# CF_LEGAL_PRIVACY_URL=https://mein-verein.example/datenschutz
# CF_LEGAL_IMPRINT_URL=https://mein-verein.example/impressum
# CF_LEGAL_ACCOUNT_DELETION_URL=

# Schlüssel zum Verschlüsseln von Server-Geheimnissen (Fernet, 32 Byte base64url)
CF_SECRET_KEY=$(head -c 32 /dev/urandom | base64 | tr '+/' '-_')

EOF
	if [ "$public" = 1 ]; then
		cat <<EOF
# Mail-Versand (SMTP). Leer = es wird keine Mail versendet (Benachrichtigungen per Mail entfallen).
CF_SMTP_HOST=${smtp_host}
CF_SMTP_PORT=${smtp_port:-587}
CF_SMTP_USER=${smtp_user}
CF_SMTP_PASSWORD='${CF_SMTP_PASSWORD:-}'
CF_SMTP_SECURITY=${smtp_security:-starttls}            # none | starttls | ssl
CF_MAIL_FROM="${smtp_from:-${CLUB_NAME:-Clubforge} <noreply@${app_host#*.}>}"
# Web Push: Kontakt im VAPID-Claim (mailto:… oder https://…)
CF_VAPID_SUBJECT=mailto:${acme_email}
# Push-Gateway für die Desktop-App (docs/betrieb/desktop-app.md). Leer = Desktop-App ohne Mitteilungen
# CF_PUSH_GATEWAY=https://push.clubforge.org

# Backups (deploy/backup.sh): öffentlicher age-Schlüssel (age1…); der geheime Schlüssel gehört NICHT auf diesen Server
BACKUP_AGE_RECIPIENT=${age_recipient}
BACKUP_KEEP_DAYS=30
# Optional: Kopie in S3-kompatiblen Speicher (Hetzner Object Storage, AWS S3, GCS-Interoperabilität) über rclone
# BACKUP_S3_ENDPOINT=https://fsn1.your-objectstorage.com
# BACKUP_S3_REGION=fsn1
# BACKUP_S3_BUCKET=
# BACKUP_S3_PREFIX=clubforge
# BACKUP_S3_ACCESS_KEY=
# BACKUP_S3_SECRET_KEY=
# Optional: Herzschlag-Adresse (z. B. healthchecks.io), wird nach jedem erfolgreichen Backup aufgerufen
# BACKUP_HEARTBEAT_URL=
EOF
		if [ -n "$s3_endpoint" ]; then
			cat <<EOF

# Anhänge (Object Storage, S3-kompatibel). Eigener Bucket oder mindestens eigenes Präfix, getrennt von BACKUP_S3_*:
# Backups nie im selben Präfix ablegen. Ohne CF_S3_ENDPOINT gibt es keine Anhänge, alles andere läuft unverändert.
CF_S3_ENDPOINT=${s3_endpoint}
CF_S3_REGION=${s3_region:-us-east-1}
CF_S3_BUCKET=${s3_bucket}
CF_S3_ACCESS_KEY=${s3_access_key}
CF_S3_SECRET_KEY=${CF_S3_SECRET_KEY:-}
CF_S3_PREFIX=${s3_prefix}
# true = Geräte laden Dateien direkt per vorsignierter URL vom Endpunkt (Standard, richtig für Hetzner)
CF_S3_PRESIGN=true
EOF
		else
			cat <<EOF

# Anhänge (Object Storage, S3-kompatibel; siehe docs/betrieb/anhaenge.md). Ohne CF_S3_ENDPOINT gibt es keine Anhänge, alles
# andere läuft unverändert. Eigener Bucket oder mindestens eigenes Präfix, getrennt von BACKUP_S3_*: Backups nie im selben Präfix.
# CF_S3_ENDPOINT=https://fsn1.your-objectstorage.com
# CF_S3_REGION=fsn1
# CF_S3_BUCKET=mein-verein-anhaenge
# CF_S3_ACCESS_KEY=
# CF_S3_SECRET_KEY=
# CF_S3_PREFIX=
# true = Geräte laden Dateien direkt per vorsignierter URL vom Endpunkt (Standard, richtig für Hetzner)
# CF_S3_PRESIGN=true
EOF
		fi
	else
		cat <<EOF
# Mail-Versand (SMTP). Leer = es wird keine Mail versendet. Im Testsystem fängt Mailpit alles ab:
#   CF_SMTP_HOST=mailpit und  docker compose --profile tools up -d mailpit  (nie einen echten Relay eintragen)
# CF_SMTP_HOST=
# CF_SMTP_PORT=1025
# CF_SMTP_USER=
# CF_SMTP_PASSWORD=
# CF_SMTP_SECURITY=none            # none | starttls | ssl
# CF_MAIL_FROM=Radtreff Beispiel <noreply@example.org>   (Standard: Vereinsname <noreply@App-Host>)
# Web Push: Kontakt im VAPID-Claim (mailto:… oder https://…), Standard ist https://<App-Host>
# CF_VAPID_SUBJECT=
EOF
		if [ "${CF_S3:-on}" = off ]; then
			cat <<EOF

# Anhänge: S3-kompatibler Speicher. Ohne CF_S3_ENDPOINT gibt es keine Anhänge (CF_S3=off beim Erzeugen).
# Einschalten: COMPOSE_PROFILES=zitadel,s3 und die folgenden Zeilen, danach docker compose up -d. Testsystem: VaultS3 im Compose-Dienst s3.
# Zitadel (Profil zitadel) bleibt im Testsystem an: Die E2E-Tests melden die Testpersonen dort mit Passwort an.
COMPOSE_PROFILES=zitadel
# CF_S3_ENDPOINT=http://s3:9000
# CF_S3_BUCKET=clubforge-files
# CF_S3_ACCESS_KEY=
# CF_S3_SECRET_KEY=
# CF_S3_PRESIGN=false
EOF
		else
			cat <<EOF

# Anhänge: Der Compose-Dienst s3 (VaultS3, Profil s3) speichert sie im Testsystem lokal; die API reicht Dateien durch
# (CF_S3_PRESIGN=false), denn Geräte erreichen ihn nicht. Ausschalten: beim Erzeugen CF_S3=off, danach gibt es keine Anhänge.
# Zitadel (Profil zitadel) bleibt im Testsystem an: Die E2E-Tests melden die Testpersonen dort mit Passwort an.
COMPOSE_PROFILES=zitadel,s3
CF_S3_ENDPOINT=http://s3:9000
CF_S3_BUCKET=clubforge-files
CF_S3_ACCESS_KEY=$(rnd 20)
CF_S3_SECRET_KEY=$(rnd 40)
CF_S3_PRESIGN=false
EOF
		fi
	fi
	if [ "$public" = 0 ]; then
		printf '\n# Tests handeln viel schneller als Menschen: Grenze je Person aus (Standard 600 Anfragen je Minute)\nCF_APP_RATE_LIMIT=0\n'
	fi
} >.env
echo ".env geschrieben"
# Vereinsmarke (Logo, Farben, Begriffe): prüft die Werte und legt Dateien unter branding/ ab; startet nichts
if [ ${#brand_args[@]} -gt 0 ]; then
	if ! ./branding.sh --no-apply "${brand_args[@]}"; then rm -f .env; echo "Vereinsmarke ungültig, .env wieder entfernt" >&2; exit 2; fi
fi
