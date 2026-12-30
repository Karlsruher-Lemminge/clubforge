#!/usr/bin/env bash
# Startet einen Android-Emulator ohne Fenster und wartet, bis er bereit ist. Für Linux mit KVM, auch in WSL2, und macOS mit
# Apple-Chip. Danach scripts/app-test.sh. Unter Windows den Emulator aus Android Studio nehmen (docs/app-tests.md).
#
#   scripts/app-emulator.sh [--api 34] [--tablet]   starten; das virtuelle Gerät clubforge-<api>[-tablet] entsteht beim
#                                                   ersten Mal (Pixel 6 oder Pixel Tablet, quer)
#   scripts/app-emulator.sh --stop                  beenden
#
# Braucht ANDROID_HOME mit platform-tools, emulator und dem System-Image google_apis: Es erlaubt Root-Zugriff, ohne den
# app-test.sh kein Testzertifikat einrichten kann. google_apis_playstore erlaubt ihn nicht.
set -euo pipefail
die() { echo "app-emulator: $*" >&2; exit 1; }
api=34 stop=0 kind="" profile=pixel_6
while [ $# -gt 0 ]; do
	case "$1" in
	--api) api="${2:?API-Level fehlt}"; shift ;;
	--tablet) kind=-tablet profile=pixel_tablet ;;
	--stop) stop=1 ;;
	-h | --help) sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
	*) die "Unbekannte Option: $1" ;;
	esac
	shift
done
[[ "$api" =~ ^[0-9]+$ ]] || die "Ungültiges API-Level: $api"
[ -n "${ANDROID_HOME:-}" ] || die "ANDROID_HOME ist nicht gesetzt (docs/app-tests.md)"
export PATH="$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"
# Fester Ordner: avdmanager folgt sonst XDG_CONFIG_HOME (auf GitHub gesetzt), der Emulator sucht aber unter ~/.android
export ANDROID_AVD_HOME="${ANDROID_AVD_HOME:-$HOME/.android/avd}"
mkdir -p "$ANDROID_AVD_HOME"
# Fester Port: So trifft --stop nur diesen Emulator, nie ein angeschlossenes Handy
port=5580 serial=emulator-5580 avd="clubforge-$api$kind"

if [ "$stop" = 1 ]; then
	adb -s "$serial" emu kill >/dev/null 2>&1 || die "Kein Emulator auf $serial"
	exit 0
fi
case "$(uname -s)-$(uname -m)" in
Linux-x86_64)
	abi=x86_64 gpu=swiftshader_indirect # CI-Runner und WSL haben keine GPU
	[ -r /dev/kvm ] && [ -w /dev/kvm ] || die "Kein Zugriff auf /dev/kvm: sudo usermod -aG kvm \$USER, danach neu anmelden"
	;;
Darwin-arm64) abi=arm64-v8a gpu=auto ;;
*) die "Nur für Linux (x86_64) und macOS (Apple-Chip). Sonst den Emulator aus Android Studio nehmen (docs/app-tests.md)" ;;
esac
! grep -q "^$serial" <<<"$(adb devices)" || die "$serial läuft schon (beenden: scripts/app-emulator.sh --stop)"

image="system-images;android-$api;google_apis;$abi"
[ -d "$ANDROID_HOME/${image//;//}" ] || die "System-Image fehlt: sdkmanager \"$image\""
grep -qx "$avd" <<<"$(emulator -list-avds)" || echo no | avdmanager create avd -n "$avd" -k "$image" -d "$profile" >/dev/null

log="${TMPDIR:-/tmp}/$avd.log"
start=$SECONDS
# Ohne Snapshot: Jeder Start beginnt gleich. nohup, damit er das Schließen des Terminals überlebt.
nohup emulator -avd "$avd" -port "$port" -no-window -no-audio -no-boot-anim -no-snapshot -writable-system \
	-gpu "$gpu" -memory 2048 -cores 2 >"$log" 2>&1 </dev/null &
pid=$!
booted() {
	until [ "$(adb -s "$serial" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ]; do
		kill -0 "$pid" 2>/dev/null || { tail -n 20 "$log" >&2; die "Emulator beendet sich, Protokoll: $log"; }
		[ $((SECONDS - start)) -lt 300 ] || die "Emulator nach 5 Minuten nicht bereit, Protokoll: $log"
		sleep 2
	done
}
booted
# Deutsch, weil die App beim ersten Anmelden die Gerätesprache übernimmt und die Testpersonen sonst danach auf Englisch
# stehen. Nicht über -change-locale: Das startet Android nach dem Hochfahren noch einmal neu, und niemand wartet darauf
if [ "$(adb -s "$serial" shell getprop persist.sys.locale | tr -d '\r')" != de-DE ]; then
	adb -s "$serial" root >/dev/null
	adb -s "$serial" wait-for-device
	adb -s "$serial" shell 'setprop persist.sys.locale de-DE; setprop sys.boot_completed 0; setprop ctl.restart zygote'
	booted
fi
# Kurze Hänger auf langsamen Rechnern sollen keinen Dialog über die App legen; Animationen machen Abläufe wacklig
# shellcheck disable=SC2016 # läuft im Emulator
adb -s "$serial" shell 'settings put global hide_error_dialogs 1
	for x in window_animation_scale transition_animation_scale animator_duration_scale; do settings put global $x 0; done'
echo "$serial bereit nach $((SECONDS - start)) s (Android $(adb -s "$serial" shell getprop ro.build.version.release | tr -d '\r'))"
