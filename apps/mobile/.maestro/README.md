# Abläufe für Maestro

Klickwege durch die App für Android und iPhone. Was welcher Ablauf prüft und wie der Teststack aussieht, steht in
[docs/app-tests.md](../../../docs/app-tests.md). Android startet `scripts/app-test.sh`, den iPhone-Simulator so:

```bash
xcrun simctl boot "iPhone 17"
xcrun simctl keychain booted add-root-cert rootCA.pem        # CA des Testzertifikats
xcrun simctl install booted clubforge.app                    # Release-Build für den Simulator
maestro test -e HOST=clubforge.localhost:8443 -e MAIL=mia.mitglied@example.org -e MAILPIT=http://127.0.0.1:8025 \
  apps/mobile/.maestro/kern.yaml
```

- **Reihenfolge:** `kern` zuerst, es beginnt mit leerer App und meldet an. Alle anderen setzen das voraus, untereinander
  sind sie unabhängig. Nur `verwaltung` meldet selbst neu an (als Admin) und gehört ans Ende.
- **Nur Android:** `zurueck`, `offline` und `netzabbruch`. Unterschiede in gemeinsamen Abläufen stehen unter `when: {platform: …}`.
- **Name des Servers:** `*.localhost` löst der Simulator wie der Mac auf, ohne Eintrag in `/etc/hosts`.
- **Andere Kennung:** `-e APP_ID=<bundle-id>`, wenn der Build nicht `org.clubforge.app` heißt.
- **Bilder:** landen unter `~/.maestro/tests/`, mit `--test-output-dir` woanders. `rundgang` lohnt sich auch dunkel
  (`xcrun simctl ui booted appearance dark`), mit großer Schrift (`… content_size accessibility-large`) und auf dem iPad.
- **iPad:** Startet der Treiber in einem Fenster statt im Vollbild, wartet Maestro vergeblich. Geholfen hat: Fenster
  abschalten und den Simulator neu starten,
  `xcrun simctl spawn <udid> defaults write com.apple.springboard SBChamoisWindowingEnabled -bool false`.

## Treiber startet nicht

Ist auf dem Mac der Entwicklermodus aus (`DevToolsSecurity -status`), wartet Maestro vergeblich auf seinen Treiber.
`sudo DevToolsSecurity -enable` behebt das. Ohne diese Umstellung den Treiber selbst starten, seine beiden Apps liegen
als `driver-iPhoneSimulator` im Paket `maestro-ios-driver.jar`:

```bash
SIMCTL_CHILD_PORT=22087 xcrun simctl launch <udid> dev.mobile.maestro-driver-iosUITests.xctrunner
USE_XCODE_TEST_RUNNER=1 maestro --device <udid> --driver-host-port 22087 test --no-reinstall-driver …
```

## Fallen

- Vor `openLink` fragt iOS einmal nach: `bausteine/oeffnen.yaml` benutzen.
- `hideKeyboard` klappt unter iOS nicht bei jedem Feld. Mit `pressKey: Enter` oder einer Wischbewegung am Rand schließen.
- Liegt ein Element halb unter der Leiste am unteren Rand, trifft Maestro die Leiste. Mit `centerElement: true` scrollen.
