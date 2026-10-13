#!/usr/bin/env bash
# Erzeugt deploy/.env mit zufälligen Geheimnissen. Läuft auf dem Zielhost, die Datei wird nie eingecheckt.
# Aufruf: ./gen-env.sh <öffentlicher-hostname> [bind-ip]
set -euo pipefail
cd "$(dirname "$0")"
if [ -e .env ]; then echo ".env existiert bereits – nichts geändert" >&2; exit 0; fi
host="${1:?Hostname fehlt, z. B. clubforge.example.org}"
bind="${2:-0.0.0.0}"
rnd() { head -c 48 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c "${1:-32}"; }
umask 077
cat > .env <<EOF
COMPOSE_PROJECT_NAME=clubforge-spike
PUBLIC_HOST=${host}
BIND_IP=${bind}
APP_PORT=8443
SYNC_PORT=8444
LOGIN_PORT=8445
# Pfade zu Zertifikat (volle Kette) und Schlüssel auf dem Host
TLS_CERT=/usr/local/share/ca-certificates/${host}.crt
TLS_KEY=/etc/ssl/private/${host}.key

POSTGRES_PASSWORD=$(rnd)
CF_OWNER_PASSWORD=$(rnd)
CF_API_PASSWORD=$(rnd)
CF_WORKER_PASSWORD=$(rnd)
CF_POWERSYNC_PASSWORD=$(rnd)
PS_STORAGE_PASSWORD=$(rnd)
POWERSYNC_API_TOKEN=$(rnd 40)

ZITADEL_MASTERKEY=$(rnd 32)
ZITADEL_ADMIN_PASSWORD=Adm-$(rnd 16)!1
LOGIN_SESSION_COOKIE_SECRET=$(rnd 40)
# Passwort aller fiktiven Testpersonen in Zitadel
TEST_USER_PASSWORD=Test-$(rnd 12)!1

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
# BRAND_FONT=Lato_400Regular.ttf
# BRAND_LANGUAGE=de
# Nach Änderungen: docker compose run --rm zitadel-bootstrap && docker compose restart zitadel-login (die Login-App cached das Branding)

# Vereinsmarke der Web-App (Build-Argumente des Dienstes web). Beim Erzeugen aus der Umgebung übernehmbar, z. B.
# Logo (weiß, für dunklen Grund) und Favicon liegen in deploy/branding und werden unter /branding/ ausgeliefert.
# Leer lassen heißt: Name „Clubforge“, kein Logo, Standardfarben (#095291, #021934, #76cae5, #e8590c).
CLUB_NAME="${CLUB_NAME:-Clubforge}"
CLUB_LOGO=${CLUB_LOGO:-}
CLUB_FAVICON=${CLUB_FAVICON:-}
CLUB_PRIMARY=${CLUB_PRIMARY:-}
CLUB_DARK=${CLUB_DARK:-}
CLUB_ACCENT=${CLUB_ACCENT:-}
CLUB_SIGNAL=${CLUB_SIGNAL:-}

# Schlüssel zum Verschlüsseln von Server-Geheimnissen (Fernet, 32 Byte base64url)
CF_SECRET_KEY=$(head -c 32 /dev/urandom | base64 | tr '+/' '-_')

# Mail-Versand (SMTP). Leer = es wird keine Mail versendet. Im Testsystem fängt Mailpit alles ab:
#   CF_SMTP_HOST=mailpit und  docker compose --profile tools up -d mailpit  (nie einen echten Relay eintragen)
# CF_SMTP_HOST=
# CF_SMTP_PORT=1025
# CF_SMTP_USER=
# CF_SMTP_PASSWORD=
# CF_SMTP_SECURITY=none            # none | starttls | ssl
# CF_MAIL_FROM=Karlsruher Lemminge <noreply@karlsruher-lemminge.de>
# Web Push: Kontakt im VAPID-Claim (mailto:… oder https://…), Standard ist die öffentliche Adresse
# CF_VAPID_SUBJECT=
EOF
echo ".env geschrieben"
