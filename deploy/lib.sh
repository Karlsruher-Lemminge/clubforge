# shellcheck shell=bash disable=SC2034
# Gemeinsame Hilfen für die Betriebsskripte (wird mit `source` geladen, nicht ausgeführt).
# Die .env wird nie mit `source` gelesen: Compose-Syntax (Anführungszeichen, <>, Kommentare) ist keine Shell-Syntax.

DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$DEPLOY_DIR/.." && pwd)"
RCLONE_IMAGE="rclone/rclone:1.75.2@sha256:2687085f718d3c628f7fdfb77c52a1d344332aed543110bb88088f2c70d43eb5"
TOOLS_IMAGE="busybox:1.37.0@sha256:5b0da975d434fb4475a57a353c505122dffbe8b066b7414a3a4391e20bc41028"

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

# envset <SCHLÜSSEL> <WERT>: setzt den Wert in deploy/.env (ersetzt die letzte Zeile bzw. hängt an), Datei mit 0600
envset() {
	local tmp
	tmp="$(mktemp "$DEPLOY_DIR/.env.XXXXXX")"
	if grep -q "^$1=" "$DEPLOY_DIR/.env"; then
		awk -v k="$1" -v v="$2" 'BEGIN { n = length(k) + 1 } index($0, k "=") == 1 { print k "=" v; next } { print }' "$DEPLOY_DIR/.env" >"$tmp"
	else
		{ cat "$DEPLOY_DIR/.env"; printf '%s=%s\n' "$1" "$2"; } >"$tmp"
	fi
	# atomar: mv ersetzt die Datei in einem Schritt (ein Abbruch hinterlässt nie eine halbe .env); mktemp legt sie mit 0600
	# an, mehr braucht die .env nicht
	chmod 600 "$tmp" && mv -f "$tmp" "$DEPLOY_DIR/.env"
}

# env_fill_secrets: Geheimnisse, die neuere Versionen erwarten, in einer älteren .env ergänzen (zufällig, idempotent)
env_fill_secrets() {
	[ -n "$(envget ZITADEL_MARKER_KEY)" ] ||
		envset ZITADEL_MARKER_KEY "$(head -c 48 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 40)"
}

# Zitadel ist optional (Profil zitadel in COMPOSE_PROFILES, SPEC-anmeldung § 7)
zitadel_on() { case ",$(envget COMPOSE_PROFILES)," in *,zitadel,*) return 0 ;; *) return 1 ;; esac; }
# Dienst `video` (Videos im Chat, deploy/videos.sh) eingerichtet?
video_on() { case ",$(envget COMPOSE_PROFILES)," in *,video,*) return 0 ;; *) return 1 ;; esac; }

# env_migrate_zitadel: Installationen von vor 0.7.0 hatten Zitadel immer. Wer einen Masterkey hat, bekommt das Profil
# (sonst ließe Compose die Dienste liegen) und im Produktivmodus die Anmeldeseite in Caddy. Idempotent.
env_migrate_zitadel() {
	[ -n "$(envget ZITADEL_MASTERKEY)" ] || return 0
	[ -n "$(envget CF_ZITADEL_MIGRATED)" ] && return 0
	local p
	p="$(envget COMPOSE_PROFILES)"
	zitadel_on || envset COMPOSE_PROFILES "${p:+$p,}zitadel"
	[ -z "$(envget LOGIN_HOST)" ] || [ -n "$(envget CF_LOGIN_SITE)" ] || envset CF_LOGIN_SITE zitadel
	# Merker: wer Zitadel danach bewusst abschaltet (Profil entfernt), bekommt es beim nächsten Update nicht zurück
	envset CF_ZITADEL_MIGRATED 1
	log "Zitadel als Profil eingetragen (COMPOSE_PROFILES=$(envget COMPOSE_PROFILES))"
}

