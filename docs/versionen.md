# Versionen und Releases

## Eine Quelle

Die Datei `VERSION` im Wurzelverzeichnis (`x.y.z`) ist die einzige Quelle. `scripts/set-version.sh <x.y.z>` schreibt sie
überall hin, `scripts/check-version.sh` prüft, dass nichts abweicht (läuft in der CI und im Release-Workflow).

| Stelle | Wirkung |
| --- | --- |
| `server/clubforge/_version.py` | `SERVER_VERSION`: Manifest (`server_version`), `GET /api/v1/version`, OpenAPI |
| `server/pyproject.toml`, `server/uv.lock` | Paketversion |
| `package.json`, `packages/core`, `apps/mobile`, `apps/desktop` | Paketversionen |
| `apps/desktop/src-tauri/Cargo.toml`, `Cargo.lock` | Desktop-App (`tauri.conf.json` liest `apps/desktop/package.json`) |
| `apps/mobile/app.json` | `version` der App (Anzeige „Über die App“, Stores) |
| `README.md` | Badge und „Aktuelle Version“ |
| `site/version.json` | Version auf der Projektwebseite (`site/publish.sh` schreibt sie beim Veröffentlichen neu aus `VERSION`) |

**Im Container gibt es kein Repo.** Der Server liest die Version deshalb aus `_version.py`, das im Image steckt. Der
Image-Build kann sie mit dem Build-Argument `CF_VERSION` (Umgebungsvariable gleichen Namens) überschreiben; ohne Angabe gilt
`VERSION`. Das Release setzt beides gleich (ohne führendes `v`). Dieselbe Nummer steht in `/opt/clubforge/deploy/VERSION` im Image:
Installer und `update.sh` lesen daran die Version ab, die hinter `latest` steckt.

**Build-Info (optional).** `CF_BUILD` (Commit-Kurz-ID) gibt es als Build-Argument des Images (es gilt für Server und Web-Export): Der Server zeigt sie
als `build` in `/api/v1/version`, die Web-App und native Builds als `EXPO_PUBLIC_BUILD` hinter der Version in „Über die App“.
Lokale Builds lassen sie leer.

**Store-Nummern.** `ios.buildNumber` und `android.versionCode` leitet `set-version.sh` aus der Version ab:
`Major * 10000 + Minor * 100 + Patch` (0.1.0 wird 100). Das wächst mit jeder Version, braucht keinen zentralen
Zähler und bleibt im Repo nachvollziehbar (Minor und Patch bleiben darum unter 100). Ein zweiter Build derselben Version
für einen Store ist damit nicht vorgesehen: dann den Patch erhöhen. EAS-`autoIncrement` wäre nur mit
`appVersionSource: remote` möglich und würde den Zähler aus dem Repo nehmen; das ist hier nicht gewollt.

## SemVer

`MAJOR.MINOR.PATCH`, solange `MAJOR` 0 ist, darf sich in `MINOR` noch Inkompatibles ändern (Pilotphase).

- **PATCH**: Fehlerbehebungen, keine neuen Funktionen, keine Schemaänderung, die Ältere brechen würde.
- **MINOR**: neue Funktionen, neue Migrationen, die abwärtskompatibel bleiben; neue optionale Felder in API und Manifest.
- **MAJOR**: Bruch in der Schnittstelle zwischen App und Server (Commands, Sync-Schema, Manifest-`schema`).

## Kompatibilität App und Server

Jeder Verein betreibt seinen Server selbst und aktualisiert ihn zu eigener Zeit; die App ist eine für alle.

- Die App unterstützt den **Server der eigenen und der vorigen Hauptversion**. Ab 1.0 bedeutet das: App 2.x spricht mit
  Servern 1.x und 2.x. Server räumen alte Commands und Spalten erst eine Hauptversion nach ihrer Einführung ab.
- Der Server nennt im Manifest (`/.well-known/clubforge.json`) und unter `/api/v1/version` die **`min_app_version`**
  (`CF_MIN_APP_VERSION`, mindestens aber 0.7.0 wegen der Anmeldung). Ist die App älter, lehnt „Verein verbinden“ ab, und ein bereits verbundener Verein zeigt dauerhaft
  „Bitte App aktualisieren“ (Banner, Vereinswechsel, Ich › Über die App).
- `min_app_version` erhöht man nur, wenn der Server wirklich nicht mehr mit älteren Apps arbeiten kann, nicht bei jedem Release.
- Eine neue App, die einen älteren Server der unterstützten Hauptversion trifft, muss mit fehlenden optionalen Feldern
  zurechtkommen (Manifest-Felder haben Standardwerte in `parseManifest`).
