#!/usr/bin/env bash
# Aktualisiert die Installation auf eine neue Version: Backup, Image ziehen, Betriebsdateien aus dem Image übernehmen,
# Migration, Neustart, Gesundheitsprüfung. Es wird nichts gebaut und kein Git gebraucht.
#
#   deploy/update.sh                    auf die neueste Version (Tag "latest")
#   deploy/update.sh --version 0.3.0    auf eine bestimmte Version
#   deploy/update.sh --rollback         zurück auf die vorige Version (Image und Betriebsdateien)
# Weitere Optionen: --no-backup (nicht empfohlen), --downgrade (beim Rollback die Datenbank per alembic downgrade
# zurücksetzen; ohne die Option bleibt sie stehen oder wird aus dem Backup wiederhergestellt, siehe Ausgabe),
# --announce DAUER (z. B. 10m): vorher ein Wartungsfenster ab jetzt + DAUER anlegen und so lange warten, damit die Apps es
# synchronisieren; am Ende wird es beendet (deploy/maintenance.sh).
# Unberührt bleiben .env, caddy/extra/*.caddy, vorhandene Dateien in branding/ und die Kartenkacheln (Volume maps-data).
# Entwickler-Installation (per Git, ohne CLUBFORGE_VERSION in .env): statt --version gilt --ref TAG|BRANCH|COMMIT;
# das Image wird dann auf dem Server gebaut.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

version="" ref="" rollback=0 backup=1 downgrade=0 announce="" maint_id=""
while [ $# -gt 0 ]; do
	case "$1" in
	--version) version="${2:?Version fehlt}"; version="${version#v}"; shift ;;
	--ref) ref="${2:?Version fehlt}"; shift ;;
	--rollback) rollback=1 ;;
	--no-backup) backup=0 ;;
	--downgrade) downgrade=1 ;;
	--announce) announce="${2:?Dauer fehlt (z. B. 10m)}"; shift ;;
	-h | --help) sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
	*) die "Unbekannte Option: $1" ;;
	esac
	shift
done
need_env
need_cmd docker
state="$DEPLOY_DIR/.update-state"
alembic_now() { dc run --rm -T --no-deps migrate alembic current 2>/dev/null | awk '/^[0-9a-z_]+/ {print $1; exit}'; }
semver_re='^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?$'

