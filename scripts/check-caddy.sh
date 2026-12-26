#!/usr/bin/env bash
# Prüft den Plugin-Weg (ADR 0004) und den Weg zu MCP in allen drei Caddyfiles mit echtem Caddy: Kopfzeilen der Pakete,
# kodierte Pfade, Cookie, Größengrenzen. Die API ersetzt ein kleiner Server, der mitschreibt, was bei ihm ankommt. Nichts ist nach außen
# veröffentlicht, die Container verschwinden am Ende. Aufruf: scripts/check-caddy.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CADDY="$(sed -n 's/^ *image: \(caddy:.*\)$/\1/p' "$ROOT/deploy/compose.yaml" | head -1)"
PYTHON="$(sed -n 's/^FROM \(python:[^ ]*\) AS server$/\1/p' "$ROOT/Dockerfile")"
net="cf-check-caddy-$$"
work="$(mktemp -d)"
cleanup() {
	docker rm -f "$net-api" "$net-dienst" "$net-caddy" >/dev/null 2>&1 || true
	docker network rm "$net" "$net-plugin" >/dev/null 2>&1 || true
	rm -rf "$work"
}
trap cleanup EXIT

openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=app.example.org -keyout "$work/key.pem" -out "$work/cert.pem" 2>/dev/null
chmod 644 "$work"/*.pem
mkdir "$work/web" "$work/leer"
echo "<title>App</title>" >"$work/web/index.html"
: >"$work/login.caddy"
docker network create "$net" >/dev/null
# Wie bei deploy/plugin.sh: Der Dienst des Plugins `zettel` hängt in einem eigenen Netz, darin sonst nur Caddy
docker network create --internal "$net-plugin" >/dev/null
subnet="$(docker network inspect "$net" --format '{{(index .IPAM.Config 0).Subnet}}')"
docker run -d --name "$net-dienst" --network "$net-plugin" --network-alias dienst-zettel -v "$ROOT/scripts/caddy:/t:ro" "$PYTHON" python /t/check.py dienst >/dev/null
docker run -d --name "$net-api" --network "$net" --network-alias api -v "$ROOT/scripts/caddy:/t:ro" "$PYTHON" python /t/check.py serve >/dev/null

fail=0
# Was Caddy an den Server gibt, darf der Service Worker nicht mit der App beantworten
python3 - "$ROOT" <<'EOF' || fail=1
import re, sys
from pathlib import Path
root = Path(sys.argv[1])
sw = (root / "apps/mobile/public/sw.js").read_text()
network = re.findall(r"'([^']+)'", re.search(r"const NETWORK = \[(.*?)\]", sw)[1])
pages = re.findall(r"'([^']+)'", re.search(r"const SERVER_PAGES = new Set\(\[(.*?)\]", sw)[1])
app = (root / "deploy/caddy/Caddyfile").read_text().split("# PowerSync\n")[0]
paths = re.findall(r"^\t(?:handle|handle_path) (/\S+)", app, re.M)
paths += [p for m in re.findall(r"^\t@\w+ path (.+)", app, re.M) for p in m.split()]
missing = [p for p in paths if p not in pages and not p.startswith(tuple(network))]
assert len(paths) > 10 and not missing, f"fehlt in sw.js (NETWORK oder SERVER_PAGES): {missing}"
EOF
for file in Caddyfile Caddyfile.public Caddyfile.psscale; do
	proxy="" && [ "$file" = Caddyfile.psscale ] && proxy=proxy
	docker create --name "$net-caddy" --network "$net" --network-alias app.example.org --network-alias plugin-zettel -e CF_SUBNET="$subnet" \
		-v "$ROOT/deploy/caddy/$file:/etc/caddy/Caddyfile:ro" -v "$ROOT/deploy/caddy/dienste.caddy:/etc/caddy/dienste.caddy:ro" -v "$work:/certs:ro" -v "$work/web:/srv/web:ro" \
		-v "$work/login.caddy:/etc/caddy/login.caddy:ro" -v "$work/leer:/etc/caddy/extra:ro" \
		-e APP_PORT=8443 -e SYNC_PORT=8444 -e LOGIN_PORT=8445 -e CONSOLE_ALLOW=127.0.0.1 -e CSP_SYNC=https://sync.example.org \
		-e APP_HOST=http://app.example.org:8088 -e SYNC_HOST=http://sync.example.org:8081 -e ACME_EMAIL=admin@example.org \
		-e ACME_CA=https://acme.example.org/directory \
		-e CF_TRUSTED_PROXIES="127.0.0.1/32 ${proxy:+$subnet}" "$CADDY" >/dev/null
	docker network connect --alias clubforge "$net-plugin" "$net-caddy"
	docker start "$net-caddy" >/dev/null
	url=https://app.example.org:8443
	[ "$file" = Caddyfile.public ] && url=http://app.example.org:8088
	echo "== $file"
	docker run --rm --network "$net" -v "$ROOT/scripts/caddy:/t:ro" "$PYTHON" python /t/check.py check "$url" $proxy || {
		fail=1
		docker logs "$net-caddy" 2>&1 | tail -5
	}
	docker exec "$net-dienst" python /t/check.py innen || fail=1
	docker rm -f "$net-caddy" >/dev/null
done
exit $fail
