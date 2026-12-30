# App Store: Build und Datenschutzangaben

Für die Person, die die Mehrvereins-App bei Apple einreicht. Vereine, die nur ihren Server betreiben, brauchen das nicht.

## Build

`apps/mobile/scripts/testflight.sh` baut, signiert und lädt hoch (`--no-upload`: nur Archiv und `.ipa`). Die Zugänge und die
Adressen des Herausgebers stehen außerhalb des Repos, siehe Kopf des Skripts.

### Über GitHub Actions

`.github/workflows/testflight.yml` baut auf einem macOS-Runner und lädt hoch (`apps/mobile/fastlane/Fastfile`). Start von Hand unter
Actions › testflight: `upload`, `build` (ohne Hochladen) oder `status` (liest nur). Der Weg passt, wenn das Apple-Konto einer
Einzelperson gehört: Eingeladene sehen dort App Store Connect, aber weder Zertifikate noch App-IDs. Der Schlüssel bleibt dann im
Repo, und niemand sonst braucht ihn.

Secrets:

- `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_P8_BASE64`: API-Schlüssel des Teams, Rolle App-Manager
- `MATCH_GIT_URL`, `MATCH_DEPLOY_KEY`, `MATCH_PASSWORD`: privates Repo mit dem Verteilungszertifikat (fastlane match); der Lauf liest es nur

Variablen:

- `ASC_BUNDLE_ID`: Bundle-ID der App
- `EXPO_PUBLIC_PRIVACY_URL`, `EXPO_PUBLIC_SUPPORT_URL`, `EXPO_PUBLIC_TERMS_URL`: Seiten des Herausgebers
- `CF_SHARE_EXTENSION`: `1` baut „Teilen“ mit, sonst fehlt es

Fehlende IDs, die Fähigkeit für Mitteilungen und die Profile „clubforge CI …“ legt der Lauf selbst an. Die Build-Nummer ist die
aus `app.json` plus die Nummer des Laufs (`900.7`), denn auch ein von Apple abgewiesener Build verbraucht seine Nummer.

App-Gruppen kennt die Schnittstelle von Apple nicht. Für „Teilen“ legt die Person mit dem Konto im Developer-Portal einmal an: die Gruppe
`group.<App>`, die ID `<App>.share`, und bei beiden IDs unter „App Groups“ diese Gruppe. Danach `CF_SHARE_EXTENSION=1` setzen.

### Was für jeden Weg gilt

**Ein Store-Build braucht `CF_STORE_BUILD=1`.** `testflight.sh` und der Workflow setzen es selbst. Wer das
Archiv in Xcode oder über EAS baut, setzt die Variable zusammen mit `EXPO_PUBLIC_PRIVACY_URL`, `EXPO_PUBLIC_SUPPORT_URL` und
`EXPO_PUBLIC_TERMS_URL` selbst, und zwar für `expo prebuild` **und** für den Build: Der Bündel-Schritt liest die Konfiguration
ein zweites Mal. Für EAS fehlt in `eas.json` noch ein Profil für den Store.

Ohne die Variable läuft der Build ohne Fehler durch, aber:

- niemand prüft, ob die drei Adressen gesetzt sind; fehlende Links lässt die App still weg,
- die Expo-Module kommen vorgebaut und ohne ihre Privacy Manifests ins Paket.

## App Privacy

App Store Connect fragt die Angaben unter „App Privacy“ ab. Sie müssen zum Privacy Manifest im Paket passen
(`COLLECTED_DATA` in `apps/mobile/app.config.ts`; ein Test vergleicht beide Listen). Für **jede** Zeile gilt:

- mit der Person verknüpft: **ja**
- für Tracking verwendet: **nein**
- Zweck: nur **App-Funktion** („App Functionality“)

Erhoben heißt bei Apple: Die Daten verlassen das Gerät und bleiben länger, als die Anfrage dauert. Dass sie auf dem Server des
Vereins liegen und nicht beim Herausgeber, ändert daran nichts.

