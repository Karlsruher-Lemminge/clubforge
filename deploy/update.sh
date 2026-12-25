#!/usr/bin/env bash
# Aktualisiert die Installation auf eine neue Version: Backup, Image ziehen, Betriebsdateien aus dem Image übernehmen,
# Migration, Neustart, Gesundheitsprüfung. Es wird nichts gebaut und kein Git gebraucht.
#
#   deploy/update.sh                    auf die neueste Version (Tag "latest")
#   deploy/update.sh --version 0.3.0    auf eine bestimmte Version
#   deploy/update.sh --rollback         zurück auf die vorige Version (Image und Betriebsdateien)
# Lag eine Migration dazwischen, braucht --rollback eins von beiden, sonst bricht es ab, ohne etwas zu ändern:
#   --downgrade      die Datenbank per alembic downgrade zurücksetzen
#   --with-backup    nur umschalten; danach das Backup von vor dem Update mit deploy/restore.sh einspielen
# Weitere Optionen: --no-backup (nicht empfohlen),
# --announce DAUER (z. B. 10m): vorher ein Wartungsfenster ab jetzt + DAUER anlegen und so lange warten, damit die Apps es
# synchronisieren; nach einem erfolgreichen Update wird es beendet, sonst um 30 Minuten verlängert (deploy/maintenance.sh).
# --announce-window DAUER: Länge des Fensters (Standard 30m).
# Unberührt bleiben .env, caddy/extra/*.caddy, vorhandene Dateien in branding/, die Kartenkacheln (Volume maps-data) und
# das Modell der semantischen Suche (Volume embeddings-model).
# Entwickler-Installation (per Git, ohne CLUBFORGE_VERSION in .env): statt --version gilt --ref TAG|BRANCH|COMMIT;
# das Image wird dann auf dem Server gebaut.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

version="" ref="" rollback=0 backup=1 downgrade=0 with_backup=0 announce="" window=30m maint_id=""
while [ $# -gt 0 ]; do
	case "$1" in
	--version) version="${2:?Version fehlt}"; version="${version#v}"; shift ;;
	--ref) ref="${2:?Version fehlt}"; shift ;;
	--rollback) rollback=1 ;;
	--no-backup) backup=0 ;;
	--downgrade) downgrade=1 ;;
	--with-backup) with_backup=1 ;;
	--announce) announce="${2:?Dauer fehlt (z. B. 10m)}"; shift ;;
	--announce-window) window="${2:?Dauer fehlt (z. B. 45m)}"; shift ;;
	-h | --help) sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
	*) die "Unbekannte Option: $1" ;;
	esac
	shift
