#!/usr/bin/env bash
# Stellt ein Backup von deploy/backup.sh wieder her oder prüft es.
#
#   deploy/restore.sh --identity SCHLÜSSEL.txt --verify  [BACKUP-VERZEICHNIS]
#       Restore-Test: entschlüsselt, spielt beide Datenbanken in einen Wegwerf-Postgres-Container ein und zeigt
#       Kennzahlen. Der laufende Betrieb wird nicht berührt.
#   deploy/restore.sh --identity SCHLÜSSEL.txt [--yes] [BACKUP-VERZEICHNIS]
#       Echte Wiederherstellung: ERSETZT Datenbanken und Schlüsselverzeichnisse dieses Servers. Fehlt deploy/.env
#       (neuer Server), wird sie zuerst aus dem Backup geholt.
#
# SCHLÜSSEL.txt ist der geheime age-Schlüssel aus dem Passwortmanager des Vereins (Zeile AGE-SECRET-KEY-1…).
# Ohne BACKUP-VERZEICHNIS gilt das neueste in BACKUP_DIR (Standard /var/backups/clubforge).
# Backups aus dem Objektspeicher zuerst herunterladen (z. B. rclone copy), das Verzeichnis enthält *.age und MANIFEST.txt.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

identity="" verify=0 yes=0 backup=""
while [ $# -gt 0 ]; do
	case "$1" in
	--identity) identity="${2:?Schlüsseldatei fehlt}"; shift ;;
	--verify) verify=1 ;;
	--yes) yes=1 ;;
	-h | --help) sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
	-*) die "Unbekannte Option: $1" ;;
	*) backup="$1" ;;
	esac
	shift
done
# ohne Angabe: das neueste Backup (wie update.sh es findet)
if [ -z "$backup" ]; then
	for d in "$(envget BACKUP_DIR /var/backups/clubforge)"/clubforge-*; do [ -d "$d" ] && backup="$d"; done
	[ -z "$backup" ] || log "Neuestes Backup: $backup"
fi
[ -n "$backup" ] && [ -d "$backup" ] || die "Backup-Verzeichnis angeben (clubforge-<Zeitstempel>/)"
[ -r "$identity" ] || die "--identity SCHLÜSSELDATEI fehlt oder ist nicht lesbar"
need_cmd docker age
for f in clubforge.dump.age api-keys.tar.age config.tar.age; do
	[ -f "$backup/$f" ] || die "Im Backup fehlt $f"
done
# Zitadel ist optional (ab 0.7.0): Datenbank und Bootstrap-Daten nur, wenn das Backup sie enthält
dbs="clubforge" vols="api-keys"
if [ -f "$backup/zitadel.dump.age" ]; then
	[ -f "$backup/zitadel-bootstrap.tar.age" ] || die "Im Backup fehlt zitadel-bootstrap.tar.age"
	dbs="$dbs zitadel" vols="$vols zitadel-bootstrap"
fi
dec() { age -d -i "$identity" "$backup/$1"; }
# Schlüssel früh prüfen (ein Fehlgriff soll vor Änderungen auffallen)
dec config.tar.age | tar -tf - >/dev/null || die "Entschlüsseln fehlgeschlagen: falscher Schlüssel?"
[ -f "$backup/MANIFEST.txt" ] && sed 's/^/  /' "$backup/MANIFEST.txt" | grep -v '\.age$' || true

wait_pg() { # wait_pg <Befehl…>: wartet bis Postgres antwortet
	for _ in $(seq 1 60); do "$@" pg_isready -U postgres -q 2>/dev/null && return 0; sleep 2; done
	die "Postgres wird nicht bereit"
}
# ensure_zitadel_role <Befehl…>: Die Datenbank zitadel gehört der Rolle zitadel (prepare.sh); ohne sie scheitert pg_restore.
# Das Passwort setzt der Dienst prepare beim nächsten Start.
ensure_zitadel_role() {
	"$@" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -q -c \
		"DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'zitadel') THEN CREATE ROLE zitadel LOGIN; END IF; END \$\$"
}

if [ "$verify" = 1 ]; then
	image="$(sed -n 's/^[[:space:]]*image:[[:space:]]*\(paradedb\/[^[:space:]]*\).*/\1/p' "$DEPLOY_DIR/compose.yaml" | head -n 1)"
	[ -n "$image" ] || die "Postgres-Image nicht in compose.yaml gefunden"
	name="clubforge-restoretest-$$"
	pw="verify-$RANDOM$RANDOM"
	log "Wegwerf-Postgres starten ($image) …"
	docker run -d --rm --name "$name" -e POSTGRES_PASSWORD="$pw" \
		-e CF_OWNER_PASSWORD=x -e CF_API_PASSWORD=x -e CF_WORKER_PASSWORD=x -e CF_POWERSYNC_PASSWORD=x -e PS_STORAGE_PASSWORD=x \
		-v "$DEPLOY_DIR/postgres/initdb/01-roles-databases.sh:/docker-entrypoint-initdb.d/50-clubforge.sh:ro" \
		"$image" -c wal_level=logical >/dev/null
	trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT
	# der Init-Lauf startet den Server zweimal; erst warten, bis die Init-Skripte durch sind
	for _ in $(seq 1 90); do docker logs "$name" 2>&1 | grep -q "PostgreSQL init process complete" && break; sleep 2; done
	wait_pg docker exec "$name"
	[ "$dbs" = clubforge ] || ensure_zitadel_role docker exec "$name"
	for db in $dbs; do
		log "Datenbank $db einspielen …"
		dec "$db.dump.age" | docker exec -i "$name" pg_restore -U postgres -C --clean --if-exists --exit-on-error -d postgres
	done
	q() { docker exec "$name" psql -U postgres -d "$1" -Atc "$2"; }
	echo
	echo "Restore-Test bestanden. Kennzahlen:"
	echo "  Datenbankversion (alembic):  $(q clubforge 'SELECT version_num FROM alembic_version')"
	echo "  Mitglieder:                  $(q clubforge 'SELECT count(*) FROM member')"
	echo "  Vereinsadmins:               $(q clubforge 'SELECT count(*) FROM member WHERE is_club_admin')"
	echo "  Gruppen:                     $(q clubforge 'SELECT count(*) FROM rudel')"
	echo "  Termine:                     $(q clubforge 'SELECT count(*) FROM event')"
	echo "  Nachrichten:                 $(q clubforge 'SELECT count(*) FROM message')"
	[ "$dbs" = clubforge ] || echo "  Zitadel-Nutzer (Projektionen): $(q zitadel "SELECT count(*) FROM projections.users14" 2>/dev/null || echo 'Tabellenname weicht ab, Zitadel-Datenbank ist trotzdem eingespielt')"
	echo "  Schlüsselverzeichnis:        $(dec api-keys.tar.age | tar -tf - | grep -vc '/$') Dateien"
	exit 0
