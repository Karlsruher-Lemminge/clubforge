# Betrieb: clubforge auf einem eigenen Server

Diese Anleitung ist für Ehrenamtliche im Verein, die einen kleinen Server mieten und betreiben. Etwas Technik-Erfahrung
(SSH, Texteditor, DNS-Einträge setzen) genügt. Der Ablauf in Kürze:

1. Einen kleinen Server mieten (ab etwa 7 € im Monat), z. B. bei Hetzner.
2. Bei der Domain des Vereins zwei DNS-Namen auf den Server zeigen lassen: `app.` und `sync.` (mit Zitadel auch `login.`).
3. Einen Befehl ausführen (Installer) oder eine Vorlage für den Anbieter nutzen.
4. Erste Admin-Person anlegen, anmelden, fertig. Zertifikat (Let's Encrypt), Backups und Sicherheitsupdates laufen von allein.

## Inhalt

| Seite | Wofür |
|---|---|
| [**Vom leeren Konto zum Vereinsserver**](vom-konto-zum-verein.md) | Schritt für Schritt bei Hetzner: Konto, DNS, Vereinsdesign, Server, Admin, Backup |
| [Voraussetzungen und Kosten](voraussetzungen.md) | Was ihr braucht und was es kostet, optionale Dienste |
| [DNS](dns.md) | Die Namen, typische Fehler |
| [Installation](installation.md) | Installer, cloud-init, manuell, Vorlagen je Anbieter |
| [Vereinsmarke](vereinsmarke.md) | Name, Logo, Farben und Begriffe beim Installieren und später ändern |
| [Erster Login und Admin](erster-login.md) | Erste Person anlegen, Notzugang, Zitadel-Verwaltung |
| [Anmeldung](anmeldung.md) | Link per Mail, Google Workspace, Microsoft, Keycloak, Zitadel optional |
| [Mitglieder](mitglieder.md) | Woher die Mitglieder kommen, Testpersonen |
| [Testdaten](testdaten.md) | Fiktive Vereine für Test- und Vorführinstanzen, eigene Daten überlagern |
| [Mitgliederquelle](mitgliederquelle.md) | Abgleich mit easyVerein, CSV oder eigenem Dienst, Adressen und Kennungen, Konten in Zitadel |
| [Mail](mail.md) | SMTP (auch für die Anmeldung per Link), SPF, DKIM |
| [Anhänge](anhaenge.md) | Object Storage (S3) einrichten, optional; Hetzner, andere Anbieter, Testsystem |
| [Karten](karten.md) | Kartenkacheln der Region laden, optional; Speicherbedarf, Aktualisieren, Namensnennung |
| [Suche](suche.md) | Volltext und Synonyme; optional semantische Suche mit lokalem Modell |
| [Feiertage im Kalender](feiertage.md) | Optional: gesetzliche Feiertage eines Bundeslands, Sonderfälle |
| [Google-Gruppen](google-gruppen.md) | Optional: Mitglieder von Google-Gruppen automatisch in Gruppen der App aufnehmen |
| [Google-Kalender](google-kalender.md) | Optional: Termine automatisch in die Google-Kalender des Vereins |
| [Einstellungen sichern](einstellungen-sichern.md) | Änderungsverlauf der Einstellungen und ihre verschlüsselte Kopie |
| [Google Drive](google-drive.md) | Optional: Pläne aus Plugins als PDF in einem Ordner des Vereins |
| [Videotreffen](videotreffen.md) | Optional: Google Meet direkt am Termin erstellen, mit einem Workspace-Konto des Vereins |
| [Zugriff für Programme](../mcp/verwalten.md) | Optional: Mitglieder verbinden eigene Programme und Assistenten, mit persönlichen Keys oder über eine Anmeldeseite |
| [Apps](apps.md) | Optional: eigene Apps des Vereins, bei denen sich Mitglieder mit ihrem Vereinskonto anmelden |
| [Integrationen](../api/integration.md) | Optional: Dienstkonten, Erweiterungsdaten und Webhooks für eigene Werkzeuge des Vereins |
| [Plugins](../plugins/betrieb.md) | Optional: Erweiterungen hochladen, freigeben, aktualisieren; Dienste neben clubforge |
| [Backups und Wiederherstellen](backups.md) | Verschlüsselte Backups, Schlüssel, Restore-Test |
| [Updates und Versionen](updates.md) | Neue Version einspielen, Rückweg, Hinweise je Version |
| [Am Computer installieren](desktop-app.md) | Web-App als Programm in Chrome, Edge und Safari; Desktop-App (Vorschau); Offline-Start und Updates |
| [Mitteilungen in der App](app-push.md) | Push auf iPhone und Android über das Push-Gateway, Build-Variablen für Herausgeber |
| [Push-Gateway](push-gateway.md) | Mitteilungen auf iPhone, Android und in der Desktop-App: was der Verein einträgt, Betrieb des Dienstes |
| [Bildschirm im Vereinsheim](bildschirm.md) | Kommende Termine auf Fernseher oder Tablet zeigen, ohne Konto |
| [Kalender für die Website](website-kalender.md) | Kommende Termine auf der eigenen Website zeigen und als Kalender-Abo anbieten, ohne Konto |
| [Wartung und Hinweise](wartung.md) | Wartungsfenster ankündigen, Systemhinweise für alle |
| [Überwachung](ueberwachung.md) | Gesundheitsprüfung, Alarm bei Ausfall |
| [Datenschutz](datenschutz.md) | Auftragsverarbeitung, Serverstandort, Verschlüsselung, Löschanfragen und Fristen |
| [Fehlerbehebung](fehlerbehebung.md) | Häufige Fehler und Lösungen |
| [Deinstallation](deinstallation.md) | Sauber abbauen |
| [Erprobt](erprobt.md) | Was auf echter Hardware getestet ist |
| [Skalierung](skalierung.md) | Lasttest mit 100, 250 und 500 Mitgliedern, Engpässe und Abhilfe |
| [PowerSync-Patch](powersync-patch.md) | Eigener Patch für den Postgres-Speicher von PowerSync: Änderung, Tests, Messung, Einsetzen |

Was der Verein in der App selbst einstellt (Module, Begriffe, Marke, Verhaltensregeln, Infoseiten, Mitgliederquelle,
Google-Kalender, Integrationen), pflegen Vereins-Admins in der Web-App unter **Verein › Verwaltung** (am Desktop „Verwaltung“ in der Seitenleiste); dafür braucht es
keinen Zugang zum Server.

## Was läuft wo

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/architektur-dunkel.svg">
    <img src="../assets/architektur-hell.svg" alt="Architektur: Die App spricht über Caddy mit API und PowerSync; PostgreSQL, Worker und auf Wunsch Zitadel laufen auf dem Vereinsserver." width="100%">
  </picture>
</p>

Alles läuft in Docker-Containern auf **einem** Server, gesteuert von `deploy/compose.yaml`:

| Dienst | Aufgabe | von außen erreichbar |
|---|---|---|
| `caddy` | Webserver und Reverse Proxy, holt und erneuert das Zertifikat, liefert Web-App und Kartenkacheln aus | Port 80 und 443 |
| `api`, `worker` | Server der App (Befehle, Suche, Benachrichtigungen) | nur über Caddy |
| `powersync` | Synchronisation zwischen Server und Geräten | nur über Caddy |
| `zitadel-api`, `zitadel-login` (Profil `zitadel`, optional) | Eigener Anmeldedienst (OIDC) | nur über Caddy |
| `s3` (nur Testsystem, Profil `s3`) | VaultS3 als Object Storage für Anhänge, siehe [Anhänge](anhaenge.md); produktiv ein Bucket beim Anbieter | nein |
| `pdfrender` | PDF-Vorschau, abgeschottet: ohne Netz, ohne Zugangsdaten, schreibgeschützt (siehe [Anhänge](anhaenge.md)) | nein |
| `video` (Profil `video`, optional) | Videos im Chat umwandeln, abgeschottet wie `pdfrender` (siehe [Anhänge](anhaenge.md#videos-im-chat-dienst-video)) | nein |
| `postgres` | Datenbank `clubforge`, mit Zitadel auch `zitadel` (ParadeDB, PostgreSQL 17) | nein |
| `embeddings` (Profil `embeddings`, optional) | Sprachmodell für die [semantische Suche](suche.md) | nein |
| `push-gateway` (Profil `push-gateway`, optional) | Eigenes [Push-Gateway](push-gateway.md); die meisten Vereine nutzen ein fremdes | nur über Caddy |
| `web`, `migrate`, mit Zitadel auch `prepare`, `zitadel-init`, `zitadel-bootstrap` | Einmalige Aufgaben: Web-App aus dem Image ins Volume kopieren, Datenbank aktualisieren, Zitadel einrichten | nein |

Von außen sind nur die Ports 22 (SSH), 80 und 443 offen. Alle Namen laufen über dieselbe IP-Adresse:

| Name (Beispiel) | Inhalt |
|---|---|
| `app.mein-verein.example` | Web-App und API |
| `sync.mein-verein.example` | Synchronisation (PowerSync) |
| `login.mein-verein.example` | Nur mit Zitadel: dessen Anmeldung |

Die Namen sind frei wählbar. Ein späterer Wechsel meldet alle Geräte ab (siehe
[Fehlerbehebung](fehlerbehebung.md#hostnamen-nachträglich-ändern)); deshalb vorher festlegen.

Wichtige Orte auf dem Server (bei Installation mit dem Installer):

| Pfad | Inhalt |
|---|---|
| `/opt/clubforge/deploy/` | Betriebsdateien, aus dem Image entpackt (gehört dem Benutzer `clubforge`); `VERSION` nennt die installierte Version |
| `/opt/clubforge/deploy/.env` | **Alle Geheimnisse und Einstellungen.** Nie weitergeben, nie einchecken. Ist Teil jedes Backups. |
| `/var/backups/clubforge/` | Lokale verschlüsselte Backups |
| Docker-Volumes `clubforge_*` | Datenbank (`pgdata`), Schlüssel (`api-keys`), Zitadel-Einrichtung, Zertifikate (`caddy-data`), Kartenkacheln (`maps-data`, nur mit [Karten](karten.md), nicht im Backup), Sprachmodell (`embeddings-model`, nur mit [semantischer Suche](suche.md), nicht im Backup) |

## Skripte in `deploy/`

| Skript | Zweck |
|---|---|
| `install.sh` | Frischer Server komplett einrichten (idempotent, `--dry-run`) |
| `gen-env.sh` | Erzeugt `.env` mit Zufalls-Geheimnissen (`--public` für den Vereinsbetrieb) |
| `admin.sh` | Legt die erste Admin-Person (oder Mitglieder) an; Anmelde-Link ohne Mail (`--link`), zweiten Schritt zurücksetzen (`--reset-second-factor`) |
| `branding.sh` | Vereinsmarke nachträglich ändern (Startwerte; im Betrieb pflegen Admins sie in der App) |
| `check.sh` | Gesundheitsprüfung: DNS, Zertifikat, Endpunkte, Backup |
| `backup.sh`, `restore.sh` | Verschlüsseltes Backup, Wiederherstellung und Restore-Test |
| `update.sh` | Neue Version einspielen, Rückweg, `--announce` |
| `maintenance.sh` | Wartungsfenster ankündigen, beenden, absagen ([Wartung](wartung.md)) |
| `plugin.sh` | Dienst eines Plugins als Container neben clubforge einrichten, aktualisieren, entfernen ([Plugins](../plugins/betrieb.md#dienst-neben-clubforge)) |
| `maps.sh` | Kartenkacheln einer Region laden, erneuern oder entfernen ([Karten](karten.md)) |
| `embeddings.sh` | Semantische Suche einrichten oder entfernen ([Suche](suche.md)) |
| `videos.sh` | Dienst für Videos im Chat einrichten oder entfernen ([Anhänge](anhaenge.md#videos-im-chat-dienst-video)) |
| `powersync-compact.sh` | Sync-Speicher verdichten; läuft von selbst nach jedem Backup |

Der bisherige **Testmodus** (feste Ports 8443 bis 8445, vorhandenes Zertifikat, fiktive Testpersonen) bleibt unverändert
erhalten; er ist im [README](../../README.md#testmodus) beschrieben und gehört nicht in den Vereinsbetrieb.
