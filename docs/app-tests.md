# Android-App bauen und testen

Die normale CI prüft Server und Web. Die Android-App prüfen die Abläufe hier: auf dem eigenen Rechner (APK bauen, Emulator
starten, Abläufe laufen lassen) oder auf GitHub mit dem Label `app-tests` ([CI](ci.md)). Auf jedem Rechner gilt derselbe Weg, weil die Teile nichts voneinander wissen:

| Teil | Was er kennt |
|---|---|
| Abläufe für [Maestro](https://docs.maestro.dev/), `apps/mobile/.maestro/` | nur Bedienelemente der App (`testID`) |
| `scripts/app-test.sh` | ein Gerät (`adb`), eine APK, eine Serveradresse, ein Zertifikat |
| `scripts/app-emulator.sh` | den Rechner: Linux mit KVM, auch WSL2, oder macOS mit Apple-Chip |
| `scripts/app-test-control.py` | die zweite Person und das Netz: startet `app-test.sh` selbst |

## Einrichten

Gebraucht werden JDK 17, das Android-SDK und Maestro, zusammen rund 13 GB, und Node mit pnpm für den Build.

```bash
export ANDROID_HOME=~/Android/Sdk
sdkmanager "platform-tools" "emulator" "system-images;android-34;google_apis;x86_64"
sudo usermod -aG kvm $USER     # nur Linux, danach neu anmelden
```

Auf dem Mac heißt das System-Image `system-images;android-34;google_apis;arm64-v8a`. `app-test.sh` braucht dort eine
neuere Bash (`brew install bash`), weil macOS nur Version 3.2 mitbringt.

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

scripts/app-emulator.sh                  # Android 14; --api 36 für Android 16, --tablet für ein Tablet
scripts/app-test.sh --apk apps/mobile/android/app/build/outputs/apk/release/app-release.apk \
  --host clubforge.localhost:8443 --ca rootCA.pem --local --mailpit "http://$MAILPIT:8025" alle
scripts/app-emulator.sh --stop
```

`--ca` ist die CA hinter dem Testzertifikat, bei mkcert `$(mkcert -CAROOT)/rootCA.pem`. Sie kommt in den
Systemspeicher des Emulators, die APK bleibt unverändert: Selbst installierten Zertifikaten vertraut eine Release-App
nicht. `--local` leitet Name und Ports des Servers vom Emulator auf diesen Rechner um. Für ein echtes Handy entfallen
beide; der Server braucht dann ein öffentlich gültiges Zertifikat.

Screenshots und Protokolle liegen in `reports/app/`. Alle Optionen: `scripts/app-test.sh --help`.

`alle` steht für alle Abläufe, die mit einem Verein auskommen, rund 25 Minuten; ohne Namen läuft nur `kern`. Handy und
Tablet nacheinander prüfen, nie zwei Emulatoren zugleich.

**macOS:** Docker Desktop gibt Container-Adressen nicht an den Rechner weiter, der Port von Mailpit muss dort
veröffentlicht sein. **Windows:** Emulator aus Android Studio mit demselben System-Image nehmen.

**iPhone und iPad im Simulator:** Die Abläufe sind dieselben, `app-test.sh` kann nur Android. Aufruf, Zertifikat und
bekannte Fallen stehen in [apps/mobile/.maestro/README.md](../apps/mobile/.maestro/README.md). Push, Kamera und
Hintergrund prüft nur ein echtes Gerät.

## Abläufe

| Datei | Inhalt |
|---|---|
| `kern.yaml` | Verein verbinden, anmelden, absagen und zusagen, App neu starten, Chat-Nachricht senden |
| `termin-anlegen.yaml` | Termin mit Uhrzeit, Ort, Gruppe und Gästen anlegen, zusagen, Gast eintragen, absagen |
| `entwurf.yaml` | neuer Termin: Eingaben überleben das Beenden der App, „Neu beginnen“ und „Verwerfen“ löschen sie |
| `kalender.yaml` | Woche blättern, Monat, Liste, Filter, Termin öffnen und zurück |
| `chat.yaml` | senden, antworten, reagieren, Bild anhängen und ansehen, Umfrage anlegen und abstimmen |
| `mitfahrt.yaml` | Mitfahrt anbieten und absagen |
| `neuigkeiten.yaml` | Neuigkeit schreiben, reagieren, kommentieren, löschen |
| `suche.yaml` | Person finden und öffnen, kein Treffer |
| `profil.yaml` | hell und dunkel, Sprache, Glocke, Benachrichtigungen |
| `zurueck.yaml` | nur Android: Zurück-Taste nach Kaltstart über einen Link, Rückfrage bei Entwürfen |
| `offline.yaml` | nur Android mit `--local`: Zusage ohne Netz, Platz inzwischen weg (mit und ohne Warteliste, App beendet), Termin abgesagt, Anmeldeschluss vorbei |
| `netzabbruch.yaml` | nur Android mit `--local`: Netz bricht ohne Trennung weg, „Offline“ erscheint nach gut einer Minute, danach kommen Zusage und neue Termine von selbst nach |
| `abmelden.yaml` | abmelden, falscher Code, wieder anmelden |
| `verwaltung.yaml` | als Admin anmelden, Mitglieder, Module, System, Protokoll; ändert nichts |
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
- Eigene Einträge eindeutig benennen (`Date.now()`), sonst trifft der nächste Lauf die alten.
- Was eine zweite Person tun muss, ruft `bausteine/steuern.js` bei `app-test-control.py` ab (Trainer:in, zweites Mitglied,
  Netz trennen, auch still mit `/silent`).
- `text` unterscheidet nicht zwischen Groß- und Kleinschreibung: „Dabei“ trifft auch „5 dabei“, `(?-i:Dabei)` nicht.
- Auf ein Element warten (`extendedWaitUntil`), nie feste Pausen.
- Die Tastatur offen lassen. Verdeckt sie einen Knopf, ist das ein Fehler der App.
- Je Adresse schickt der Server höchstens drei Anmelde-Mails in 15 Minuten und zehn am Tag. `kern`, `abmelden` und
  `verwaltung` brauchen je eine, `offline` je eine für die beiden anderen Personen, `netzabbruch` eine.
- E2E, pytest und diese Abläufe nie gleichzeitig: Sie benutzen dieselben Testpersonen.
