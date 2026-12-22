#!/usr/bin/env bash
# iOS-Build der Mehrvereins-App nach TestFlight (App Store Connect), lokal auf dem Mac.
#
# Signiert wird über einen App-Store-Connect-API-Schlüssel des Teams (Rolle Admin): xcodebuild legt damit
# Zertifikat und Profil selbst an (cloud-verwaltet), es braucht kein Konto in Xcode und keine .p12.
# Schlüssel und IDs liegen außerhalb des Repos, Standard ~/.clubforge-local/appstore/env:
#
#   ASC_KEY_PATH=$HOME/.clubforge-local/appstore/AuthKey_XXXXXXXXXX.p8
#   ASC_KEY_ID=XXXXXXXXXX
#   ASC_ISSUER_ID=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
#   ASC_TEAM_ID=XXXXXXXXXX
#   ASC_BUNDLE_ID=de.example.clubforge
#   # Pflicht für den Store (app.config.ts bricht sonst ab): Seiten des Herausgebers, nicht die eines Vereins
#   EXPO_PUBLIC_PRIVACY_URL=https://…
#   EXPO_PUBLIC_SUPPORT_URL=https://…
#   EXPO_PUBLIC_TERMS_URL=https://…
#   # wahlweise: „Demo ansehen“ auf dem ersten Bildschirm (nur der Host) und Quelltext unter „Über die App“
#   EXPO_PUBLIC_DEMO_HOST=demo.example.org
#   EXPO_PUBLIC_SOURCE_URL=https://…
#
# Version und Build-Nummer kommen aus app.json (scripts/set-version.sh); App Store Connect nimmt jede
# Build-Nummer je Version nur einmal an.
#
#   apps/mobile/scripts/testflight.sh            # prebuild, Archiv, Upload
#   apps/mobile/scripts/testflight.sh --no-upload  # nur Archiv und .ipa (Prüfung vor dem Hochladen)
set -euo pipefail

cd "$(dirname "$0")/.."
ENV_FILE=${ASC_ENV:-$HOME/.clubforge-local/appstore/env}
[ -f "$ENV_FILE" ] && . "$ENV_FILE"
: "${ASC_KEY_PATH:?fehlt (siehe Kopf des Skripts)}" "${ASC_KEY_ID:?fehlt}" "${ASC_ISSUER_ID:?fehlt}"
: "${ASC_TEAM_ID:?fehlt}" "${ASC_BUNDLE_ID:?fehlt}"

UPLOAD=1
[ "${1:-}" = "--no-upload" ] && UPLOAD=0

VERSION=$(node -p 'require("./app.json").expo.version')
BUILD=$(node -p 'require("./app.json").expo.ios.buildNumber')
OUT=${CF_BUILD_DIR:-$HOME/.clubforge-local/builds/ios}/$VERSION-$BUILD
ARCHIVE=$OUT/clubforge.xcarchive
mkdir -p "$OUT"

AUTH=(-allowProvisioningUpdates
  -authenticationKeyPath "$ASC_KEY_PATH"
  -authenticationKeyID "$ASC_KEY_ID"
  -authenticationKeyIssuerID "$ASC_ISSUER_ID")

echo "clubforge $VERSION ($BUILD) → $ASC_BUNDLE_ID, Team $ASC_TEAM_ID"

# exportiert, weil auch der Bündel-Schritt in xcodebuild die Konfiguration und die EXPO_PUBLIC_-Werte liest
export EXPO_NO_TELEMETRY=1 CI=1 CF_STORE_BUILD=1 EXPO_PUBLIC_MULTI_CLUB=1 APP_BUNDLE_ID="$ASC_BUNDLE_ID"
export EXPO_PUBLIC_PRIVACY_URL="${EXPO_PUBLIC_PRIVACY_URL:-}" EXPO_PUBLIC_SUPPORT_URL="${EXPO_PUBLIC_SUPPORT_URL:-}" \
  EXPO_PUBLIC_TERMS_URL="${EXPO_PUBLIC_TERMS_URL:-}" EXPO_PUBLIC_DEMO_HOST="${EXPO_PUBLIC_DEMO_HOST:-}" \
  EXPO_PUBLIC_SOURCE_URL="${EXPO_PUBLIC_SOURCE_URL:-}"

npx expo prebuild --platform ios --clean

xcodebuild -workspace ios/clubforge.xcworkspace -scheme clubforge -configuration Release \
  -destination 'generic/platform=iOS' -archivePath "$ARCHIVE" \
  DEVELOPMENT_TEAM="$ASC_TEAM_ID" CODE_SIGN_STYLE=Automatic "${AUTH[@]}" archive

DEST=export
[ "$UPLOAD" = 1 ] && DEST=upload
cat >| "$OUT/ExportOptions.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>$DEST</string>
  <key>teamID</key><string>$ASC_TEAM_ID</string>
  <key>signingStyle</key><string>automatic</string>
  <key>manageAppVersionAndBuildNumber</key><false/>
  <key>uploadSymbols</key><true/>
  <key>testFlightInternalTestingOnly</key><false/>
</dict>
</plist>
EOF

xcodebuild -exportArchive -archivePath "$ARCHIVE" -exportPath "$OUT/export" \
  -exportOptionsPlist "$OUT/ExportOptions.plist" "${AUTH[@]}"

if [ "$UPLOAD" = 1 ]; then
  echo "Hochgeladen. Verarbeitung in App Store Connect dauert einige Minuten, danach unter TestFlight sichtbar."
else
  echo "Nicht hochgeladen: $OUT/export"
fi