# ---- Image-Betrieb (CLUBFORGE_VERSION in .env) und Git-Betrieb (Entwickler: Checkout, Image wird gebaut)
image_mode() { [ -n "$(envget CLUBFORGE_VERSION)" ]; }
image_name() { envget CLUBFORGE_IMAGE docker.io/clubforgeapp/clubforge; }
# image_for <Image> <Version>: Docker Hub liegt ab 0.7.0 unter clubforgeapp/clubforge, bis 0.6.1 unter cygnusbn/clubforge;
# für eine Docker-Hub-Installation der Name, unter dem diese Version liegt (auch beim Rollback). Andere Images unverändert.
image_for() {
	case "$1" in
	docker.io/clubforgeapp/clubforge | clubforgeapp/clubforge | docker.io/cygnusbn/clubforge | cygnusbn/clubforge)
		if [ "$(printf '0.7.0\n%s\n' "$2" | sort -V | head -n 1)" = 0.7.0 ]; then echo docker.io/clubforgeapp/clubforge
		else echo docker.io/cygnusbn/clubforge; fi ;;
	*) echo "$1" ;;
	esac
}
# Installierte Version: Image-Betrieb aus .env, sonst VERSION bzw. Git-Beschreibung
installed_version() {
	if image_mode; then envget CLUBFORGE_VERSION
	elif [ -d "$REPO_DIR/.git" ]; then git -C "$REPO_DIR" describe --tags --always 2>/dev/null || echo unbekannt
	else tr -d '[:space:]' <"$REPO_DIR/VERSION" 2>/dev/null || echo unbekannt; fi
}
# image_verify <Image:Tag> <Version>: Signatur des Release-Workflows prüfen (cosign keyless, Sigstore), wenn cosign
# installiert ist. Ab 0.5.3 ist jedes veröffentlichte Image signiert: Fehlt die Signatur, ist das ein Fehler (sonst
# genügte es, sie in der Registry zu löschen). Ältere Versionen sind unsigniert, dort nur ein Hinweis. Eigene Images
# (anderer CLUBFORGE_IMAGE) prüft das Skript nicht. Bis 0.6.1 signierte das Repo cygnusb/clubforge (vor dem Umzug in die
# Organisation Karlsruher-Lemminge), deshalb gelten beide Identitäten, beide GHCR- und beide Docker-Hub-Namen.
image_verify() {
	local ref="$1" ver="$2" first=0.5.3
	case "$ref" in docker.io/clubforgeapp/clubforge:* | clubforgeapp/clubforge:* | docker.io/cygnusbn/clubforge:* | cygnusbn/clubforge:* | ghcr.io/karlsruher-lemminge/clubforge:* | ghcr.io/cygnusb/clubforge:*) ;; *) return 0 ;; esac
	if ! command -v cosign >/dev/null 2>&1; then
		warn "cosign ist nicht installiert: Signatur von $ref ungeprüft (Installation: https://docs.sigstore.dev/cosign/system_config/installation/)"
		return 0
	fi
	if cosign verify --certificate-oidc-issuer https://token.actions.githubusercontent.com \
		--certificate-identity-regexp '^https://github[.]com/(Karlsruher-Lemminge|cygnusb)/clubforge/[.]github/workflows/release[.]yml@refs/tags/v' \
		"$ref" >/dev/null 2>&1; then
		log "Signatur von $ref geprüft"
	elif [ "$(printf '%s\n%s\n' "$first" "$ver" | sort -V | head -n 1)" = "$first" ]; then
		die "Signatur von $ref fehlt oder ist ungültig – Image nicht verwenden"
	else
		warn "$ref (Version $ver) stammt aus der Zeit vor den Signaturen; ungeprüft"
	fi
}
# image_version <Image:Tag>: Versionsnummer, die im Image steht (/opt/clubforge/deploy/VERSION)
image_version() { docker run --rm --pull=never --entrypoint cat "$1" /opt/clubforge/deploy/VERSION 2>/dev/null | tr -d '[:space:]'; }
# image_extract_deploy <Image:Tag> <Zielverzeichnis>: die Betriebsdateien aus dem Image (kein Git nötig)
image_extract_deploy() {
	local cid
	cid="$(docker create --pull=never "$1")" || return 1
	mkdir -p "$2"
	if docker cp "$cid:/opt/clubforge/deploy/." "$2" >/dev/null; then docker rm -f "$cid" >/dev/null; else docker rm -f "$cid" >/dev/null 2>&1; return 1; fi
}
# copy_missing <Quelle> <Ziel>: kopiert nur Dateien, die im Ziel fehlen (cp -n meldet je nach System Fehler beim Überspringen)
copy_missing() {
	local f
	[ -d "$1" ] || return 0
	(cd "$1" && find . -type f) | while IFS= read -r f; do
		[ -e "$2/$f" ] || { mkdir -p "$(dirname "$2/$f")" && cp -p "$1/$f" "$2/$f"; }
	done
}
# deploy_sync <frisch entpackte Dateien>: übernimmt sie nach deploy/. Nicht angetastet werden .env, .update-state,
# caddy/extra/*.caddy und vorhandene Dateien in branding/ (eigenes Branding); Dateien, die die vorige Version brachte
# und die neue nicht mehr kennt, werden entfernt (Liste in .managed). tar -U legt Dateien neu an statt sie zu überschreiben,
# damit ein laufendes update.sh nicht mitten im Lesen verändert wird.
deploy_sync() {
	local src="$1" old="$DEPLOY_DIR/.managed" f
	( cd "$src" && find . -type f ! -path './branding/*' | sort ) >"$src.list.new"
	if [ -f "$old" ]; then
		while IFS= read -r f; do grep -qxF -- "$f" "$src.list.new" || rm -f -- "${DEPLOY_DIR:?}/$f"; done <"$old"
	fi
	mkdir -p "$DEPLOY_DIR/branding"
	copy_missing "$src/branding" "$DEPLOY_DIR/branding"
	# Ohne -U: GNU tar wollte damit auch vorhandene Ordner löschen und endete mit Fehler. Dateien ersetzt es ohnehin (neue
	# Inode), das laufende update.sh liest also seine alte Fassung zu Ende.
	(cd "$src" && tar -cf - --exclude='./branding' .) | (cd "$DEPLOY_DIR" && tar -xpf -)
	mv "$src.list.new" "$old"
}
