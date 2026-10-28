#!/usr/bin/env bash
# Baut die Desktop-App für macOS (.app und .dmg) auf dem Mac: erst den Web-Export mit EXPO_PUBLIC_DESKTOP=1,
# dann die Tauri-Hülle. Mit CF_DESKTOP_UPDATE_URL (und CF_DESKTOP_UPDATE_PUBKEY, TAURI_SIGNING_PRIVATE_KEY) kommt
# der Updater hinzu, sonst nicht (SPEC-desktop § 2.2).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
DESKTOP="$ROOT/apps/desktop"
# rustup aus Homebrew ist keg-only und steht nicht im PATH
if ! command -v cargo >/dev/null && [ -x /opt/homebrew/opt/rustup/bin/cargo ]; then
  export PATH="/opt/homebrew/opt/rustup/bin:$PATH"
fi
command -v cargo >/dev/null || { echo "cargo fehlt (rustup installieren)" >&2; exit 1; }

pnpm --dir "$ROOT" --filter @clubforge/mobile run export:desktop

ARGS=(--bundles app,dmg)
if [ -n "${CF_DESKTOP_UPDATE_URL:-}" ]; then
  : "${CF_DESKTOP_UPDATE_PUBKEY:?CF_DESKTOP_UPDATE_PUBKEY fehlt (öffentlicher Schlüssel aus tauri signer generate)}"
  : "${TAURI_SIGNING_PRIVATE_KEY:?TAURI_SIGNING_PRIVATE_KEY fehlt (signiert die Update-Pakete)}"
  ARGS+=(--features updater --config '{"bundle":{"createUpdaterArtifacts":true}}')
fi

cd "$DESKTOP"
pnpm exec tauri build "${ARGS[@]}"

BUNDLE="$DESKTOP/src-tauri/target/release/bundle"
echo
echo "Fertig:"
ls -d "$BUNDLE"/macos/*.app "$BUNDLE"/dmg/*.dmg 2>/dev/null
echo "Installieren: ditto \"$BUNDLE/macos/clubforge.app\" ~/Applications/clubforge.app"
