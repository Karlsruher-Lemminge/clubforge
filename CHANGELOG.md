# Änderungen

Alle nennenswerten Änderungen aus Sicht der Nutzenden und der Vereine, die clubforge betreiben.
Format nach [Keep a Changelog](https://keepachangelog.com/de/1.1.0/), Versionierung nach
[Semantic Versioning](https://semver.org/lang/de/) (Regeln: [docs/versionen.md](docs/versionen.md)).

## [Unveröffentlicht]

### Hinzugefügt

- **Mitfahrten.** Wer mit dem Auto zu einem Termin fährt, bietet im Termin freie Plätze an: Abfahrt, Treffpunkt
  (frei oder ein Vereinsort), Plätze, Notiz und Rückfahrt; dabei lässt sich gleich zusagen. Andere sehen die Belegung
  („1 von 3 frei“), steigen mit einem Tipp zu oder wieder aus, auch offline; ist die Fahrt inzwischen voll, sagt die App
  das. Wer fährt, kann die Fahrt ändern, Mitfahrende entfernen und mit Grund absagen. Wird der Termin abgesagt, sind
  seine Fahrten als „Termin abgesagt“ gekennzeichnet und leben wieder auf, wenn die Absage zurückgenommen wird.
  Wer fährt oder mitfährt, sieht den Termin weiter, auch nach dem Verlassen des Rudels, und kann aussteigen bzw. die
  Fahrt absagen. Ist die Teilnehmerliste eingeschränkt, sehen nur Verantwortliche und die Person, die fährt, wer
  mitfährt; die Belegung sehen alle. Bei einer Person, die man blockiert hat oder von der man blockiert ist, fährt man
  nicht mit.
- **Hinweis in der Terminliste:** „Du fährst bei … mit, 07:30 ab …“, „Du fährst, 2 Mitfahrende“ oder die freien Plätze.
- **Fahrt-Chat** für die Person, die fährt, und die Mitfahrenden. Wer aussteigt, kann nicht mehr schreiben und sieht
  neue Nachrichten nicht mehr; wer neu zusteigt, liest den bisherigen Verlauf.
- **Benachrichtigungen zu Mitfahrten:** neue Fahrt (an Zugesagte ohne Fahrt), jemand steigt zu oder aus (an die Person,
  die fährt), Fahrt geändert und Fahrt abgesagt oder aus der Fahrt entfernt (an die Mitfahrenden, kurz vor der Abfahrt
  mit hoher Priorität).
- **Umfragen und Terminfindung** in Kanälen, Themen, Event-Chats, Fahrt-Chats und Direktnachrichten: Über das Symbol neben dem
  Eingabefeld entsteht eine Umfrage als Nachricht. Abstimmung mit Einfach- oder Mehrfachauswahl (2–20 Optionen), optional
  anonym, mit Frist, „Mitglieder dürfen Optionen ergänzen“ und Ergebnissen sofort, nach der eigenen Stimme oder nach dem
  Ende. Abgestimmt wird direkt in der Nachricht, auch offline; die Stimme lässt sich bis zur Frist ändern. Wer die Umfrage
  angelegt hat, kann sie beenden und wieder öffnen. In Kanal und Thema braucht es das Recht „Umfragen anlegen“.
- **Terminfindung** mit Datum, Datum und Zeit oder Zeitspanne, Antworten Ja / Wenn nötig / Nein, Ergebnis-Matrix und
  markierter bester Option. „Termin anlegen“ öffnet das Termin-Formular vorbelegt und kann alle mit „Ja“ direkt als
  „Dabei“ vormerken (sie werden benachrichtigt).
- **Offene Umfragen** auf der Startseite: Umfragen, bei denen man noch nicht abgestimmt hat.
- Benachrichtigungen „Neue Umfrage in abonnierter Unterhaltung“ und „Umfrage-Erinnerung“ (24 Stunden vor der Frist an
  alle, die noch nicht abgestimmt haben), einzeln einstellbar.
- **Inhalte melden.** Nachrichten (auch Umfragen, Fahrt-Chats und Kommentare), Neuigkeiten und Profile lassen sich
  melden: Grund wählen, optional ein Text und „Person außerdem blockieren“, auch offline. Der Inhalt ist danach für einen
  selbst zugeklappt; melden drei Personen dieselbe Nachricht, ist sie bis zur Entscheidung für alle zugeklappt („Wird
  geprüft“). Die gemeldete Person erfährt nicht, wer gemeldet hat. Höchstens 10 Meldungen am Tag.
- **Prüfen und entscheiden.** Meldungen aus Kanälen, Themen, Event-Chats und Neuigkeiten eines Rudels prüfen dessen
  Admins auf der Rudel-Seite (auch in der App), alles andere die Vereins-Admins unter „Profil → Meldungen prüfen“; nach
  48 Stunden geht eine offene Meldung zusätzlich an die Vereins-Admins. Eine entfernte Neuigkeit wird zurückgezogen und
  geleert. Die Prüfansicht zeigt den Inhalt (auch nach Ablauf
  selbstlöschender Nachrichten), Kontext in Gruppen, Gründe und frühere bestätigte Meldungen. Entscheidungen: verwerfen,
  Inhalt entfernen („Von der Moderation entfernt“), verwarnen, Schreibsperre für 1, 7 oder 30 Tage (im Rudel oder
  vereinsweit) und App-Zugang sperren, jeweils mit Begründung. Jede Entscheidung steht im Audit-Log. Eine App-Sperre
  beendet Anmeldung, Sitzungen, Kalender-Abo und Synchronisation sofort, Push und Mail gibt es danach keine mehr (bis
  auf die Mail über die Sperre selbst); die Mitgliedschaft selbst bleibt unberührt.
- **Verhaltensregeln** pflegen die Vereins-Admins; alle bestätigen sie vor dem ersten Schreiben und nach jeder neuen
  Fassung (bis dahin nur lesen). Regeln und Kontakt stehen unter „Profil → Hilfe & Regeln“, eigene Meldungen mit Ergebnis
  unter „Profil → Meine Meldungen“.
- Benachrichtigungen „Neue Meldung“, „Meldung seit 48 h offen“, „Ergebnis meiner Meldung“ und „Inhalt entfernt,
  Verwarnung oder Sperre“, ohne den gemeldeten Inhalt in Push und Mail.
- **Neuigkeiten.** Wer darf (Vorstand für den ganzen Verein, Rudel-Admins für ihr Rudel), schreibt Ankündigungen mit Titel
  und Text (fett, kursiv, Links, Listen, Überschriften) an den Verein oder an ein oder mehrere Rudel – sofort, als Entwurf
  oder zu einem festen Zeitpunkt. Optionen: oben anheften bis zu einem Datum, Kommentare erlauben, „Wichtig“. Die
  Startseite zeigt angeheftete und die neuesten drei, „Alle Neuigkeiten“ lässt sich nach Rudel filtern; Mitglieder
  reagieren mit Emojis und kommentieren. Benachrichtigung „Neue Neuigkeit“ per Push und Glocke. „Wichtig“ dürfen nur
  Vereinsrollen mit Freigabe (Vorstand) setzen, nach der Rückfrage „An N Personen senden?“; die Mail geht dann an alle in
  der Zielgruppe, auch an Personen, die Mails abgeschaltet haben, mit dem ganzen Text. Nach dem Veröffentlichen
  bleibt die Zielgruppe fest. Fehlt beim geplanten Zeitpunkt das Recht, bleibt die Neuigkeit ein Entwurf und die Glocke
  sagt Bescheid. Neuigkeiten erscheinen in der Suche.
- **Gäste zur Zusage.** Erlaubt ein Termin Gäste, lässt sich zur Zusage „+ Gast“ wählen, mit Namen und optionaler Notiz
  („Probetraining“), höchstens so viele wie eingestellt. Gäste zählen zum Limit („12 von 16 dabei, davon 2 Gäste“) und
  stehen in der Teilnehmerliste als „Gast von …“. Wer absagt, nimmt seine Gäste mit; von der Warteliste rückt nach, wer mit
  seinen Gästen in die freien Plätze passt. Gästenamen werden drei Monate nach dem Termin entfernt.
- **Wartungsfenster und Hinweise für alle.** Vereins-Admins kündigen eine Wartung an (in der App unter Profil › Wartung und
  Hinweise oder mit `deploy/maintenance.sh`), auf Wunsch mit Eintrag in der Glocke. Die Geräte zeigen ab 48 Stunden vorher
  einen Hinweis und während der Wartung „Wartungsarbeiten im Gange“, auch ohne Verbindung; Änderungen warten so lange in der
  Warteschlange. Dazu Systemhinweise mit Text, Stufe und Ablauf. `update.sh --announce 10m` kündigt ein Update vorher an.
- **Mail-Zusammenfassung.** Wer möchte, bekommt täglich (morgens) oder wöchentlich (montags) eine Mail mit den
  nächsten Terminen und der eigenen Antwort, neuen Terminen der eigenen Rudel, Neuigkeiten, Mitfahrten, offenen Umfragen
  und ungelesenen Nachrichten je Unterhaltung. Ohne Inhalt geht keine Mail raus; Texte selbstlöschender Nachrichten
  stehen nie darin. Einstellbar unter Profil › Benachrichtigungen (Standard: wöchentlich), abbestellbar direkt aus der Mail.
- **Einführung beim ersten Login:** Begrüßung, Rudel entdecken und beitreten, Benachrichtigungen erlauben,
  Verhaltensregeln bestätigen (falls nötig) und Mail-Zusammenfassung wählen. Jeder Schritt lässt sich überspringen;
  unter Profil › „Einführung erneut ansehen“ jederzeit wieder aufrufbar.
- **Teilnehmerliste exportieren:** Verantwortliche eines Termins und Admins seiner Rudel laden im Termin eine CSV-Datei
  für Excel (Name, Status, Warteliste, Kommentar, Gäste als „Gast von …“, Mitfahrt). Nur online; jeder Export wird
  protokolliert.
- **Google-Kalender (optional):** Termine an den Verein gehen automatisch in einen gemeinsamen Google-Kalender des
  Vereins, Termine offener Rudel nur in Kalender, die dem Rudel oder seiner Abteilung ausdrücklich zugeordnet sind.
  Private Termine und Namen von Teilnehmenden nie. Beim Ausschalten lässt sich alles Übertragene aus Google entfernen.
  Das Modul ist standardmäßig aus (Verwaltung › Module). Einrichtung durch Vereins-Admins in der App, Anleitung in
  [docs/betrieb/google-kalender.md](docs/betrieb/google-kalender.md).
- **Integrationen.** Vereins-Admins legen unter „Profil › Integrationen“ Dienstkonten für externe Werkzeuge an: mit
  Rechten (Termine lesen, Mitglieder mit ihren freigegebenen Feldern lesen, Benachrichtigungen senden, eigene Daten
  schreiben), auf Wunsch auf ein Rudel beschränkt, mit Tokens, die nur einmal angezeigt werden, ablaufen und sich
  widerrufen lassen, und mit Grenze für Anfragen pro Minute. Werkzeuge legen über die Integrations-API eigene Karten auf
  die Startseite, Abschnitte in Termine und Einträge ins Menü (festes Format mit Titel, Text, Kennzahlen, Liste, Link und
  Knopf); Mitglieder sehen sie per Sync auch offline, ein Knopfdruck geht auch offline raus und landet beim Werkzeug.
  Webhooks melden ausgewählte Ereignisse (Termine, Zusagen, Neuigkeiten, Rudel-Mitgliedschaften) signiert an eine
  öffentliche https-Adresse, mit Wiederholung, Abschalten nach anhaltenden Fehlern und Zustell-Log. Alles Schreiben steht
  im Audit-Log. Das Modul ist standardmäßig aus und wird unter „Verwaltung › Module“ eingeschaltet. Anleitung mit
  Beispiel: [docs/integrationen.md](docs/integrationen.md).
- **Integrationen: Grenzen und Schutz.** Private Rudel bleiben für Dienstkonten unsichtbar (Termine, Mitglieder,
  Beitritte, Karten, Benachrichtigungen). Zusagen zu Terminen mit eingeschränkter Teilnehmerliste melden Webhooks nur als
  Zählung, ohne Person; App-gesperrte Personen fehlen in der Mitgliederliste. Benachrichtigungen haben ein eigenes
  Kontingent (6 je Stunde, an den ganzen Verein 2 am Tag), doppelte werden erkannt. Eigene Daten je Werkzeug höchstens
  5000 Einträge und 2 MB, gelöschte verschwinden nach 30 Tagen ganz; Knöpfe höchstens 10 Mal pro Minute. Links in Karten
  nur per https und mit Angabe der Zieladresse. Webhooks haben 15 Sekunden insgesamt je Zustellung, laufen parallel und
  werden abgebrochen, wenn Abo oder Recht inzwischen weg sind.
- **Anhänge.** Bilder und Dateien (PDF, Office, ZIP, GPX) in Nachrichten (bis 10), an Terminen und Events (bis 10) und
  an Neuigkeiten (bis 10 Bilder, 20 Anhänge); Bilder bis 10 MB, andere Dateien bis 20 MB. Bilder erscheinen als
  Vorschau, ein Tipp öffnet sie groß. Der Server entfernt Ortsangaben und andere Metadaten aus Fotos und prüft den
  Dateityp am Inhalt, nicht am Namen. Ohne Netz zeigen Bilder einen Platzhalter und Dateien einen Hinweis statt eines
  Fehlers; Strecken mit Höhenprofil sind auch offline da.
- **Strecken (GPX) an Terminen:** Distanz, Höhenmeter, Rundkurs, eine Linie und das Höhenprofil direkt im Termin. Wer
  hochlädt, erfährt, ob die Datei Zeitstempel enthält, und kann Start und Ziel (je 300 m) ausblenden; Zeitstempel,
  Puls und Gerätedaten speichert der Server nicht. Strecken eines Termins ersetzen die des Events. Benachrichtigung
  „Strecke hinzugefügt oder geändert“ an alle mit Zusage (Push nur, wenn der Termin in weniger als 24 Stunden beginnt).
- **Profilbild:** im Profil hochladen oder entfernen; es erscheint in Listen und im Verzeichnis.
- Nachrichten dürfen nur aus Anhängen bestehen; Chat-Liste und Benachrichtigung zeigen dann „📷 Foto“ bzw. „📎 Datei“.
- Bilder lassen sich aus der Großansicht melden; die Moderation sieht das Bild und kann es entfernen. Entfernt sie eine
  Neuigkeit oder Nachricht, verschwinden deren Anhänge mit, beim Profil das Profilbild. In der Prüfansicht einer Nachricht
  oder Neuigkeit stehen ihre Anhänge, auch wenn die prüfende Person die Unterhaltung nicht lesen kann. Vereins-Admins
  können Profilbilder entfernen.
- Schutz bei Anhängen: Dateien, die nur GPX heißen, aber keine sind, und Strecken mit mehr als 100.000 Punkten lehnt der
  Server ab; Dateien außer Fotos kommen immer als Download. Bilder bis 25 Megapixel; je Person höchstens 50 Uploads bzw.
  200 MB am Tag, die noch nicht angehängt sind. Der Dateiname bekommt die Endung des erkannten Typs, unsichtbare
  Richtungszeichen fallen weg. Profilbilder ausgetretener Mitglieder sind nicht mehr zu sehen. War eine Datei beim Senden
  einer Nachricht nicht mehr da (lange offline), kommt der Text trotzdem an.
- In der App für iOS und Android: Foto aufnehmen, aus der Mediathek wählen (iPhone-Fotos im HEIC-Format kommen als
  JPEG an) oder eine Datei aus der Dateien-App anhängen.
- **Verwaltung für Vereins-Admins** (im Web in der Seitenleiste, in der App unter Profil › Verwaltung):
  - **Verein:** Name, Kurzname, Farben und Logos (bis 512 KB) sowie die Begriffe für Gruppe, Abteilung, Mitglied, Termin,
    Kanal und Thema mit grammatischem Geschlecht („Gruppe“ statt „Rudel“, „Training“ statt „Termin“). Die Apps übernehmen
    Marke und Begriffe beim nächsten Laden; Farben und Logos (dort nur PNG, JPEG, WebP) gehen auch an die Anmeldeseite
    (sichtbar nach spätestens etwa einer Stunde oder sofort nach einem Neustart von `zitadel-login`). SVG-Logos prüft der
    Server über eine Positivliste (keine Skripte, Editor-Daten oder Verweise nach außen).
  - **Module:** Mitfahrten, Umfragen, Neuigkeiten, Anhänge, Gäste, Direktnachrichten, Verzeichnis und Kalender-Abo lassen
    sich je Verein ausschalten. Ausgeschaltet verschwinden sie aus der App, der Server lehnt sie ab; Daten bleiben erhalten.
  - **Inhalte:** Infoseiten (Markdown) und Links (https) für Seitenleiste und Profil.
  - **Standards:** Erinnerung, Zusagefrist, Warteliste und Gäste für neue Termine; Standardkanäle der Benachrichtigungen.
  - **Profil und Sportarten:** welche Profilfelder angeboten werden und welche Sportarten zur Auswahl stehen.
  - **Mitglieder:** Suche, Status, letzte Anmeldung, Vereinsrollen, Vereins-Admin (die letzte Admin-Person bleibt), alle
    Sitzungen beenden, App sperren und entsperren (mit Grund; gesperrt heißt keine Anmeldung und kein Sync; Vereins-Admins
    erst nach Entzug des Rechts; Entsperren zeigt vorher alle offenen Sperren, auch aus Meldungen).
  - **Struktur:** Abteilungen (Name, Reihenfolge, zugeordnete Rudel) und Vereinsrollen (auch „darf Wichtig senden“).
  - **Orte** anlegen, ändern, archivieren und, solange kein Termin und keine Fahrt sie nutzt, löschen.
  - **Suche:** Synonyme („rad“ findet auch „Fahrrad“) und Neuindizierung im Hintergrund mit Statusanzeige.
  - **Protokoll:** jede Änderung in der Verwaltung, an Wartung und Hinweisen und in der Moderation mit Person, Zeit,
    Stand vorher und nachher; Filter nach Bereich und Zeitraum. Einträge bleiben zwei Jahre.

- **Mitgliederquelle easyVerein oder CSV.** Vereins-Admins richten unter Profil › Mitgliederquelle ein, woher die
  Mitglieder kommen. easyVerein wird stündlich abgeglichen und auf Knopfdruck; eine CSV-Datei (Vorlage zum Herunterladen)
  wird nach einem Probelauf übernommen. Der Abgleich legt Mitglieder an, gleicht Namen, Adressen, Eintrittsjahr und
  Abteilungs-Rudel an und deaktiviert Ausgetretene sofort (Sitzungen enden). Vor dem ersten Einschalten und vor jeder
  CSV-Übernahme ist ein Probelauf mit Vorschau Pflicht. Würden mehr als 5 % der Mitglieder deaktiviert, bricht der Lauf ab,
  bis ein Admin die Zahl bestätigt. Mehrdeutiges (geteilte Adressen, unklare Zuordnung, abgelehnte Anmeldungen) erscheint
  als Konflikt; eine abgelehnte Anmeldung lässt sich einem Mitglied zuordnen. Der easyVerein-Schlüssel liegt
  verschlüsselt in der Datenbank und wird vom Server selbst erneuert.
- **Konten in Zitadel aus der Mitgliederquelle**: neue Mitglieder bekommen ein Konto mit bestätigter Adresse und auf Wunsch
  eine Willkommens-Mail, Adressänderungen werden übernommen, Ausgetretene gesperrt und bei Wiedereintritt entsperrt.
- Benachrichtigung „Abgleich-Konflikt oder -Fehler“ an die Vereins-Admins (Mail und Glocke).
- **Karten.** Strecken erscheinen auf einer Karte mit Start, Ziel und Zoom auf die ganze Strecke, auf Wunsch im
  Vollbild; tippt man ins Höhenprofil, zeigt die Karte die Stelle samt Distanz und Höhe. Am Termin zeigt eine kleine
  Karte den Vereinsort, bei Mitfahrten den Treffpunkt; „Route planen“ öffnet die Karten-App des Geräts. Die Karte kommt
  vom Server des Vereins, kein fremder Kartendienst sieht, wer was anschaut. Ohne Netz bleibt es bei der Linie ohne
  Hintergrund. In den Apps für iOS und Android braucht die Karte eine neue App-Version.
- **PDF-Vorschau:** PDF-Anhänge zeigen ihre erste Seite statt eines Symbols.
- **Vereinsort im Termin-Formular:** Beim Anlegen und Bearbeiten lässt sich ein Vereinsort wählen (der Freitext „Ort“
  bleibt möglich); der Termin zeigt dann die Karte und „Route planen“.
- **Konto und Daten löschen** (Vorgabe der App-Stores): Profil › Konto und Daten löschen erklärt, dass das Konto zur
  Mitgliedschaft gehört, und schickt auf Wunsch eine Löschanfrage an die Vereins-Admins (Mail und Glocke), optional mit
  dem Wunsch, auch die Inhalte der eigenen Nachrichten zu löschen. Die Anfrage lässt sich zurückziehen. Admins sehen
  die Anfragen unter Profil › Löschanfragen und markieren sie als erledigt. Öffentliche Seite `/konto-loeschen` ohne
  Anmeldung für Google Play, dazu eine allgemeine Seite auf der Projektwebseite.
- **Anonymisierung nach dem Austritt**: 30 Tage nach dem Austritt wird ein Mitglied zu „Ehemaliges Mitglied“: Profil,
  Adressen, Einstellungen, Rudel, künftige Zusagen und Mitfahrten (Fahrer:in und Mitfahrende werden benachrichtigt, von der
  Warteliste rückt nach), Geräte und das Zitadel-Konto werden gelöscht. Nachrichten bleiben ohne Namen, mit Löschwunsch
  ohne Inhalt. Wer innerhalb der 30 Tage wieder eintritt, behält alles.
- **Meine Daten herunterladen**: Export als ZIP mit JSON (Profil, Zusagen, eigene Nachrichten, Reaktionen, Stimmen,
  Mitfahrten, Neuigkeiten, Einstellungen, Geräte), ohne Inhalte anderer. Kleine Exporte sind sofort fertig, große melden
  sich in der Glocke; der Link gilt 48 Stunden, höchstens drei Exporte am Tag.
- **Datenschutzseite** `/datenschutz` mit neutralem Standardtext aus der Vereinskonfiguration (Kontakt, Anschrift) oder
  Weiterleitung auf die Seite des Vereins; verlinkt im Profil und auf der Anmeldeseite, im Instanz-Manifest unter `legal`.
- **Aufbewahrungsfristen**: Glocke und Zustellaufträge nach 90 Tagen gelöscht, abgelaufene Sitzungen nach 90 Tagen,
  Zusagen 24 Monate nach dem Termin nur noch als Zählung. Verzeichnis der Fristen in `docs/betrieb/datenschutz.md`.
- **Warnung bei nur einer Vereins-Admin-Person** in der Verwaltung und unter „Mitglieder“: Meldungen gegen diese Person
  könnte sonst niemand prüfen; empfohlen sind mindestens zwei.

### Geändert

- Ist der Server nicht erreichbar, antwortet Caddy für die API mit „503 Wartungsarbeiten“ und `Retry-After` statt mit einem
  leeren 502; die Apps warten dann mit wachsenden Pausen, statt im Takt neu zu senden.
- Die Web-App merkt sich die zuletzt angemeldete Person: Beim Neuladen ohne Server zeigt sie die lokalen Daten statt der
  Anmeldung (wie die App).
- `CF_MODULES` ist nur noch der Startwert der Modulschalter, danach gilt die Verwaltung. Ohne Angabe sind alle Module an
  (Anhänge nur mit eingerichtetem Speicher); die alte Liste `events,rudel,chat,directory,notifications` schaltet nichts ab.
- Die Sportarten im Profil kommen aus der Vereinskonfiguration (Verwaltung › Profil und Sportarten) statt aus dem Code.
  Bestehende Installationen behalten beim Update die bisherige Liste; eine neue Installation startet ohne Sportarten.
- Die Anmeldung erkennt ein Mitglied an jeder seiner Adressen aus der Quelle (dienstlich, privat, Workspace), nicht nur
  an der ersten. Passt eine Adresse auf mehrere Mitglieder, wird die Anmeldung abgelehnt und als Konflikt gemeldet.
- `zitadel-bootstrap` richtet den Mailversand von Zitadel aus den `CF_SMTP_*`-Werten ein (vorher von Hand in der
  Verwaltung).
- Adressen aus der Mitgliederquelle sehen nur noch die Person selbst und Vereins-Admins; der Login ordnet über eine
  Datenbankfunktion zu.
- Wird ein Mitglied von Hand auf „ausgetreten“ gesetzt, zählt das Austrittsdatum ab dann (Grundlage der Anonymisierung).

### Behoben

- Ohne Vereinsstandard für den Anmeldeschluss ließ sich kein Termin anlegen. Der Server nimmt jetzt auch einen leeren
  Anmeldeschluss an (ältere Apps schicken ihn) und setzt dann den Vereinsstandard bzw. keinen.
- Bei Terminen mit „Teilnehmerliste nur für Verantwortliche“ griff das Teilnehmerlimit nicht, die Warteliste rückte nicht
  nach und die Belegung zeigte falsche Zahlen, wenn ein Mitglied ohne Verantwortung zu- oder absagte.
- Bearbeiten eines Termins in der App setzte einen gespeicherten Vereinsort zurück.

### Betrieb

- Anhänge brauchen S3-kompatiblen Speicher (`CF_S3_*`, empfohlen Hetzner Object Storage, getrennt von den Backups):
  `gen-env.sh --s3-…`, `install.sh`, cloud-init und die OpenTofu-Vorlagen nehmen die Angaben auf, `check.sh` prüft die
  Verbindung. Ohne Angaben läuft alles wie bisher, die App blendet Anhänge aus. Im Testsystem speichert der optionale
  Dienst `s3` (VaultS3, Profil `s3`) die Dateien lokal. Siehe [docs/betrieb/anhaenge.md](docs/betrieb/anhaenge.md).
- Karten sind optional: `deploy/maps.sh --region bw|de|de-alpen` (oder `--bbox`) lädt die Region einmalig in das Volume
  `maps-data` (Baden-Württemberg rund 1 GB, Deutschland 7,4 GB; mit `--maxzoom 14` etwa die Hälfte), Caddy liefert sie
  unter `/maps/` aus. Halbjährlich mit `--force` aktualisieren; `update.sh` lässt die Karte unberührt, `check.sh` prüft
  sie. Siehe [docs/betrieb/karten.md](docs/betrieb/karten.md).
- PDF-Vorschau im eigenen Dienst `pdfrender` (dasselbe Image, ohne Netz, ohne Geheimnisse, schreibgeschützt, ohne
  Rechte, eigener Benutzer, Speicher- und Prozessgrenze); der Worker reicht die Dateien über ein tmpfs-Volume durch.
  Läuft `pdfrender` nicht, gibt es keine Vorschau (Hinweis im Log des Workers und in `check.sh`), sonst läuft alles
  weiter. `update.sh` startet ihn mit. Migration `0025` merkt sich den Zustand der Vorschau.
- Karten nur vom eigenen Server: `CF_MAPS_PMTILES`/`CF_MAPS_ASSETS` als volle URL schalten die Karte ab (keine
  IP-Adressen an Dritte). `maps.sh` legt die Kacheln als `basemap-<Build>.pmtiles` ab, löscht die alte Datei erst nach
  dem Umschalten, pinnt `go-pmtiles` per Digest und prüft die Prüfsumme der Schriften und Symbole.

## [0.1.1] - 2026-10-14

### Geändert

- **Fertige Images statt Bau auf dem Vereinsserver.** Server, Web-App und Betriebsdateien liegen in einem Image
  (`docker.io/cygnusbn/clubforge`, auch als `ghcr.io/cygnusb/clubforge`; `linux/amd64` und `linux/arm64`). Der Installer
  holt es per `--version`, ohne Git und ohne Zugang zum Repository; `update.sh` zieht neue Versionen, übernimmt die
  Betriebsdateien aus dem Image (eigene `.env`, `caddy/extra/` und eigenes Branding bleiben) und kennt `--rollback`.
  `install.sh` steht auf der Projektseite samt Prüfsumme (kein `curl | bash` nötig). Der Weg über Git (`--ref`, `--repo`)
  bleibt für Entwickler.
- **Eine Web-App für jeden Verein.** Name, Farben, Logo, Favicon und Begriffe liest die Web-App zur Laufzeit aus dem
  Instanz-Manifest des Servers; bis es da ist (erster Besuch), zeigt sie einen neutralen Ladezustand statt eines falschen
  Designs. Seitentitel, Themenfarbe und Tab-Symbol folgen dem Verein. Logos und Favicon liegen in `deploy/branding/` und
  werden von dort ausgeliefert (`CLUB_LOGO`, neu `CLUB_FAVICON`).
- **Vereinsmarke und erste Admin-Person beim Installieren.** `install.sh`, `cloud-init.yaml` und die OpenTofu-Vorlagen nehmen Name,
  Kurzname, Logos (Datei oder https-Adresse), Favicon, Farben, Begriff für Gruppen und die erste Admin-Person entgegen: ein Befehl
  (oder eine `terraform.tfvars`) bis zum laufenden Vereinsserver. Dieselben Werte prägen Web-App, App und die Zitadel-Anmeldeseite.
  Nachträglich ändern mit `deploy/branding.sh`, ohne Neuinstallation.
- `restore.sh` nimmt ohne Angabe das neueste Backup.
- Der Standard-Projektname ist `clubforge` (vorher `clubforge-spike`), lokale Images heißen `clubforge:dev` und `clubforge-e2e:dev`.
  Bestehende Installationen behalten den in `.env` gesetzten `COMPOSE_PROJECT_NAME` und damit ihre Volumes.
- `cloud-init.yaml` und die OpenTofu-Vorlagen holen kein Git mehr: `clubforge_version`, `clubforge_image`,
  `install_url` und `install_sha256` ersetzen `repo_url` und `ref`.

### Behoben

- `install.sh` brach beim Erzeugen des Backup-Schlüssels ohne Meldung ab (gefunden beim Test auf einer Hetzner-VM).
- Push-Nachrichten schlugen auf Instanzen mit Port in der Adresse fehl, wenn kein `CF_VAPID_SUBJECT` gesetzt war.

### Erprobt

- Installation auf Hetzner Cloud (CAX11, Ubuntu 24.04) mit der OpenTofu-Vorlage: echte Let's-Encrypt-Zertifikate,
  Backup und Restore-Probe, siehe [docs/betrieb/erprobt.md](docs/betrieb/erprobt.md).

## [0.1.0] - 2026-10-14

Erste Fassung für den Pilotbetrieb. Funktionen und Schnittstellen können sich noch ändern.

### Hinzugefügt

- **Termine und Serien** mit Zusage, Absage und „vielleicht“, Warteliste, Anmeldeschluss und Teilnehmerlimit;
  Serientermine mit Ausnahmen.
- **Gruppen** („Rudel“, im Verein frei benennbar) und Abteilungen: offen, auf Anfrage oder privat, mit Mitgliedern,
  Verantwortlichen und eigenen Terminen.
- **Chats**: Gruppen- und Terminchats mit Themen, Direktnachrichten, Erwähnungen, Lesestand und Blockieren;
  selbstlöschende Nachrichten.
- **Benachrichtigungen** per Push (App und Browser), E-Mail und Glocke; je Person und Ereignis einstellbar, mit
  Ruhezeit und Erinnerungen.
- **Mitgliederverzeichnis und Profil**: Angaben wie Telefon oder Strava, pro Feld freigegeben für niemanden, die
  eigene Gruppe oder alle.
- **Suche** über Termine, Chats und Mitglieder.
- **Kalender-Abo** (iCal) für Apple, Google und Outlook Kalender, wahlweise nur eigene Zusagen oder alle Termine.
- **Offline zuerst**: Die App liest aus einer lokalen Datenbank; Änderungen werden gesendet, sobald eine Verbindung
  besteht. Rechte werden in der Datenbank erzwungen, nicht nur in der Oberfläche.
- **Mehrere Vereine in einer App**: Verein per Adresse oder Einladungslink verbinden und wechseln; jeder Verein
  betreibt seinen eigenen Server mit eigenem Aussehen, Logo und Begriffen.
- **Web-Ansicht** mit Seitenleiste und dieselbe Oberfläche für iOS, Android und Browser, hell und dunkel.
- **Anmeldung** über Zitadel (OIDC) im Vereinsdesign.
- **Über die App** im Profil: Version der App und des Servers, Lizenz, Hinweis „Bitte App aktualisieren“, wenn ein
  Verein eine neuere App verlangt.
- Projektwebseite mit Einladungsseite; Versionsauskunft des Servers unter `/api/v1/version`.

### Betrieb

- **Installer für einen eigenen Server** (`deploy/install.sh`, Debian 12/13 oder Ubuntu 24.04): drei Hostnamen mit
  automatischem Let's-Encrypt-Zertifikat, Firewall, Sicherheitsupdates, erste Admin-Person per `deploy/admin.sh`.
- **Backups und Wiederherstellung**: tägliches verschlüsseltes Backup beider Datenbanken, optional in
  S3-kompatiblen Speicher; Wiederherstellung auch auf einem neuen Server, Probelauf mit `restore.sh --verify`.
- **Updates** auf eine neue Version mit Rückweg (`deploy/update.sh`) und Gesundheitsprüfung (`deploy/check.sh`).
- **Vorlagen für Hetzner Cloud, AWS und Google Cloud** (OpenTofu, cloud-init) mit Schritt-für-Schritt-Anleitung.
- **Betriebsanleitung** für Vereine unter [docs/betrieb/](docs/betrieb/README.md).

### Bekannte Einschränkungen

- Mitglieder werden noch von Hand angelegt (`deploy/admin.sh --member`); der Abgleich mit easyVerein folgt.
- Der Installer ist bisher nur im Trockenlauf und lokal getestet, noch nicht auf einem frischen Cloud-Server.
- Native Push-Nachrichten (APNs/FCM) und Store-Builds fehlen noch; Push gibt es im Browser.

[Unveröffentlicht]: https://github.com/cygnusb/clubforge/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/cygnusb/clubforge/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/cygnusb/clubforge/releases/tag/v0.1.0
