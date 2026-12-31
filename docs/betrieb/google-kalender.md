# Google-Kalender (optional)

Wer im Verein Google Workspace nutzt, kann Termine aus der App automatisch in die Google-Kalender des Vereins
übertragen lassen, z. B. für einen Kalender auf der Website oder für Mitglieder ohne App. Das ist ein **optionales
Modul**: Ohne Einrichtung passiert nichts, und nichts verlässt den Server.

Die Übertragung geht **nur in eine Richtung** (App → Google). Änderungen in Google kommen nicht in die App zurück und
werden beim nächsten Abgleich überschrieben.

## Was übertragen wird und was nie

| Termin | Kalender |
|---|---|
| Sichtbarkeit „Verein“ | gemeinsamer Kalender |
| Termin einer **offenen** Gruppe | nur wenn zugeordnet: Kalender der Gruppe, sonst der ihrer Abteilung; sonst gar nicht |
| Termin einer Gruppe „auf Anfrage“ oder einer privaten Gruppe | **nie** |
| privater Termin | **nie** |

Übertragen werden Titel (bei Absage mit „ABGESAGT: “ davor, dazu der Grund der Absage), Beginn und
Ende mit Zeitzone (ganztägige Termine als ganze Tage), Ort, eine gekürzte Beschreibung, ein Link zum Termin in der App und der Hinweis:

> Wird automatisch aus der Vereins-App übertragen; Änderungen hier werden beim nächsten Abgleich überschrieben.

**Nie** übertragen werden: wer zugesagt hat, Kommentare, Gäste, Mitfahrten, Nachrichten, Telefonnummern oder sonst
irgendetwas über einzelne Personen. Ein Termin, der gelöscht wird oder nicht mehr zu einem Kalender passt (z. B. weil
die Gruppe privat wird), wird auch in Google gelöscht, auch wenn er schon vorbei ist. Neu übertragen und aktualisiert
werden die Termine im Planungsfenster der App (etwa ein Jahr voraus); vergangene Termine bleiben sonst in Google, wie
sie sind.

Hat ein Termin ein **Videotreffen**, steht im Kalender nur „Videotreffen, Link in der App“: Wer den Link kennt, kann
teilnehmen, und den Kalender lesen oft mehr Leute als den Termin. Mit dem Schalter „Links zu Videotreffen übertragen“
kommen Link, Telefonnummer und PIN mit. Was jemand selbst in die Beschreibung geschrieben hat, wird in jedem Fall
übertragen, auch eine dort eingefügte Einladung.

Gruppen-Termine landen **nie automatisch** im gemeinsamen Kalender: In der App sehen sie nur die Mitglieder der Gruppe.
Wer sie in Google haben möchte, ordnet der Gruppe oder ihrer Abteilung ausdrücklich einen Kalender zu.

## Einrichten

Ihr braucht ein Google-Konto mit Zugriff auf die Kalender des Vereins und etwa 15 Minuten.

