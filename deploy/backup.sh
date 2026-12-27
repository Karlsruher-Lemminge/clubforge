#!/usr/bin/env bash
# Verschlüsseltes Backup: Datenbank clubforge (mit Zitadel auch dessen Datenbank), Schlüsselverzeichnis der API (EdDSA,
# VAPID), mit Zitadel dessen Bootstrap-Daten, .env, Zusatz-Sites und die Dienste von Plugins samt Daten. Alles wird beim Schreiben mit age für den öffentlichen Schlüssel aus
# BACKUP_AGE_RECIPIENT verschlüsselt; es liegen nie Klartextdateien auf der Platte. Der geheime Schlüssel gehört nicht auf
# diesen Server. Optional Kopie in S3-kompatiblen Speicher (rclone), Aufräumen nach BACKUP_KEEP_DAYS (Standard 30).
# Danach verdichtet es den Sync-Speicher (powersync-compact.sh); scheitert das, bleibt das Backup gültig.
# Aufruf: deploy/backup.sh [--no-upload] [--out VERZEICHNIS]      (täglich per systemd-Timer, siehe install.sh)
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

upload=1
out="$(envget BACKUP_DIR /var/backups/clubforge)"
while [ $# -gt 0 ]; do
	case "$1" in
	--no-upload) upload=0 ;;
	--out) out="${2:?Verzeichnis fehlt}"; shift ;;
	-h | --help) sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
	*) die "Unbekannte Option: $1" ;;
	esac
	shift
done

need_env
need_cmd docker age
recipient="$(envget BACKUP_AGE_RECIPIENT)"
[[ "$recipient" == age1* ]] || die "BACKUP_AGE_RECIPIENT fehlt in deploy/.env (öffentlicher age-Schlüssel, beginnt mit age1)"
keep_days="$(envget BACKUP_KEEP_DAYS 30)"
proj="$(project)"

umask 077
mkdir -p "$out"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
dir="$out/clubforge-$stamp"
mkdir "$dir"
cleanup() {
	local rc=$?
	[ $rc -eq 0 ] || { warn "Backup fehlgeschlagen, unvollständiges Verzeichnis wird entfernt: $dir"; rm -rf "$dir"; }
}
trap cleanup EXIT

log "Datenbanken sichern …"
dbs="clubforge" vols="api-keys"
! zitadel_on || { dbs="$dbs zitadel"; vols="$vols zitadel-bootstrap"; }
for db in $dbs; do
	dc exec -T postgres pg_dump -U postgres -Fc --no-unlogged-table-data "$db" | age -r "$recipient" -o "$dir/$db.dump.age"
done
alembic="$(dc exec -T postgres psql -U postgres -d clubforge -Atc 'SELECT version_num FROM alembic_version' 2>/dev/null || true)"

log "Schlüssel und Konfiguration sichern …"
for vol in $vols; do
	docker run --rm -v "${proj}_${vol}:/v:ro" "$TOOLS_IMAGE" tar -C /v -cf - . | age -r "$recipient" -o "$dir/$vol.tar.age"
done
extra=()
for f in "$DEPLOY_DIR"/caddy/extra/*.caddy; do [ -e "$f" ] && extra+=("caddy/extra/$(basename "$f")"); done
# Dienste von Plugins (deploy/plugin.sh): Einrichtung samt Zugang und je ein Volume mit ihren Daten
for f in compose.plugins.yaml plugins; do [ ! -e "$DEPLOY_DIR/$f" ] || extra+=("$f"); done
(cd "$DEPLOY_DIR" && tar -cf - .env branding "${extra[@]}") | age -r "$recipient" -o "$dir/config.tar.age"
# Daten der Plugin-Dienste zuletzt: Ein Dienst, dessen Daten sich nicht oder nur riesig lesen lassen, soll das Backup des
# Vereins nicht verhindern. Gemessen wird die Größe der Dateien, nicht der belegte Platz (Dateien mit Lücken).
plugin_mb="$(envget BACKUP_PLUGIN_MAX_MB 2048)"
plugin_data() {
	docker run --rm --network none -v "$proj-plugin-${1}_daten:/v:ro" "$TOOLS_IMAGE" timeout 900 tar -C /v -cf - . |
		head -c "$((plugin_mb * 1048576 + 1))" | age -r "$recipient" -o "$dir/plugin-$1.tar.age" &&
		[ "$(wc -c <"$dir/plugin-$1.tar.age")" -le "$((plugin_mb * 1048576))" ]
}
missing=()
for f in "$DEPLOY_DIR"/plugins/*/compose.env; do
	[ -e "$f" ] || continue
	p="$(basename "$(dirname "$f")")"
	if ! plugin_data "$p"; then
		rm -f "$dir/plugin-$p.tar.age"
		missing+=("$p")
		warn "Daten des Plugin-Dienstes '$p' nicht gesichert (nicht lesbar oder größer als $plugin_mb MB, BACKUP_PLUGIN_MAX_MB)"
	fi