# Compose ≥ 2.24 ist für compose.public.yaml nötig (!override, !reset)
cv="$(docker compose version --short 2>/dev/null || echo 0)"
[ "$(printf '%s\n2.24.0\n' "${cv#v}" | sort -V | head -n 1)" = "2.24.0" ] || die "Docker Compose $cv ist zu alt (mindestens 2.24 nötig)"

db_hint() { # db_hint <alembic vorher> <alembic jetzt> <Backup>
	if [ -n "$1" ] && [ "$1" != "$2" ]; then
		if [ "$downgrade" = 1 ]; then
			log "Datenbank auf $1 zurücksetzen (alembic downgrade) …"
			dc run --rm -T migrate alembic downgrade "$1"
		else
			warn "Die Datenbank steht auf ${2:-?}, die alte Version erwartet $1."
			warn "Entweder erneut mit --downgrade aufrufen (Datenbankstand wird per alembic zurückgesetzt) oder das Backup"
			warn "von vor dem Update einspielen: deploy/restore.sh --identity SCHLÜSSEL ${3:-<Backup>}"
		fi
	fi
}

# Wartung ankündigen (--announce): Fenster ab jetzt + Dauer, 30 Minuten lang; die Apps zeigen es auch ohne Verbindung.
# Am Ende (auch bei Fehlern) wird es beendet. Ohne die Kommandozeile im laufenden Image (ältere Version) geht es ohne.
announce_maintenance() { # announce_maintenance <Text>
	[ -n "$announce" ] || return 0
	[[ "$announce" =~ ^([0-9]+)([mh]?)$ ]] || die "Ungültige Dauer für --announce: $announce (z. B. 10m oder 1h)"
	local mins="${BASH_REMATCH[1]}"
	[ "${BASH_REMATCH[2]}" = h ] && mins=$((mins * 60))
	if maint_id="$(dc run --rm -T --no-deps migrate python -m clubforge.maintenance add --start "+${mins}m" \
		--end "+$((mins + 30))m" --message "$1" 2>/dev/null | tail -n 1)" && [ -n "$maint_id" ]; then
		trap end_maintenance EXIT
		log "Wartung angekündigt ($maint_id); warte $mins Minuten, damit die Apps sie synchronisieren …"
		sleep $((mins * 60))
	else
		maint_id=""
		warn "Wartungsfenster konnte nicht angelegt werden – Update ohne Ankündigung"
	fi
}
end_maintenance() {
	[ -n "$maint_id" ] || return 0
	dc run --rm -T --no-deps migrate python -m clubforge.maintenance close "$maint_id" >/dev/null 2>&1 ||
		warn "Wartungsfenster bitte von Hand beenden: deploy/maintenance.sh close $maint_id"
	maint_id=""
}

make_backup() { # setzt $backup_dir
	backup_dir=""
	if [ "$backup" = 1 ]; then
		log "Backup vor dem Update …"
		"$DEPLOY_DIR/backup.sh"
		for d in "$(envget BACKUP_DIR /var/backups/clubforge)"/clubforge-*; do [ -d "$d" ] && backup_dir="$d"; done
	else
		warn "Ohne Backup – bei Problemen gibt es nur den Rollback der Version"
	fi
}

# ------------------------------------------------------------------------------------------------ Image-Betrieb
if image_mode; then
	[ -z "$ref" ] || die "--ref gilt nur für Installationen per Git. Hier: --version X.Y.Z"
	img="$(image_name)"
	cur="$(envget CLUBFORGE_VERSION)"
	[ -n "$img" ] || die "CLUBFORGE_IMAGE fehlt in .env"

	# switch_to <Version>: Betriebsdateien aus dem Image übernehmen und die Version in .env umstellen
	switch_to() {
		local tmp
		tmp="$(mktemp -d)"
		image_extract_deploy "$img:$1" "$tmp" || { rm -rf "$tmp"; die "Betriebsdateien aus $img:$1 nicht lesbar"; }
		deploy_sync "$tmp"
		rm -rf "$tmp"
		envset CLUBFORGE_VERSION "$1"
		case "$(envget COMPOSE_FILE)" in
		*compose.public.yaml*) case "$(envget COMPOSE_FILE)" in *compose.registry.yaml*) ;; *) envset COMPOSE_FILE "$(envget COMPOSE_FILE):compose.registry.yaml" ;; esac ;;
		esac
	}

	if [ "$rollback" = 1 ]; then
		[ -f "$state" ] || die "Kein früherer Stand gespeichert (.update-state fehlt)"
		prev="$(sed -n 's/^prev_version=//p' "$state")"
		prev_alembic="$(sed -n 's/^prev_alembic=//p' "$state")"
		prev_backup="$(sed -n 's/^backup=//p' "$state")"
		[ -n "$prev" ] || die "Im gespeicherten Stand fehlt die vorige Version"
		now_alembic="$(alembic_now || true)"
		log "Rollback auf $prev (Datenbank vorher: ${prev_alembic:-?}, jetzt: ${now_alembic:-?})"
		docker image inspect "$img:$prev" >/dev/null 2>&1 || docker pull -q "$img:$prev" >/dev/null || die "Image $img:$prev nicht verfügbar"
		switch_to "$prev"
		db_hint "$prev_alembic" "$now_alembic" "$prev_backup"
		dc run --rm -T --no-deps web
		dc up -d --remove-orphans
		dc up -d --force-recreate api worker pdfrender caddy
		"$DEPLOY_DIR/check.sh" --wait 120 --no-dns || warn "Prüfung meldet Fehler"
		exit 0
	fi

	if [ -z "$version" ]; then
		log "Neueste Version ermitteln …"
		docker pull -q "$img:latest" >/dev/null || die "$img:latest nicht abrufbar (Netzwerk, Anmeldung bei der Registry?)"
		version="$(image_version "$img:latest")"
	fi
	[[ "$version" =~ $semver_re ]] || die "Ungültige Version: ${version:-leer} (erwartet x.y.z)"
	docker pull -q "$img:$version" >/dev/null || die "Version $version nicht gefunden ($img:$version)"
	if [ "$version" = "$cur" ]; then log "Bereits auf $cur – nichts zu tun"; exit 0; fi
	[ "$(printf '%s\n%s\n' "$cur" "$version" | sort -V | head -n 1)" = "$cur" ] ||
		die "$version ist älter als die installierte Version $cur. Zurück geht es mit --rollback (nur auf den Stand vor dem letzten Update)"

	log "Aktualisierung: $cur → $version ($img)"
	announce_maintenance "Update auf Version $version"
	make_backup
	{
		echo "prev_version=$cur"
		echo "prev_alembic=$(alembic_now || true)"
		echo "backup=$backup_dir"
	} >"$state"

	switch_to "$version"
	log "Datenbank migrieren …"
	dc run --rm -T migrate
	log "Web-App ausliefern …"
	dc run --rm -T --no-deps web
	log "Dienste neu starten …"
	dc up -d --remove-orphans
	dc up -d --force-recreate api worker
	if "$DEPLOY_DIR/check.sh" --wait 300 --no-dns; then
		log "Update abgeschlossen: $version"
	else
		warn "Die Prüfung meldet Fehler. Rückweg: deploy/update.sh --rollback"
		exit 1
	fi
	exit 0
