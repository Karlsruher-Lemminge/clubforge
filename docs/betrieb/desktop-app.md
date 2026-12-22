# Am Computer installieren

Die Web-App des Vereins lässt sich am Computer wie ein Programm installieren: eigenes Fenster und Symbol im Dock bzw. in
der Taskleiste, Start auch ohne Netz mit den zuletzt geladenen Daten, Push-Benachrichtigungen und die Zahl ungelesener
Benachrichtigungen am Symbol. Installiert wird die Web-App unter der Adresse des Vereins (`https://app.…`). Daneben
gibt es als Vorschau die [Desktop-App clubforge](#desktop-app-clubforge-vorschau) für mehrere Vereine. Diese Seite
können Vereins-Admins an Mitglieder weitergeben.

## Chrome und Edge (Windows, macOS, Linux)

1. Die Web-App öffnen und anmelden.
2. In der Adressleiste auf das Symbol **Installieren** klicken (Bildschirm mit Pfeil) oder im Menü **⋮ › Streamen,
   speichern und teilen › Seite als App installieren** (Chrome) bzw. **… › Apps › Diese Website als App installieren**
   (Edge) wählen. In der App geht es auch unter **Profil › Geräte › Installieren**.
3. Die App startet in einem eigenen Fenster. Unter **Profil › Geräte** Push für diesen Browser einschalten.

Entfernen: in der App oben rechts im Fenstermenü **Deinstallieren** wählen.

## Safari am Mac (ab macOS 14 Sonoma)

1. Die Web-App in Safari öffnen und anmelden.
2. Im Menü **Ablage › Zum Dock hinzufügen …** wählen und bestätigen.
3. Die App aus dem Dock starten und unter **Profil › Geräte** Push einschalten. Safari übernimmt die Anmeldung beim
   Hinzufügen; danach hat die App eigene Website-Daten, getrennt vom Safari-Fenster.

Entfernen: das Symbol aus dem Programme-Ordner im Benutzerordner (`~/Programme`) in den Papierkorb legen.

## Firefox

Die Web-App läuft in Firefox im Tab, mit Push-Benachrichtigungen. Ein eigenes Fenster und den Offline-Start gibt es
dort nur, wenn die Firefox-Version Web-Apps installieren kann; sonst Chrome oder Edge nehmen.

## iPhone und iPad

In Safari auf **Teilen › Zum Home-Bildschirm** tippen und die App danach vom Home-Bildschirm öffnen. Nur dort gibt es
auf iPhone und iPad Push-Benachrichtigungen (ab iOS/iPadOS 16.4).

## Gut zu wissen

- **Updates**: Nach einem Update des Servers zeigt die App oben „Eine neue Version der App ist da“ mit **Neu laden**. Bis
  dahin läuft die bisherige Fassung weiter; sind alle Fenster der App geschlossen, startet die neue von selbst.
- **Ohne Netz** startet die App mit dem letzten Stand, Zusagen und Nachrichten gehen raus, sobald wieder eine Verbindung
  besteht. Dateien, Bilder und Karten, die noch nicht geladen waren, fehlen dann.
- **Name und Symbol** kommen aus der Vereinsmarke (siehe [Vereinsmarke](vereinsmarke.md#web-app-zum-installieren)).
  Nach einer Änderung übernimmt Chrome sie nach einiger Zeit von selbst; in Safari die App neu zum Dock hinzufügen.
- **Abmelden** in der App entfernt die lokalen Daten wie im Browser. Die installierte App vergisst sie nicht von selbst,
  wenn man nur das Fenster schließt.

## Desktop-App clubforge (Vorschau)

Eine eigene App für macOS und Windows, wie die Handy-App für alle Vereine: Verein über die Adresse verbinden, Anmeldung
im Browser, Mitteilungen des Systems mit Zahl am Symbol. Schließt man das Fenster, läuft sie im Hintergrund weiter
(Menüleiste bzw. Infobereich der Taskleiste), damit Mitteilungen ankommen; beim ersten Start meldet sie sich für den
Autostart an (abschaltbar unter **Profil › Geräte**). Die Vorschau ist noch **nicht signiert**:

- **macOS**: Die App nach **Programme** ziehen, beim ersten Start mit Rechtsklick › **Öffnen** bestätigen. Nach jedem
  Update fragt macOS einmal, ob die App auf den Schlüsselbund zugreifen darf (dort liegt die Anmeldung): **Immer erlauben**.
- **Windows**: Den Installer starten; SmartScreen warnt, **Weitere Informationen › Trotzdem ausführen**.

Mitteilungen kommen über das Push-Gateway des Projekts und nur, solange die App läuft (siehe unten).

## Für den Betrieb

Nichts zu tun: Das Web-App-Manifest (`/api/v1/webapp/manifest.webmanifest`) und die Symbole erzeugt die API aus der
Vereinsmarke, den Service Worker (`/sw.js`, Offline-Start und Web Push) liefert Caddy mit dem Web-Export aus. Der
Service Worker hält die App-Hülle (rund 11 MB: HTML, JavaScript, Schriften, Datenbank-Worker) je Version im Browser
vor; API, Dateien, Karten und Synchronisation gehen immer ans Netz. Die Anmeldung beginnt und endet unter
`/api/v1/auth/…`, also im Bereich der App (`scope` und `start_url` sind `/`): Chrome und Edge zeigen die Seite des
Anmeldedienstes im App-Fenster und kehren danach in die App zurück.

Für die Desktop-App braucht der Server zwei Dinge: die aktuellen Caddyfiles (Kartenkacheln mit CORS) und
`CF_PUSH_GATEWAY=https://push.clubforge.org` in `deploy/.env`, sobald das Gateway des Projekts dort läuft; ohne den Eintrag
läuft die Desktop-App, bekommt aber keine Mitteilungen. Den Zugriff der App auf die Schnittstelle (CORS für
`tauri://localhost` und `http://tauri.localhost`) erlaubt die API von selbst (`CF_DESKTOP_ORIGINS`). Das Gateway selbst
betreibt das Projekt, nicht der Verein (Compose-Dienst `push-gateway`, [Push-Gateway](push-gateway.md), [SPEC-desktop § 3](../spec/docs/SPEC-desktop.md)).
