# ADR 0002 – Desktop-App mit Tauri und Push-Gateway

- Status: **angenommen** (macOS im Spike geprüft; Windows offen bis zum ersten CI-Build)
- Datum: 2026-10-28
- Bezug: [SPEC-desktop](../spec/docs/SPEC-desktop.md), SPEC-plattform § 5 und § 7.1

## Kontext

Vereine sollen clubforge am Rechner als eigene App nutzen können, wie bei anderen Vereins-Apps, mit Benachrichtigungen. Die
Web-Version läuft am Desktop schon (Layout ab 900 px). Die native Expo-App gibt es für iOS und Android; macOS und Windows
deckt Expo nicht ab.

## Entscheidung

1. **Tauri 2 um den Web-Export**, keine eigene native Oberfläche (react-native-macos/-windows): PowerSync, Karten und
   Login gibt es für das Web schon; die nativen Bibliotheken (op-sqlite, MapLibre Native, PowerSync RN) laufen dort nicht.
2. **Eigener Client statt dünner Hülle**: Die App lädt nicht die Webseite eines Vereins, sondern bringt die Oberfläche
   mit und meldet sich wie die Handy-App an (PKCE, Bearer-Tokens). Nur so geht eine App für alle Vereine.
3. **Push über das zentrale Gateway** aus SPEC-plattform § 7.1, jetzt gebaut, zuerst mit dem Transport WebSocket für die
   Desktop-App. Die Instanzen schicken unverändert Standard-Web-Push. Verworfen: ein eigener Zustellweg „Desktop“ in
   jeder Instanz (an der vorhandenen Zustellung vorbei, Verbindungen in der API statt im Worker) und jeder Verein als
   eigener Push-Endpunkt (kleiner, aber am Ziel der Spezifikation vorbei).
4. Das Gateway liegt als Paket `clubforge.pushgw` **im selben Image** wie der Server und läuft als eigener Compose-Dienst.
   Abweichung von SPEC-plattform § 7.1 (`services/push-gateway`): kein zweites Lockfile und kein zweiter Docker-Build;
   es nutzt nur Bibliotheken, die der Server ohnehin hat. Ein Umzug in ein eigenes Verzeichnis bleibt einfach.
5. Signierung später. Bis dahin zeigt macOS beim ersten Start eine Warnung (Rechtsklick › Öffnen), Windows SmartScreen.
   Ad-hoc-signierte Neubauten fragen unter macOS einmal nach dem Zugriff auf den Schlüsselbund.

## Folgen

- Befunde des Spikes unter macOS (WKWebView, `tauri://localhost`): Worker laden keine weiteren Dateien vom eigenen
  Ursprung, SharedWorker haben kein IndexedDB. Der Desktop-Export bündelt den PowerSync-Worker deshalb in eine Datei
  mit eingebetteter wasm-Datei und öffnet die Datenbank ohne Mehr-Tab-Modus. Bei einem PowerSync-Update prüft der
  Build-Schritt, dass die erwartete wasm-Datei noch da ist.
- Mitteilungen kommen nur, solange die App läuft (Tray, Autostart). Mit einem Apple-Developer-Account kommt APNs als
  zweiter Transport im Gateway dazu.
- Die Instanzen brauchen CORS für die Herkunft der Desktop-App und offene Kartenkacheln (`/maps/`).
- Windows wird in GitHub Actions gebaut (`desktop.yml`, nur Tags und von Hand, Minuten sind knapp), macOS lokal.
