# Datenschutz-Hinweise für den Betrieb

Das ist eine praktische Checkliste, keine Rechtsberatung. Der Verein bleibt **Verantwortlicher** im Sinne der DSGVO; die
Datenschutzbeauftragte bzw. der Datenschutzbeauftragte des Vereins (falls vorhanden) gehört in die Planung.

## Der eigene Server ist der Kern

Bei clubforge liegen die Vereinsdaten auf dem Server des Vereins, nicht bei einem Anbieter der App. Das heißt aber auch:
Server, Zugänge und Backups sind eure Verantwortung. Wer Root-Zugang hat, kann alle Daten lesen; die Ende-zu-Ende-Verschlüsselung
von Nachrichten gibt es bewusst nicht (Spezifikation § 1.3).

## 1. Auftragsverarbeitung (AVV) mit dem Hoster

Der Hoster verarbeitet in eurem Auftrag Daten auf seinen Servern. Dafür braucht ihr einen **Vertrag zur Auftragsverarbeitung**
(Art. 28 DSGVO):

| Anbieter | Wo |
|---|---|
| Hetzner | In der Konsole (Verwaltung, „Auftragsverarbeitung“ bzw. „AV-Vertrag“) abschließen und herunterladen |
| AWS | AWS Data Processing Addendum, gilt über die Servicebedingungen; in AWS Artifact einsehbar |
| Google Cloud | Cloud Data Processing Addendum, in den Kontoeinstellungen/ der Konsole annehmen |

Ablegen: Vertrag, Datum, Ansprechperson in der Dokumentation des Vereins. Dasselbe gilt für weitere Dienstleister in der Kette:
**Mailversand** (SMTP-Anbieter), **Objektspeicher für Anhänge** und **für Backup-Kopien**, **Domain/DNS**-Anbieter, ggf. der
Überwachungsdienst (er sieht nur die Adresse und die Erreichbarkeit, keine Vereinsdaten).

## 2. Serverstandort

- **EU/EWR** wählen: Hetzner (Falkenstein, Nürnberg, Helsinki), AWS `eu-central-1` (Frankfurt) / `eu-north-1` / `eu-west-1`,
  Google `europe-west3` (Frankfurt) / `europe-west1` / `europe-west4`. Die Vorlagen unter `deploy/cloud/` setzen EU-Standorte als
  Vorgabe.
- Bei US-Konzernen (AWS, Google) bleibt die Frage nach Zugriffen aus Drittländern; mit dem DPA und den dortigen
  Standardvertragsklauseln ist das regelbar, aber ein zusätzlicher Prüfpunkt. Hetzner (deutsches Unternehmen) vereinfacht das.
- Backup-Kopien gehören in dieselbe Rechtszone. Der Objektspeicher soll in der EU liegen, und die Dateien sind ohnehin
  verschlüsselt (siehe unten).

## 3. Verschlüsselung

| Was | Stand |
|---|---|
| Übertragung | HTTPS mit Zertifikaten von Let's Encrypt, HSTS aktiv |
| Backups | Verschlüsselt (age), Schlüssel nicht auf dem Server und nicht beim Speicher ([Backups](backups.md)) |
| Daten auf dem Server (ruhend) | **Nicht durch diese Installation** verschlüsselt. Die Spezifikation (NF-SEC-04) fordert einen verschlüsselten Datenträger (LUKS) mit Entsperren per Clevis/Tang oder Passphrase. Der Installer richtet das **nicht** ein. AWS-Platten sind mit der Vorlage verschlüsselt, Google verschlüsselt Platten standardmäßig; bei Hetzner und sonstigen Servern ist das ein manueller Zusatz. |
| Passwörter in Zitadel | Gehasht (bcrypt/Argon2 je Zitadel-Standard) |
| Geheimnisse | `deploy/.env` (Modus 600, nur `clubforge` und root), nie einchecken |

Volle Platten-Verschlüsselung schützt bei Zugriff auf Datenträger oder Snapshots (Hoster, Ausmusterung), nicht gegen Angriffe auf
das laufende System oder Personen mit Server-Zugang.

## 4. Zugriffe und Sicherheit