- Migrationen laufen beim Start des Servers vorwärts; ein Zurück auf ältere Versionen ist nur über die Downgrade-Skripte
  der Migrationen möglich und gehört in die Release-Notes, wenn es nötig ist.
- **Von 0.8 zurück auf 0.7** (`update.sh --rollback --downgrade` oder `--with-backup`, [Rückweg](betrieb/updates.md#rückweg)): Das Sitzungs-Cookie der Web-App heißt seit 0.8 `__Host-cf_session`,
  0.7 kennt es nicht. Wer die Web-App unter 0.8 benutzt hat, muss sich dort neu anmelden, und **noch nicht gesendete
  Änderungen in diesem Browser gehen verloren**. Die nativen Apps und die Desktop-App betrifft das nicht. `update.sh` warnt
  davor.
  Seit der Version nach 0.9.1 gilt das alte Cookie `cf_session` auch umgekehrt nicht mehr: Wer die Web-App zuletzt unter 0.7
  geöffnet hatte, meldet sich dort neu an.
  0.7 löscht das neue Cookie auch nicht. Damit es nach einem zweiten Update niemanden wieder anmeldet, der sich unter 0.7
  abgemeldet hat, beendet `--rollback` alle Web-Sitzungen, die seit dem Update benutzt wurden. Meldet das Skript, dass das nicht
  ging, oder wird danach ein Backup von vor dem Update eingespielt (es bringt die Sitzungen zurück), bleibt diese Lücke: Auf
  geteilten Geräten dann nach dem zweiten Update abmelden oder die Website-Daten löschen.
  **Das zweite Update auf 0.8 meldet noch einmal ab:** Wer schon unter 0.8 im Web war und sich danach unter 0.7 wieder angemeldet
  hat, muss sich erneut anmelden, auch als dieselbe Person, und verliert dabei nicht gesendete Änderungen in diesem Browser. Das
  neue Cookie hat Vorrang vor dem alten, auch wenn seine Sitzung beendet ist; das schützt vor untergeschobenen Cookies. Deshalb
  **vor dem zweiten Update im Web alles senden lassen** (online öffnen, bis nichts mehr wartet). `--rollback` erinnert daran; das
  zweite Update selbst kann es nicht, es läuft mit dem Skript von 0.7.

## Hinweis auf eine neue Version

- **Web-App:** Die neue Fassung lädt im Hintergrund, dann erscheint „Neue Version bereit“ (am Handy als Karte, am Rechner in der
  Seitenleiste). Beim Öffnen und nach zehn Minuten im Hintergrund wechselt sie von selbst, aber nie mit ungesendeten Änderungen, offenen
  Eingaben, einem offenen Plugin, laufendem Hochladen oder während ein anderes Fenster benutzt wird. „Später“ gilt bis zum nächsten Tag.
- **Installierte Apps:** Sie erfahren es aus Verwaltung › System › „Installierte Apps“. Dort trägt ein Vereins-Admin je Plattform Version und
  Link ein, sobald sie wirklich bereitliegt.
- **Mindestversion:** Der Hinweis bleibt stehen und hat einen Knopf, wenn es etwas zu laden gibt.

## Mindestversionen der Geräte

Die nativen Apps laufen ab **iOS/iPadOS 16.4** und **Android 10 (API 29)** (SPEC-v2 § 3.8, Entscheidung B7).

- **iOS** gibt das Expo SDK vor: `expo-modules-core` setzt in SDK 57 `s.platforms :ios => '16.4'`
  (`node_modules/expo-modules-core/ExpoModulesCore.podspec`); React Native allein bräuchte weniger. Die Grenze kann mit
  jedem SDK-Update steigen. **Vor einem SDK-Update prüfen**, was das neue `expo-modules-core` verlangt, und dann
  `ios.deploymentTarget` in `apps/mobile/app.config.ts`, SPEC-v2 § 3.8 und das CHANGELOG anpassen. Ein Anheben ist für
  Mitglieder auf älteren Geräten eine nutzersichtbare Änderung und gehört deutlich in die Release-Notes.
- **Android** legt das Projekt selbst fest (`expo-build-properties`, `android.minSdkVersion` in `app.config.ts`); der
  Standard von Expo wäre niedriger. Auch hier beim SDK-Update prüfen, ob das SDK mehr verlangt.

## Release-Ablauf

1. Lokal alles testen (AGENTS.md, „Checks ausführen“).
2. `scripts/set-version.sh 0.2.0` ausführen (setzt alle Stellen).
3. `CHANGELOG.md`: den Abschnitt „Unveröffentlicht“ in `## [0.2.0] - JJJJ-MM-TT` umbenennen, einen neuen leeren
   „Unveröffentlicht“ darüber anlegen und die Vergleichslinks am Ende anpassen. Nur Nutzersicht, keine Interna.
   Dazu oben in `server/clubforge/release_notes.json` höchstens drei kurze Sätze je Sprache für „Was ist neu“ in der App
   (`check-version.sh` verlangt dort einen Eintrag für die Version).
4. `scripts/site-versionen.py` ausführen (Versionsseite und Feed der Projektwebseite unter `site/versionen/` aus dem
   CHANGELOG, eingecheckt), dann `scripts/check-version.sh` (prüft auch, dass die Versionsseite aktuell ist) und
   `scripts/changelog-section.sh 0.2.0` lokal prüfen.
5. Commit „release: 0.2.0“, auf `main` bringen.
6. Auf GitHub `full` auf `main` starten (Actions › full › Run workflow; Server- und Oberflächentests, 60 bis 90 Minuten) und
   den grünen Lauf abwarten. Danach nichts mehr auf `main` bringen: Er gilt nur für genau diesen Commit.
   Ohne ihn holt der Release-Workflow die Tests nach; scheitern sie dort, entsteht kein Image, aber der Tag steht schon.
7. Tag setzen und pushen: `git tag -a v0.2.0 -m "clubforge 0.2.0" && git push origin v0.2.0`.
8. Der Workflow `release.yml` prüft Tag, `VERSION` und CHANGELOG, baut **ein Image** (Server, Web-App, Betriebsdateien) für
   `linux/amd64` und `linux/arm64` und schiebt es nach GHCR (`ghcr.io/karlsruher-lemminge/clubforge`) und Docker Hub
   (`docker.io/clubforgeapp/clubforge`) mit den Tags `0.2.0`, `0.2` und `latest` (`latest` nur für Releases, nicht für
   Vorabversionen), dazu das Video-Image als `0.2.0-video`, signiert beide (cosign), prüft die veröffentlichten
   Images, aktualisiert die Beschreibung bei Docker Hub aus `deploy/DOCKERHUB.md` und legt das
   GitHub-Release mit dem CHANGELOG-Abschnitt und `install.sh` samt Prüfsumme an.
9. Webseite aktualisieren: `site/publish.sh` (legt auch `install.sh` und `install.sh.sha256` auf der Seite ab). iOS-App:
   `apps/mobile/scripts/testflight.sh` und Store-Einreichung ([App Store](app-store.md)). `apps/mobile/eas.json` hat nur ein
   Profil für interne Test-Builds. Windows-Installer: Artefakt aus `desktop.yml` von Hand ans Release hängen.
10. Vereine aktualisieren ihren Server mit `deploy/update.sh` (siehe Betriebshandbuch, [Updates](betrieb/updates.md)).

### Testinstanz zwischen zwei Releases

Für einen Zwischenstand auf einer Testinstanz braucht es weder Tag noch Push: `scripts/ship-image.sh root@<host>` baut
das Image lokal (für die Architektur des Hosts, ohne Emulation, wenn sie gleich ist) und lädt es per SSH
(`docker save | docker load`), bei eingerichteten Videos auch `<tag>-video`. Der Tag ist
`<VERSION>-<commit>`; auf dem Host in `compose.yaml` eintragen und ohne `pull` starten. Release-Images (Docker Hub, GHCR, beide Architekturen) entstehen weiter nur über den Tag.

### Einmalig einzurichten (Registries)

- **Docker Hub**: Repository `clubforgeapp/clubforge` (bis 0.6.1 `cygnusbn/clubforge`), Secret `DOCKERHUB_TOKEN` (Zugriffstoken für
  `clubforgeapp`, Benutzername über Secret oder Variable `DOCKERHUB_USERNAME`, Standard `clubforgeapp`)
  im Environment `release` des Repos, nicht als Repository-Secret: Das Environment nimmt nur Tags `v*` an, und die legt
  per Ruleset nur an, wer Admin ist. `main` ist durch Branch-Schutz gesichert.
  Dafür genügt „Read & Write“. Die Beschreibung (README) zu ändern verlangt „Read, Write, Delete“: dafür ein zweites Token als
  `DOCKERHUB_README_TOKEN` im selben Environment. Fehlt es, bleibt die Beschreibung unverändert, das Release läuft durch.
- **GHCR**: Das Paket entsteht beim ersten Push und ist zunächst **privat**. Unter Pakete › clubforge › Paket-Einstellungen auf
  „öffentlich“ stellen (Oberfläche, nicht per Workflow möglich). Solange das Paket privat ist, können Vereinsserver nur von
  Docker Hub ziehen.
- **Docker-Hub-Paket** ist öffentlich, wenn das Repository dort öffentlich angelegt wurde.

Vorabversionen (`-rc.1`) gibt es bisher nicht; `check-version.sh` erwartet reines `x.y.z`.
