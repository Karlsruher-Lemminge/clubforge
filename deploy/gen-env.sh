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

# Schlüssel zum Verschlüsseln von Server-Geheimnissen (Fernet, 32 Byte base64url)
CF_SECRET_KEY=$(head -c 32 /dev/urandom | base64 | tr '+/' '-_')
EOF
echo ".env geschrieben"
