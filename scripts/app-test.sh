#!/usr/bin/env bash
# Testet eine fertige APK mit den Maestro-Abläufen aus apps/mobile/.maestro auf einem Android-Gerät oder Emulator. Kennt
# nur das Gerät (adb), die APK, den Server und das Zertifikat, damit es auf jedem Rechner und in der CI gleich läuft.
# Anleitung: docs/app-tests.md
#
#   scripts/app-test.sh --apk app.apk --host clubforge.localhost:8443 --ca rootCA.pem --local --mailpit http://…:8025
#
#   --apk DATEI       APK installieren; ohne Angabe wird die schon installierte App getestet
#   --host HOST       Adresse des Vereins, wie man sie in der App eingibt, bei Bedarf mit Port
#   --mailpit URL     Mailpit des Teststacks, von diesem Rechner aus erreichbar: dort liegt der Anmelde-Code
#   --mail ADRESSE    Testperson (Standard: mia.mitglied@example.org)
#   --second HOST     Server des zweiten Vereins für die Abläufe verein-*, dazu --second-mail und --second-mailpit
#   --local           Die Server laufen auf diesem Rechner: Namen und Ports dorthin leiten (nur Emulator)
#   --ca DATEI        CA des Testzertifikats in den Systemspeicher legen (nur Emulator). Die APK bleibt unverändert
#   --device SERIAL   Gerät, wenn mehrere angeschlossen sind (adb devices)
#   --out ORDNER      Screenshots und Protokolle (Standard: reports/app)
#   -e NAME=WERT      weitere Variable für die Abläufe, mehrfach möglich
#   ABLAUF …          Namen ohne .yaml (Standard: kern); „alle“ steht für alle, die mit einem Verein auskommen
#
# Die App wird vor dem ersten Ablauf geleert. Zertifikat und Name im Emulator gelten bis zu dessen Neustart.
set -euo pipefail
[ "${BASH_VERSINFO[0]}" -ge 4 ] || { echo "app-test: braucht bash ab 4 (macOS: brew install bash)" >&2; exit 1; }
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP=org.clubforge.app
die() { echo "app-test: $*" >&2; exit 1; }
apk="" host="" mailpit="" mail=mia.mitglied@example.org ca="" loc=0 second="" second_mail="" second_mailpit="" device="" out="$ROOT/reports/app" vars=() flows=()
while [ $# -gt 0 ]; do
	case "$1" in
	--apk | --host | --mailpit | --mail | --second | --second-mail | --second-mailpit | --ca | --device | --out | -e)
		[ $# -gt 1 ] || die "Wert fehlt für $1"
		case "$1" in
		--apk) apk="$2" ;; --host) host="$2" ;; --mailpit) mailpit="${2%/}" ;; --mail) mail="$2" ;;
		--second) second="$2" ;; --second-mail) second_mail="$2" ;; --second-mailpit) second_mailpit="${2%/}" ;;
		--ca) ca="$2" ;; --device) device="$2" ;; --out) out="$2" ;; -e) vars+=(-e "$2") ;;
		esac
		shift
		;;
	--local) loc=1 ;;
	-h | --help) sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
	-*) die "Unbekannte Option: $1" ;;
	# Erst kern (meldet an), am Schluss, was sich um- oder abmeldet
	alle) flows+=(kern termin-anlegen entwurf kalender chat mitfahrt neuigkeiten suche profil zurueck offline netzabbruch abmelden verwaltung) ;;
	*) flows+=("$1") ;;
	esac
	shift