fi

# ---- echte Wiederherstellung
if [ ! -f "$DEPLOY_DIR/.env" ]; then
	log "Keine deploy/.env vorhanden: wird aus dem Backup geholt"
	(umask 077 && dec config.tar.age | tar -C "$DEPLOY_DIR" -xf -)
	[ -f "$DEPLOY_DIR/.env" ] || die "Die .env fehlt im Backup"
	# install.sh --restore setzt die gewählte Version (das Image und die Betriebsdateien dazu liegen schon da)
	if [ -n "${CLUBFORGE_VERSION:-}" ]; then
		envset CLUBFORGE_IMAGE "${CLUBFORGE_IMAGE:-docker.io/clubforgeapp/clubforge}"
		envset CLUBFORGE_VERSION "$CLUBFORGE_VERSION"
		case "$(envget COMPOSE_FILE)" in *compose.registry.yaml*) ;; *) envset COMPOSE_FILE "$(envget COMPOSE_FILE compose.yaml:compose.public.yaml):compose.registry.yaml" ;; esac
	fi
fi
proj="$(project)"
if [ "$yes" != 1 ]; then
	echo "ACHTUNG: Die Datenbanken und Schlüssel des Projekts '$proj' auf diesem Server werden durch den Stand von"
	echo "  $backup"
	echo "ersetzt. Nachrichten und Änderungen seit diesem Backup gehen verloren."
	read -r -p "Zum Fortfahren 'ja' eingeben: " answer
	[ "$answer" = ja ] || die "Abgebrochen"
fi

log "Dienste anhalten (außer Postgres) …"
dc stop >/dev/null 2>&1 || true
dc up -d postgres
wait_pg dc exec -T postgres

log "Datenbanken zurückspielen …"
[ "$dbs" = clubforge ] || ensure_zitadel_role dc exec -T postgres
for db in $dbs; do
	dec "$db.dump.age" | dc exec -T postgres pg_restore -U postgres -C --clean --if-exists --exit-on-error -d postgres
done
# PowerSync baut seinen Bucket-Speicher aus der wiederhergestellten Datenbank neu auf
dc exec -T postgres psql -U postgres -d postgres -v ON_ERROR_STOP=1 -q \
	-c "DROP DATABASE IF EXISTS powersync_storage WITH (FORCE)" -c "CREATE DATABASE powersync_storage OWNER ps_storage"

log "Schlüsselverzeichnisse zurückspielen …"
for vol in $vols; do
	name="${proj}_${vol}"
	docker volume inspect "$name" >/dev/null 2>&1 ||
		docker volume create --label "com.docker.compose.project=$proj" --label "com.docker.compose.volume=$vol" "$name" >/dev/null
	dec "$vol.tar.age" | docker run --rm -i -v "$name:/v" "$TOOLS_IMAGE" \
		sh -c 'find /v -mindepth 1 -delete && tar -C /v -xpf -'
done

# Daten der Plugin-Dienste; ihre Einrichtung kam mit config.tar.age
for f in "$DEPLOY_DIR"/plugins/*/compose.env; do
	[ -e "$f" ] || continue
	p="$(basename "$(dirname "$f")")" name="$proj-plugin-$(basename "$(dirname "$f")")_daten"
	[ -f "$backup/plugin-$p.tar.age" ] || { warn "Zum Dienst von '$p' enthält das Backup keine Daten"; continue; }
	docker ps -q --filter "volume=$name" | xargs -r docker stop >/dev/null
	docker volume inspect "$name" >/dev/null 2>&1 ||
		docker volume create --label "com.docker.compose.project=$proj-plugin-$p" --label com.docker.compose.volume=daten "$name" >/dev/null
	dec "plugin-$p.tar.age" | docker run --rm -i --network none -v "$name:/v" "$TOOLS_IMAGE" \
		sh -c 'find /v -mindepth 1 -delete && tar -C /v -xpf -'
done

log "Dienste starten …"
dc up -d
"$DEPLOY_DIR/plugin.sh" start || warn "Nicht alle Dienste von Plugins laufen (deploy/plugin.sh list)"
cat <<EOF

Wiederherstellung abgeschlossen. PowerSync verarbeitet die Daten neu; je nach Größe dauert es einige Minuten, bis die
Geräte wieder synchronisieren. Darauf wartet: deploy/check.sh --wait 600
Falls der Code eine neuere Version hat als das Backup (alembic_revision in MANIFEST.txt):
  docker compose run --rm migrate      (in deploy/)
EOF