fi

# ------------------------------------------------------------------------------------------------ Git-Betrieb (Entwickler)
[ -z "$version" ] || die "--version gilt nur für Installationen mit fertigem Image. Hier: --ref TAG"
need_cmd git
git_() { git -C "$REPO_DIR" "$@"; }
gitimg="$(envget CLUBFORGE_IMAGE clubforge):$(envget CLUBFORGE_VERSION dev)"

rebuild() { # Image bauen, Webexport erneuern, Dienste neu starten
	log "Image bauen (kann auf kleinen Servern einige Minuten dauern) …"
	dc pull --ignore-buildable -q 2>/dev/null || true
	dc build migrate
	log "Datenbank migrieren …"
	dc run --rm -T migrate
	log "Web-App ausliefern …"
	dc run --rm -T --no-deps web
	log "Dienste neu starten …"
	dc up -d --remove-orphans
	dc up -d --force-recreate api worker
}

if [ "$rollback" = 1 ]; then
	[ -f "$state" ] || die "Kein früherer Stand gespeichert (.update-state fehlt)"
	prev_ref="$(sed -n 's/^prev_ref=//p' "$state")"
	prev_alembic="$(sed -n 's/^prev_alembic=//p' "$state")"
	prev_backup="$(sed -n 's/^backup=//p' "$state")"
	now_alembic="$(alembic_now || true)"
	log "Rollback auf $(git_ describe --tags --always "$prev_ref") (Datenbank vorher: ${prev_alembic:-?}, jetzt: ${now_alembic:-?})"
	git_ checkout --detach -q "$prev_ref"
	if docker image inspect "clubforge:rollback" >/dev/null 2>&1; then docker tag "clubforge:rollback" "$gitimg"; fi
	db_hint "$prev_alembic" "$now_alembic" "$prev_backup"
	dc run --rm -T --no-deps web
	dc up -d --force-recreate api worker caddy
	"$DEPLOY_DIR/check.sh" --wait 120 --no-dns || warn "Prüfung meldet Fehler"
	exit 0
fi

if ! git_ diff --quiet || ! git_ diff --cached --quiet; then die "Im Checkout $REPO_DIR gibt es lokale Änderungen: erst sichern oder zurücksetzen"; fi
log "Neue Versionen holen …"
git_ fetch --tags --prune -q origin
if [ -z "$ref" ]; then
	ref="$(git_ tag --list 'v*' --sort=-v:refname | head -n 1)"
	[ -n "$ref" ] || die "Keine Versions-Tags (v*) im Repository. Mit --ref main (oder einem Commit) aufrufen."
fi
git_ rev-parse --verify -q "$ref^{commit}" >/dev/null || git_ rev-parse --verify -q "origin/$ref^{commit}" >/dev/null || die "Version nicht gefunden: $ref"
target="$(git_ rev-parse --verify -q "$ref^{commit}" || git_ rev-parse "origin/$ref^{commit}")"
current="$(git_ rev-parse HEAD)"
if [ "$target" = "$current" ]; then log "Bereits auf $(git_ describe --tags --always) – nichts zu tun"; exit 0; fi

log "Aktualisierung: $(git_ describe --tags --always) → $ref"
git_ log --oneline --no-decorate -n 20 "$current..$target" | sed 's/^/    /' || true

announce_maintenance "Update auf $ref"
make_backup
{
	echo "prev_ref=$current"
	echo "prev_alembic=$(alembic_now || true)"
	echo "backup=$backup_dir"
} >"$state"
docker tag "$gitimg" "clubforge:rollback" 2>/dev/null || true

git_ checkout --detach -q "$target"
rebuild
if "$DEPLOY_DIR/check.sh" --wait 300 --no-dns; then
	log "Update abgeschlossen: $(git_ describe --tags --always)"
else
	warn "Die Prüfung meldet Fehler. Rückweg: deploy/update.sh --rollback"
	exit 1
fi