done
[ ${#flows[@]} -gt 0 ] || flows=(kern)
for f in "${flows[@]}"; do [ -f "$ROOT/apps/mobile/.maestro/$f.yaml" ] || die "Ablauf fehlt: apps/mobile/.maestro/$f.yaml"; done
[ -n "$host" ] || die "--host fehlt"
hosts=("$host")
if [ -n "$second$second_mail$second_mailpit" ]; then
	[ -n "$second" ] && [ -n "$second_mail" ] && [ -n "$second_mailpit" ] ||
		die "--second, --second-mail und --second-mailpit gehören zusammen"
	hosts+=("$second")
	vars+=(-e "CLUB_A=$host" -e "CLUB_B=$second" -e "CLUB_B_MAIL=$second_mail" -e "CLUB_B_MAILPIT=$second_mailpit")
fi
for h in "${hosts[@]}"; do
	[[ "$h" =~ ^[A-Za-z0-9.-]+(:[0-9]+)?$ ]] || die "Adresse ohne https:// und ohne Pfad angeben: $h"
done
[ -n "$mailpit" ] || die "--mailpit fehlt"
[ -z "$apk" ] || [ -f "$apk" ] || die "APK fehlt: $apk"
[ -z "$ca" ] || [ -f "$ca" ] || die "CA fehlt: $ca"
[ -z "${ANDROID_HOME:-}" ] || PATH="$ANDROID_HOME/platform-tools:$PATH"
for c in adb maestro curl python3; do command -v "$c" >/dev/null || die "$c fehlt (docs/app-tests.md)"; done

if [ -z "$device" ]; then
	device="$(adb devices | awk '$2 == "device" {print $1}')"
	[ -n "$device" ] || die "Kein Gerät bereit (adb devices). Emulator starten: scripts/app-emulator.sh"
	[[ "$device" != *$'\n'* ]] || die "Mehrere Geräte, eines mit --device wählen: ${device//$'\n'/ }"
fi
adb_() { adb -s "$device" "$@"; }
for m in "$mailpit" $second_mailpit; do
	curl -fsS -m 10 -o /dev/null "$m/api/v1/info" || die "Mailpit antwortet nicht: $m"
done

# Antwortet der Server? Sein Manifest nennt auch den Port für den Sync, --local braucht beide
ports=()
for h in "${hosts[@]}"; do
	name="${h%%:*}" port=443
	[ "$h" = "$name" ] || port="${h##*:}"
	ctl=(-fsS -m 15)
	[ -z "$ca" ] || ctl+=(--cacert "$ca")
	[ "$loc" = 0 ] || ctl+=(--resolve "$name:$port:127.0.0.1")
	manifest="$(curl "${ctl[@]}" "https://$h/.well-known/clubforge.json")" || die "Server antwortet nicht: https://$h"
	mapfile -t found < <(grep -oE "https://${name//./\\.}:[0-9]+" <<<"$manifest" | grep -oE '[0-9]+$' | sort -u)
	ports+=("$port" "${found[@]}")
done

if [ "$loc" = 1 ] || [ -n "$ca" ]; then
	adb_ root >/dev/null || true
	adb_ wait-for-device
	[ "$(adb_ shell id -u | tr -d '\r')" = 0 ] ||
		die "--local und --ca brauchen Root-Zugriff: Emulator mit System-Image google_apis (nicht google_apis_playstore)"
fi

if [ -n "$ca" ]; then
	hash="$(openssl x509 -in "$ca" -noout -subject_hash_old)"
	adb_ push "$ca" "/data/local/tmp/$hash.0" >/dev/null 2>&1
	# Bis Android 13 zählt /system/etc/security/cacerts, ab 14 der Ordner im APEX. Der wird in den Namensraum von zygote
	# eingeblendet, von dem jede App abstammt; schon laufende Apps sehen das Zertifikat erst nach ihrem Neustart
	adb_ shell "set -e
		new=/data/local/tmp/cf-ca sys=/system/etc/security/cacerts apex=/apex/com.android.conscrypt/cacerts
		rm -rf \$new; mkdir -p \$new
		if [ -d \$apex ]; then cp \$apex/* \$new/; else cp \$sys/* \$new/; fi
		cp /data/local/tmp/$hash.0 \$new/
		grep -q \" \$sys tmpfs\" /proc/mounts || mount -t tmpfs tmpfs \$sys
		cp \$new/* \$sys/; chown root:root \$sys/*; chmod 644 \$sys/*; chcon u:object_r:system_file:s0 \$sys/*
		if [ -d \$apex ]; then
			for p in 1 \$(pidof zygote64) \$(pidof zygote); do nsenter --mount=/proc/\$p/ns/mnt -- mount --bind \$sys \$apex; done
		fi" || die "Zertifikat ließ sich nicht einrichten"
fi

if [ "$loc" = 1 ]; then
	for h in "${hosts[@]}"; do
		adb_ shell "set -e
			new=/data/local/tmp/cf-hosts sys=/system/etc/hosts
			grep -q ' ${h%%:*}\$' \$sys && exit 0
			if ! grep -q \" \$sys \" /proc/mounts; then
				cp \$sys \$new; chmod 644 \$new; chcon u:object_r:system_file:s0 \$new; mount --bind \$new \$sys
			fi
			echo '127.0.0.1 ${h%%:*}' >> \$new" || die "${h%%:*} ließ sich im Emulator nicht eintragen"
	done
fi

if [ -n "$apk" ]; then
	adb_ install -r "$apk" >/dev/null || die "Installation gescheitert. Anders signierte App vorher entfernen: adb uninstall $APP"
fi
adb_ shell pm path "$APP" >/dev/null || die "$APP ist nicht installiert (--apk)"
adb_ shell pm clear "$APP" >/dev/null

mkdir -p "$out"
# Gegenseite für Abläufe, die eine zweite Person oder ein getrenntes Netz brauchen; mit --local läuft das Netz des
# Emulators durch sie hindurch
ctl=(--host "$host" --mailpit "$mailpit")
[ -z "$ca" ] || ctl+=(--ca "$ca")
[ "$loc" = 0 ] || ctl+=(--local --device "$device" --ports "$(printf '%s\n' "${ports[@]}" | sort -u | paste -sd, -)")
python3 "$ROOT/scripts/app-test-control.py" "${ctl[@]}" >"$out/control.port" 2>"$out/control.log" &
control=$!
finish() {
	kill "$control" 2>/dev/null || true
	# Danach wieder direkt, damit die App im Emulator weiter benutzbar bleibt
	[ "$loc" = 0 ] || for p in "${ports[@]}"; do adb_ reverse "tcp:$p" "tcp:$p" >/dev/null || true; done
}
trap finish EXIT
for _ in $(seq 50); do [ -s "$out/control.port" ] || sleep 0.2; done
[ -s "$out/control.port" ] || die "app-test-control.py startet nicht: $out/control.log"
vars+=(-e "STEUERUNG=http://127.0.0.1:$(<"$out/control.port")")

export MAESTRO_CLI_NO_ANALYTICS=1 MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED=true
fail=0
for f in "${flows[@]}"; do
	start=$SECONDS
	if maestro --device "$device" test --test-output-dir "$out/$f" -e "HOST=$host" -e "MAIL=$mail" -e "MAILPIT=$mailpit" \
		"${vars[@]}" "$ROOT/apps/mobile/.maestro/$f.yaml"; then
		echo "OK      $f ($((SECONDS - start)) s)"
	else
		echo "FEHLER  $f ($((SECONDS - start)) s), Screenshots und Protokolle: $out/$f"
		adb_ logcat -d -t 2000 >"$out/$f/logcat.txt" 2>/dev/null || true
		fail=1
		[ "$f" != kern ] || break # ohne Anmeldung scheitern alle weiteren
	fi
done
exit "$fail"