1. **Projekt anlegen.** In der [Google Cloud Console](https://console.cloud.google.com/) ein Projekt anlegen, z. B.
   „Vereins-App“. Unter „APIs und Dienste“ die **Google Calendar API** aktivieren. Kosten entstehen dabei nicht.
2. **Service Account anlegen.** Unter „IAM und Verwaltung“ › „Dienstkonten“ ein Dienstkonto anlegen (Name z. B.
   `vereins-app`, keine Rollen nötig). Beim Dienstkonto unter „Schlüssel“ › „Schlüssel hinzufügen“ einen neuen
   **JSON-Schlüssel** erstellen. Die Datei wird heruntergeladen; sie ist ein Passwort, also nicht weitergeben und nach
   dem Hochladen löschen.
3. **Kalender freigeben.** Für jeden Kalender, der Termine bekommen soll, in Google Kalender unter „Einstellungen und
   Freigabe“ › „Für bestimmte Personen freigeben“ die E-Mail-Adresse des Dienstkontos (endet auf
   `…iam.gserviceaccount.com`) mit der Berechtigung **„Änderungen an Terminen vornehmen“** eintragen. Unter
   „Kalender integrieren“ steht die **Kalender-ID** (oft `…@group.calendar.google.com`); die braucht ihr gleich.
   Tipp: In die Beschreibung des Kalenders den obigen Hinweis schreiben, damit niemand dort Termine pflegt.
4. **In der App hinterlegen.** Das Modul ist standardmäßig aus: Als Vereins-Admin zuerst unter Verwaltung › **Module**
   „Google-Kalender“ einschalten, dann Verwaltung › **Google-Kalender** öffnen.
   - Den Inhalt der JSON-Datei in das Feld „Schlüssel des Service Accounts“ einfügen und speichern. Danach erscheint die
     Adresse des Dienstkontos; den Schlüssel selbst zeigt die App nie wieder an.
   - Die Kalender-ID des **gemeinsamen Kalenders** eintragen (leer lassen, wenn Vereinstermine nicht übertragen werden
     sollen).
   - Optional für einzelne **Abteilungen** oder **offene Gruppen** einen eigenen Kalender zuordnen; nur dann gehen
     deren Termine nach Google.
   - **Abgleich einschalten.** Binnen etwa einer Minute erscheinen die Termine in Google.

Der Status zeigt, wann zuletzt abgeglichen wurde, wie viele Termine in Google stehen und wie viele noch warten. Schlägt
etwas fehl (z. B. Kalender nicht freigegeben), steht dort der letzte Fehler; die App versucht es mit wachsendem Abstand
erneut (1, 5, 30 Minuten, dann alle 2 Stunden).

## Wie der Abgleich läuft

- Jede Änderung an einem Termin oder einer Gruppe stellt die betroffenen Termine in eine Warteschlange; der `worker` arbeitet
  sie in einem eigenen Faden ab (binnen etwa einer Minute), damit ein langsames Google Benachrichtigungen und Mails nicht
  aufhält.
- Ist Google oder der Zugang gestört (Netz, Schlüssel ungültig, Google meldet einen Fehler auf seiner Seite), bricht der
  Durchlauf ab und die ganze Warteschlange wartet (1, 5, 30 Minuten, dann alle 2 Stunden), statt jeden Termin einzeln
  scheitern zu lassen.
- Jeder Termin hat in Google eine feste ID (aus der ID in der App), deshalb entstehen keine doppelten Einträge, auch
  nicht nach einem Neustart oder einer Wiederherstellung aus dem Backup.
- Einmal am Tag gleicht der Worker alle Termine vollständig ab und setzt dabei Änderungen zurück, die jemand direkt in
  Google gemacht hat. „Jetzt alles neu abgleichen“ in der Verwaltung tut das sofort, z. B. nach einer neuen
  Kalender-Zuordnung.

## Ausschalten und Entfernen

- **Ausschalten:** Schalter „Abgleich eingeschaltet“ aus. Stehen schon Termine in Google, fragt die App, ob sie dort
  gelöscht werden sollen („Ausschalten und aus Google entfernen“) oder stehen bleiben („Nur ausschalten“; sie werden
  dann nicht mehr aktualisiert).
- **Alles aus Google entfernen:** schaltet ab und löscht alle übertragenen Termine in Google (der Schlüssel muss dafür
  noch hinterlegt sein). Der Status zeigt „Wird aus Google entfernt …“, bis alles weg ist.
- **Ganz entfernen:** Erst „Alles aus Google entfernen“, dann den Schlüssel in der App und in der Google Cloud Console
  löschen (oder das ganze Projekt).
- **Modul ausschalten** (Verwaltung › Module): Der Abgleich hält an und die Seite „Google-Kalender“ verschwindet;
  übertragene Termine bleiben in Google stehen. Wer sie dort nicht mehr haben will, wählt vorher „Alles aus Google
  entfernen“. Ein schon angefordertes Entfernen läuft auch bei ausgeschaltetem Modul zu Ende.

## Warum der Schlüssel in der Datenbank liegt (und nicht in `deploy/.env`)

Der JSON-Schlüssel liegt **verschlüsselt** in der Datenbank (Tabelle `gcal_config`), verschlüsselt mit `CF_SECRET_KEY`
aus `deploy/.env`, genau wie die Zugangsschlüssel der Kalender-Abos. Gründe:

- Einrichten können Vereins-Admins in der App, ohne SSH-Zugang zum Server und ohne Neustart; das ist im Verein meist
  nicht dieselbe Person wie die, die den Server betreibt.
- Ohne `CF_SECRET_KEY` ist der Schlüssel wertlos, auch in einem Datenbank-Dump. Die Backups sind zusätzlich
  verschlüsselt (siehe [Backups](backups.md)).
- Die API gibt den Schlüssel nie heraus; das Protokoll vermerkt Änderungen ohne den Schlüssel.

Wer `CF_SECRET_KEY` wechselt, muss den Schlüssel danach in der App neu hinterlegen.

## Datenschutz

Google ist bei diesem Modul ein weiterer Empfänger. Übertragen werden nur Termindaten, die ohnehin für den ganzen
Verein oder eine offene Gruppe gedacht sind, keine Daten über Personen. Wer den Kalender öffentlich macht oder auf der
Website einbindet, macht diese Termine öffentlich; das entscheidet der Verein. Hinweise zur Auftragsverarbeitung mit
Google Workspace gehören in das Verzeichnis der Verarbeitungstätigkeiten des Vereins (siehe
[Datenschutz](datenschutz.md)).
