#!/usr/bin/env bash
# Dienst eines Plugins als Container neben clubforge (`"service": {"mode": "proxied"}`, docs/plugins/betrieb.md). Zuerst das
# Plugin in Verwaltung › Plugins hochladen und freigeben: Dort stehen danach einmalig Token und Geheimnis, die dieses
# Skript abfragt.
#
#   deploy/plugin.sh add <id> --image <image:tag>       einrichten und starten
#        --allow-host <host>    diesen Host darf der Dienst per https erreichen (mehrfach; ohne kommt er nirgendwohin)
#        --memory 512m          Speichergrenze (Standard 256m)
#   deploy/plugin.sh update <id> [--image …] [--allow-host …] [--no-hosts] [--memory …] [--token]
#        neue Fassung holen und neu starten. --allow-host ersetzt die bisherigen Ziele, --token fragt Token und Geheimnis neu ab
#   deploy/plugin.sh remove <id> [--delete-data]        anhalten und abmelden; die Daten bleiben ohne --delete-data liegen
#   deploy/plugin.sh list                               Dienste mit Zustand, Image und freigegebenen Zielen
#   deploy/plugin.sh start                              alle starten (nach einem eingespielten Backup)
#
# Token und Geheimnis lassen sich statt der Abfrage als CLUBFORGE_TOKEN und CLUBFORGE_SECRET in der Umgebung übergeben.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

usage() { sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'; }

PLUGINS="$DEPLOY_DIR/plugins"
cmd="${1:-}"
case "$cmd" in
add | update | remove) id="${2:-}"; shift 2 2>/dev/null || die "Die ID des Plugins fehlt, z. B.: deploy/plugin.sh $cmd kasse" ;;
list | start) id=""; shift ;;
-h | --help | "") usage; exit 0 ;;
*) die "Unbekannter Befehl: $cmd (add, update, remove, list, start)" ;;
esac
image="" memory="" hosts="" hosts_set=0 ask=0 delete=0
while [ $# -gt 0 ]; do
	case "$1" in
	--image) image="${2:-}"; shift ;;
	--memory) memory="${2:-}"; shift ;;
	--allow-host) hosts="$hosts ${2:-}"; hosts_set=1; shift ;;
	--no-hosts) hosts_set=1 ;;
	--token) ask=1 ;;
	--delete-data) delete=1 ;;
	-h | --help) usage; exit 0 ;;
	*) die "Unbekannte Option: $1" ;;
	esac
	shift || die "Zur letzten Option fehlt der Wert"
done
need_env
need_cmd docker
[ -z "$id" ] || [[ "$id" =~ ^[a-z][a-z0-9-]{1,39}$ ]] || die "'$id' ist keine Plugin-ID (Kleinbuchstaben, Ziffern, Bindestrich)"
[ -z "$image" ] || [[ "$image" =~ ^[A-Za-z0-9][A-Za-z0-9._/:@-]*$ ]] || die "--image '$image' ist kein Name eines Images"
[ -z "$memory" ] || [[ "$memory" =~ ^[0-9]+[mg]$ ]] || die "--memory braucht eine Angabe wie 256m oder 1g"
for h in $hosts; do
	[[ "$h" =~ ^[a-z0-9-]+(\.[a-z0-9-]+)+$ ]] && [[ ! "$h" =~ ^[0-9.]+$ ]] || die "--allow-host '$h': nur ein genauer Name wie api.example.org"
done

