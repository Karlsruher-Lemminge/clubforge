# Mitteilungen in der App (iPhone und Android)

Die App bekommt Mitteilungen über ein **Push-Gateway**. Es kennt nur Empfänger-Adressen der Geräte, nie Inhalte: Die Instanz
verschlüsselt jede Nachricht für genau ein Gerät, erst das Gerät entschlüsselt sie.

**Stand:** gebaut, aber ohne Apple- und Firebase-Konto nicht auf echten Geräten abgenommen. Solange die Instanz im Manifest unter
`push_gateway_transports` weder `apns` (iPhone) noch `fcm` (Android) meldet, zeigt die App weder Schalter noch Einführungsschritt.

## Für Vereine

- `CF_PUSH_GATEWAY` nennt das Gateway; mehr ist an der Instanz nicht einzustellen. Es muss die Kennung der App kennen, die eure
  Mitglieder nutzen.
- Mitglieder schalten Mitteilungen in der Einführung oder unter **Profil › Geräte** ein. Wer die App schon vor dieser Version nutzte, tut
  es einmal dort. Was gemeldet wird, steht unter **Profil › Benachrichtigungen**.
- Mit mehreren Vereinen steht der Vereinsname vor dem Titel; Antippen öffnet den richtigen Verein.
- Die Zahl am App-Symbol (iPhone) zählt ungelesene Nachrichten in nicht stummen Unterhaltungen und ungelesene Einträge der Glocke, über
  alle Vereine zusammen. Android zeigt am Symbol nur einen Punkt.

### Gerät verloren

**Verwaltung › Mitglieder › Alle Sitzungen beenden** beendet auch die Mitteilungen der Person, sofort und auf allen Geräten, auch im
Browser und in der Desktop-App. Die App meldet sich nach der nächsten Anmeldung selbst wieder an, im Browser schaltet die Person sie neu ein.
Ein einzelnes Gerät entfernt die Person unter **Profil › Geräte**; solange dort jemand angemeldet ist, meldet sich die App beim
nächsten Start wieder an. Läuft eine Sitzung nur ab, enden die Mitteilungen erst, wenn die App wieder geöffnet wird.

### „Neue Mitteilung“ ohne Inhalt

Dann konnte das Gerät nicht entschlüsseln, zum Beispiel nach einem Neustart vor dem ersten Entsperren oder nach dem Abmelden ohne
Verbindung, bis die App wieder mit Verbindung gestartet wird. Kommt es dauerhaft: App öffnen (sie meldet sich neu an), sonst Push unter **Profil › Geräte** aus- und wieder einschalten.

### Ein Verein bleibt stumm

Hat das Gateway das Gerät vergessen, richtet die App den Verein neu ein, der gerade offen ist. Bei den übrigen steht in der Vereinsliste
„Öffnen, damit wieder Mitteilungen kommen“; einmal öffnen genügt. Nutzen Vereine verschiedene Gateways, erfährt das zweite ein neues
Geräte-Token ebenfalls erst beim Öffnen, dafür gibt es keinen Hinweis.

## Für Herausgeber einer App

Mitteilungen gibt es nur in **Mehrvereins-Builds** (`EXPO_PUBLIC_MULTI_CLUB=1`). Ein Build mit fester Adresse nur für einen Verein lädt das
Manifest nicht, weil sonst Farben, Logo und Begriffe nach dem ersten Start vom Build zum Manifest wechseln; er erfährt deshalb auch nichts vom
Gateway und zeigt keine Mitteilungen an.

| Variable beim Build | Bedeutung |
|---|---|
| `CF_NATIVE_PUSH=0` | baut ohne Mitteilungen. Nötig mit kostenlosem Apple-Team, das `aps-environment` nicht signieren darf |
| `GOOGLE_SERVICES_JSON` | Pfad der Datei aus dem Firebase-Projekt (ohne Analytics). Ohne sie bietet die Android-App keine Mitteilungen an |
| `CF_ANDROID_SIGNING` | Datei mit `storeFile`, `storePassword`, `keyAlias`, `keyPassword` des Release-Schlüssels; ohne sie Debug-Signatur |

- **Apple:** Der Build hat zwei Bundle-IDs, `<App>` und `<App>.push` (Notification Service Extension). Beide brauchen ein Profil; `<App>` die
  Fähigkeit „Push Notifications“, beide „Keychain Sharing“. Mit automatischer Signatur legt Xcode das an.
- Entwicklungs-Builds melden sich mit der Umgebung `sandbox` an, TestFlight und Store mit `production`.
- Datei und Schlüssel gehören nicht ins Repository.

## Prüfen ohne Konten

```bash
# Entschlüsselung und Nutzlast, gemeinsame Vektoren (Swift, Kotlin nach `expo prebuild`, Rust)
(cd apps/mobile/modules/push-crypto && swift test)
(cd apps/mobile/android && ./gradlew :push-crypto:testDebugUnitTest)
(cd apps/desktop/src-tauri && cargo test ece)
```

Im Simulator zeigt `xcrun simctl push` nur den Platzhalter. Das ist eine von Apple dokumentierte Grenze: Solche Mitteilungen starten keine
Extension, nur echte Nachrichten über APNs tun es. In einem Prüfaufbau, der die Extension direkt startet, hat sie in ihrem eigenen Prozess
richtig entschlüsselt.

Erst mit Konten zu prüfen: Start der Extension durch iOS, Antippen auf dem iPhone, Zustellung an gesperrte Geräte, nach einem Neustart, im Doze-Modus, Token-Wechsel und Umgebung von TestFlight.