done
[ "$downgrade$with_backup" != 11 ] || die "--downgrade und --with-backup schließen sich aus"
[ "$with_backup" = 0 ] || [ "$rollback" = 1 ] || die "--with-backup gilt nur mit --rollback"
minutes() { # minutes <Dauer> <Option>: 10m, 2h oder 10 (Minuten) als Minuten
	[[ "$1" =~ ^([0-9]+)([mh]?)$ ]] || die "Ungültige Dauer für $2: $1 (z. B. 10m oder 1h)"
	if [ "${BASH_REMATCH[2]}" = h ]; then echo $((10#${BASH_REMATCH[1]} * 60)); else echo $((10#${BASH_REMATCH[1]})); fi
}
# Dauern vor allem anderen prüfen (nicht erst nach dem Herunterladen des Images)
if [ -n "$announce" ]; then
	announce_mins="$(minutes "$announce" --announce)"
	window_mins="$(minutes "$window" --announce-window)"
	[ "$window_mins" -gt 0 ] || die "--announce-window muss länger als 0 Minuten sein"
fi
need_env
need_cmd docker
# Nicht beim Rollback: Bricht er ab, soll auch die .env unverändert sein; die alte Version braucht die Ergänzungen nicht
if [ "$rollback" = 0 ]; then
	env_fill_secrets
	env_migrate_zitadel
fi
state="$DEPLOY_DIR/.update-state"
alembic_now() { dc run --rm -T --no-deps migrate alembic current 2>/dev/null | awk '/^[0-9a-z_]+/ {print $1; exit}'; }
semver_re='^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?$'

# Compose ≥ 2.24 ist für compose.public.yaml nötig (!override, !reset)
cv="$(docker compose version --short 2>/dev/null || echo 0)"
[ "$(printf '%s\n2.24.0\n' "${cv#v}" | sort -V | head -n 1)" = "2.24.0" ] || die "Docker Compose $cv ist zu alt (mindestens 2.24 nötig)"

older() { [ "$1" != "$2" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | head -n 1)" = "$1" ]; }

pause() { # im Terminal Zeit zum Abbrechen lassen
	[ -t 0 ] || return 0
	warn "Weiter in 10 Sekunden, Abbruch mit Strg+C …"
	sleep 10
}

# Hinweise nennen Befehle so, wie sie in deploy/ einzugeben sind
restore_cmd() { echo "./restore.sh --identity SCHLÜSSEL ${prev_backup:-<Backup>}"; }

# Vor jeder Änderung aufrufen: Liegt eine Migration dazwischen, startet die alte Version mit dieser Datenbank nicht. Ohne
# Entscheidung bleibt deshalb alles, wie es ist. Ein unbekannter Stand hält nicht auf: Der Rückweg muss auch gehen, wenn
# die Datenbank oder das neue Image nicht antwortet.
db_guard() {
	if waits_for_backup && { [ -z "$prev_backup" ] || [ ! -d "$prev_backup" ]; }; then
		warn "Das Backup fehlt: ${prev_backup:-beim letzten Update wurde keins angelegt}. Ohne Backup startet die alte Version nach dem"
		warn "Umschalten nicht. Nur weitermachen, wenn es ein anderes von vor dem Update gibt (z. B. aus dem Objektspeicher)."
		pause
	fi
	if [ -z "$prev_alembic" ] || [ -z "$now_alembic" ]; then
		warn "Ob das Update die Datenbank verändert hat, lässt sich nicht feststellen. Startet die alte Version danach nicht,"
		warn "das Backup von vor dem Update einspielen (in deploy/): $(restore_cmd)"
		return 0
	fi
	older "$prev_alembic" "$now_alembic" || return 0
	[ "$downgrade$with_backup" = 00 ] || return 0
	warn "Das Update hat die Datenbank verändert ($prev_alembic → $now_alembic), die alte Version startet damit nicht. Zwei Wege (in deploy/):"
	warn "  ./update.sh --rollback --downgrade      Migrationen zurücknehmen, neuere Daten bleiben so weit wie möglich"
	! loses_videos || warn "                                               (Videos im Chat werden dabei endgültig gelöscht)"
	warn "  ./update.sh --rollback --with-backup    umschalten, danach $(restore_cmd)"
	warn "                                               (alles seit dem Backup geht verloren)"
	die "Rollback abgebrochen, nichts verändert"
}

# Vor 0063 (0.8.1) gibt es keine Videos: Das Zurücksetzen löscht sie, kurz danach räumt der Worker auch die Dateien ab.
loses_videos() { [ -n "$prev_alembic" ] && [ -n "$now_alembic" ] && older "$prev_alembic" 0063 && ! older "$now_alembic" 0063; }

warn_videos() {
	local n
	[ "$downgrade" = 1 ] && loses_videos || return 0
	n="$(dc exec -T postgres psql -U postgres -d clubforge -Atc "SELECT count(*) FROM attachment WHERE kind = 'video'" 2>/dev/null </dev/null || true)"
	case "$n" in
	0) return 0 ;;
	'' | *[!0-9]*) warn "Falls es Videos im Chat gibt: Der Rückweg löscht sie endgültig, auch im Objektspeicher." ;;
	*) warn "Videos im Chat: $n. Der Rückweg löscht sie endgültig, auch im Objektspeicher." ;;
	esac
	warn "Ein späteres Update bringt sie nicht zurück, die Nachrichten selbst bleiben."
	pause
}

# waits_for_backup: --with-backup gilt immer, außer die Datenbank steht sicher noch auf dem Stand der alten Version
waits_for_backup() { [ "$with_backup" = 1 ] && { [ -z "$now_alembic" ] || [ "$prev_alembic" != "$now_alembic" ]; }; }

# Vor dem Wechsel aufrufen: Nur das neuere Image kennt die Migrationen, die zurückgenommen werden. Mit dem alten endet
# alembic mit „Can't locate revision“.
downgraded=0
db_downgrade() {
	[ "$downgrade" = 1 ] && [ -n "$prev_alembic" ] && [ "$prev_alembic" != "$now_alembic" ] || return 0
	log "Datenbank auf $prev_alembic zurücksetzen (alembic downgrade) …"
	if dc run --rm -T migrate alembic downgrade "$prev_alembic"; then
		downgraded=1
		return 0
	fi
	# Jede Migration ist eine eigene Transaktion: die schon zurückgenommenen fehlen der laufenden Version jetzt
	warn "Zurücksetzen gescheitert, die Version bleibt. Ein Teil der Migrationen kann schon zurückgenommen sein; bei der neueren"
	warn "Version bleiben und sie wieder einspielen (in deploy/): docker compose run --rm migrate"
	die "Anderer Weg zurück (in deploy/): ./update.sh --rollback --with-backup, danach $(restore_cmd)"
}

# Bei --with-backup nichts starten: Die alte Version käme gegen die neuere Datenbank nicht hoch. Bis zum Einspielen
# laufen die Dienste der neuen weiter; restore.sh hält sie an und startet die alten.
finish_with_backup() {
	waits_for_backup || return 0
	warn "Umgeschaltet, aber noch nicht fertig: Bis zum Einspielen des Backups laufen die Dienste der neueren Version weiter."
	warn "Jetzt ausführen (in deploy/): $(restore_cmd)"
	exit 0
}

restore_if_unknown() { # am Ende noch einmal, der Hinweis vom Anfang ist da längst durchgelaufen
	[ -n "$prev_alembic" ] && [ -n "$now_alembic" ] ||
		warn "Startet die alte Version nicht, das Backup von vor dem Update einspielen (in deploy/): $(restore_cmd)"
}

# Scheitert der Rollback ab dem Umschalten, liegt schon das Skript der alten Version da, und ein zweiter --rollback hilft
# nicht. Deshalb nennt dieser EXIT-Trap die fehlenden Schritte. $switched: leer (nichts getauscht), files
# (beim Übernehmen der Betriebsdateien), env (Dateien vollständig).
switched=""
rollback_steps() {
	local rc=$? list
	[ "$rc" != 0 ] || return 0
	if [ -z "$switched" ]; then
		warn "Abbruch vor dem Umschalten, die Betriebsdateien sind unverändert. Nach der Behebung denselben Befehl noch einmal aufrufen."
		[ "$downgraded" = 0 ] ||
			warn "Die Datenbank ist schon zurückgesetzt. Wer bei der neueren Version bleibt (in deploy/): docker compose run --rm migrate"
		return "$rc"
	fi
	warn "Abbruch nach dem Umschalten (Exit-Code $rc). Ein weiterer --rollback hilft jetzt nicht. Nach der Behebung in deploy/:"
	if image_mode; then
		[ "$switched" != files ] ||
			warn "  docker run --rm --entrypoint tar $pimg:$prev -C /opt/clubforge/deploy --exclude=./branding -cf - . | tar -xpf -"
		[ "$(image_name)" = "$pimg" ] || warn "  in .env eintragen: CLUBFORGE_IMAGE=$pimg"
		[ "$(envget CLUBFORGE_VERSION)" = "$prev" ] || warn "  in .env eintragen: CLUBFORGE_VERSION=$prev"
	else
		warn "  docker tag clubforge:rollback $gitimg"
		! video_on || warn "  docker tag clubforge:rollback-video $gitimg-video"
	fi
	if waits_for_backup; then
		warn "  $(restore_cmd)"
		return "$rc"
	fi
	list="$(code_services 2>/dev/null)" || list="api worker pdfrender powersync caddy"
	warn "  docker compose run --rm --no-deps web"
	warn "  docker compose up -d"
	warn "  docker compose up -d --force-recreate $list"
	restore_if_unknown
	return "$rc"
}

leaves_new_cookie() { # leaves_new_cookie <jetzt> <zurück auf>: Bis 0.7 heißt das Sitzungs-Cookie anders, das neue zählt nicht
	local from="${1#v}" to="${2#v}"
	from="${from%%-*}" to="${to%%-*}"
	[ -n "$from" ] && [ -n "$to" ] && ! older "$from" 0.8.0 && older "$to" 0.8.0
}

warn_web_sessions() { # warn_web_sessions <jetzt> <zurück auf>
	leaves_new_cookie "$1" "$2" || return 0
	warn "Zurück von $1 auf $2: Im Browser müssen sich alle neu anmelden, die seit dem Update dort waren."
	warn "Was dort noch nicht gesendet ist (offline geschrieben), geht dabei verloren. Die Apps auf dem Handy betrifft das nicht."
	# Hier statt beim nächsten Update: Das macht das Skript der alten Version, es kennt diesen Hinweis nicht
	warn "Vor dem nächsten Update auf 0.8 oder neuer im Browser alles senden lassen: Dann passiert dasselbe noch einmal."
	pause
}

# Web-Sitzungen beenden, die seit dem Update benutzt wurden: Ihr Cookie bleibt unter 0.7 im Browser liegen, auch nach dem
# Abmelden, und meldete die Person nach dem nächsten Update wieder an. Läuft noch mit dem Image von 0.8. Zeitpunkt des
# Updates ist das Änderungsdatum von .update-state: Das Update von 0.7 auf 0.8 macht das Skript von 0.7, es schreibt keinen.
end_web_sessions() { # end_web_sessions <jetzt> <zurück auf>
	local n
	leaves_new_cookie "$1" "$2" || return 0
	if n="$(dc run --rm -T --no-deps migrate python -m clubforge.admin end-web-sessions --since "$(date -r "$state" +%s)" 2>/dev/null | tail -n 1)" &&
		[[ "$n" =~ ^[0-9]+$ ]]; then
		log "Web-Sitzungen beendet: $n, benutzt seit $(date -r "$state" '+%Y-%m-%d %H:%M') (Zeitpunkt des Updates)"
	else
		warn "Web-Sitzungen ließen sich nicht beenden. Wer sich unter $2 im Browser abmeldet, kann nach dem nächsten Update wieder"
		warn "angemeldet sein (docs/versionen.md); auf geteilten Geräten dann die Website-Daten löschen."
	fi
}

# Wartung ankündigen (--announce): Fenster ab jetzt + Dauer, so lang wie --announce-window; die Apps zeigen es auch ohne
# Verbindung. Am Ende wird es beendet, wenn das Update geklappt hat (Exit-Code 0), sonst um 30 Minuten verlängert: Die
# Installation ist dann vermutlich noch nicht wieder benutzbar. Ohne die Kommandozeile im laufenden Image (ältere
# Version) geht es ohne.
announce_maintenance() { # announce_maintenance <Text>
	[ -n "$announce" ] || return 0
	if maint_id="$(dc run --rm -T --no-deps migrate python -m clubforge.maintenance add --start "+${announce_mins}m" \
		--end "+$((announce_mins + window_mins))m" --message "$1" 2>/dev/null | tail -n 1)" && [ -n "$maint_id" ]; then
		trap end_maintenance EXIT
		log "Wartung angekündigt ($maint_id); warte $announce_mins Minuten, damit die Apps sie synchronisieren …"
		sleep $((announce_mins * 60))
	else
		maint_id=""
		warn "Wartungsfenster konnte nicht angelegt werden – Update ohne Ankündigung"
	fi
}
end_maintenance() {
	local rc=$?
	[ -n "$maint_id" ] || return 0
	if [ "$rc" = 0 ]; then
		dc run --rm -T --no-deps migrate python -m clubforge.maintenance close "$maint_id" >/dev/null 2>&1 ||
			warn "Wartungsfenster bitte von Hand beenden (in deploy/): ./maintenance.sh close $maint_id"
	elif dc run --rm -T --no-deps migrate python -m clubforge.maintenance extend "$maint_id" --minutes 30 >/dev/null 2>&1; then
		warn "Update nicht abgeschlossen (Exit-Code $rc): Wartungsfenster um 30 Minuten verlängert."
		warn "Nach der Behebung beenden (in deploy/): ./maintenance.sh close $maint_id (oder erneut verlängern: … extend $maint_id)"
	else
		warn "Update nicht abgeschlossen (Exit-Code $rc), das Wartungsfenster ließ sich nicht verlängern."
		warn "Bitte von Hand verlängern oder beenden (in deploy/): ./maintenance.sh extend|close $maint_id"
	fi
	maint_id=""
	return "$rc"
}

# Dienste neu anlegen, die Code aus dem Image oder eingebundene Dateien nutzen. PowerSync liest sync-config.yaml nur beim
# Start, und das Caddyfile hängt als einzelne Datei am alten Inode: `up -d` allein ließe beide mit dem alten Stand laufen,
# neue Sync-Spalten kämen nie an. Immer, auch ohne Änderung (kurzer Neustart). Erst nach der Datenbank aufrufen. Nur
# Dienste, die es hier gibt: ein genannter Dienst mit abgeschaltetem Profil würde sonst gestartet.
code_services() { # die Dienste davon, die es hier gibt, in einer Zeile
	local all s list=""
	all="$(dc config --services)" || return 1
	for s in api worker pdfrender video powersync $(grep '^powersync-' <<<"$all" || true) caddy; do
		if grep -qxF -- "$s" <<<"$all"; then list="$list $s"; fi
	done
	[ -n "$list" ] && echo "${list# }"
}
recreate_services() {
	local list
	list="$(code_services)" || die "Dienste nicht lesbar (docker compose config --services)"
	# shellcheck disable=SC2086 # Dienstnamen, bewusst in Wörter geteilt
	dc up -d --force-recreate $list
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
		local tmp i
		i="$(image_for "$img" "$1")"
		tmp="$(mktemp -d)"
		image_extract_deploy "$i:$1" "$tmp" || { rm -rf "$tmp"; die "Betriebsdateien aus $i:$1 nicht lesbar"; }
		switched="files"
		deploy_sync "$tmp"
		switched="env"
		rm -rf "$tmp"
		# Docker Hub: Name je Version (clubforgeapp ab 0.7.0, cygnusbn davor)
		[ "$i" = "$img" ] || { envset CLUBFORGE_IMAGE "$i"; log "Image jetzt $i"; }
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
		db_guard
		warn_videos
		warn_web_sessions "$cur" "$prev"
		pimg="$(image_for "$img" "$prev")"
		docker image inspect "$pimg:$prev" >/dev/null 2>&1 || docker pull -q "$pimg:$prev" >/dev/null || die "Image $pimg:$prev nicht verfügbar"
		image_verify "$pimg:$prev" "$prev"
		# Versionen ohne Videos haben kein solches Image, dort entfällt der Dienst
		if video_on && { docker image inspect "$pimg:$prev-video" >/dev/null 2>&1 || docker pull -q "$pimg:$prev-video" >/dev/null 2>&1; }; then
			image_verify "$pimg:$prev-video" "$prev"
		fi
		db_downgrade
		# nach dem Downgrade (scheitert es, bleiben alle angemeldet), aber noch mit dem neuen Image
		waits_for_backup || end_web_sessions "$cur" "$prev" # das Backup brächte die Sitzungen ohnehin zurück
		trap rollback_steps EXIT
		switch_to "$prev"
		finish_with_backup
		dc run --rm -T --no-deps web
		dc up -d --remove-orphans
		recreate_services
		"$DEPLOY_DIR/check.sh" --wait 120 --no-dns || { warn "Prüfung meldet Fehler"; restore_if_unknown; }
		exit 0
	fi

	if [ -z "$version" ]; then
		log "Neueste Version ermitteln …"
		limg="$(image_for "$img" 999.0.0)"
		docker pull -q "$limg:latest" >/dev/null || die "$limg:latest nicht abrufbar (Netzwerk, Anmeldung bei der Registry?)"
		version="$(image_version "$limg:latest")"
	fi
	[[ "$version" =~ $semver_re ]] || die "Ungültige Version: ${version:-leer} (erwartet x.y.z)"
	vimg="$(image_for "$img" "$version")"
	docker pull -q "$vimg:$version" >/dev/null || die "Version $version nicht gefunden ($vimg:$version)"
	image_verify "$vimg:$version" "$version"
	if [ "$version" = "$cur" ]; then log "Bereits auf $cur – nichts zu tun"; exit 0; fi
	[ "$(printf '%s\n%s\n' "$cur" "$version" | sort -V | head -n 1)" = "$cur" ] ||
		die "$version ist älter als die installierte Version $cur. Zurück geht es mit --rollback (nur auf den Stand vor dem letzten Update)"

	# Eigenes Image für Videos schon jetzt holen, damit der Neustart nicht darauf wartet
	if video_on; then
		docker pull -q "$vimg:$version-video" >/dev/null || die "Image für Videos nicht gefunden ($vimg:$version-video). Ohne Videos weiter: deploy/videos.sh --remove"
		image_verify "$vimg:$version-video" "$version"
	fi

	log "Aktualisierung: $cur → $version ($vimg)"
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
	recreate_services
	if "$DEPLOY_DIR/check.sh" --wait 300 --no-dns; then
		log "Update abgeschlossen: $version"
	else
		warn "Die Prüfung meldet Fehler. Rückweg (in deploy/): ./update.sh --rollback"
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
	! video_on || dc --profile video build video
	log "Datenbank migrieren …"
	dc run --rm -T migrate
	log "Web-App ausliefern …"
	dc run --rm -T --no-deps web
	log "Dienste neu starten …"
	dc up -d --remove-orphans
	recreate_services
}

if [ "$rollback" = 1 ]; then
	[ -f "$state" ] || die "Kein früherer Stand gespeichert (.update-state fehlt)"
	prev_ref="$(sed -n 's/^prev_ref=//p' "$state")"
	prev_alembic="$(sed -n 's/^prev_alembic=//p' "$state")"
	prev_backup="$(sed -n 's/^backup=//p' "$state")"
	now_alembic="$(alembic_now || true)"
	log "Rollback auf $(git_ describe --tags --always "$prev_ref") (Datenbank vorher: ${prev_alembic:-?}, jetzt: ${now_alembic:-?})"
	db_guard
	warn_videos
	cur="$(cat "$REPO_DIR/VERSION" 2>/dev/null || true)" prev="$(git_ show "$prev_ref:VERSION" 2>/dev/null || true)"
	warn_web_sessions "$cur" "$prev"
	db_downgrade
	waits_for_backup || end_web_sessions "$cur" "$prev"
	trap rollback_steps EXIT
	git_ checkout --detach -q "$prev_ref"
	switched="env"
	if docker image inspect "clubforge:rollback" >/dev/null 2>&1; then docker tag "clubforge:rollback" "$gitimg"; fi
	if video_on && docker image inspect "clubforge:rollback-video" >/dev/null 2>&1; then docker tag "clubforge:rollback-video" "$gitimg-video"; fi
	finish_with_backup
	dc run --rm -T --no-deps web
	recreate_services
	"$DEPLOY_DIR/check.sh" --wait 120 --no-dns || { warn "Prüfung meldet Fehler"; restore_if_unknown; }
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
! video_on || docker tag "$gitimg-video" "clubforge:rollback-video" 2>/dev/null || true

git_ checkout --detach -q "$target"
rebuild
if "$DEPLOY_DIR/check.sh" --wait 300 --no-dns; then
	log "Update abgeschlossen: $(git_ describe --tags --always)"
else
	warn "Die Prüfung meldet Fehler. Rückweg (in deploy/): ./update.sh --rollback"
	exit 1
fi