proj="$(project)"
installed() { for f in "$PLUGINS"/*/compose.env; do [ -e "$f" ] && basename "$(dirname "$f")"; done; return 0; }
value() { sed -n "s/^$2=//p" "$PLUGINS/$1/compose.env"; }
# pc <id> …: docker compose für das Projekt dieses Plugins. COMPOSE_* aus der Umgebung gelten nur für clubforge
pc() {
	local p="$1" on=()
	shift
	[ -z "$(value "$p" DIENST_HOSTS)" ] || on=(--profile ausgang)
	(cd "$DEPLOY_DIR" && env -u COMPOSE_FILE -u COMPOSE_PROFILES -u COMPOSE_PROJECT_NAME \
		docker compose --env-file "plugins/$p/compose.env" -f plugin-dienst.yaml ${on[@]+"${on[@]}"} "$@")
}

# Netze und Namen für Caddy neu schreiben: aus dem, was unter plugins/ steht
write_override() {
	local files ids f="$DEPLOY_DIR/compose.plugins.yaml" p
	ids="$(installed)"
	files="$(envget COMPOSE_FILE compose.yaml)"
	files="$(printf '%s' "$files" | tr ':' '\n' | grep -vx compose.plugins.yaml | paste -sd: -)"
	if [ -z "$ids" ]; then
		envset COMPOSE_FILE "$files"
		rm -f "$f"
	else
		{
			echo "# Von deploy/plugin.sh geschrieben, nicht von Hand ändern. Caddy hängt im Netz jedes Plugins; unter plugin-<id>"
			echo "# erreicht der Worker über ihn den Dienst."
			echo "services:"
			echo "  caddy:"
			echo "    networks:"
			echo "      default:"
			echo "        aliases:"
			for p in $ids; do echo "          - plugin-$p"; done
			for p in $ids; do printf '      plugin-%s:\n        aliases: [clubforge]\n' "$p"; done
			echo "networks:"
			for p in $ids; do
				# isolated: Auch der Server selbst hat in diesem Netz keine Adresse (Docker ab 28)
				printf '  plugin-%s:\n    internal: true\n    driver_opts:\n      com.docker.network.bridge.gateway_mode_ipv4: isolated\n' "$p"
			done
		} >"$f.neu"
		mv -f "$f.neu" "$f"
		envset COMPOSE_FILE "$files:compose.plugins.yaml"
	fi
	envset CF_PLUGIN_INTERNAL_HOSTS "$(printf '%s' "$ids" | paste -sd, -)"
}
apply() { # clubforge kennt den Dienst danach: Caddy hängt in seinem Netz, API und Worker lassen Webhooks dorthin zu
	write_override
	log "Caddy, API und Worker übernehmen die Änderung (kurze Unterbrechung) …"
	dc up -d --no-build caddy api worker >/dev/null
}

write_conf() { # <id> <image> <speicher> <hosts>
	local dir="$PLUGINS/$1" tag
	tag="$(envget CLUBFORGE_VERSION dev)"
	(
		umask 077
		mkdir -p "$dir"
		cat >"$dir/compose.env.neu" <<EOF
PLUGIN=$1
PROJEKT=$proj-plugin-$1
NETZ=${proj}_plugin-$1
DIENST_IMAGE=$2
DIENST_MEM=$3
DIENST_HOSTS=$4
AUSGANG=${4:+http://ausgang:3128}
CLUBFORGE_IMAGE=$(envget CLUBFORGE_IMAGE clubforge):$tag
CLUBFORGE_URL=$(app_origin)
EOF
	)
	mv -f "$dir/compose.env.neu" "$dir/compose.env"
}

read_token() { # <id>: Zugang abfragen und nur für root lesbar ablegen; übrige Zeilen in dienst.env bleiben
	local f="$PLUGINS/$1/dienst.env" token="${CLUBFORGE_TOKEN:-}" secret="${CLUBFORGE_SECRET:-}"
	if [ -z "$token" ]; then read -r -s -p "Token des Dienstes (cfi_…): " token; echo; fi
	if [ -z "$secret" ]; then read -r -s -p "Geheimnis für Webhooks (whsec_…): " secret; echo; fi
	[[ "$token" =~ ^cfi_[A-Za-z0-9_-]+$ ]] || die "Das Token beginnt mit cfi_ (Verwaltung › Plugins, nach dem Freigeben)"
	[[ "$secret" =~ ^whsec_[A-Za-z0-9_-]+$ ]] || die "Das Geheimnis beginnt mit whsec_ (Verwaltung › Plugins, nach dem Freigeben)"
	(
		umask 077
		mkdir -p "$PLUGINS/$1"
		{
			[ ! -f "$f" ] || grep -vE '^CLUBFORGE_(TOKEN|SECRET)=' "$f" || true
			printf 'CLUBFORGE_TOKEN=%s\nCLUBFORGE_SECRET=%s\n' "$token" "$secret"
		} >"$f.neu"
	)
	mv -f "$f.neu" "$f"
}

start_one() {
	local vol="$proj-plugin-$1_daten"
	docker volume inspect "$vol" >/dev/null 2>&1 ||
		docker volume create --label "com.docker.compose.project=$proj-plugin-$1" --label com.docker.compose.volume=daten "$vol" >/dev/null
	# Ein neues Volume gehört root, der Dienst läuft als 10010
	docker run --rm --network none -v "$vol:/v" "$TOOLS_IMAGE" chown 10010:10010 /v
	pc "$1" up -d --remove-orphans >/dev/null
	# Ohne freigegebene Ziele gehört das Profil nicht mehr dazu, ein früherer Proxy liefe sonst weiter
	[ -n "$(value "$1" DIENST_HOSTS)" ] || pc "$1" --profile ausgang rm -sf ausgang >/dev/null 2>&1 || true
}
running() { # nach kurzer Zeit noch da? Ein Dienst, der sofort abbricht, startet sonst unbemerkt immer neu
	sleep 3
	local cid
	cid="$(pc "$1" ps -q dienst)"
	[ -n "$cid" ] && [ "$(docker inspect -f '{{.State.Status}} {{.RestartCount}}' "$cid")" = "running 0" ]
}
report() {
	if running "$1"; then
		log "Der Dienst von '$1' läuft."
	else
		warn "Der Dienst von '$1' startet nicht richtig. Die letzten Zeilen:"
		pc "$1" logs --no-log-prefix --tail 15 dienst >&2 || true
		return 1
	fi
}
known() { [ -f "$PLUGINS/$id/compose.env" ] || die "'$id' ist nicht eingerichtet (deploy/plugin.sh list)"; }
fetch_image() { # ein örtlich gebautes Image ohne Registry ist in Ordnung
	docker pull -q "$1" >/dev/null 2>&1 || docker image inspect "$1" >/dev/null 2>&1 || die "Das Image $1 lässt sich nicht laden"
}

case "$cmd" in
add)
	[ -n "$image" ] || die "--image fehlt: das Image des Dienstes, z. B. registry.example.org/kasse:1.0.0"
	[ ! -f "$PLUGINS/$id/compose.env" ] || die "'$id' ist schon eingerichtet; ändern mit: deploy/plugin.sh update $id"
	engine="$(docker version --format '{{.Server.Version}}')"
	[ "${engine%%.*}" -ge 28 ] || die "Dafür braucht es Docker ab Version 28, hier läuft $engine: Ältere trennen das Netz nicht vom Server"
	fetch_image "$image"
	read_token "$id"
	write_conf "$id" "$image" "${memory:-256m}" "${hosts# }"
	apply
	start_one "$id"
	report "$id"
	;;
update)
	known
	old="$(value "$id" DIENST_HOSTS)"
	[ "$hosts_set" = 1 ] || hosts="$old"
	image="${image:-$(value "$id" DIENST_IMAGE)}"
	fetch_image "$image"
	[ "$ask" = 0 ] || read_token "$id"
	write_conf "$id" "$image" "${memory:-$(value "$id" DIENST_MEM)}" "${hosts# }"
	start_one "$id"
	report "$id"
	;;
remove)
	known
	pc "$id" --profile ausgang down >/dev/null
	rm -rf -- "${PLUGINS:?}/$id"
	apply
	docker network rm "${proj}_plugin-$id" >/dev/null 2>&1 || true
	if [ "$delete" = 1 ]; then
		docker volume rm "$proj-plugin-${id}_daten" >/dev/null
		log "Dienst von '$id' entfernt, seine Daten sind gelöscht."
	else
		log "Dienst von '$id' entfernt. Seine Daten liegen noch im Volume $proj-plugin-${id}_daten."
	fi
	log "Das Plugin selbst entfernt ihr in Verwaltung › Plugins."
	;;
list)
	[ -n "$(installed)" ] || echo "Kein Plugin hat hier einen eigenen Dienst."
	for p in $(installed); do
		cid="$(pc "$p" ps -aq dienst)"
		state="nicht gestartet"
		[ -z "$cid" ] || state="$(docker inspect -f '{{.State.Status}}' "$cid")"
		h="$(value "$p" DIENST_HOSTS)"
		printf '%s\t%s\t%s\tZiele: %s\n' "$p" "$state" "$(value "$p" DIENST_IMAGE)" "${h:-keine}"
	done
	;;
start)
	[ -n "$(installed)" ] || exit 0
	write_override
	dc up -d --no-build caddy api worker >/dev/null
	rc=0
	for p in $(installed); do start_one "$p"; report "$p" || rc=1; done
	exit "$rc"
	;;
esac
