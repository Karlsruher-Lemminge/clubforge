#!/usr/bin/env bash
# Testsystem in der Cloud einrichten (einmal, als root): .env im Testmodus nur am privaten Interface, selbstsigniertes
# Zertifikat, Slices ohne Grenzen (die ganze Maschine ist das Testsystem).
#   scripts/lasttest/remote/setup-server.sh <private-ip>
set -euo pipefail
cd "$(dirname "$0")/../../.."
ip=${1:?private IP fehlt}
host=app.perf.example.org
mkdir -p certs .last && chmod 777 .last
[ -s certs/cert.pem ] || openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj "/CN=$host" \
  -addext "subjectAltName=DNS:$host" -keyout certs/key.pem -out certs/cert.pem 2>/dev/null
chmod 644 certs/*.pem
cd deploy
CF_S3=off ./gen-env.sh "$host" "$ip" >/dev/null
set_env() { if grep -q "^$1=" .env; then sed -i "s#^$1=.*#$1=$2#" .env; else echo "$1=$2" >> .env; fi; }
set_env COMPOSE_PROJECT_NAME clubforge-last
set_env TLS_CERT "$(cd .. && pwd)/certs/cert.pem"
set_env TLS_KEY "$(cd .. && pwd)/certs/key.pem"
set_env CLUBFORGE_IMAGE clubforgeapp/clubforge
set_env CLUBFORGE_VERSION last
set_env CLUBFORGE_TEST_PULL_POLICY never
set_env COMPOSE_FILE compose.yaml:compose.last.yaml
set_env CF_CG cflast.slice
set_env CF_CG_GEN cfgen.slice
../scripts/lasttest/slice/slices.sh frei
grep -E "^(BIND_IP|APP_PORT|SYNC_PORT|PUBLIC_HOST)=" .env
