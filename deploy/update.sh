#!/usr/bin/env bash
# Aktualisiert die Installation auf eine neue Version (Git-Tag): Backup, Code holen, Images bauen, Migration, Neustart,
# Gesundheitsprüfung. Die Images werden auf diesem Server gebaut (es gibt keine Registry).
#
#   deploy/update.sh                  auf das neueste Tag v* aktualisieren
#   deploy/update.sh --ref v0.3.0     auf ein bestimmtes Tag, einen Branch oder Commit
#   deploy/update.sh --rollback       zurück auf den Stand vor dem letzten Update (Code und Images)
# Weitere Optionen: --no-backup (nicht empfohlen), --downgrade (beim Rollback die Datenbank per alembic downgrade
# zurücksetzen; ohne die Option bleibt sie stehen oder wird aus dem Backup wiederhergestellt, siehe Ausgabe).
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

ref="" rollback=0 backup=1 downgrade=0
while [ $# -gt 0 ]; do
	case "$1" in
	--ref) ref="${2:?Version fehlt}"; shift ;;
	--rollback) rollback=1 ;;
	--no-backup) backup=0 ;;
	--downgrade) downgrade=1 ;;
	-h | --help) sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
	*) die "Unbekannte Option: $1" ;;
	esac
	shift
done
need_env
need_cmd docker git
state="$DEPLOY_DIR/.update-state"
git_() { git -C "$REPO_DIR" "$@"; }
alembic_now() { dc run --rm -T --no-deps migrate alembic current 2>/dev/null | awk '/^[0-9a-z_]+/ {print $1; exit}'; }

# Compose ≥ 2.24 ist für compose.public.yaml nötig (!override)
cv="$(docker compose version --short 2>/dev/null || echo 0)"
[ "$(printf '%s\n2.24.0\n' "${cv#v}" | sort -V | head -n 1)" = "2.24.0" ] || die "Docker Compose $cv ist zu alt (mindestens 2.24 nötig)"

rebuild() { # Images bauen, Webexport erneuern, Dienste neu starten
	log "Images bauen (kann auf kleinen Servern einige Minuten dauern) …"
	dc pull --ignore-buildable -q 2>/dev/null || true
	dc build migrate web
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
	for img in server web; do docker image inspect "clubforge-$img:rollback" >/dev/null 2>&1 && docker tag "clubforge-$img:rollback" "clubforge-$img:spike"; done
	if [ -n "$prev_alembic" ] && [ "$prev_alembic" != "$now_alembic" ]; then
		if [ "$downgrade" = 1 ]; then
			log "Datenbank auf $prev_alembic zurücksetzen (alembic downgrade) …"
			dc run --rm -T migrate alembic downgrade "$prev_alembic"
		else
			warn "Die Datenbank steht auf $now_alembic, der alte Code erwartet $prev_alembic."
			warn "Entweder erneut mit --downgrade aufrufen (Datenbankstand wird per alembic zurückgesetzt) oder das Backup"
			warn "von vor dem Update einspielen: deploy/restore.sh --identity SCHLÜSSEL ${prev_backup:-<Backup>}"
		fi
	fi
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

backup_dir=""
if [ "$backup" = 1 ]; then
	log "Backup vor dem Update …"
	"$DEPLOY_DIR/backup.sh"
	for d in "$(envget BACKUP_DIR /var/backups/clubforge)"/clubforge-*; do [ -d "$d" ] && backup_dir="$d"; done
else
	warn "Ohne Backup – bei Problemen gibt es nur den Rollback des Codes"
fi

{
	echo "prev_ref=$current"
	echo "prev_alembic=$(alembic_now || true)"
	echo "backup=$backup_dir"
} >"$state"
for img in server web; do docker tag "clubforge-$img:spike" "clubforge-$img:rollback" 2>/dev/null || true; done

git_ checkout --detach -q "$target"
rebuild
if "$DEPLOY_DIR/check.sh" --wait 300 --no-dns; then
	log "Update abgeschlossen: $(git_ describe --tags --always)"
else
	warn "Die Prüfung meldet Fehler. Rückweg: deploy/update.sh --rollback"
	exit 1
fi
