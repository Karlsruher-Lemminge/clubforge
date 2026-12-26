# Push-Gateway

**Vereine müssen hier nichts tun.** Das Gateway betreibt das Projekt unter `push.clubforge.org`, weil nur der Herausgeber
der App an iPhones und Android-Geräte senden darf. Diese Seite ist für den Betrieb dieses einen Dienstes und für Projekte,
die eine eigene App herausgeben. Browser-Push der Web-App braucht kein Gateway.

Was ein Verein einträgt: `CF_PUSH_GATEWAY=https://push.clubforge.org` in `deploy/.env`. Welche Geräte das Gateway erreicht,
fragt der Server stündlich ab; kommt ein Weg dazu, bietet die App ihn von selbst an. Antwortet das Gateway nicht, gilt der
letzte Stand einen Tag weiter.

## Was es sieht

| Wer | Sieht | Sieht nicht |
|---|---|---|
| Gateway | Gerätetoken, IP-Adresse bei Anfragen, welches Gerät zu welchem Vereinsserver gehört, Zeitpunkt, Größe, Dringlichkeit, je Gerät eine Kennung für zusammengehörende Mitteilungen | Inhalt, Absender, Namen, welche Geräte zur selben Unterhaltung gehören |
| Apple, Google | Gerätetoken, App, Zeitpunkt, Größe, zufällige Kennung je Verein; nur Apple: Dringlichkeit, den Platzhalter „Neue Mitteilung“ und die Kennung für zusammengehörende Mitteilungen (neu gebildet) | Inhalt, Vereinsname |

Die Kennung für zusammengehörende Mitteilungen lässt eine neue Mitteilung die ältere derselben Unterhaltung ersetzen. Sie ist
auf jedem Gerät eine andere. Aus vielen Mitteilungen zur selben Zeit ließe sich eine Gruppe trotzdem vermuten.

Nachrichten an Handys gehen sofort weiter und werden nicht gespeichert; für die Desktop-App liegen sie verschlüsselt bereit,
bis sie abgeholt sind. Der Kontakt des Vereinsservers (`CF_VAPID_SUBJECT`, oft eine Mailadresse) kommt beim Gateway an, wird
aber weder gespeichert noch protokolliert. Das Zugriffsprotokoll des Containers enthält IP-Adressen und zu
jeder Nachricht Zeitpunkt und Endpunkt (`/v1/push/…`), also ein Gerät und einen Verein: Frist festlegen.

## Einrichten

1. DNS und TLS-Proxy für den Host, Weiterleitung auf `BIND_IP:PUSHGW_PORT` (Standard `127.0.0.1:8446`) mit
   WebSocket-Upgrade. Der Proxy muss `X-Forwarded-For` **setzen, nicht ergänzen**: Danach richten sich die Grenzen je Adresse.
   Anfragen über 16 KB lehnt das Gateway ab.
2. Schlüssel als Dateien in `deploy/pushgw-secrets/` legen (anderer Ort: `PUSHGW_SECRETS_DIR`). Der Container liest sie unter
   `/run/pushgw` als Benutzer 10001: `chown 10001 deploy/pushgw-secrets/* && chmod 400 deploy/pushgw-secrets/*`. Der Ordner
   steht in `.gitignore` und `.dockerignore`. In die Backups des Vereins gehört er nicht; beide Schlüssel lassen sich neu ausstellen.
3. Einstellungen in `deploy/.env`, dann `docker compose -f deploy/compose.yaml --profile push-gateway up -d push-gateway`.
   Schlüssel werden nur beim Start gelesen.

| Variable | Bedeutung |
|---|---|
| `PUSHGW_PUBLIC_URL` | Adresse des Gateways, Standard `https://push.clubforge.org` |
| `PUSHGW_BLOCKED_KEYS` | gesperrte Vereinsserver (VAPID-Schlüssel, durch Komma getrennt) |
| `PUSHGW_APP_IDS` | erlaubte App-Kennungen, Standard `org.clubforge.app` |
| `PUSHGW_APNS_TEAM_ID` | Team-ID des Apple-Kontos |
| `PUSHGW_APNS_KEY_ID`, `PUSHGW_APNS_KEY_FILE` | Schlüssel für die Produktion (App Store, TestFlight), z. B. `/run/pushgw/apns.p8` |
| `PUSHGW_APNS_SANDBOX_KEY_ID`, `PUSHGW_APNS_SANDBOX_KEY_FILE` | Schlüssel für die Sandbox (Builds aus Xcode), optional |
| `PUSHGW_FCM_ACCOUNT_FILE` | Dienstkonto des Firebase-Projekts als JSON, z. B. `/run/pushgw/fcm.json` |

Fehlt ein Schlüssel oder ist er unlesbar, startet das Gateway trotzdem, meldet es im Protokoll und lässt den Weg weg. Das
Firebase-Projekt ohne Analytics anlegen; das Dienstkonto braucht nur das Recht, Nachrichten zu senden.

## Prüfen und überwachen

- `curl https://push.clubforge.org/v1/info` nennt die eingerichteten Wege, z. B. `{"transports":["ws","apns","fcm"]}`. Das heißt:
  Schlüssel geladen. Ob Apple oder Google sie annimmt, zeigt erst eine Zustellung.
  `apns` steht dort nur mit dem Schlüssel für die Produktion; mit der Sandbox allein bietet die App nichts an.
- `GET /healthz` für die Überwachung.
- Protokollzeilen mit **„lehnt das Gateway ab (Einrichtung prüfen)“** sind ein Alarm: Schlüssel, App-Kennung oder Projekt
  stimmen nicht, und niemand auf diesem Weg bekommt Mitteilungen. Geräte gehen dabei nicht verloren.

**Nur gegen nachgebaute Server geprüft**, noch nicht mit echten Konten: die gesamte Zustellung, insbesondere ob Google mit
`validate_only` abgemeldete Ziele erkennt und ob Apple die unsichtbare Test-Mitteilung (Background-Push) wie erwartet
beantwortet. Das gehört zur Abnahme, sobald die Schlüssel da sind.

## Verhalten

- Ein Gerät wird gelöscht, wenn Apple oder Google sein Token ausdrücklich für ungültig erklären oder wenn sich die App lange nicht
  meldet: 90 Tage bei der Desktop-App, 270 Tage bei Handys.
- Neue Geräte prüft eine unsichtbare Test-Mitteilung. Bis Apple oder Google das Token annimmt, sind 10 Nachrichten je Stunde
  erlaubt, danach 120 je Minute und Gerät.
- Antwortet Apple oder Google dreimal in Folge nicht, weist das Gateway Nachrichten auf diesem Weg 30 Sekunden lang sofort ab
  und prüft danach mit einer. Die Vereinsserver versuchen es selbst erneut.
- Dasselbe Token darf höchstens drei Geräte belegen, mit höchstens 10 Anmeldungen je Stunde. Ein benutztes Gerät wird dafür nie
  verdrängt, auch nicht von jemandem, der das Token kennt.
- Ein Prozess, eine SQLite-Datei (Volume `pushgw-data`). Beim ersten Start nach dem Update ergänzt das Gateway fehlende Spalten
  selbst. Zurück auf eine Version vor 0.8.0 geht nur mit Einschränkung: Sie öffnet die Datei und bedient die Desktop-App weiter,
  nimmt aber Nachrichten an Handys an, ohne sie je zuzustellen, und löscht Handys nach 90 Tagen.
