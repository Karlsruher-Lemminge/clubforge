# clubforge Desktop

Desktop-App für macOS und Windows: eine Tauri-2-Hülle (Rust) um den Web-Export der Expo-App (`apps/mobile`, gebaut mit
`EXPO_PUBLIC_DESKTOP=1` nach `apps/mobile/dist-desktop`). Spezifikation: [SPEC-desktop](../../docs/spec/docs/SPEC-desktop.md).

Die Hülle (`src-tauri/`) bringt mit, was der Browser nicht kann:

- Fenster schließen blendet nur aus; die App läuft im Tray bzw. in Menüleiste und Dock weiter. „Beenden“ im Tray-Menü.
- Nur eine Instanz; ein zweiter Start oder ein Deep Link (`org.clubforge.app://…`) holt das Fenster nach vorn.
- Autostart beim Anmelden: die Hülle schaltet ihn beim ersten Start ein (nicht in Debug-Builds und nicht aus
  `target/`), abschaltbar in der Oberfläche; gestartet wird verborgen mit `--hidden`.
- Im Fenster läuft nur die App selbst: fremde Links (`http(s)`, `mailto:`, `webcal:`) öffnet das System, neue
  Webview-Fenster gibt es nicht. Downloads (auch `blob:`) landen im Download-Ordner mit freiem Namen, danach kommt
  „Gespeichert: …“; ein Klick darauf zeigt die Datei.
- Refresh-Tokens im Schlüsselbund des Systems (`secret_get/secret_set/secret_delete`).
- Mitteilungen über das Push-Gateway: Verbindung, Entschlüsselung (RFC 8291) und Anzeige in Rust, auch bei
  verborgenem Fenster. Ein Klick schickt `cf-open {host, url}` an die Oberfläche.
- Badge am Dock-Symbol (`set_badge`); unter Windows ein roter Punkt als Overlay.

## Bauen (macOS)

Voraussetzungen: Rust (rustup, bei Homebrew `/opt/homebrew/opt/rustup/bin` in den `PATH`), Xcode Command Line Tools,
`pnpm install` im Repo.

```bash
apps/desktop/scripts/build-macos.sh        # Web-Export + .app + .dmg
# ohne entsperrten Bildschirm (gesperrt, SSH) scheitert das Fenster-Layout des DMG an Finder:
CI=true apps/desktop/scripts/build-macos.sh
# nur die Hülle, wenn apps/mobile/dist-desktop schon existiert:
cd apps/desktop && pnpm tauri build --bundles app
```

Ergebnis unter `apps/desktop/src-tauri/target/release/bundle/` (`macos/clubforge.app`, `dmg/*.dmg`).

**Installieren**: Deep Links und Mitteilungen gehen nur aus einer installierten App, die bei LaunchServices bekannt
ist, nicht aus `target/`:

```bash
ditto apps/desktop/src-tauri/target/release/bundle/macos/clubforge.app ~/Applications/clubforge.app
open ~/Applications/clubforge.app
```

Unsigniert: Beim ersten Start warnt Gatekeeper (Rechtsklick → Öffnen). Im Entwicklungsmodus (`pnpm tauri dev`)
erscheinen Mitteilungen als solche des Terminals.

Tests: `cd apps/desktop/src-tauri && cargo test` (Entschlüsselung mit dem Testvektor aus RFC 8291 und einem mit
`http_ece` erzeugten, Prüfungen, `push.json`). `cargo test` braucht `apps/mobile/dist-desktop/` (eine leere
`index.html` genügt), weil Tauri das Frontend beim Übersetzen einbettet. Protokoll gegen ein laufendes Gateway:
`CF_TEST_PUSHGW=http://127.0.0.1:18473 cargo test -- --include-ignored`.

## Windows

Bau über GitHub Actions (nur bei Tags oder von Hand), Installer per NSIS. Mitteilungen erscheinen nur aus der
installierten App mit ihrer AppUserModelID.

## Updater

Nur wenn beim Bau `CF_DESKTOP_UPDATE_URL` (Adresse der `latest.json`) gesetzt ist: dann Feature `updater` mit
`CF_DESKTOP_UPDATE_PUBKEY` (öffentlicher Schlüssel aus `tauri signer generate`) und `TAURI_SIGNING_PRIVATE_KEY` zum
Signieren der Pakete; `build-macos.sh` erledigt das. Die App prüft beim Start, lädt ein neueres Release und
installiert es für den nächsten Start. Ohne die Variable ist der Updater nicht enthalten.

## Bekannte Grenzen

- Mitteilungen nur, solange die App läuft (Tray, Autostart); bei beendeter App erst mit APNs.
- Keine Signierung und Notarisierung; Linux ungetestet (Schlüsselbund dort nicht eingerichtet).
- Mitteilungen ersetzen sich am Desktop nicht über `tag`; jede Nachricht erscheint einzeln.
- Tray-Menü nur Deutsch oder Englisch (Systemsprache), unabhängig von der Sprache in der App.
- Kennt das Gateway das Gerät nicht mehr (401), vergisst die App Gerät und Endpunkte dieses Gateways und meldet
  `cf-push-lost {hosts}`; die Oberfläche meldet die Vereine neu an.