| Art (`NSPrivacyCollectedDataType…`) | In App Store Connect | Was das bei clubforge ist |
|---|---|---|
| `Name` | Name | Name des Mitglieds |
| `EmailAddress` | Email Address | Adresse für die Anmeldung, Kontaktadresse im Profil |
| `PhoneNumber` | Phone Number | Telefonnummer im Profil (freiwillig) |
| `PhysicalAddress` | Physical Address | Adresse im Profil (nur, wenn der Verein sie anbietet), selbst eingetragen oder aus der Mitgliederverwaltung |
| `OtherUserContactInfo` | Other User Contact Info | Strava- und Instagram-Profil (freiwillig) |
| `EmailsOrTextMessages` | Emails or Text Messages | Nachrichten in Chats und Direktnachrichten |
| `PhotosorVideos` | Photos or Videos | Profilbild, Bilder an Nachrichten, Terminen und Neuigkeiten, Videos im Chat (Modul, standardmäßig aus) |
| `OtherUserContent` | Other User Content | Termine, Zusagen, Kommentare, Umfragen, Dokumente, GPX-Strecken, Text „Über mich“ |
| `PreciseLocation` | Precise Location | Live-Standort im Chat, nur während die Person teilt und die App offen ist (Modul, standardmäßig aus); nur der letzte Punkt, auf rund 11 m gerundet |
| `CustomerSupport` | Customer Support | „Fehler melden“, Meldungen an die Moderation |
| `SearchHistory` | Search History | Suchbegriffe stehen mit der IP-Adresse im Zugriffslog des Servers (keine feste Frist, die letzten 50 MB je Dienst) |
| `UserID` | User ID | Mitglieds-ID, Kennung beim Anmeldedienst |
| `DeviceID` | Device ID | Gerätetoken für Mitteilungen (Push-Token) |
| `ProductInteraction` | Product Interaction | Lesestand von Nachrichten, letzte Nutzung der Sitzung |
| `CrashData` | Crash Data | Absturz-Eintrag in einem Fehlerbericht, nur wenn die Person ihn sendet |
| `OtherDiagnosticData` | Other Diagnostic Data | App-Version und Betriebssystem je Sitzung, technische Angaben im Fehlerbericht |
| `OtherDataTypes` | Other Data Types | Geburtstag, Wohnort und eigene Profilfelder des Vereins (freiwillig) |

**Nicht** anzugeben: Standort im Hintergrund (gibt es nicht; eine hochgeladene Strecke ist ein Inhalt der Person und trägt keine
Zeiten mehr), Kalender (die App liest ihn nicht; einen Termin trägt die Person im Dialog des Systems selbst ein, nur iOS 16 fragt
dafür nach Zugriff), Kontakte, Gesundheit, Käufe, Werbedaten.

Apple nennt das Push-Token bei „Device ID“ nicht ausdrücklich. Es ist eine Kennung des Geräts und wird gespeichert, deshalb steht
es hier. Kommt eine neue Art von Daten dazu, gehört sie in `COLLECTED_DATA`, in diese Tabelle und in die Datenschutzseite.

## Teilen-Erweiterung

„Teilen“ aus anderen Apps (F-CHAT-12) baut `apps/mobile/plugins/with-share.js`: Share Extension `<App>.share` und App-Gruppe `group.<App>`, die App und
Extension brauchen. Mit automatischer Signatur legt Xcode beides an. Mit kostenlosem Team scheiterte das über `xcodebuild` (0.8.17: „Provisioning
profile … doesn't match“ für die App-Gruppe); `CF_SHARE_EXTENSION=0` baut ohne.

- **Angaben zu Daten:** keine zusätzlichen. Die Extension sendet nichts, sie legt den Inhalt nur in der App-Gruppe ab. Die App löscht ihn beim
  Senden, beim Abbrechen oder Verlassen des Chats, Liegengebliebenes beim nächsten Öffnen nach einer Stunde.
- **Risiko bei der Prüfung:** Die Extension öffnet danach die App über die Kette der Responder. Apple sieht dafür keine eigene Schnittstelle vor. Bemängelt
  die Prüfung das, entfällt `openApp()` in `ShareViewController.swift`: Die Extension bittet dann, die App zu öffnen, und der Inhalt wartet dort.
