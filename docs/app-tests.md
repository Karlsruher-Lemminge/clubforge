# Android-App bauen und testen

Die CI prüft Server und Web. Die Android-App testen wir vorerst von Hand: APK bauen, Emulator starten, Abläufe laufen
lassen. Auf jedem Rechner gilt derselbe Weg, weil die drei Teile nichts voneinander wissen:

| Teil | Was er kennt |
|---|---|
| Abläufe für [Maestro](https://docs.maestro.dev/), `apps/mobile/.maestro/` | nur Bedienelemente der App (`testID`) |
| `scripts/app-test.sh` | ein Gerät (`adb`), eine APK, eine Serveradresse, ein Zertifikat |
| `scripts/app-emulator.sh` | den Rechner: Linux mit KVM, auch WSL2 |

## Einrichten

Gebraucht werden JDK 17, das Android-SDK und Maestro, zusammen rund 13 GB, und Node mit pnpm für den Build.

```bash
export ANDROID_HOME=~/Android/Sdk
sdkmanager "platform-tools" "emulator" "system-images;android-34;google_apis;x86_64"
sudo usermod -aG kvm $USER     # nur Linux, danach neu anmelden
```

Das System-Image muss `google_apis` sein. `google_apis_playstore` erlaubt keinen Root-Zugriff, und ohne ihn nimmt der
Emulator das Testzertifikat nicht an. Platform, Build-Tools und NDK lädt Gradle beim ersten Build selbst.

## APK bauen

```bash
pnpm install --frozen-lockfile
cd apps/mobile
export EXPO_PUBLIC_MULTI_CLUB=1 NODE_ENV=production
npx expo prebuild -p android --no-install
cd android
./gradlew :app:assembleRelease --no-daemon --max-workers=4 -PreactNativeArchitectures=x86_64 \
  -Dorg.gradle.jvmargs="-Xmx4g -XX:MaxMetaspaceSize=1g" -Pkotlin.compiler.execution.strategy=in-process
```

Die APK liegt danach unter `app/build/outputs/apk/release/app-release.apk`.

- **Architektur:** `x86_64` für PC und CI. Auf dem Mac mit Apple-Chip und für Handys `arm64-v8a`.
- **Dauer:** beim ersten Mal 20 bis 30 Minuten, danach wenige.
- **Arbeitsspeicher:** bis zu 6 GB. Bricht der Build mit „Not enough memory“ ab, fehlt meist die Zeile mit `jvmargs`.
  Reicht der Speicher des Rechners nicht, `--max-workers` senken und Stack oder Emulator so lange beenden.
- **Signatur:** Ohne `CF_ANDROID_SIGNING` signiert der Build mit dem öffentlichen Debug-Schlüssel. Das reicht für
  Tests; so eine APK nie verteilen.

## Testen

Der Server ist der Teststack mit dem Testverein ([AGENTS.md](../AGENTS.md)). Zitadel braucht der Test nicht: Er meldet
sich mit dem Code aus der Mail an und liest ihn aus Mailpit. Dafür muss Mailpit laufen und `CF_SMTP_HOST=mailpit` in
`deploy/.env` stehen.

```bash
docker compose -f deploy/compose.yaml --profile tools up -d mailpit
MAILPIT=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' clubforge-mailpit-1)

scripts/app-emulator.sh                  # Android 14; --api 36 für Android 16
scripts/app-test.sh --apk apps/mobile/android/app/build/outputs/apk/release/app-release.apk \
  --host clubforge.localhost:8443 --ca rootCA.pem --local --mailpit "http://$MAILPIT:8025"
scripts/app-emulator.sh --stop
```

`--ca` ist die CA hinter dem Testzertifikat, bei mkcert `$(mkcert -CAROOT)/rootCA.pem`. Sie kommt in den
Systemspeicher des Emulators, die APK bleibt unverändert: Selbst installierten Zertifikaten vertraut eine Release-App
nicht. `--local` leitet Name und Ports des Servers vom Emulator auf diesen Rechner um. Für ein echtes Handy entfallen
beide; der Server braucht dann ein öffentlich gültiges Zertifikat.

Screenshots und Protokolle liegen in `reports/app/`. Alle Optionen: `scripts/app-test.sh --help`.

**macOS und Windows:** Emulator aus Android Studio mit demselben System-Image nehmen (Mac: `arm64-v8a`), der Rest
bleibt gleich. Container-Adressen sind dort vom Rechner aus nicht erreichbar, der Port von Mailpit muss deshalb
veröffentlicht sein.

**iPhone und iPad im Simulator:** Die Abläufe sind dieselben, `app-test.sh` kann nur Android. Aufruf, Zertifikat und
bekannte Fallen stehen in [apps/mobile/.maestro/README.md](../apps/mobile/.maestro/README.md). Push, Kamera und
Hintergrund prüft nur ein echtes Gerät.

## Abläufe

| Datei | Inhalt |
|---|---|
| `kern.yaml` | Verein verbinden, anmelden, absagen und zusagen, App neu starten, Chat-Nachricht senden |
| `termin-anlegen.yaml` | Termin mit Uhrzeit, Ort, Gruppe und Gästen anlegen, zusagen, Gast eintragen |
| `abmelden.yaml` | abmelden, falscher Code, wieder anmelden |
| `rundgang.yaml` | Bilder der Hauptseiten hochkant und quer, zum Ansehen |
| `verein-hinzufuegen.yaml` | zweiten Verein verbinden, nach `kern` |
| `verein-wechseln.yaml` | zwischen beiden wechseln, Deep Links |
| `verein-entfernen.yaml` | aktiven Verein vom Gerät entfernen |
| `bausteine/` | Anmeldung und Mail-Code, von den anderen benutzt |

`app-test.sh` leert die App und führt die genannten Abläufe nacheinander aus. Die `verein-*`-Abläufe brauchen einen
zweiten Server mit eigenem Mailpit und laufen in dieser Reihenfolge:

```bash
scripts/app-test.sh … --second <host> --second-mail <adresse> --second-mailpit <url> \
  kern verein-hinzufuegen verein-wechseln verein-entfernen
```

Beim Schreiben neuer Abläufe:

- Elemente über ihre `testID` ansprechen, nicht über Texte. Fehlt eine, in der App ergänzen.
- Vorgaben für Variablen als `${NAME || "wert"}` schreiben. Ein fester Wert unter `env:` überschreibt sonst den beim
  Aufruf übergebenen.
- Auf ein Element warten (`extendedWaitUntil`), nie feste Pausen.
- Die Tastatur offen lassen. Verdeckt sie einen Knopf, ist das ein Fehler der App.
- E2E, pytest und diese Abläufe nie gleichzeitig: Sie benutzen dieselben Testpersonen.
