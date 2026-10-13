# shellcheck shell=bash disable=SC2034
# Gemeinsame Hilfen für die Betriebsskripte (wird mit `source` geladen, nicht ausgeführt).
# Die .env wird nie mit `source` gelesen: Compose-Syntax (Anführungszeichen, <>, Kommentare) ist keine Shell-Syntax.

DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$DEPLOY_DIR/.." && pwd)"
RCLONE_IMAGE="rclone/rclone:1.75.2"
TOOLS_IMAGE="busybox:1.37.0"

log() { printf '%s %s\n' "$(date '+%H:%M:%S')" "$*"; }
warn() { printf '%s WARNUNG: %s\n' "$(date '+%H:%M:%S')" "$*" >&2; }
die() { printf 'FEHLER: %s\n' "$*" >&2; exit 1; }

# envget <SCHLÜSSEL> [Vorgabe]: liest den letzten Wert aus deploy/.env (ohne Anführungszeichen und Zeilenkommentar)
envget() {
	local line
	line="$(sed -n "s/^$1=//p" "$DEPLOY_DIR/.env" 2>/dev/null | tail -n 1)"
	if [ -z "$line" ]; then printf '%s' "${2:-}"; return 0; fi
	case "$line" in
	\"*) line="${line#\"}"; line="${line%%\"*}" ;;
	\'*) line="${line#\'}"; line="${line%%\'*}" ;;
	*) line="$(printf '%s' "$line" | sed -E 's/[[:space:]]+#.*$//; s/[[:space:]]+$//')" ;;
	esac
	printf '%s' "$line"
}

# dc …: docker compose im Verzeichnis deploy/ (liest COMPOSE_FILE und Geheimnisse aus .env)
dc() { (cd "$DEPLOY_DIR" && docker compose "$@"); }

project() { envget COMPOSE_PROJECT_NAME clubforge; }

need_env() { [ -f "$DEPLOY_DIR/.env" ] || die "deploy/.env fehlt (zuerst gen-env.sh bzw. install.sh ausführen)"; }

need_cmd() { for c in "$@"; do command -v "$c" >/dev/null 2>&1 || die "Programm fehlt: $c"; done; }

# Ursprungsadressen der drei Dienste (Produktivmodus: https://host, Testmodus: https://host:port)
app_origin() { envget APP_ORIGIN "https://$(envget PUBLIC_HOST):$(envget APP_PORT 8443)"; }
sync_origin() { envget SYNC_ORIGIN "https://$(envget PUBLIC_HOST):$(envget SYNC_PORT 8444)"; }
login_origin() { envget LOGIN_ORIGIN "https://$(envget PUBLIC_HOST):$(envget LOGIN_PORT 8445)"; }