- SSH nur mit Schlüsseln, am besten nur von bekannten Adressen (`ssh_allowed_cidrs` in den Vorlagen, `ufw`).
- Zugang zum Server **nur für wenige Personen**, mit persönlichen Konten und Protokoll in einer Liste.
- Zitadel-Verwaltung mit `CONSOLE_ALLOW` einschränken ([Erster Login](erster-login.md#die-zitadel-verwaltung)).
- Sicherheitsupdates laufen automatisch; Neustarts nach Kernel-Updates nicht ([Updates](updates.md)).
- Nach Weggang einer Admin-Person: SSH-Schlüssel entfernen, `.env`-Geheimnisse bei Bedarf wechseln, Zitadel-Admin-Passwort ändern.

## 5. Speicherdauer und Löschen

| Daten | Dauer |
|---|---|
| Glocke (Benachrichtigungen in der App) | 90 Tage |
| Server-Logs | 14 Tage (Container-Logs rotieren nach 10 MB × 5 Dateien) |
| Audit-Log | 2 Jahre |
| Selbstlöschende Nachrichten | endgültig gelöscht spätestens 1 Stunde nach Ablauf; **in Backups bis zu 30 Tage länger** |
| Backups | 30 Tage rollierend |

Das gehört in die Datenschutzerklärung des Vereins (und in den Hinweis der App beim Einschalten selbstlöschender Nachrichten).
Die genauen Fristen stehen in der Spezifikation (§ 10.4); einzelne Fristen setzt die Software mit späteren Versionen um, prüft
den Stand in den Release-Hinweisen.

## Anhänge

Fotos, Dokumente und GPX-Strecken liegen im **Object Storage des Vereins** ([Anhänge](anhaenge.md)), nicht beim Anbieter der App.
Der Anbieter des Speichers ist Auftragsverarbeiter: AVV abschließen (siehe oben), Standort in der EU, Bucket privat. Die
Dateien sind nicht Ende-zu-Ende-verschlüsselt; wer Zugang zum Bucket und zur `.env` hat, kann sie lesen. Die Backups des Vereinsservers
enthalten nur die Metadaten, nicht die Dateien ([Backups](backups.md#anhänge-im-object-storage)).

Der Server bereinigt Anhänge vor dem Speichern:

- **Bilder** werden von EXIF- und GPS-Angaben befreit (Aufnahmeort, Zeit, Gerät).
- **GPX-Dateien** verlieren Zeitstempel, Herzfrequenz und ähnliche Sensordaten; es bleibt die Strecke.

Karten kommen vom eigenen Server ([Karten](karten.md)); kein Kartendienst eines Dritten erfährt, wer welche Strecke oder
welchen Ort ansieht. Erst „Route planen“ übergibt die Koordinaten des Ziels an die Karten-App des Geräts.

Ohne Object Storage gibt es keine Anhänge, dann entfällt dieser Abschnitt. Die Speicherdauer richtet sich nach dem Beitrag, an dem
ein Anhang hängt; gelöschte Anhänge bleiben bei aktivierter Versionierung am Bucket bis zum Ablauf der Lebenszyklus-Regel erhalten
(in die Datenschutzerklärung aufnehmen).

## 6. Dokumentation, die ihr braucht

- **Verzeichnis von Verarbeitungstätigkeiten** (Art. 30): Zweck, Datenarten (Name, E-Mail, Termine, Nachrichten, Profilangaben),
  Empfänger (Hoster, Mailanbieter), Fristen, technisch-organisatorische Maßnahmen (dieses Dokument liefert Bausteine).
- **Datenschutzerklärung** für Mitglieder und Hinweis zu Push-Diensten der Plattformen (Apple/Google), sobald mobile Push-Nachrichten
  genutzt werden.
- **Auftragsverarbeitungsverträge** (siehe oben) und die Liste der Zugriffsberechtigten.
- **Restore-Protokoll** ([Backups](backups.md#restore-test-vierteljährlich)) als Nachweis, dass die Wiederherstellung funktioniert.
- **Meldeweg bei Datenpannen** (72 Stunden, Art. 33): wer informiert wen.

## 7. Auskunft und Löschung

Personen können Auskunft und Löschung verlangen. Technisch: Mitglied auf `inactive`/`blocked` setzen oder löschen, das
Zitadel-Konto in der Verwaltung entfernen. Beachten, dass Backups bis zu 30 Tage alte Stände enthalten; sie laufen von selbst
aus.