done

{
	echo "created_utc=$stamp"
	echo "project=$proj"
	echo "alembic_revision=${alembic:-unbekannt}"
	echo "version=$(installed_version)"
	echo "image=$(envget CLUBFORGE_IMAGE)"
	echo "app_host=$(envget APP_HOST "$(envget PUBLIC_HOST)")"
	echo "missing_plugin_data=${missing[*]:-}"
	if command -v sha256sum >/dev/null 2>&1; then (cd "$dir" && sha256sum -- *.age); else (cd "$dir" && shasum -a 256 -- *.age); fi
} >"$dir/MANIFEST.txt"
size="$(du -sh "$dir" | cut -f1)"
log "Backup geschrieben: $dir ($size)"

if [ "$upload" = 1 ] && [ -n "$(envget BACKUP_S3_BUCKET)" ]; then
	log "Kopie in den Objektspeicher hochladen …"
	RCLONE_CONFIG_BK_TYPE=s3
	RCLONE_CONFIG_BK_PROVIDER=Other
	RCLONE_CONFIG_BK_ENDPOINT="$(envget BACKUP_S3_ENDPOINT)"
	RCLONE_CONFIG_BK_REGION="$(envget BACKUP_S3_REGION)"
	RCLONE_CONFIG_BK_ACCESS_KEY_ID="$(envget BACKUP_S3_ACCESS_KEY)"
	RCLONE_CONFIG_BK_SECRET_ACCESS_KEY="$(envget BACKUP_S3_SECRET_KEY)"
	export RCLONE_CONFIG_BK_TYPE RCLONE_CONFIG_BK_PROVIDER RCLONE_CONFIG_BK_ENDPOINT RCLONE_CONFIG_BK_REGION \
		RCLONE_CONFIG_BK_ACCESS_KEY_ID RCLONE_CONFIG_BK_SECRET_ACCESS_KEY
	remote="BK:$(envget BACKUP_S3_BUCKET)/$(envget BACKUP_S3_PREFIX clubforge)"
	rc_env=(-e RCLONE_CONFIG_BK_TYPE -e RCLONE_CONFIG_BK_PROVIDER -e RCLONE_CONFIG_BK_ENDPOINT -e RCLONE_CONFIG_BK_REGION
		-e RCLONE_CONFIG_BK_ACCESS_KEY_ID -e RCLONE_CONFIG_BK_SECRET_ACCESS_KEY)
	docker run --rm "${rc_env[@]}" -v "$dir:/data:ro" "$RCLONE_IMAGE" copy /data "$remote/clubforge-$stamp" ||
		die "Upload fehlgeschlagen (lokales Backup bleibt erhalten)"
	# Aufräumen im Speicher; scheitert das (Zugang ohne Löschrecht), regelt eine Aufbewahrungsregel des Buckets das
	docker run --rm "${rc_env[@]}" "$RCLONE_IMAGE" delete "$remote" --min-age "${keep_days}d" >/dev/null 2>&1 ||
		warn "Alte Backups im Objektspeicher nicht gelöscht (fehlendes Löschrecht? dann Lebenszyklus-Regel am Bucket setzen)"
	docker run --rm "${rc_env[@]}" "$RCLONE_IMAGE" rmdirs "$remote" --leave-root >/dev/null 2>&1 || true
fi

# lokale Rotation
find "$out" -mindepth 1 -maxdepth 1 -type d -name 'clubforge-*' -mtime "+$keep_days" -exec rm -rf {} + 2>/dev/null || true
date -u +%Y-%m-%dT%H:%M:%SZ >"$out/.last-success"

hb="$(envget BACKUP_HEARTBEAT_URL)"
if [ -n "$hb" ]; then curl -fsS -m 15 -o /dev/null "$hb" || warn "Herzschlag-Adresse nicht erreichbar"; fi
log "Backup fertig"

# Wartung, die täglich laufen soll: hier, damit bestehende Installationen keinen neuen Timer brauchen (update.sh läuft
# ohne root). Fehler nur melden, das Backup ist geschrieben.
"$DEPLOY_DIR/powersync-compact.sh" || warn "PowerSync-Speicher nicht verdichtet (deploy/powersync-compact.sh von Hand prüfen)"
