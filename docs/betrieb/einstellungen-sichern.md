# Einstellungen sichern

clubforge hält jede Nacht ab 3 Uhr den Stand aller Einstellungen fest, wenn sich seit dem letzten Mal etwas geändert hat. Unter
**Verwaltung › Änderungsverlauf** sehen Vereins-Admins, was sich geändert hat, und können vieles zurücknehmen. Dafür ist nichts
einzurichten. Zusätzlich kann jeder Stand verschlüsselt an einen Ort außerhalb des Servers gehen.

Das ersetzt kein [Backup](backups.md): Termine, Chats, Mitglieder und wer welche Rolle hat stehen nicht darin.

## Was festgehalten wird

- Vereinseinstellungen, Module, Vereinsrollen, Abteilungen, Gruppen und ihre Rechte, Orte, Verhaltensregeln und Wortfilter
- Anmeldewege, Freigaben, Apps, Mitgliederquelle und Google-Gruppen
- Plugins mit Fassung, Einstellungen, Gruppen und Rollen
- Bildschirme, Kalender für die Website, Google-Kalender, Ordner in Google Drive, Dienstkonten und Webhooks

**Nicht darin** stehen Passwörter, Schlüssel und andere Geheimnisse. Der Verlauf zeigt nur, dass eines gesetzt ist und wann es sich
geändert hat. Von Webhooks steht nur der Server da, weil ihre Adresse selbst ein Geheimnis enthalten kann. Private Gruppen erscheinen ohne
Namen. Personen stehen nur mit ihrer Kennung darin.

„Ohne Eintrag im Protokoll“ heißt: Die Einstellung hat sich geändert, ohne dass das Protokoll jemanden nennt, etwa direkt in der
Datenbank. Bei Einstellungen, die clubforge nicht lückenlos protokolliert (zum Beispiel Gruppen und Plugins), fehlt diese Angabe.

## Zurücknehmen

Vor jedem Zurücknehmen zeigt clubforge, was jetzt gilt und was danach gelten würde, und fragt nach. Ändert in der Zwischenzeit jemand
etwas, beginnt die Rückfrage von vorn.

| Geht | Geht nicht |
|---|---|
| Vereinseinstellungen, jedes Feld für sich | Einstellungen der Anmeldung, damit sich niemand aussperrt |
| Vereinsrollen; eine gelöschte entsteht neu, aber ohne Personen und Rechte | Geheimnisse, der Verlauf kennt sie nicht |
| Zuordnungen von Google-Gruppen | Plugins, Bildschirme, Freigaben und Übriges: dort ändern, wo es eingestellt wird |
| Orte, Namen von Abteilungen, Angaben nicht privater Gruppen | |

## Verschlüsselte Kopie einrichten

1. Auf dem **eigenen Rechner** ein Schlüsselpaar erzeugen, nicht auf dem Server ([age](https://age-encryption.org), zum Beispiel
   `brew install age` oder `apt install age`):

   ```bash
   age-keygen -o einstellungen-schluessel.txt
   ```

2. Die Datei gehört in den Passwortmanager des Vereins, mit Zugriff für **zwei** Personen. Ohne sie kann niemand die Kopie lesen, auch
   clubforge nicht.
3. Unter **Verwaltung › Änderungsverlauf › Kopie einrichten** den Ort wählen und den **öffentlichen** Schlüssel eintragen (`age1…`). Mehrere
   Schlüssel sind möglich, jeder öffnet jede Datei.

Der aktuelle Stand geht gleich danach an den neuen Ort, spätere mit jeder Änderung. Jeder Stand ist eine eigene Datei, clubforge überschreibt
und löscht dort nichts. Wer alte Kopien loswerden will, löscht sie selbst.

### Google Drive

Das Modul muss eingeschaltet und ein Konto verbunden sein ([Google Drive](google-drive.md)). Am besten liegt der Ordner in einer
**geteilten Ablage**, die nur wenige öffnen können. Das verbundene Konto bekommt dort die Rolle **Mitwirkende**: Es darf ablegen, aber nicht
löschen. Wer den Server übernimmt, kann die Kopien dann nicht entfernen. Die Verwaltung zeigt, wer den Ordner öffnen kann, und warnt, wenn
er für alle mit dem Link offen ist oder das Konto dort löschen darf.

### Speicher für Sicherungen (S3)

Ist für die Backups ein S3-Speicher eingetragen (`BACKUP_S3_*` in `deploy/.env`, siehe
[Backups](backups.md#kopie-außerhalb-des-servers)), steht er zur Wahl. Die Dateien liegen unter `<BACKUP_S3_PREFIX>-einstellungen/`,
getrennt von den Backups: `backup.sh` räumt dort nicht auf. Eine Lifecycle-Regel für den ganzen Bucket löscht sie trotzdem; sie sollte
nur für das Präfix der Backups gelten.

## Wenn keine Kopie ankommt

Der Grund steht auf der Seite, der nächste Versuch läuft nach einer halben Stunde von selbst. Nach zwei Tagen bekommen die Vereins-Admins
einen Hinweis und die Startseite der Verwaltung nennt es unter „Zu erledigen“. Fehlt die letzte Datei am Ort, legt clubforge sie neu ab.

## Kopie lesen

```bash
age --decrypt -i einstellungen-schluessel.txt clubforge-einstellungen-2027-01-10T030004.json.age > stand.json
```

Die Datei ist lesbares JSON: `format` (Fassung des Aufbaus), `clubforge` (Version des Servers), `at` (Zeitpunkt) und `settings` mit allen
Abschnitten. Ein Einspielen auf Knopfdruck gibt es nicht; nach einem Totalausfall stellt das [Backup](backups.md#wiederherstellen) alles
wieder her, die Kopie dient zum Nachsehen.

Schlüssel wechseln: neues Paar erzeugen und den alten öffentlichen Schlüssel ersetzen. Ältere Dateien öffnet
weiterhin nur der alte Schlüssel, deshalb aufheben.
