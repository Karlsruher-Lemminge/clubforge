# Änderungen

Alle nennenswerten Änderungen aus Sicht der Nutzenden und der Vereine, die clubforge betreiben.
Format nach [Keep a Changelog](https://keepachangelog.com/de/1.1.0/), Versionierung nach
[Semantic Versioning](https://semver.org/lang/de/) (Regeln: [docs/versionen.md](docs/versionen.md)).

## [Unveröffentlicht]

## [0.9.6] - 2027-01-02

### Neu

- **Verein per QR-Code verbinden:** Unter „Mitglieder“ gibt es einen QR-Code mit der Adresse des Vereins zum Teilen, Drucken und
  Aushängen. Er enthält nur die öffentliche Adresse. Auf „Verein verbinden“ lässt er sich in der App scannen; die Vorschau bleibt davor.
  Auf Android liest eine Bibliothek von Google den Code auf dem Gerät; was Google dabei erfährt, steht in den Datenschutzhinweisen.

### Sicherheit

- **Sicherung des iPhones:** Die lokale Datenbank eines Vereins gehört nicht mehr zur Sicherung auf dem Rechner oder in iCloud. Nach dem
  Wiederherstellen lädt die App alles neu vom Server; was noch nicht gesendet war, fehlt dann.
- **Abmelden und Zwischenbilder:** Beim Abmelden löscht die App die lokale Datenbank ganz, statt sie zu leeren. Kopien ausgewählter Fotos und
  Dokumente räumt sie beim Abmelden und beim nächsten Start weg.

## [0.9.5] - 2027-01-01

### Geändert

- **Lesebestätigung:** Am Rechner öffnet sich die Liste klein direkt an der Nachricht. Steht schon alles in der Zeile, gibt es kein Fenster mehr.
- **Viele Termine an einem Tag:** „Heute“ zeigt je Tag die ersten fünf, „5 weitere heute“ klappt den Rest auf. Was du zugesagt hast, bleibt für
  heute und morgen immer zu sehen. Im Kalender am Handy steht unter dem Tag ein Punkt je Termin, ab fünf die Anzahl. In der Woche am
  Rechner werden die Kacheln an vollen Tagen flacher.
- **Monat am Handy:** Tippst du auf einen Tag, rollt die Liste darunter zu ihm, auch wenn davor volle Tage stehen.

### Behoben

- **Kalender am Handy:** Über der laufenden Woche steht der Monat von heute, am 1. Januar also nicht mehr „Dezember“.

## [0.9.4] - 2026-12-31

### Neu

- **Direkt zur Mitgliederverwaltung:** Der Verein kann ihre E-Mail oder eine Seite zur Selbstbedienung hinterlegen (Verwaltung › Standardwerte ›
  Mitglieder), etwa das Mitgliederportal der Vereinssoftware. Wo die App an sie verweist, etwa im Profil, ist das Wort dann
  ein Link. Zu sehen ist er nur nach der Anmeldung.

### Geändert

- **Lesebestätigung:** Neben der Uhrzeit deiner letzten Nachricht stehen ein Doppelhaken und die Namen, zum Beispiel „Mia und Ole“, statt
  „Gelesen von 2“ in einer eigenen Zeile. Ein Tipp zeigt weiter alle.
- **Mein Profil:** Rechts neben jeder Angabe steht, wer sie sieht: „Nur ich“, „Meine Gruppen“ oder „Alle Mitglieder“. Beim Bearbeiten steht
  darüber „Wer sieht das?“, und „Speichern“ hebt sich ab, sobald etwas geändert ist.

### Behoben

- **Personen ohne Foto:** Ihre Initialen sind bei jeder Vereinsfarbe zu lesen. Bei manchen Farben waren sie im hellen Modus weiß auf blass.

## [0.9.3] - 2026-12-31

### Neu

- **Aus dem Verein:** „Heute“ zeigt neue Termine deiner Gruppen, Gespräche an Terminen und Neuigkeiten zusammen, „Alle“ die letzten 30 Tage samt
  Umfragen. Private Nachrichten, Gruppenchats und einzelne Zusagen stehen dort nie. Termine anderer Gruppen lassen sich einschalten.
- **Apps in einer Liste:** Unter „Ich“ und „Verein“ stehen alle Apps zusammen, jede mit einem Satz dazu und, wenn sie nur für bestimmte Rollen
  da ist, für wen. „Apps mit Vereinskonto“ erscheint nur, wenn für dich eine freigegeben ist.
- **Untertitel in der Seitenleiste:** Am Rechner stehen die Sätze zu Apps, Info-Seiten und Links jetzt auch im Menü.
- **Info-Seiten und Links** können einen Untertitel haben, Links auch ein Symbol (Verwaltung › Info-Seiten und Links).
- **Plugins:** Menüeinträge nehmen im Manifest einen Untertitel (`hint`).
- **Pläne als PDF** sind neu gestaltet, in der Farbe des Vereins und mit „Seite 1 von 3“. Plugins können oben einen Ergebnissatz zeigen und Plätze
  als vergeben, vorläufig oder frei kennzeichnen ([Rezept](docs/plugins/rezepte/plan-als-pdf.md)).

### Geändert

- **Heute:** Einzelne Termine für den ganzen Verein, etwa eine Versammlung, stehen dort, bis du geantwortet hast. Dasselbe gilt für Programme,
  die deine offenen Antworten lesen.
- **Kanal einer Gruppe:** Neuigkeit und nächster Termin stehen zusammen in einem Kasten, klar getrennt von den Nachrichten.
- **Verein:** Die ersten sechs deiner Gruppen, darunter alle anderen. Kontakt und Infos stehen am Ende und unter „Ich“ nicht noch einmal.
- **Personen ohne Foto** haben in Listen einen ruhigen Ton in der Farbe des Vereins. In Chats bleiben die Farben.
- **Termin:** Datum und Uhrzeit sind besser zu lesen, und bei Serien steht der Wochentag, zum Beispiel „Jeden Samstag“. Beim Anlegen kommt der
  Hinweis auf den fehlenden Titel erst, wenn du auf „Anlegen“ tippst.
- **Kalender:** Mehrere Absagen an einem Tag stehen in einer Zeile, ein Tipp klappt sie auf. Hattest du zugesagt, bleibt die Absage einzeln
  stehen.
- **Mitglieder verwalten:** Volle Namen und am Handy kurze Zeilen; Gruppen und Rollen nach dem Aufklappen, Kästchen nach „Auswählen“.
- **Mitgliedsseite:** „Person blockieren“ und „Profil melden“ stehen im Menü mit den drei Punkten.
- **Mein Profil:** Der Nachweis deiner Freigaben hat eine eigene Seite.
- **Kleinigkeiten:** gleiche Knöpfe für gleiche Auswahl, ruhigere Suchergebnisse, Vorschau von Neuigkeiten ohne angehängte Listen, Rollen sortieren
  erst nach „Reihenfolge ändern“.

## [0.9.2] - 2026-12-31

### Neu

- **Mitglieder verwalten:** Die Liste ist ruhiger. Ein Schild steht nur noch bei Abweichungen wie „gesperrt“, und dass Personen bis zur ersten
  Anmeldung unsichtbar sind, steht einmal darüber statt in jeder Zeile.
- **Eigene Rollen:** Die Karte unter „Ich“ zeigt deine Vereinsrollen und ob du Vereins-Admin bist. Ein Tipp erklärt die Rolle.
- **Neue Version:** Statt des grauen Streifens gibt es eine Karte mit „Aktualisieren“, „Später“ und „Was ist neu“, am Rechner in der
  Seitenleiste. Beim Öffnen und nach längerer Pause aktualisiert sich die Web-App selbst, ohne Eingaben zu verlieren. Installierte Apps melden
  sich, sobald der Verein eine neue Version einträgt.
- **Versionen:** „Über die App“ zeigt, ob die App aktuell ist, und alle Plugins mit Version. Unter Verwaltung › System stehen Server, Apps und
  Plugins mit verfügbaren Updates zusammen.
- **Änderungsverlauf der Einstellungen:** Unter Verwaltung › Änderungsverlauf steht, was sich wann geändert hat, mit vorher und nachher. Viele
  Änderungen lassen sich nach einer Rückfrage zurücknehmen. Auf Wunsch geht jeder Stand verschlüsselt an einen Ort außerhalb des Servers
  (Google Drive oder den Speicher für Sicherungen): [Einstellungen sichern](docs/betrieb/einstellungen-sichern.md).
- **Google Drive (Modul, standardmäßig aus):** Pläne aus Plugins liegen als PDF in einem Ordner des Vereins und bleiben dort aktuell. Den Ordner
  wählt ein Vereins-Admin und sieht vorher, wer ihn öffnen kann. Einrichtung: [Google Drive](docs/betrieb/google-drive.md).
- **Dateien einer Gruppe:** Ein Vereins-Admin kann einer Gruppe einen Ordner im Drive zuordnen. Sie sieht ihn im Reiter „Dateien“, sucht darin und
  fügt Dateien im Chat und in Terminen als Link ein, zum Lesen auch ohne Google-Konto.
- **Links zu Google Drive und Google Meet** stehen in Chats, Neuigkeiten und Beschreibungen als Karte mit der Art der Datei. Dafür braucht es kein
  verbundenes Konto.
- **Plugins:** Mit dem Recht `documents:write` übergibt ein Plugin einen Plan als Daten und bekommt ein PDF, auch ohne Google.
- **Plugins betreuen:** Vereins-Admins geben Vereinsrollen oder einzelnen Personen das Recht, ein Plugin oder alle zu betreuen: aktualisieren,
  abschalten, einstellen und mit dem Recht für alle auch neue hochladen. Was mehr darf als bisher, gibt weiter ein Vereins-Admin frei und bekommt
  dazu eine Benachrichtigung. Hat ein Vereins-Admin ein Plugin abgeschaltet, schaltet nur ein Vereins-Admin es wieder ein. Betreuer brauchen einen
  zweiten Schritt beim Anmelden.
- **Feiertage und Wochenenden:** Feiertage sind im Kalender getönt und tragen ihren Namen, Wochenenden haben einen ruhigeren Grund.
- **Google Meet:** Wer für einen Termin verantwortlich ist, wird im Treffen automatisch Co-Host, auch bei schon angelegten Treffen.
- **Einzelner Termin einer Serie:** Unter „Nur diesen Termin“ lassen sich jetzt auch Ort, Verantwortliche, Plätze und Beschreibung ändern,
  etwa für eine Vertretung. Jede Zeile zeigt, ob sie der Serie folgt; „Wieder wie in der Serie“ nimmt die Änderung zurück.
- **Ganztägige Termine:** „Ganztägig“ steht beim Anlegen und Bearbeiten unter dem Tag, auch über mehrere Tage.
- **Serie beenden oder löschen:** Unter „Bearbeiten“ einer Serie, nach Rückfrage. Beendet fallen spätere Termine weg; wo schon jemand zugesagt hat,
  werden sie abgesagt.
- **Kalender-Abo beenden:** Der persönliche Link lässt sich abschalten, bisher ging nur ein neuer. Das Abo hat jetzt eine eigene Seite unter
  Ich › Einstellungen.
- **Archivierte Orte zurückholen:** In der Verwaltung unter Orte.
- **Für andere antworten:** Verantwortliche tragen am Termin unter „Wer kommt“ Zu- und Absagen für andere ein, auch nach der Anmeldefrist. Die
  Person bekommt Bescheid, die Liste nennt, wer eingetragen hat.
- **Themen umbenennen:** In den Details des Themas, für Admins und wer es angelegt hat.
- **Wartung ändern:** Zeiten und Text eines angekündigten Fensters lassen sich ändern, auch während es läuft.
- **Neuigkeiten löschen:** Vereins-Admins löschen auch Beiträge anderer; das steht im Protokoll.
- **Hinweis, wenn Push aus ist:** Die Benachrichtigungen und die Erinnerung am Termin sagen, wenn auf diesem Gerät kein Push ankommt.
- **Vertretung:** Wer nur für einen Termin einer Serie verantwortlich ist, kann ihn in der App bearbeiten und absagen.

### Geändert

- **Termin bearbeiten auf einer Seite:** Ort, Gruppen, Verantwortliche, Gäste und alles Übrige stehen bei einmaligen Terminen direkt unter
  Titel und Zeit. „Weitere Angaben“ mit eigenem „Speichern“ entfällt, „Absagen“ klappt bei Bedarf auf.
- **„Ich“ aufgeräumt:** Die eigenen Gruppen sind eine Zeile statt vieler Marken. Apps, Seiten und Links des Vereins stehen zusammen unter „Dein
  Verein“, Verein wechseln, Abmelden und Entfernen unter „Auf diesem Gerät“ am Ende.
- **Deine Gruppen unter „Verein“** sind sortiert wie auf der Gruppenseite, die Reihenfolge lässt sich dort umstellen.
- **Rückfrage bei ungespeicherten Eingaben:** Auch Profil, Löschanfrage, eigene Programme, Blätter für Gäste und Fahrten und die Seiten der Verwaltung
  fragen nach, bevor sie Getipptes verwerfen. Eine Vorlage fragt, bevor sie ein ausgefülltes Formular ersetzt.
- **Rückfrage in der Verwaltung:** Vereins-Admin ernennen oder entziehen, App sperren sowie Marke, Begriffe und Datenschutztext zurücksetzen.
- **Ein Formular für neue Themen:** Aus der Gruppe und aus den Chats öffnet sich dasselbe, mit „Nur Admins schreiben“.
- **Verwaltung › Apps:** Ein „Speichern“ am Ende für Angaben, Freigabe und Rollen statt je eines pro Abschnitt.
- **Anmeldewege prüfen:** „Prüfen“ geht erst nach dem Speichern, denn es prüft den gespeicherten Stand.
- **Gäste als Zähler:** Statt „Wie sonst“, „Erlaubt“ und einer Auswahl aus 1, 2, 3 und 5 stellst du 0 bis 10 Gäste pro Zusage ein. Beim Anlegen
  stehen „Verantwortlich“ und „Gäste“ jetzt oben statt unter „Mehr“.
- **Übliche Zeiten beim Anlegen:** Die Vorschläge haben eine Überschrift und zeigen Beginn und Ende („19:30–20:30“) statt Beginn und Dauer.
- **Sitzung im Browser:** Das alte Cookie `cf_session` aus 0.7 gilt nicht mehr. Neu anmelden muss sich nur, wer die Web-App seit dem
  Update auf 0.8 oder neuer nicht geöffnet hat; nach 30 Tagen ohne Nutzung wäre die Sitzung ohnehin abgelaufen. Wer direkt von 0.7
  aktualisiert, meldet im Browser alle ab: vorher dort alles senden lassen. Die Apps betrifft das nicht.
- **Datenschutzseite:** Sie nennt jetzt den zweiten Schritt beim Anmelden und Google Meet, dazu Anwesenheit, Google-Kalender und Google Drive,
  wenn sie eingeschaltet sind.

### Behoben

- **Meine Daten herunterladen:** Es fehlten der eigene Lesestand, Videotreffen mit dir als Co-Host, Termine, für die du verantwortlich oder zu denen
  du eingeladen bist, Beitrittsanfragen, eigene Rechte in Gruppen, bestätigte Verhaltensregeln, Verwarnungen und Sperren, angelegte Orte und
  Umfrageoptionen, vorgemerkte späte Absagen und das Kalender-Abo (ohne den Link).
- **Datenschutzseite:** Sie sagte, Push-Dienste bekämen einen Kurztext. Tatsächlich ist der Inhalt für sie verschlüsselt.
- **Karten:** `CF_MAPS_ASSETS` aus der `.env` kommt jetzt bei der API an.
- **Eigene Schlüssel beenden:** Schaltet der Verein „Zugriff für Programme“ aus, bleibt der Punkt unter „Ich“ für alle, die noch Schlüssel oder
  verbundene Assistenten haben. Ansehen und beenden geht weiter, anlegen nicht.
- **Integrationen:** Der Hinweis beim Geheimnis für Webhooks und der Verweis auf eine leere Doku-Seite sind berichtigt.
- **Plugins:** Interne Adressen für Dienst und Updates (`.local`, private IP) meldet schon das Hochladen statt erst die Freigabe. Bei
  `decline_closed` erfährt die Seite die Frist (`details.days`).
- **Gäste bei einmaligen Terminen:** Eine Änderung unter „Weitere Angaben“ blieb ohne Wirkung, wenn sie vorher schon am Termin selbst eingestellt
  waren.
- **Ganztägige Termine** wurden beim Bearbeiten in der App zu Terminen mit Uhrzeit.
- **Vereinsort im Termin:** Wer einen anderen Vereinsort wählte, behielt den Namen des ersten im Textfeld.
- **Chat:** Wer beim Schreiben eine frühere Nachricht bearbeitete, verlor den angefangenen Text.
- **Einführung:** Der geänderte Name ging verloren, wenn der Verein Verhaltensregeln hat.
- **Anmeldewege:** Ein abgelehntes Speichern leerte das Client-Geheimnis.
- **Karte am Termin:** Hat ein einzelner Termin einer Serie einen anderen Ort, zeigt die Karte nicht mehr den Ort der Serie.
- **Termin bearbeiten bei Störungen:** Kommt beim Speichern nur ein Teil an, steht das jetzt da. Die Eingaben bleiben, „Speichern“ holt den Rest nach.
- **Mitgliederliste:** Rollen stehen unter dem Namen. Mit mehreren Rollen brach er vorher mitten im Wort um, und die Rollen liefen aus der Karte.
- **Ältere Termine im Kalender:** Trägt jemand vergangene Termine nach, reicht der Kalender nach der nächsten Pause von selbst so weit zurück.
  Bisher brauchte es einen Neustart der App.
- **Handy-App ohne Netz:** Brach das Netz weg, ohne dass das Handy es merkte (WLAN ohne Internet, Funkloch), stand minutenlang kein „Offline“ da,
  und Zusagen und neue Termine blieben danach liegen. Jetzt erscheint der Hinweis nach gut einer Minute, und die App holt alles von selbst nach.
- **Neuer Termin:** Beendet das Handy die App im Hintergrund, sind die Eingaben beim nächsten Öffnen wieder da. „Neu beginnen“ oder „Verwerfen“
  löscht sie, nach sieben Tagen verfallen sie.
- **Android, Chat:** Bei offener Tastatur wirkt schon der erste Tipp auf eine Nachricht.
- **Android, Zurück-Taste:** Wer die App über einen Link oder eine Mitteilung öffnete, landete mit der Zurück-Taste außerhalb der App. Jetzt
  geht es auf die übergeordnete Seite, wie mit dem Pfeil oben.
- **Android, Textfelder:** Nach dem Antippen klebte der Text am linken Rand des Feldes.
- **Android quer:** Beim Tippen verdeckte ein Eingabefeld des Systems die ganze Seite, bei der Suche auch die Treffer.
- **Protokoll auf Englisch:** Die Uhrzeit brach mitten in „AM“ um.

## [0.9.1] - 2026-12-29

### Geändert

- **Schnellere Suche:** Die Suche auf dem Server braucht bei 100.000 Nachrichten nur noch rund ein Drittel der Zeit, auch mit Filter nach
  Gruppe.
- **Suche findet Wortteile auch auf dem Server:** „Training“ findet „Schwimmtraining“ jetzt auch in älteren Inhalten, die nicht auf dem Gerät
  liegen. Solche Treffer stehen hinter denen, die mit dem Wort beginnen.
- **Suche erklärt ihre Treffer:** Kommt das Suchwort selbst nicht vor, steht „Synonym“ oder „ähnlich geschrieben“ daran, und das gefundene Wort
  ist markiert.
- **„Beste zuerst“** ordnet Treffer vom Gerät und vom Server gleich: Wortanfang vor Synonym vor Wortteil, Titel vor Text, dann das zeitlich
  Nächste.
- **Filter beim Tippen:** „von: Name“, „in: Gruppe“, „seit: 1.10.“ gehen auch mit Doppelpunkt und mit einem Suchwort dahinter; das Filterblatt
  nennt die Möglichkeiten.
- **Synonyme:** In der Verwaltung sind es jetzt Gruppen von Wörtern zum Antippen statt eines Textfelds, und sie gelten auch ohne Verbindung.

### Behoben

- **Kalender, „Meine“:** Zeigt Termine, für die du verantwortlich bist, jetzt auch dann, wenn sie älter sind und die App sie erst beim
  Zurückblättern lädt.
- **Anmeldung auf Android:** „Weiter“, „Link senden“ und „Anmelden“ bleiben bei offener Tastatur sichtbar, wie schon auf dem iPhone.

## [0.9.0] - 2026-12-28

Die Versionen 0.8.13 bis 0.8.19 waren Zwischenstände ohne eigenes Release. Ihre Änderungen sind in 0.9.0 enthalten und stehen in den
Abschnitten darunter.

### Neu

- **Zweiter Schritt beim Anmelden:** Zusätzlich zu Mail-Link oder Google lässt sich das Konto mit einem Passkey (Gesicht, Finger oder PIN) oder einer
  Authenticator-App schützen, dazu gibt es zehn Ersatzcodes. Für Vereins-Admins ist er ab jetzt Pflicht, mit sieben Tagen Zeit
  zum Einrichten; für andere Vereinsrollen oder alle legt es der Verein unter Verwaltung › Anmeldung fest. Bei verlorenem Gerät
  setzt ein anderer Vereins-Admin ihn zurück, notfalls ein Befehl auf dem Server.
- **Apps im Chat teilen:** Jede App des Vereins hat oben rechts „Teilen“. Der Link liegt dann als Entwurf im Chat ihrer Gruppe oder in einem anderen, du
  ergänzt ihn und sendest selbst. In der Nachricht steht eine Karte mit Namen und Symbol statt der Adresse, auch wenn jemand die Adresse nur
  einfügt. Wer die App nicht nutzen darf, sieht nur „Für dich nicht freigegeben“.
- **Links auf den eigenen Verein:** Termine, Neuigkeiten, Gruppen und Apps öffnen in der App und nicht mehr in einem neuen Fenster.
- **Startberechtigung in Apps:** Eine App kann prüfen, ob jemand eine Bedingung zu Alter oder Geschlecht erfüllt, zum Beispiel für die
  Frauen- oder Mastersliga. Sie erfährt nur Ja, Nein oder Unbekannt, und nur von Personen, die zustimmen. Dafür übernimmt die
  Mitgliederquelle auf Wunsch Jahrgang und Geschlecht (Standard aus); sehen kann sie in clubforge niemand.
- **Geburtstage aus der Mitgliederverwaltung:** Der Verein kann sie aus easyVerein oder der CSV ins Profil übernehmen (Standard aus). Zuerst sieht
  jede Person nur ihren eigenen und gibt ihn selbst frei, das Jahr auf Wunsch.
- **Rollen aus Google-Gruppen:** Eine Google-Gruppe kann jetzt auch Vereinsrollen vergeben und zu mehreren Gruppen führen. Verwaltung ›
  Mitglieder › Google-Gruppen zeigt alle Google-Gruppen eures Workspace mit Pfeil zu ihren Zielen; Antippen öffnet die Auswahl.
- **Plugins:** Mit `ui.share` schlägt ein Plugin einen Text zum Teilen vor. Senden kann nur die Person selbst.

### Geändert

- **Seite eines Termins:** Sie ist deutlich ruhiger. Die Beschreibung steht oben, darunter bleiben vier Zeilen für Ort, Teilnehmende, Chat und
  Erinnerung. Mitfahrten erscheinen, sobald es eine gibt; vorher genügt der Link „Mitfahrt anbieten“. Bearbeiten, Anhängen und der
  Änderungsverlauf liegen im Menü „…“.
- **Gruppen beim Anlegen eines Termins:** Wer in mehr als zehn Gruppen ist, sieht die gewählten und zuletzt verwendeten; alle übrigen stehen in
  einer Liste mit Suche.
- **Einführung:** Der Schritt mit den Gruppen zeigt auch, wo du schon dabei bist. Dort kannst du auch gleich wieder austreten.
- **Kalender, „Meine“:** Zeigt jetzt auch Termine, für die du verantwortlich bist, auch ohne eigene Zusage.
- **Suche:** Die Treffer stehen weiter oben. Jede Art kommt nur noch einmal vor, Älteres reiht sich ein, sobald es da ist, und Wörter, die mit
  dem Suchwort beginnen, stehen vorn: „to“ findet zuerst Tom. Am Handy liegen Zeitraum, Gruppe, Person und Reihenfolge hinter einem
  Filterknopf, am Rechner ist die Trefferliste breiter und die Vorschau steht rechts, auch am Tablet im Querformat.
- **Suche ohne Suchwort:** Filter allein genügen, zum Beispiel alles von einer Person oder aus der letzten Woche. Die leere Suche zeigt
  Beispiele dafür. Findet sie nichts, schlägt sie ähnliche Wörter vor.
- **Schnellsuche:** Personen erscheinen mit Bild, Gruppen mit ihrem Symbol.
- **Mails:** Sie tragen Logo und Farben des Vereins und sind auch im dunklen Modus gut lesbar. Der Betreff sagt schon das Wichtigste, zum
  Beispiel „Fällt aus: Lauftreff, Do 7. Januar“ oder „482 913 ist dein Code“. Ändert sich ein Termin, stehen alte und neue Zeit
  nebeneinander.
- **Übersicht per Mail:** Sie kommt je Person zu einer festen Minute zwischen 7 und 8 Uhr statt für alle um Punkt 7.

### Behoben

- **Suche:** Direkt nach dem Öffnen stand dort „Keine Verbindung“, obwohl die App nur noch verband.
- **Rote Hinweise:** Eine abgelehnte Aktion blieb auf jeder Seite stehen, bis man sie schloss. Jetzt verschwindet der Hinweis beim Weitergehen.
- **Mac-App:** Das Menü „Hilfe“ war leer und öffnet jetzt die Anleitung. Kurze Wörter wie „Gerät“ trennt sie nicht mehr.
- **Wochenansicht:** In den Titeln fehlten am Rechner teilweise die Wortabstände.
- **Entfernen und Austreten:** Neben der Rückfrage steht jetzt auch „Abbrechen“, zum Beispiel beim Profilbild, bei Anhängen und beim Austreten aus einer Gruppe.

## [0.8.19] - 2026-12-28

### Neu

- **Plugins für eine einzelne Gruppe:** Ein Plugin kann jetzt genau einer Gruppe gehören, auch einer privaten. Ein Vereins-Admin wählt sie, und nur ihre
  Mitglieder sehen es.
- **Beispiel-Plugin „Helferplan“:** Eine Gruppe plant die Veranstaltungen des Jahres, auch wenn Tag oder Uhrzeit noch offen sind, und trägt sich als
  Hauptverantwortliche, Helfer oder Lehrlinge ein. Zu jeder Veranstaltung mit festem Tag führt clubforge einen Termin in der Gruppe; Eintragung und Zusage
  sind dasselbe. Fehlt noch jemand, erinnert clubforge sechs und zwei Wochen vorher.
- **Google-Gruppen:** Wer in einer Google-Gruppe eures Workspace ist, kommt automatisch in die zugeordnete Gruppe der App, auch in eine private, und
  verlässt sie wieder, wenn die Mitgliedschaft in Google endet. Von Hand Aufgenommene bleiben. Einrichten unter Verwaltung › Mitglieder › Google-Gruppen (Standard aus).

### Behoben

- **Mitgliederverwaltung:** Unverändertes Speichern der Feldauswahl schaltet den täglichen Abgleich nicht mehr ab.
- **App für iPhone und Android:** Bei der Suche in der Verwaltung und bei „Mitglied hinzufügen“ rückt das Feld jetzt nach oben, die Treffer
  sind zu sehen. Ein Tipp auf einen Tag im Kalender springt zu dessen Terminen.
- **Vorlagen für Plugins:** Startknöpfe erscheinen erst, wenn die Seite bereit ist; ein früher Tipp ging sonst verloren.

## [0.8.18] - 2026-12-28

### Neu

- **Zeichen in den Listen:** In Chats und Gruppen zeigt ein kleines Zeichen am Bild, was es ist: eine Person für Direktnachrichten, ein Schloss für private
  Gruppen, eine Raute am Bild der Gruppe für Themen. Direktnachrichten mit mehreren zeigen zwei Gesichter. Hinter dem Namen steht, was gerade gilt:
  stumm, nur Admins schreiben, Nachrichten löschen sich.
- **Telefonnummern übernehmen:** Auf Wunsch kommen neben den Anschriften auch Telefonnummern aus easyVerein oder der CSV ins Profil (Standard aus).
  Zuerst sieht jede Person nur ihre eigene Nummer und gibt sie selbst frei.

### Sicherheit

- **Mitgliederverwaltung anbinden:** Nennt ein Eintrag der Mitgliederverwaltung die Adresse eines Vereins-Admins, der dort noch nicht verknüpft ist, ging
  dessen Konto bisher von selbst auf diesen Eintrag über. Jetzt fragt die Verwaltung nach, und ein Admin bestätigt, dass es dieselbe Person ist
  oder jemand anderes. Dasselbe gilt, wenn der Name nicht passt oder mehrere Einträge dieselbe Adresse nennen.
  Vereine, deren Admins schon verknüpft sind, waren nicht betroffen.
- Viele gleichzeitige Uploads oder Videos einer Person halten andere nicht mehr auf.
- Termine lassen sich nicht mehr im schnellen Wechsel absagen und zurücknehmen; überholte Mitteilungen dazu gehen nicht mehr hinaus. Dasselbe gilt
  für Mitfahrten, Beitritte zu Gruppen und Löschanfragen.
- **Website-Kalender:** Einwahldaten im Feld „Ort“ und Termine archivierter Gruppen erscheinen dort nicht.
- **Melden zu zweit:** In einer Direktnachricht zu zweit lässt sich nicht mehr aus den Daten ablesen, dass gemeldet wurde.
- **Teilen auf gemeinsam genutzten Geräten:** Meldet sich eine andere Person an, ist zuvor Geteiltes gelöscht.
- **Live-Standort:** Wer sein App-Konto löscht, ist sofort nicht mehr zu sehen.

### Behoben

- **Verbindung bricht beim Start ab:** Die App meldet dich danach nicht mehr ab, und noch nicht gesendete Änderungen bleiben erhalten.
- **Gruppenkanal auf dem iPhone:** Beim Schreiben machen Neuigkeiten und nächster Termin Platz, die Nachrichten bleiben zu sehen.
- **Chatliste:** Nach rechts wischen öffnet den Chat nicht mehr.
- **Kalender, Monat:** Die Vorschau zeigt auch Termine anderer Gruppen, wenn sie eingeschaltet sind.
- **Termin anlegen:** Lehnt der Server ab, steht der Grund jetzt am Knopf.
- **Plätze, „Andere Zahl“:** Du kannst sofort tippen, und ohne Zahl entsteht kein Termin ohne Grenze.
- **Anmelden mit Code:** Bei einem falschen Code steht die Meldung am Feld, und du kannst gleich neu tippen.
- **Verein entfernen** geht jetzt auch in der Mac- und Windows-App und im Browser.
- **Meldungen am unteren Rand** verdecken nicht mehr das Eingabefeld im Chat und den Knopf beim Anlegen.
- **Kanal ohne Mitgliedschaft:** Ein Link dorthin zeigt, dass der Kanal nur für Mitglieder der Gruppe ist, statt eines leeren Chats.
- **Antwort am Termin:** Nur die gewählte Antwort trägt den Haken.
- **Meldungen in Glocke und Verwaltung:** Beide zählen nur, was noch offen ist.
- **Website-Kalender:** Code und Links bleiben nach dem Anlegen stehen, bis du sie ausblendest.
- **Umfrage öffnen:** Die Frage ist gleich zu sehen. „Ältere Nachrichten laden“ steht nur da, wenn es welche gibt.
- **Suche in der Verwaltung und „Mitglied hinzufügen“:** Treffer liegen nicht mehr hinter der Tastatur.
- **Seitenleiste am Computer:** Ein Pfeil zeigt, dass es weiter unten noch Einträge gibt.

## [0.8.17] - 2026-12-27

### Neu

- **Aus anderen Apps teilen:** In Fotos, Browser oder Dateien auf „Teilen“ tippen, clubforge wählen und einen Chat aussuchen. Text, Link, Bild oder Datei
  liegen dort bereit, gesendet wird erst, wenn du auf Senden tippst. Das geht mit den Apps für iPhone und Android und mit der unter
  Android installierten Web-App (Chrome, Edge). Auf dem iPhone kann Safari Web-Apps nicht zum Teilen anbieten.
- **Eine Seite je Gruppe:** Aus den Chats und aus „Verein“ öffnet sich dieselbe Gruppenseite. Über den Nachrichten steht der nächste Termin.
- **Gruppenliste:** Unter „Verein“ zeigt sie Beschreibung, Mitglieder und nächsten Termin statt der letzten Nachricht. Sortieren geht wie bisher.
- **Gruppen aus den Chats finden:** Das „+“ bietet Direktnachricht, Thema starten und Gruppe beitreten. Am Ende des Filters „Gruppen“ steht der Weg
  zu weiteren Gruppen.
- **Ruhige Gruppen:** Gruppen ohne neue Nachricht seit über drei Monaten stehen zugeklappt am Ende der Chats.
- **Kalender für die Website:** Kommende Termine lassen sich unter Verwaltung › Kalender für die Website auf der eigenen Vereinsseite einbetten oder
  abonnieren, auf Wunsch nur die gewählter Gruppen. Öffentlich sind Titel, Zeit, Ort (abschaltbar), Gruppe, Abteilung und Absage, nie Namen
  oder Zusagen. Standard ist aus.
- **Ansprechpersonen:** Unter „Verein“ steht, wer wofür da ist, etwa Vorstand und Trainer:innen, und wer bei der App hilft. Ein Tipp führt zum Profil.
- **Vereins-Admins erkennen:** Im Verzeichnis und im Profil tragen sie ein eigenes Zeichen, im Rollenfilter gibt es sie als Eintrag. Ein Tipp auf
  eine Rolle im Profil erklärt sie und zeigt, wer sie noch hat.
- **Rollen und Admins (Verwaltung):** Rollen haben eine eigene Seite mit Reihenfolge und Personen. „Was darf diese Rolle?“ sammelt ihre Rechte aus
  Gruppen, Apps und Plugins und führt dorthin, wo man sie ändert. Vereins-Admins stehen gesammelt da, und je Person lässt sich wählen, ob sie unter
  „Hilfe zur App“ erscheint. Bisher standen die Rollen unter „Struktur“.
- **Adresse im Profil:** Neben dem Wohnort gibt es auf Wunsch des Vereins ein Feld für die ganze Adresse. Eingeschaltet wird es unter Verwaltung ›
  Profil und Sportarten, Standard ist aus. Adressen lassen sich aus easyVerein oder einer CSV übernehmen. Sehen kann sie zuerst nur die Person
  selbst, und nur sie kann sie freigeben.

### Geändert

- **Adressen auf Englisch:** Alle Seiten der App haben jetzt einheitliche englische Adressen, zum Beispiel `/calendar`, `/events/…` und `/groups/…`.
  Weiterleitungen von den alten gibt es nicht: Lesezeichen und Links in älteren Mails und Nachrichten führen auf „nicht gefunden“. Mitteilungen in der
  Glocke werden umgestellt, `/datenschutz` und `/konto-loeschen` gehen weiter. Native Apps brauchen dieselbe Fassung wie der Server.
- **Bildschirme:** Mehrtägige ganztägige Termine zeigen, bis wann sie gehen. Die Vorschau weist darauf hin, wenn Termine von Gruppen fehlen, in
  denen man selbst nicht ist.

### Behoben

- **Gruppen entdecken:** Lange Gruppennamen bleiben auf schmalen Bildschirmen und bei großer Schrift lesbar.
- **Datenschutzseite:** Die Tabelle ragt am Handy nicht mehr aus der Karte.

## [0.8.16] - 2026-12-27

### Neu

- **Klarnamen:** Ein Verein kann unter Verwaltung › Standardwerte › Namen und Sichtbarkeit „Klarnamen verwenden“ einschalten. Dann erscheinen alle mit Vor-
  und Nachname aus der Mitgliederverwaltung und können den Namen in der App nicht ändern. Vorhandene Spitznamen werden dabei ersetzt. Standard ist aus.
- **Profilbild zuschneiden:** Nach der Auswahl legst du den Ausschnitt selbst fest, vorgeschlagen ist der Bereich um dein Gesicht. Ist kein Gesicht
  zu sehen oder ist es sehr klein, weist die App darauf hin. Nehmen kannst du das Bild trotzdem. Geprüft wird auf dem Server des Vereins, gespeichert
  wird darüber nichts.

### Geändert

- **Neue Einführung:** Name und Bild stehen auf einer Seite, Gruppen tippst du an und trittst allen auf einmal bei, Benachrichtigungen erklären sich
  mit Beispielen, und den eigenen Kalender verbindest du gleich dort. Wer „Später“ tippt, sieht auf „Heute“ eine Zeile, solange Bild oder
  Benachrichtigungen fehlen.
- **Terminseite:** Ort, Zusagen mit Gesichtern und Mitfahrten stehen in einem Block, Chat, Erinnerung und Anhänge in einem zweiten. Gäste fügst du
  über „+ Gast“ neben der Antwort hinzu.
- **Hinweis zum Profilbild:** Ist auf deinem Bild kaum ein Gesicht zu erkennen, steht das unter „Ich“, wenn möglich mit einem besseren Ausschnitt. Den
  Hinweis siehst nur du, weggetippt bleibt er weg.
- **Heute:** Alle Termine haben dieselbe Form, die Antwortknöpfe stehen immer an derselben Stelle.
- **Termin anlegen:** Tag, Beginn und Ende wählst du direkt, Vorschläge kommen aus den üblichen Zeiten des Vereins, Seltenes steht unter „Mehr“.
- **Mitfahrt anbieten** ist kürzer, bekannte Orte tippst du an.
- **Kalender und Suche:** Leere Ansichten erklären sich, Datumsangaben sind einheitlich. In der Woche auf dem iPad trennen Wörter an Silben.
- **Chats sortieren:** Der Knopf neben den Filtern ordnet die Liste nach letzter Nachricht oder nach Namen. Gruppen ohne Nachrichten stehen jetzt am
  Ende von A bis Z.
- **Chats:** Details, Nachrichtenmenü, Melden, Blockieren, Lesebestätigung und Standort teilen öffnen sich einheitlich als Blatt von unten. Die Liste
  der Gruppen zeigt die letzte Nachricht mit Uhrzeit, „Wer fehlt noch?“ zeigt zuerst zehn Namen, der eigene steht vorn.
- **Verwaltung:** Der Start zeigt unter „Zu erledigen“, was offen ist, auch bei der Einrichtung. In den Listen öffnet ein Tipp auf die Zeile die
  Einstellungen.
- **Mein Profil:** Bild und Name stehen oben, darunter, was andere sehen. Leere Felder fügst du mit einem Tipp hinzu. „Ich“ und „Verein“ nutzen am
  Rechner zwei Spalten und füllen das iPad.
- **„Alle Mitglieder“** hat ein eigenes Symbol, solange der Verein keines gewählt hat.
- **Gruppen:** Verlassen und Ausblenden stehen jetzt auch im Menü „…“ oben in der Gruppe. Die Sortierung nach Namen heißt „Name, A bis Z“.
- **Glocke:** Eine Zeile je Aufgabe mit Anzahl, Meldungen stehen nicht mehr doppelt da.
- **Große Schrift:** Umfrageformular und „Neuer Chat“ lassen sich auch dann gut bedienen.

### Behoben

- Die Einführung behält einen geänderten Namen auch dann, wenn du gleich weitergehst.
- Schaltet der Verein die Lesebestätigung ab, wirkt das jetzt auch in der App, und der Schalter springt nicht mehr zurück.

## [0.8.15] - 2026-12-27

### Neu

- **Lesebestätigung mit Namen:** Unter deiner letzten Nachricht steht „Gelesen von …“, ein Tipp zeigt die Namen. Bei älteren steht es im Menü der
  Nachricht. Alle übrigen sind nur eine gemeinsame Zahl, Uhrzeiten gibt es nicht, und zu fremden Nachrichten sieht niemand etwas. Unter Ich schaltest
  du es für dich aus und siehst dann auch die der anderen nicht. Der Verein kann es unter Verwaltung › Standardwerte ganz abschalten. Es gilt für
  Nachrichten ab dem Update.
- **Live-Standort im Chat:** In Termin-, Fahrt- und Direktchats teilst du für 15 Minuten, eine Stunde, 8 Stunden, einen Tag oder bis zum
  Ende des Termins, wo du bist. Oben im Chat stehen Karte, Restzeit und „Beenden“, „Heute“ erinnert daran, solange du teilst. Gespeichert wird nur der letzte Punkt, nie der Weg, und die App sendet nur, solange sie offen ist.
  Der Verein schaltet es unter Verwaltung › Module ein. Die Apps brauchen dafür ein Update.
- **Späte Absagen:** Sagt jemand in den letzten 24 Stunden vor Beginn ab, bekommen die Verantwortlichen eine Nachricht. Mehrere Absagen zum
  selben Termin werden gebündelt, „Rückgängig“ löst nichts aus. Abschalten lässt es sich unter Ich › Benachrichtigungen.
- **Änderungsverlauf am Termin:** Wer einen Termin bearbeiten darf, sieht unten auf seiner Seite, wer wann Zeit, Ort, Titel oder Limit geändert,
  abgesagt oder die Absage zurückgenommen hat, mit vorher und nachher. Er reicht 13 Monate zurück.
- **Alle Umfragen auf einen Blick:** In den Chats und auf „Heute“ führt „Umfragen“ zu einer Seite mit den offenen und beendeten Umfragen. Wer eine
  angelegt hat, sieht im Chat „Wer fehlt noch?“ und speichert das Ergebnis als CSV. Anonyme Umfragen und geheime Wahlen nennen nie Namen.
- **Feiertage im Kalender:** Unter Verwaltung › Standardwerte wählt der Verein sein Bundesland. Dann stehen die gesetzlichen Feiertage dezent in
  Liste, Woche und Monat. Ohne Auswahl bleibt der Kalender wie bisher.
- **Mehrere Personen auf einmal einer Gruppe hinzufügen (Verwaltung › Mitglieder):** Die Reiter „Ohne Gruppe“, „Noch nie angemeldet“ und „Alle“
  zeigen, wie viele es sind. Personen ankreuzen, Gruppe wählen, hinzufügen; wer schon drin ist, wird übersprungen.
- **Mehrere Gruppen auf einmal einer Abteilung zuordnen (Verwaltung › Struktur),** mit eigenem Reiter für Gruppen ohne Abteilung.
- **Noch einzurichten:** Die Übersicht der Verwaltung nennt, was vor dem Start fehlt: zweiter Admin, Pflichtangaben im Datenschutz, Logo und
  Mailversand. Ist alles erledigt, verschwindet die Liste.
- **Google und Microsoft Schritt für Schritt:** Unter „Anmeldung“ stehen alle Wege in einer Liste mit Schalter. „Einrichten“ führt durch die
  vier Schritte, die Adresse für Google lässt sich kopieren.
- **Vorschau für Bildschirme** beim Anlegen und Bearbeiten.
- **Info-Seiten mit Knöpfen** für fett, Liste und Link.
- **Protokoll:** Filter nach Person; gleiche Einträge hintereinander stehen als eine Zeile mit Anzahl.
- **Wartung:** Schnellwahl „Heute Abend“ und „Morgen früh“.
- **Eigenes Bild für Gruppen:** Statt eines Symbols lässt sich beim Anlegen und Bearbeiten einer Gruppe ein Bild hochladen und passend
  zuschneiden. Es erscheint überall, wo die Gruppe steht: in der Liste, in den Chats, in der Suche. Ändern können es Gruppen-Admins und
  Vereins-Admins; das Bild einer privaten Gruppe sehen nur ihre Mitglieder. Unter „Infos“ lässt sich ein unpassendes Bild melden.

### Geändert

- **Verwaltung übersichtlicher:** Die Leiste am unteren Rand sagt, ob etwas noch nicht gespeichert ist, mit „Speichern“ und „Verwerfen“. Schalter
  gelten sofort. Neues legst du erst auf Knopfdruck an, Vorhandenes steht oben. Gruppen wählst du überall gleich: suchen und ankreuzen.
- **Module:** Die Liste ist nach Thema geordnet und führt nach dem Einschalten zu den Einstellungen. Wer die Seite eines ausgeschalteten Moduls
  über einen Link öffnet, schaltet es gleich dort ein.
- **Standardwerte, Verein und Marke, Meldungen:** kurze Zeilen statt langer Formulare; „Ändern“ klappt nur das eine Thema auf. Bei den Meldungen
  sind Prüfen und Regeln getrennt.
- **Datenschutz:** Oben steht, welche Pflichtangaben auf der öffentlichen Seite noch fehlen.

### Behoben

- **Lange Links im Chat:** Ein sehr langes Wort oder ein Link ohne Umbruchstelle machte die Nachricht im Browser breiter als das Fenster und
  verschob den Chat. Jetzt bricht der Text um.
- **Chatliste bei großer Schrift:** Der Name des Chats hat eine eigene Zeile und bleibt lesbar, Datum und Uhrzeit stehen darunter.

## [0.8.14] - 2026-12-27

### Neu

- **Gruppen mit Symbol und Beschreibung:** Die Liste der Gruppen zeigt das Symbol der Gruppe, ihre Beschreibung in höchstens zwei Zeilen und ein
  Schloss an privaten Gruppen. Dieselbe Kachel steht in den Chats, in der Suche und überall sonst, wo eine Gruppe erscheint.
- **Fast 250 Symbole mit Suche:** Statt sieben stehen im Formular der Gruppe 36 Symbole bereit, „Weitere Symbole“ durchsucht alle („Hund“,
  „Schach“, „Kasse“). Ohne Symbol bleiben die Anfangsbuchstaben. Dazu gibt es sechs weitere Farben.
- **Gruppen sortieren:** nach letzter Aktivität, Name, Mitgliederzahl oder Abteilung. Das Gerät merkt sich die Wahl.
- **Termine wischen (App):** Auf „Heute“ und in der Kalenderliste antwortet Wischen nach rechts mit „Dabei“ (voll: „Warteliste“), nach links mit
  „Nicht dabei“. Fünf Sekunden lang nimmt „Rückgängig“ die Antwort zurück.
- **Termine gedrückt halten (App):** Auf „Heute“, in Liste und Woche öffnet sich ein Blatt mit Antworten, Chat, Teilen und dem eigenen Kalender.
- **Monatsansicht (App):** Seitlich wischen blättert. Ein Tag, länger gedrückt, bietet „Neuer Termin an diesem Tag“ und „Diese Woche zeigen“.
- **Reiter noch einmal antippen (App):** Die Liste springt nach oben, der Kalender zurück zu heute.
- **Chats aufräumen (App):** Eine Zeile in den Chats nach links wischen zeigt „Stumm“ und „Archivieren“. Erst der Tipp darauf gilt, und
  „Rückgängig“ nimmt es kurz danach zurück.
- **Archivierte Chats wiederfinden:** Unter der Chat-Liste steht „Archiviert“ mit der Anzahl. Dort lassen sie sich öffnen und zurückholen, auch im
  Browser. Bisher waren sie nach dem Archivieren aus der Liste verschwunden.
- **Antworten durch Ziehen (App):** Eine Nachricht nach rechts ziehen, bis der Pfeil voll zu sehen ist, und loslassen: Das Zitat steht über der Eingabe.
- **Gemeinsame Mailadresse (Verwaltung):** Teilen sich mehrere Mitglieder eine Adresse, legt ein Vereins-Admin fest, wer sich damit anmeldet. Das
  gilt sofort und lässt sich aufheben.
- **Verwaltung mit Suche:** „Einstellung suchen“ findet jede Seite der Verwaltung. Das Menü hat Symbole, fünf Gruppen zum Aufklappen und zeigt,
  wo etwas wartet.

### Geändert

- **Google Meet erstellen:** Während Google arbeitet, siehst du einen Ladekreis, und „Anlegen“ wartet auf den Link. Danach steht statt des rohen
  Links eine Karte mit „Link kopieren“, „Ändern“ und „Entfernen“, auch bei eingefügten Links von Teams, Zoom und anderen.
- **„Das braucht dich“ in der Mitgliederquelle:** Je Problem steht da, was los ist und was hilft. Bei gemeinsamen Adressen siehst du für jede Person,
  ob und womit sie hineinkommt.

### Behoben

- **Mitgliederquelle wechseln:** Wer nach einem früheren Abgleich neu auf eine CSV-Datei umstellte, landete nach dem ersten Schritt nicht bei den
  Spalten, sondern in der fertigen Ansicht.

## [0.8.13] - 2026-12-27

### Neu

- **Zurückwischen am iPhone und iPad:** Vom linken Rand nach rechts wischen führt zurück, wie der Pfeil oben links.
- **Blätter herunterziehen:** Vereinswechsel, Melden, Mitfahrt, Datum und die anderen Blätter von unten schließen in der App auch durch
  Herunterziehen. Jedes hat jetzt oben rechts „Schließen“.
- **Bilder in der App vergrößern:** In der Großansicht vergrößern Kneifen und Doppeltippen, ein Finger verschiebt das Bild. Herunterziehen schließt.
- **Nachricht kopieren:** Wer eine Nachricht antippt oder lange drückt, kann ihren Text kopieren.
- **Termin in den eigenen Kalender (App):** „Teilen“ am Termin öffnet den Dialog des Systems mit Zeit, Ort und Beschreibung, du tippst nur noch auf Hinzufügen.

### Behoben

- **Angefangene Formulare:** Wer „Neuer Termin“, eine Neuigkeit oder eine Umfrage mit Eingaben verlässt oder das Bearbeiten abbricht, wird
  erst gefragt, ob der Entwurf weg soll. Vorher ging er beim Tippen auf die untere Leiste verloren.
- **iPad drehen, Fenster breiter ziehen:** Angefangene Eingaben und geöffnete Bilder bleiben stehen. Vorher baute sich die Seite neu auf, und
  ein halb ausgefülltes Formular war leer.
- **Wochenansicht in schmalen Spalten:** Lange Titel werden an Silben getrennt, nicht mehr mitten im Wort.
- **Chats, Gruppen und Mitglieder:** Nach „Zurück“ steht die Liste wieder an derselben Stelle, mit derselben Auswahl und Suche.
- **Terminserie bearbeiten:** „Zurück“ auf der Seite mit den Folgen behält die Eingaben.
- **Kleine iPhones:** Die Kalenderwoche im Kopf des Kalenders steht wieder in einer Zeile.
- **iPhone quer:** Dialoge und Blätter liegen nicht mehr um 90° gedreht.
- **Bilder und Dateien sichern (iPhone, iPad):** Statt Safari öffnet sich das Teilen-Blatt mit „Bild sichern“ und „In Dateien sichern“.
- **Teilnehmerliste und Termin-Link teilen (iPhone, iPad):** Die Liste kommt als CSV-Datei statt als langer Text an, der Link steht nur noch einmal da.
- **Eingabezeile im Chat (iPhone, iPad):** Nach dem Senden eines langen Textes ist sie sofort wieder eine Zeile hoch.
- **Mehrzeilige Felder (iPhone, iPad):** Beim Schreiben bleibt die Zeile mit dem Cursor über der Tastatur.
- **Bilder in Nachrichten:** Mehrere Bilder stehen als Raster nebeneinander, ein einzelnes ist größer. Vor dem Senden zeigt auch die App eine kleine Vorschau.
- **Terminformular in der App:** Ein aufgeklappter Abschnitt rückt ganz ins Bild, statt halb hinter der Leiste mit „Anlegen“ zu liegen.
- **Kamera nicht erlaubt:** Unter dem Hinweis führt ein Knopf direkt in die Einstellungen.
- **„Person blockieren“** an einer Nachricht ist kein großer roter Knopf mehr.

## [0.8.12] - 2026-12-27

### Behoben

- **Geräte:** Scheitert das Ein- oder Ausschalten von Mitteilungen, bleibt die Fehlermeldung stehen. Vorher verschwand sie sofort wieder.
- **Mac-App:** Die Rücktaste außerhalb eines Textfelds blättert nicht mehr eine Seite zurück; Eingaben in Formularen gingen dabei verloren.
- **Mac-App:** Menüleiste und Dateidialog sind auf einem deutschen System deutsch.
- **Mac-App:** Nach dem Wechsel in den Vollbildmodus und zurück funktionieren Tastenkürzel wie ⌘K ohne vorherigen Klick.
- **Mac-App:** „Gut lesbar“ zeigt die gut lesbare Schrift sofort. Vorher blieb der erste Bildschirm in der alten Schrift.
- **Desktop-App:** Bietet der Verein keine Mitteilungen am Desktop an, steht unter „Geräte“ kein Schalter mehr, der nichts bewirkt.
- **Kalender in schmalen Fenstern:** In der Woche stehen die Spalten beider Reihen genau untereinander, und der Zeitraum im Titel wird nicht mehr gekürzt.
- **„Gut lesbar“ am Rechner:** „Benachrichtigungen“ in der Seitenleiste wird nicht mehr abgeschnitten.

## [0.8.11] - 2026-12-27

### Neu

- **Ungesendetes in einem anderen Verein:** Die Vereinsliste der App zeigt „1 wartet auf Versand“, wenn in einem gerade nicht offenen Verein noch
  etwas liegt. Gesendet wird es, sobald du den Verein öffnest.

### Behoben

- **Anmeldung in der App:** Kommt sie von einem anderen Server zurück als dem deines Vereins, steht das jetzt da, statt dass nichts passiert.
- **iPad mit Fenstern (ab iPadOS 26):** Schließen, Minimieren und Vergrößern liegen nicht mehr über Vereinslogo und „Zurück“.
- **Schriftgröße im Betrieb geändert (iPhone, iPad):** Texte werden sofort neu gesetzt, statt bis zum Neustart abgeschnitten zu bleiben.
- **Größte Schriftstufe am iPhone:** Die Antwort auf einen Termin ist wieder erreichbar, der Kopf füllte vorher den ganzen Bildschirm. Tage im
  Monat sind nicht mehr abgeschnitten, und auf Start, Kalender und Profil stehen Titel und Antwort untereinander. „Anlegen“ steht dann am Ende
  des Formulars. Knöpfe, Köpfe und Zeilentitel wachsen höchstens auf das Doppelte.
- **Plugin-Vorlage `web-app` und Rezept Kummerkasten:** Das Formular erscheint erst, wenn das Plugin verbunden ist. Wer vorher abschickte, bei dem
  passierte nichts. Eigene Plugins aus diesen Vorlagen bitte ebenso anpassen.

## [0.8.10] - 2026-12-27

### Neu

- **Beispiel-Plugin Materialausleihe:** Mitglieder leihen Vereinsmaterial mit einem Tipp aus, der Zeugwart verwaltet es und sieht, wer was hat.
  Zum Benutzen und Kopieren unter `plugins/beispiele/materialausleihe`.

### Sicherheit

- **Grenze je Person:** höchstens 600 Anfragen, 120 Suchen und 60 Nachrichten pro Minute (`CF_APP_RATE_LIMIT`). Das bremst Skripte und gekaperte
  Konten. Was offline entstand, sendet die App nach einer kurzen Pause weiter. Umfragen zählen als Nachrichten, neue und geänderte Termine sind auf zusammen 20 begrenzt.
- **Anmeldung am iPhone mit mehreren Vereinen:** Die App nimmt nur die Rückleitung des eigenen Vereins an. Ein bösartiger Vereinsserver hätte
  sonst die Anmeldung bei einem anderen Verein abfangen können.
- **Anmeldelink:** Eine fremde Seite kann niemanden mehr unbemerkt in ein anderes Konto anmelden.
- **Bilder mit versteckten Durchgängen:** Die Grenze aus 0.8.9 ließ sich umgehen, sie zählt jetzt alle.
- **Mitteilungen:** Wer eine Gruppe oder Unterhaltung verlassen hat, erfährt nicht mehr, wer dort reagiert. Wer neu dazukommt, bekommt keine
  Mitteilung über ältere Nachrichten.
- **Google-Kalender:** Wird ein Termin während der Übertragung privat, verschwindet er sicher wieder aus Google.
- **Strecken:** Umbenennen darf nur, wer den Termin bearbeiten oder im Chat schreiben darf, auch bei der eigenen Datei.

### Geändert

- **Eine Ansicht statt zwei:** „Minimalistisch“ entfällt, weil der Standard inzwischen selbst ruhig ist. Wer sie gewählt hatte, sieht den
  Standard; „Gut lesbar“ und hell oder dunkel bleiben eingestellt.
- **Teilnehmerliste:** Markiert ist nur noch, wer nicht einfach dabei ist, also Vielleicht und Warteliste.

### Behoben

- **Verwaltung:** Ungespeicherte Eingaben bleiben stehen, wenn gleichzeitig eine andere Einstellung ankommt. Kurz nach dem Öffnen von
  „Info-Seiten und Links“ konnte ein neuer Link verschwinden und seine Adresse bei einem anderen landen.
- **Plugins im Chat:** Ein Schlüssel, der älter als ein Tag ist, gilt weiter als Wiederholung, statt einen Serverfehler auszulösen.
- **Plugin-Daten in der App:** Sichern und Einlesen steht in den Apps für iOS und Android nicht mehr als Knopf da, der nichts tut, sondern
  mit dem Hinweis auf den Browser.
- **Offline zugesagt, aber zu spät:** Der Hinweis nennt jetzt den Termin und was aus der Antwort wurde, etwa „Lauftreff, Fr., 08.01., 18:00: Der
  Termin ist inzwischen voll. Deine Zusage kam zu spät, du bist nicht dabei.“ Antippen öffnet den Termin. Er bleibt stehen, bis du ihn
  schließt, auch nach einem Neustart.
- **Ein Hinweis statt eines Stapels:** Haben mehrere Antworten nicht geklappt, steht das in einem Hinweis, der in die Glocke führt. Hinweise
  haben einen Knopf zum Schließen und verdecken Kopf und Navigation nicht mehr.
- **Kein falsches „Dabei“ nach einer Ablehnung:** Bis der Stand vom Server da ist, steht an der Antwort weiter „wird gesendet“. Das gilt auch für die
  Warteliste, Mitfahrten, Umfragen und Nachrichten.
- **Glocke bei jeder abgelehnten Zusage:** Auch wenn ein Termin inzwischen gelöscht ist, „Vielleicht“ nicht mehr geht oder deine Gäste nicht mehr
  passen, steht das in der Glocke, und ein Push kommt, falls du den Hinweis nicht gesehen hast.
- **Senden nach Netzwechsel:** Bleibt eine Anfrage ohne Antwort, versucht die App es nach einer Minute erneut. Bisher hielt sie im Browser und in der
  Mac-App alle späteren Zusagen und Nachrichten auf.
- **Wochenansicht in schmalen Fenstern:** Jede Woche steht dort in zwei Reihen. Bisher brachen Titel mitten im Wort, „Antworten“ ragte aus der Karte.
- **Pfeile im Kalender:** Nach dem Klick bleibt kein halber Rahmen mehr stehen.
- **Vereinswechsel in den Apps:** Schnelles Hin- und Herwechseln meldet nicht mehr ab. Bisher konnte die Sitzung enden, und noch nicht Gesendetes ging verloren.
- **Safari, iPhone im Browser und Mac-App:** Änderungen anderer, neue Nachrichten und abgelehnte Zusagen erscheinen sofort. Bisher
  konnten sie bis zu 20 Sekunden liegen bleiben, auch in der Web-App auf dem Home-Bildschirm. Ein eigener Reverse Proxy vor der
  Sync-Adresse sollte dafür WebSocket durchlassen (docs/betrieb/fehlerbehebung.md); ohne bleibt es bei der Verzögerung.
- **Seitenleiste in niedrigen Fenstern:** Sie lässt sich scrollen; Links des Vereins und „Abmelden“ sind immer erreichbar.
- **Auswahl von unten auf breiten Bildschirmen:** Der Hintergrund ist ganz abgedunkelt, auch neben der Auswahl, und ein Klick daneben schließt sie.
- **Vereinsfarben im Dunkeln:** Die Leiste mit den Reitern und die Zähler folgen den Farben des Vereins. Bisher waren sie braun und orange,
  wenn ein Verein seine Farben in der Verwaltung eingestellt hatte.
- **App auf Englisch:** Begriffe des Vereins stehen in Überschriften, Knöpfen und am Satzanfang groß („Groups“ statt „groups“). Das
  Terminformular, die Datums- und Zeitfelder und die Ruhezeit zeigen Uhrzeiten mit AM/PM wie der Rest der App.
- **Kalender und Chats beim ersten Öffnen:** Solange die Daten noch kommen, stehen graue Zeilen da statt einer leeren Seite oder „keine Termine“.
- **Große Schrift:** Kacheln unter „Verein“ stehen untereinander und Überschriften über ihrer Aktion, statt Wörter mitten im Wort umzubrechen.
- **Direktnachrichten:** Liste und Kopf zeigen die Farbe, die die Person gewählt hat, wie im Verlauf. Beim Einschalten selbstlöschender
  Nachrichten rückt die Bestätigung ins Bild, bisher lag sie am Handy unter dem Rand.
- **Plugins:** Heißt eine Seite wie ihr Plugin, steht der Name nur noch einmal da.
- **Karte im Vollbild auf dem Handy:** Uhrzeit und Akku sind auch über der hellen Karte lesbar.
- **iPhone, Tastatur:** Sie verdeckt beim Verbinden, Anmelden, Melden und bei Mitfahrten keine Felder und Knöpfe mehr. Der Code aus der Mail
  bekommt den Ziffernblock, Antworten und Bearbeiten im Chat setzen den Cursor gleich ins Feld.
- **iPhone und iPad quer:** Der Inhalt liegt nicht mehr unter Statusleiste oder Aussparung. Die Seitenleiste lässt sich scrollen.
- **iPhone, Termine:** Beim Einstellen der Uhrzeit sind die Minuten wieder ganz zu sehen, ein Gast lässt sich mit der Eingabetaste
  hinzufügen, der Kopf des Kalenders bleibt in einer Zeile.
- **Suche nach Zeitraum:** Die Tage stehen in der App wieder unter dem richtigen Wochentag.
- **Verwaltung und Neuigkeiten am iPhone:** keine gequetschten Zeilen und abgeschnittenen Marken mehr, auch bei großer Schrift.

## [0.8.9] - 2026-12-26

### Neu

- **Mitglieder aus jedem Verwaltungsprogramm:** Ein Plugin oder Skript kann die Mitgliederliste liefern (Recht `members:sync`). Ein Admin
  wählt es als Quelle aus, prüft die Vorschau und schaltet es ein.
- **Prüfen, ob eine Adresse funktioniert:** Die Verwaltung zeigt, ob sich jemand mit einer Adresse anmelden kann und warum nicht.

### Geändert

- **Belegung auf einen Blick:** Begrenzte Plätze und eine Mindestzahl zeigt ein Balken in Kalender, „Heute“ und Termin, etwa „10 von 12, noch 2 frei“,
  „Voll, 3 warten“ oder „4 dabei, noch 2 nötig“. „0 dabei“ entfällt.
- **Mitgliederquelle einrichten in vier Schritten:** clubforge liest Adressfelder und Gruppen aus easyVerein und schlägt sie vor, statt dass
  man Feldnamen abtippt. Die Vorschau zeigt, wie viele sich danach anmelden können.
- **CSV mit eigenen Überschriften:** übliche Spaltennamen erkennt clubforge, den Rest ordnest du zu.
- **Gmail:** `gmail.com` und `googlemail.com` gelten bei der Anmeldung als dasselbe Postfach, mit und ohne Punkte.

### Behoben

- **Tastatur auf Android:** Das Eingabefeld im Chat und der Senden-Knopf bleiben über der Tastatur, ebenso die Felder in
  Formularen und Dialogen (Termin anlegen, Mitfahrt, Melden, Anmeldung …). Bisher verdeckte sie die Tastatur.
- **Plugin im Chat ansprechen:** Das Plugin erfährt davon und kann antworten. Bisher kam die Meldung nie an.
- **Tippen auf einen Termin** öffnet ihn auch, wenn sich im selben Moment die Zusagen ändern.
- **Zahl der Zusagen:** Nach dem Zusagen oder Absagen stimmt „… dabei“ sofort, auch ohne Netz.
- **Symbol im Browser-Tab:** Auch Safari zeigt das Symbol des Vereins statt des alten oder gar keinem.
- **Geplante Neuigkeiten** erscheinen nicht mehr, wenn die Person inzwischen gesperrt ist oder nicht schreiben darf.
- **Backup:** Daten eines Plugin-Dienstes, die sich nicht lesen lassen, verhindern das Backup des Vereins nicht mehr. Je Dienst sichert
  es bis 2 GB (`BACKUP_PLUGIN_MAX_MB`); fehlt etwas, meldet es `check.sh`.

### Sicherheit

Ergebnis einer Prüfung des gesamten Quelltexts. Wir empfehlen das Update allen, die clubforge betreiben.

- Eine präparierte Push-Adresse, Strecke (GPX) oder ein präpariertes JPEG eines Mitglieds konnte Mitteilungen oder Uploads für alle aufhalten.
- Eine Gruppenunterhaltung ließ sich so anlegen, dass man bei einer späteren Einzelunterhaltung anderer mitlesen konnte.
- Einen Anmeldeweg verknüpft nur noch die Sitzung, die das angefangen hat. In der App geht das erst mit Version 0.8.9.
- Die Grenzen für Anmelde-Mails und Codes gelten je Postfach, nicht je Schreibweise einer Gmail-Adresse.
- In der App für mehrere Vereine konnte ein bösartiger Server auf die lokale Datei eines anderen Vereins zielen.
- Private Gruppen, an die ein Termin oder eine Neuigkeit auch geht, nennt der Server nur noch ihren Mitgliedern.
- Auf eine Gruppe beschränkte Dienstkonten beschriften keine Vereinstermine mehr und liefern keine Mitgliederliste.
- **Für Betreiber:** Steht ein eigener Reverse-Proxy vor Caddy, tragt dessen Adresse als `CF_TRUSTED_PROXIES` ein
  ([Anleitung](docs/betrieb/fehlerbehebung.md#eigener-reverse-proxy-vor-caddy)). `CONSOLE_ALLOW` prüft dann die echte Adresse. Das Push-Gateway nimmt nur noch kleine Anfragen an.

## [0.8.8] - 2026-12-26

### Geändert

- **„Heute“ nach Tagen:** Termine stehen unter „Heute“, „Morgen“ und dem Wochentag statt in einer langen Liste.
- **Unterseiten mit einer hellen Kopfzeile:** Zurück und Titel, mehr Platz für den Inhalt. Suche und Glocke stehen am Handy auf den Hauptseiten.
- **Gruppen in zwei Reitern:** „Meine“ und „Entdecken“, jeweils mit Anzahl.
- **Mitglieder nach Buchstaben:** Die Liste ist vollständig, am Rand springt eine Leiste zum Anfangsbuchstaben.
- **Verein übersichtlicher:** Bereiche als Kacheln, Karten von Plugins als Zeilen, die aufklappen.
- **Neuigkeit schreiben:** Zuerst steht, an wen sie geht und wie viele Personen das sind. Eine Leiste setzt fett, kursiv, Überschrift, Liste und Link,
  auch in Chats. „Veröffentlichen“ bleibt immer sichtbar.
- **Profil bearbeiten:** je Angabe eine Zeile mit Wert und Freigabe, die beim Antippen aufklappt.
- **Suche vor dem Tippen:** zuletzt Gesuchtes (nur auf dem Gerät), Termine dieser Woche, Erwähnungen und Dateien.
- **Fehler melden kürzer:** Was gesendet wird, steht in einem Satz und klappt auf Wunsch ganz auf.
- **Protokoll und Meldungen** in der Verwaltung stehen nach Tagen und als Zeilen, die Erinnerung am Termin ist eine Zeile.
- **Im Dunkeln** sind sehr dunkle Gruppenfarben aufgehellt, damit man sie erkennt.
- **Am Rechner** steht neben der Liste der Gruppen und Mitglieder wieder, was zuletzt offen war. Der Kalender zeigt beim Laden Platzhalter.

## [0.8.7] - 2026-12-26

Nicht einzeln veröffentlicht, enthalten in 0.8.8.

### Neu

- **Plugins ohne Programmieren:** Formulare und Tabellen aus dem Manifest eines Plugins erscheinen jetzt in der App, am Termin, in der Gruppe, im
  eigenen Profil, unter „Verein“ und auf eigenen Seiten, auf allen Geräten und auf Wunsch auch ohne Netz ([Rezept](docs/plugins/rezepte/formular-ohne-code.md)).
- **Geheime Wahl:** Eine Umfrage kann geheim sein. Dann steht auch auf dem Server nicht, wer was gewählt hat; jede Person hat eine endgültige
  Stimme, und das Ergebnis erscheint am Ende, ab drei Stimmen ([Grenzen](docs/betrieb/datenschutz.md#geheime-wahl)).
- **Videotreffen am Termin:** Link oder ganze Einladung von Google Meet, Teams, Zoom, Jitsi, Webex oder einem eigenen Server einfügen, die App
  liest Link, Telefonnummer und PIN heraus. Am Termin steht „Teilnehmen“, kurz vor Beginn auch auf „Heute“. Links, die bisher im Feld „Ort“
  stehen, erkennt die App von selbst ([wer den Link sieht](docs/betrieb/datenschutz.md#videotreffen)).
- **Google Meet erstellen:** Verbindet der Verein ein Konto seines Google Workspace, legt ein Knopf im Formular das Treffen an
  (Verwaltung › Videotreffen, [docs/betrieb](docs/betrieb/videotreffen.md)).
- **Statistik in Plugins:** Ein Plugin wertet mit Recht des Admins Zu- und Absagen je Terminserie, Monat, Quartal oder Jahr aus, nur für
  ausgewählte Rollen. Werte aus weniger als fünf Personen fehlen ([docs/plugins](docs/plugins/referenz/bruecke.md#statsseries)).
- **Plugins im Gruppenkanal:** Gibt der Admin eine Gruppe frei, schreibt ein Plugin dort unter seinem Namen und antwortet, wenn jemand es mit
  `@Name` anspricht. Den übrigen Verlauf liest es nicht ([docs/plugins](docs/plugins/referenz/dienst.md#im-kanal-einer-gruppe-schreiben)).
- **Dienste neben clubforge:** Der Dienst eines Plugins kann als Container auf dem Server von clubforge laufen, ohne eigene Adresse und Zertifikat.
  Er erreicht nur die Schnittstelle für Dienste und Ziele, die der Betrieb freigibt (`deploy/plugin.sh`, braucht Docker ab 28,
  [docs/plugins](docs/plugins/betrieb.md#dienst-neben-clubforge)).

## [0.8.6] - 2026-12-26

Nicht einzeln veröffentlicht, enthalten in 0.8.8.

### Neu

- **Dateien in Plugins:** Seiten eines Plugins nehmen Fotos, PDFs und Office-Dateien an, etwa Belege zur Abrechnung. Lesen kann sie genau,
  wer den Eintrag liest; Bilder verlieren Aufnahmeort und Kameradaten ([docs/plugins](docs/plugins/referenz/sammlungen.md#dateien)).
- **Formulare für Leute ohne Konto:** Ein Plugin kann ein öffentliches Formular mitbringen, etwa für ein Probetraining. Vereins-Admins schalten es
  ein und bekommen einen Link; jede Einsendung wartet, bis jemand sie übernimmt ([docs/plugins](docs/plugins/referenz/oeffentlich.md)).
- **Eigene Profilfelder:** Der Verein ergänzt Felder wie „Schwimmabzeichen“ oder „Lizenz gültig bis“ als Text, Auswahl oder Datum
  (Verwaltung › Profil und Sportarten). Jede Person füllt sie selbst aus und entscheidet, wer sie sieht.
- **Bildschirm im Vereinsheim:** Ein Link zeigt die kommenden Termine auf einem Fernseher oder Tablet, ohne Konto und ohne Namen
  (Verwaltung › Bildschirme, [docs/betrieb](docs/betrieb/bildschirm.md)).

## [0.8.5] - 2026-12-26

Nicht einzeln veröffentlicht, enthalten in 0.8.8.

### Neu

- **Dienste lesen mehr:** ein einzelner Termin, die Mitglieder einer nicht privaten Gruppe und, mit eigenem Recht, veröffentlichte
  Neuigkeiten mit Text. Auch einfache Dienstkonten bekommen dafür das Recht, Gruppen zu lesen ([docs/api](docs/api/integration.md#lesen)).
- **Daten der Plugins sichern und einlesen:** Vereins-Admins laden unter „Plugins“ jede Sammlung als CSV oder JSON herunter und lesen
  Dateien wieder ein, erst zur Probe, dann alles oder nichts ([docs/plugins](docs/plugins/betrieb.md#daten-sichern-und-einlesen)).
- **Plugins für Assistenten:** Ein Plugin kann Sammlungen als Werkzeug für Assistenten (MCP) anbieten, nur zum Lesen. Vereins-Admins schalten es
  je Plugin ein ([docs/mcp](docs/mcp/werkzeuge.md#werkzeuge-aus-plugins)).
- **Updates für Plugins:** Nennt ein Plugin im Manifest eine Adresse (`update_url`), sucht clubforge dort auf Wunsch täglich nach einer neuen
  Fassung. Vereins-Admins holen sie auf Knopfdruck, geprüft gegen die Prüfsumme ([docs/plugins](docs/plugins/betrieb.md#aktualisieren)).
- **Apps handeln im Namen der Person:** Apps mit clubforge-Anmeldung können für die angemeldete Person Termine lesen, zusagen und mehr. Der
  Verein legt je App fest, was sie höchstens darf (Standard: nichts), jede Person stimmt selbst zu und beendet den Zugriff unter
  Ich › Apps. Er endet mit der Anmeldung, spätestens nach 30 Tagen ([docs/apps](docs/apps/README.md#im-namen-der-person-handeln)).
- **Zeitplan für Plugins:** clubforge weckt den Dienst eines Plugins stündlich, täglich, wöchentlich oder monatlich, etwa für einen
  Abgleich am Morgen. Einen eigenen Zeitgeber braucht er nicht ([docs/plugins](docs/plugins/referenz/webhooks.md#pluginscheduled)).
- **Änderungen abholen statt empfangen:** `GET /changes` liefert dieselben Meldungen wie die Webhooks, für Programme ohne öffentliche
  Adresse ([docs/api](docs/api/integration.md#get-changes)).
- **Webhooks zur Mitgliederliste:** Dienstkonten erfahren, wenn jemand in der Mitgliederliste erscheint oder daraus verschwindet
  (`MemberListed`, `MemberUnlisted`), etwa für einen Mailverteiler.
- **Webhooks ausprobieren und nachholen:** Vereins-Admins schicken eine Probemeldung und senden im Zustell-Log einzelne Meldungen
  noch einmal ([docs/api](docs/api/webhooks.md#ausprobieren-und-nachholen)).
- **Plugins lesen Anwesenheit**, etwa für eine Aufwandsentschädigung: nur von Mitgliedern freigegebener Gruppen, die genau dem
  zugestimmt haben.

## [0.8.4] - 2026-12-26

### Neu
- **Termine aus anderen Programmen:** Dienstkonten und Plugins können mit eigenem Recht Termine und Serien anlegen und pflegen, zum Beispiel
  die Wettkämpfe eines Verbands oder den Trainingsplan. Am Termin steht „über ‹Name›“. Was jemand im Verein daran ändert, bleibt, bis
  der Termin dem Programm wieder überlassen wird. Sagt ein Programm binnen einer Stunde sehr viele Termine ab oder verlegt sie, hält clubforge es an und
  fragt die Vereins-Admins. Beim Entfernen wählen sie, ob die Termine bleiben ([docs/api](docs/api/integration.md#eigene-termine-pflegen)).
  Wer eine eigene Sync-Konfiguration nutzt, muss die geänderten Abfragen für Termine übernehmen (`source_name`).
- **Zusagen erst ab einem Zeitpunkt:** Im Formular lässt sich unter „Teilnahme“ festlegen, ab wann Zusagen möglich sind: 7 Tage
  vorher, sobald der Termin der Vorwoche endet, an einem Tag davor zu fester Uhrzeit (z. B. Sonntag 20:00, auch über die
  Zeitumstellung) oder Stunden vorher. Bis dahin steht am Termin „Zusagen möglich ab …“; absagen geht immer, und Verantwortliche
  tragen andere schon ein. Ältere Apps zeigen den Knopf weiter und nennen nach dem Antippen den Zeitpunkt. Wer eine eigene
  Sync-Konfiguration nutzt, muss die neuen Spalten an `event` und `occurrence` übernehmen.
- **Apps des Vereins mit clubforge-Anmeldung** (Modul, standardmäßig aus): Eigene Apps, etwa eine Kasse, überlassen die Anmeldung
  clubforge (OpenID Connect). Vereins-Admins tragen sie unter Verwaltung › Apps ein, geben sie für alle, Rollen, Gruppen oder
  einzelne Personen frei, legen Rollen in der App fest und bestimmen, was die App erfährt. Mitglieder finden sie unter
  Ich › Apps und sehen beim ersten Öffnen, was hinausgeht. Wer austritt oder die Freigabe verliert, wird auch in der App
  abgemeldet. Anleitung mit Beispielen: [docs/apps](docs/apps/README.md).
- **Einmalige Termine ganz bearbeiten:** Unter „Weitere Angaben“ lassen sich auch nach dem Anlegen Ort, Gruppen, Plätze,
  Anmeldeschluss und Beginn der Zusagen ändern. Bisher ging das nur bei Serien.

## [0.8.3] - 2026-12-26

### Neu
- **Plugins benachrichtigen Personen und Rollen:** Ein Plugin kann einzelne Personen benachrichtigen, die ihm zugestimmt haben,
  und alle mit einer seiner Rollen, etwa „Neuer Beleg“ an die Kasse. Es steht immer als Absender davor. Aus einer Seite
  heraus geht das nur mit festem Text aus dem Plugin. Wer von einem Plugin nichts hören will,
  schaltet es unter Ich › Plugins stumm; die Art „Nachricht eines Plugins“ steht auch in den Benachrichtigungen.
- **Plugins und Dienste lesen Verantwortliche:** Mit den Rechten für Termine und Mitglieder steht bei jedem Termin, wer ihn
  verantwortet, für Dienste auch der Grund einer Absage.
- **`url` bei Benachrichtigungen von Integrationen** nimmt nur noch Pfade zu Seiten der App an, nichts unter `/api` und `/plugins`.
- **Plugins lesen Zu- und Absagen**, aber nur von Mitgliedern freigegebener Gruppen, die dem eigens zugestimmt haben. Termine,
  deren Teilnehmerliste nur Verantwortliche sehen oder die auch an eine private Gruppe gehen, bleiben außen vor.
- **Plugin-Seiten im Menü:** Seiten eines Plugins stehen unter „Apps“ in der Seitenleiste, unter „Verein“ und im Profil, dazu feste
  Karten unter „Verein“ und am Termin. Zu sehen bekommt sie nur, wer die Seite öffnen darf; ohne Netz bleiben die Einträge stehen.
  Vereins-Admins blenden sie je Plugin aus („Einträge in der App zeigen“).
- **Plugin-Seiten vom Handy aus:** Die Apps für iOS, Android und Desktop öffnen eine Plugin-Seite mit einem Knopf im Browser des Geräts,
  ohne neue Anmeldung. Der Link gilt einmal und zwei Minuten lang.
- **Hinweise für Vereins-Admins:** Fehlt einem aktiven Plugin eine Pflichtangabe, steht das an seiner Karte und auf der Übersicht der
  Verwaltung. Bei „Öffentlich“ steht der Link zum Weitergeben oder dass das Plugin keine eigene Seite hat.
- **Plugins zeigen Termine des ganzen Vereins**, etwa der Kasse beim Prüfen einer Rechnung: mit dem Recht `events:read:club` und nur,
  solange das Plugin nicht für alle freigegeben ist. Termine privater Gruppen bleiben außen vor.
- **Plugins, feste Obergrenzen:** Mit `limits` im Manifest hält clubforge selbst ein, dass es höchstens zehn Plätze je Schicht, ein Boot nur einmal
  je Zeit oder eine Stimme je Person gibt, auch wenn mehrere im selben Moment speichern
  ([Anleitung](docs/plugins/referenz/sammlungen.md#grenzen)).
- **Plugins ausprobieren:** `python3 scripts/plugin.py serve <ordner>` liest mit `--termine <datei.json>` eigene Termine.
- **„Wichtig“ mit Ende:** Wer eine wichtige Neuigkeit schreibt, kann festlegen, bis wann sie oben auf „Heute“ steht. Ohne Datum sind es
  14 Tage ab der Veröffentlichung. Danach steht sie wie jede andere unter den Neuigkeiten. Das Ende lässt sich auch später ändern.

### Geändert
- **Neue Oberfläche:** Jede Art von Bedienung hat jetzt ihre eigene Form: Aktionen sind Knöpfe, Auswahlen eine Schiene, Zu- und Absagen ein breites
  Antwortfeld und Einstellungen Schalter. Die Vereinsfarbe zeigt nur noch, wo man etwas tun kann oder etwas fehlt. „Minimalistisch“ behält sein
  Aussehen.
- **Gruppenfarben**, die sich kaum unterscheiden, zeigt die App in deutlich verschiedenen Tönen. Die eingestellte Farbe ändert sich dadurch nicht.
- **Lange Wörter** werden im Web, in der Desktop-App und auf Android an der Silbe getrennt.
- **Plugins:** Ist ein Plugin nur für Gruppen freigegeben und seine Seite will etwas für den ganzen Verein speichern, meldet clubforge jetzt genau das
  (`limited_to_groups`) statt „nicht erlaubt“.

### Behoben
- **Abmelden:** Was die App dabei nicht vom Gerät löschen kann, löscht sie beim nächsten Start.
- **Neue Termine** schlagen spätabends und nachts den nächsten Abend um 18 Uhr vor statt Mitternacht. Was beim Anlegen noch fehlt,
  steht nicht mehr in Rot da.
- **Verwaltung:** „Orte“ und „Protokoll“ passen auf schmale Bildschirme, und im Menü ist nur noch der offene Bereich markiert.
- **Unbekannte Adressen** zeigen einen Hinweis in der Sprache der App und den Weg zurück statt einer englischen Fehlerseite.
- **Dunkle Ansicht:** Eingabefelder haben wieder einen sichtbaren Rahmen.

## [0.8.2] - 2026-12-25

### Neu
- **Plugins für einen Teil des Vereins:** Unter Verwaltung › Plugins legen Vereins-Admins fest, wer ein Plugin nutzen darf: alle,
  Vereins-Admins, Vereinsrollen, Gruppen oder einzelne Personen. Alle anderen sehen es nicht. Installierte Plugins bleiben für
  alle offen, bis jemand das ändert.
- **Zugriff für Programme** (Modul, standardmäßig aus): Mitglieder legen unter Ich › Zugriff für Programme Keys an, mit
  denen eigene Programme in ihrem Namen auf den Verein zugreifen. Ein Key gilt 30, 90 oder 365 Tage, erscheint nur einmal
  und lässt sich jederzeit widerrufen; über jeden neuen kommt eine Mail. Vereins-Admins legen unter Verwaltung › Zugriff
  für Programme je Recht fest, wer das darf, und können Keys widerrufen. Am Anfang dürfen nur sie lesen. Abrufen lassen
  sich eigene Termine, Termine, Gruppen, Neuigkeiten, Teilnehmende und Mitglieder, nie etwas aus privaten Bereichen
  ([docs/api](docs/api/README.md)). Mit eigenem Recht können Programme auch zu- und absagen, Termine anlegen, ändern
  und absagen und Neuigkeiten entwerfen und veröffentlichen: höchstens 30 Änderungen und 60 Vorschauen pro Stunde, und was andere betrifft,
  erst nach Vorschau und Bestätigung. Jede Änderung steht mit dem Namen des Keys im Audit-Log.
- Wer für einen neuen Key eine neue Anmeldung braucht, wird vom Anbieter nach Möglichkeit wirklich neu gefragt. Nennt der
  Anbieter den Zeitpunkt seiner letzten Anmeldung, zählt auch der.
- **Dokumentation der Schnittstellen** mit echten Beispielen: [docs/api](docs/api/README.md) für eigene Programme, Dienstkonten und
  Webhooks, [docs/mcp](docs/mcp/README.md) für Assistenten.
- **Assistenten verbinden (MCP):** Mit einem solchen Key nutzen Assistenten wie Claude Code dieselben Funktionen unter `/mcp`. Sie
  bekommen nur angeboten, was der Key gerade darf. Vereins-Admins können Assistenten getrennt von den Keys abschalten.
- **Assistenten ohne Key verbinden:** Claude lässt sich auch über eine Anmeldeseite verbinden. Man meldet sich beim Verein an,
  sieht, wer zugreifen will, und wählt, was er darf; vorausgewählt ist nur Lesen. Dafür meldet man sich
  noch einmal an, wie bei einem Key. Verbindungen stehen unter Ich › Zugriff
  für Programme und lassen sich dort trennen, über jede neue kommt eine Mail. Vereins-Admins legen fest, welche Anbieter sich verbinden dürfen
  (am Anfang nur Claude) und ob das auch Programme auf dem eigenen Gerät dürfen (am Anfang nicht); was sie wieder streichen, endet sofort und endgültig. Wer eine eigene
  Caddyfile nutzt, muss die Adressen `/.well-known/oauth-*` und `/.well-known/openid-configuration` übernehmen.
- **Plugins, `records.put`:** Mit einem `key` kann eine Seite nach einer unterbrochenen Verbindung noch einmal speichern, ohne dass ein
  zweiter Eintrag entsteht.
- **Plugins ohne Testverein ausprobieren:** `python3 scripts/plugin.py serve <ordner>` zeigt die Seiten eines Plugins im Browser, in
  einem nachgebauten clubforge mit erfundenen Personen.

### Geändert
- Vor dem Löschen einer Vereinsrolle steht im Dialog, welche Freigaben mit ihr entfallen.
- **Integrations-API, Fehler:** Passt eine Anfrage oder ein Baustein nicht, kommt immer ein Fehler mit `code`, einem Satz in `detail` und den Stellen in `issues`. Bisher stand in `detail` eine Liste ohne `code`; Programme, die sie auswerten, brauchen eine Anpassung.
- **Integrations-API, Erweiterungsdaten:** `GET /ext/{namespace}` sagt mit `next_cursor`, wenn Einträge fehlen, und blättert mit `cursor` weiter.
- **Zugriff für Programme und MCP:** `confirm_until` trägt wie alle anderen Zeiten den Abstand von Europe/Berlin.
- **Webhooks und Plugins:** Jede Meldung nennt mit `occurred_at`, wann das Ereignis geschehen ist, und das Plugin-Token mit `iat`, wann es
  ausgestellt wurde. Dienste, die `iat` prüfen (z. B. mit PyJWT), sollten ein paar Sekunden Abweichung der Uhren zulassen.

### Sicherheit
- **Beispiel `hallenbelegung.py`:** Der Empfänger für Knopfdrücke startet nur mit Geheimnis, begrenzt Größe und Wartezeit und erkennt
  Wiederholungen am unterschriebenen Inhalt. Wer ihn als Vorlage genommen hat, sollte das übernehmen.
- **Alle Sitzungen beenden** in der Verwaltung widerruft auch die Keys der Person für Programme
  und trennt ihre Assistenten. Die Rückfrage nennt ihre Zahl und die selbst verknüpften Anmeldewege; auf Wunsch werden
  die mit gelöst, sofern die Person danach noch hineinkommt. Der Kalender-Link bleibt gültig.
- **Offene Anmelde-Links und -Codes** gelten nicht mehr, sobald Vereins-Admins alle Sitzungen beenden oder die App sperren, die
  Person austritt oder ihr App-Konto löscht.
- **Anmeldeweg lösen** geht nicht mehr, wenn der Link per Mail die Person gar nicht erreicht (keine eigene Adresse
  hinterlegt) und kein anderer nutzbarer Weg bleibt.

### Behoben
- **Termine mit verdeckter Teilnehmerliste:** Wer bearbeiten darf, ohne selbst verantwortlich zu sein, konnte einen Termin oder
  eine ganze Serie löschen, obwohl schon jemand zugesagt hatte. Alles verschwand ohne Absage und ohne Mitteilung. Jetzt verlangt
  clubforge auch hier eine Absage, und alle mit Zusage erfahren davon. Beim Kürzen einer Serie wird ein Termin mit Zusagen
  abgesagt; bisher scheiterte das Speichern.
- **Serien teilen:** Wer bei einer Serie, die jemand anderes angelegt hat, „diesen und alle folgenden“ änderte, bekam einen neuen
  Teil ohne Wiederholung, Ort und Beschreibung; nur der erste Termin zog um. Betroffene Serien bitte einmal bearbeiten und die
  Wiederholung neu setzen.
- **Serien:** Ein einzeln gelöschter Termin bleibt gelöscht. Bisher erschien er spätestens nach einer Stunde wieder. Termine, die
  so zurückgekommen sind, bitte einmal erneut löschen.
- **Ich:** Ein schneller Tipp direkt nach dem Öffnen konnte verloren gehen, weil die eigenen Gruppen erst danach erschienen und
  die Zeilen nach unten schoben. Die Seite erscheint jetzt erst, wenn Gruppen und Menü geladen sind.
  Die Zeile „Plugins“ steht jetzt am Ende der Einstellungen, das Kalender-Abo ganz unten; beide verschieben nichts mehr.
- **Abmelden** funktioniert auch, wenn die Datenbank auf dem Gerät nicht mehr antwortet. Die App fragt dann nach, weil sie
  nicht weiß, ob noch etwas zu senden ist.
- **Mitgliederquelle:** Die Übersicht der Verwaltung nennt den eingestellten Takt. Bisher stand dort immer „stündlich“, auch bei
  täglichem Abgleich.
- **OpenTofu-Vorlagen** (Hetzner, AWS, Google Cloud): `login_host` ist nur noch mit Zitadel nötig. Bisher war die Angabe Pflicht,
  und leer legte die Vorlage für Hetzner mit `dns_zone` einen DNS-Eintrag ohne Namen an.
- **Kalender-Abo:** Ist ein einzelner Termin einer Serie verlegt oder anders beschrieben, stehen jetzt dessen Ort und Text im
  abonnierten Kalender, bisher die der Serie.
- **Termin als Kalenderdatei:** Ganztägige Termine werden als ganze Tage gespeichert, bisher als Termin mit Uhrzeit.
- **Kalender-Abo:** Ganztägige Termine stehen im abonnierten Kalender als ganze Tage, bisher als Termin mit Uhrzeit.
- `deploy/check.sh` meldete nach dem Einspielen eines Backups „in Ordnung“, während der Sync-Dienst seinen Speicher noch
  aufbaute und Geräte nicht abgleichen konnten. Jetzt ist das ein Fehler, und mit `--wait` wartet die Prüfung darauf.
- **Nach dem Einspielen eines Backups** blieben einzelne Geräte auf dem alten Stand und zeigten trotzdem „aktuell“, bis die Person
  selbst etwas schrieb. Die App gleicht jetzt beim Öffnen wieder ab, eine offene nach ein bis zwei Minuten. Noch nicht Gesendetes
  bleibt dabei erhalten.
- Ändert ein Vereins-Admin die Einstellungen eines Plugins, nennt der Webhook `PluginSettingsChanged` jetzt das Plugin (`slug`).

## [0.8.1] - 2026-12-25

### Neu
- **Chat: Videos** bis 30 Sekunden. Der Vereinsserver wandelt sie um, sodass jedes Gerät sie abspielt, und entfernt den
  Aufnahmeort; bis dahin steht „Video wird umgewandelt“ an der Nachricht. **Standardmäßig aus**: Die Technik richtet
  erst den Dienst dafür ein ([Anleitung](docs/betrieb/anhaenge.md#videos-im-chat-dienst-video)), dann schalten
  Vereins-Admins „Videos“ unter Verwaltung › Module ein. Höchstdauer (bis 5 Minuten) und wie viele Videos der Server
  gleichzeitig umwandelt, stehen unter Verwaltung › Standardwerte. Gemeldete Videos sind wie Bilder ausgeblendet, bis die
  Moderation entscheidet; auch „erst nach Freigabe zeigen“ gilt für sie. In den Apps für Android und iOS öffnet das Abspielen
  den Player des Geräts. Wer eine eigene Sync-Konfiguration nutzt, muss die geänderten Abfragen für Anhänge übernehmen.
- **Bilder durchblättern:** Die Großansicht geht zum nächsten und vorigen Bild, mit Pfeilen, Wischen oder den Pfeiltasten.
  Im Chat gehören alle Bilder der Unterhaltung dazu, auch ältere als 90 Tage; „Zur Nachricht springen“ führt zurück zur
  Stelle im Chat. In Neuigkeiten und Terminen sind es deren Bilder.
- **Chat: Linkvorschau** zeigt bei YouTube, Vimeo und PeerTube ein ▶ auf dem Bild.

### Sicherheit
- **Anmeldewege:** Ein weiteres Konto verknüpfen geht nur noch mit einer Anmeldung, die höchstens 10 Minuten alt ist; die App
  führt durch die neue Anmeldung. Nennt der Anbieter den Zeitpunkt seiner letzten Anmeldung, zählt auch der. Über jeden
  verknüpften oder entfernten Anmeldeweg kommen eine Mail, die sich nicht abbestellen lässt, und ein Eintrag in der
  Glocke. Das betrifft auch 0.8.0 und älter: Bitte den Server aktualisieren. In Apps bis 0.8.0 erscheint beim Verknüpfen
  höchstens kurz ein Hinweis. Dort hilft es, die App zu aktualisieren oder sich ab- und mit dem Link per Mail wieder
  anzumelden; eine neue Anmeldung beim Anbieter reicht dort oft nicht.

### Behoben
- **Chat:** Bilder und Dateien an Nachrichten, die älter als 90 Tage sind, erscheinen wieder, wenn man ältere lädt.

## [0.8.0] - 2026-12-24

### Neu
- **Push-Gateway für iPhone und Android** ([Push-Gateway](docs/betrieb/push-gateway.md)): Das Gateway stellt Mitteilungen
  jetzt auch über Apple (APNs) und Google (FCM) zu. Die Inhalte bleiben verschlüsselt, das Gateway kann sie nicht lesen.
  Apple-Schlüssel und Firebase-Projekt braucht nur, wer das Gateway betreibt; Vereine tragen nur seine Adresse ein.
- **Mitteilungen in der iPhone- und Android-App**, Ende-zu-Ende-verschlüsselt, auch mit mehreren Vereinen. Sichtbar erst,
  wenn das Push-Gateway des Vereins sie anbietet.
- **Zahl am iPhone-Symbol:** Sie zählt ungelesene Nachrichten und Glocken-Einträge aller Vereine.
- **Fehler melden** unter „Über die App“, auch von der neuen Fehlerseite aus, die einen leeren Bildschirm ersetzt. Vor dem
  Senden steht dort genau, was an die Vereins-Admins geht. Ein ausführliches Protokoll lässt sich einschalten; es bleibt
  auf dem Gerät und endet nach 7 Tagen.
- **Verwaltung › Fehlerberichte und Verwaltung › System:** gemeldete Fehler und die Versionen im Einsatz, ohne Namen
  und nur in Fünferstufen.
- **Anwesenheit abhaken** (Modul, standardmäßig aus): Verantwortliche haken bei einem Termin ab, wer da war, von 60 Minuten
  vorher bis 14 Tage danach und auch ohne Verbindung. Sehen können das die Verantwortlichen, die Person selbst und
  Vereins-Admins, diese nur bei Terminen, die sie auch sonst sehen. Nach 24 Monaten oder wenn der Termin gelöscht wird,
  bleibt nur die Anzahl. Wer eine eigene Sync-Konfiguration nutzt, muss die neuen Abfragen dafür übernehmen.
- **App-Konto selbst löschen:** Mitglieder können ihr App-Konto löschen und im Verein bleiben. 30 Tage lang lässt es sich
  wiederherstellen. Unter Verwaltung › Löschanfragen sehen Vereins-Admins, wie viele Konten gelöscht sind, und holen sie
  auf Wunsch zurück. Wer eine eigene Sync-Konfiguration nutzt, muss die geänderte Bedingung `me_ok` übernehmen.
- **Neue Startseite „Heute“:** Sie zeigt zuerst, worauf noch eine Antwort fehlt, und was als Nächstes ansteht. Eine
  Antwort dort lässt sich acht Sekunden lang zurücknehmen. Der Kalender hat einen eigenen Eintrag und den Filter „Ohne
  Antwort“, Persönliches steht unter „Ich“.
- **Schnellsuche** in der ganzen App. Texte blockierter Personen und selbst gemeldete Nachrichten bleiben in den Treffern
  zugeklappt.
- **Plugins (Grundlage):** Vereins-Admins installieren unter Verwaltung › Plugins eigene Erweiterungen mit Formularen,
  Daten und eigenen Seiten. Fremder Code läuft abgeschottet und bekommt nur die Rechte, die der Verein und bei
  persönlichen Daten auch die Person freigibt; Freigaben lassen sich unter Ich › Plugins widerrufen. Der Wortfilter gilt
  auch für Texte, die Mitglieder dort für andere schreiben.
  Im Menü und auf der Startseite erscheinen eigene Seiten noch nicht; bis dahin öffnet man sie über ihren Link
  (`/erweiterung/<plugin>/<seite>`).
- **Moderation:** Gemeldete Bilder sind für andere sofort ausgeblendet, bis die Moderation entschieden hat. Kann niemand
  über eine Meldung entscheiden, sagt die App das und nennt den Kontakt des Vereins.
- **Bilder erst nach Freigabe:** neue Einstellung für Vereine, die Bilder vorher prüfen wollen.
- **Wortfilter** für Nachrichten, Umfragen, Neuigkeiten und Profile, vom Verein erweiterbar. Abgelehnter Text bleibt im
  Eingabefeld.
- **Blockieren im Profil**, auf Wunsch mit Meldung. Es wirkt jetzt auch auf Neuigkeiten; in Suche, Zitaten und Chat-Liste
  sind Texte blockierter Personen zugeklappt.
- **Standard-Verhaltensregeln:** Neue Vereine starten damit, bestehende können sie in der Verwaltung als Vorschlag
  übernehmen.
- **App für den App Store vorbereitet:** Links zu Datenschutz, Hilfe und Nutzungsbedingungen, „Demo ansehen“ und die
  Zustimmung zu den Nutzungsbedingungen vor der ersten Anmeldung (je nach Build).
- **Chat: Text formatieren** wie in WhatsApp: `*fett*`, `_kursiv_`, `~durchgestrichen~`, `` `Code` ``, Listen mit `- ` oder
  `1. ` und Zitate mit `> `, auch in alten Nachrichten. Am Computer gehen auch Strg+B und Strg+I (⌘ am Mac), überall die
  Leiste hinter dem Knopf „Aa“. Chat-Liste, Suche, Push und Mail zeigen den Text ohne die Zeichen.
- **Chat:** Links in Nachrichten sind anklickbar, auch in alten.
- **Chat: Linkvorschau** mit Titel, Beschreibung und Bild zum ersten Link einer neuen Nachricht. Die Seite ruft der
  Vereinsserver ab, nicht das Gerät; das gilt auch für Links in Direktnachrichten. **Nach dem Update ist das an**,
  abschalten unter Verwaltung › Module. Die mitgelieferte Datenschutzseite nennt den Abruf von selbst; wer eine eigene
  Datenschutzerklärung hat, ergänzt sie ([Textvorschlag](docs/betrieb/datenschutz.md#linkvorschau-im-chat)). Wer die
  Nachricht geschrieben hat, kann die Vorschau entfernen. Seiten, die eine Anmeldung verlangen, bekommen keine.
- **Chat: Bilder und Dateien einfügen** (Strg+V bzw. ⌘V) oder in den Chat ziehen, im Browser. Vor dem Senden zeigt ein
  kleines Vorschaubild, was angehängt ist. Steht zugleich Text in der Zwischenablage (Word, Excel), zählt der Text.
- **Bilder** werden im Browser vor dem Hochladen verkleinert, überall in der App. Das spart Daten und Wartezeit; Fotos
  über 10 MB oder 25 Megapixel gehen jetzt auch (bis 100 MB und 64 Megapixel). Videos lehnt die App gleich ab.
- **Bilder in Originalgröße** in Chat, Neuigkeiten und Terminen. Vor dem Senden oder Anhängen lässt sich am Bild
  „Originalgröße“ einschalten. Angezeigt wird weiter das verkleinerte Bild, „Herunterladen“ liefert dann die volle
  Auflösung als JPEG, PNG oder WebP, ohne Aufnahmeort. Geht bis 10 MB und 25 Megapixel und zählt zum Speicher der Person.
- **Termine:** Bilder erscheinen nach dem Auswählen erst in einer Liste und hängen mit „Anhängen“ am Termin.
- **Speicher pro Person** lässt sich unter Verwaltung › Standardwerte einstellen (bisher fest 2 GB). Er gilt für alles
  zusammen, was jemand hochlädt.

### Geändert
- **Neuigkeiten, Termine und Info-Seiten:** `*Text*` bedeutet jetzt fett wie im Chat, kursiv ist `_Text_`. Bestehende Texte
  mit `*Text*` erscheinen dadurch fett statt kursiv; `**Text**` bleibt fett. Neu sind `~durchgestrichen~`, `` `Code` `` und
  Zitate mit `> `.
- **Personenwechsel im selben Browser:** Meldet sich in einem anderen Tab jemand anderes an, wechselt der offene Tab mit.
  Nicht Gesendetes bleibt bei der Person, die es geschrieben hat, und geht nie unter fremdem Namen hinaus.
- **Offene Meldungen** eskalieren nach 24 statt 48 Stunden. Beim ersten Start nach dem Update eskalieren ältere offene
  Meldungen gleich, und Bilder mit offener Meldung werden ausgeblendet. Wer eine eigene Sync-Konfiguration nutzt, muss
  die geänderten Abfragen für Anhänge übernehmen, sonst bleiben gemeldete Bilder auf den Geräten sichtbar.
- **Mitteilungen werden je Gerät wiederholt:** Scheitert die Zustellung an ein Gerät, bekommen die anderen sie nicht
  doppelt. Eine Wiederholung entfällt, wenn die Nachricht inzwischen gelesen ist oder eine neuere sie ersetzt hat.
- **Sitzung im Browser:** Das Cookie heißt jetzt `__Host-cf_session`. Bestehende Anmeldungen bleiben. Wer von 0.8 auf 0.7
  zurückgeht, muss sich im Browser neu anmelden und verliert dort noch nicht gesendete Änderungen;
  `update.sh --rollback` warnt davor und beendet dabei die Web-Sitzungen, die seit dem Update benutzt wurden (nicht
  bei `--with-backup`); die Apps bleiben angemeldet. Wer danach wieder auf 0.8 geht, meldet sich im Browser noch einmal
  neu an; vorher dort alles senden lassen.
- **Rückkehr auf eine frühere Version:** `update.sh --rollback` bricht ab, ohne etwas zu ändern, wenn das Update die
  Datenbank verändert hat. Zurück geht es dann mit `--downgrade` (Migrationen zurücknehmen) oder `--with-backup`
  (umschalten, danach das Backup mit `restore.sh` einspielen).
- **Anmeldung:** Der Link per Mail lässt sich nicht abschalten, solange Google oder Microsoft aktiv ist. Die
  Verwaltung warnt, wenn einer davon aktiv ist, der Server aber keine Mails verschickt.
- **Desktop-App:** Fehlermeldungen der Oberfläche stehen nicht mehr ungeschwärzt im Log.
- **Datenschutz bei Push:** Push-Dienste erkennen nicht mehr, welche Geräte zur selben Unterhaltung gehören.

### Behoben
- **Desktop-App:** Änderungen, Uploads und Exporte sperrt die Sicherheitsprüfung der App nicht mehr.
- **Sync:** Wurde die App genau beim Abschließen einer Änderung neu geladen oder beendet, konnte das Gerät danach nichts
  mehr senden und empfangen. Betroffene Geräte erholen sich mit dem Update von selbst.
- **Suche am Desktop:** Ein angeklickter Treffer bleibt ausgewählt, auch wenn weitere Treffer nachgeladen werden. Bisher
  konnte die Auswahl auf den ersten springen.
- **Update unter Debian und Ubuntu:** `update.sh` bricht nicht mehr beim Übernehmen der Betriebsdateien ab
  (`tar: Cannot unlink`). Beim Update von 0.7 oder älter kann das noch einmal vorkommen: denselben Befehl erneut aufrufen
  ([Updates](docs/betrieb/updates.md)).
- **Update:** `update.sh` startet PowerSync und Caddy bei Update und Rückkehr neu, damit geänderte Sync-Regeln und
  Caddyfiles wirken. Läuft das Update von 0.7 oder älter beim ersten Mal durch, danach einmal von Hand:
  `docker compose up -d --force-recreate powersync caddy`.
- **Rückkehr:** `update.sh --rollback --downgrade` setzt die Datenbank vor dem Wechsel des Images zurück; bisher brach es
  bei Updates mit Migration ab. Scheitert die Rückkehr unterwegs, nennt `update.sh` die nötigen Schritte.
- **Anmeldewege:** Gleichzeitige Änderungen in der Verwaltung können nicht mehr dazu führen, dass der Link per Mail oder
  jeder Anmeldeweg fehlt.
- **Anmeldewege löschen:** Beim Lösen einer Verknüpfung im Profil und beim Löschen eines Anmeldewegs in der Verwaltung
  zeigt die App keinen Fehler mehr, obwohl es geklappt hat.
- **Vereinslogo:** Ein weißes Logo ist auch auf hellem Grund zu sehen (Kopfzeile, „Minimalistisch“, erster Start).
- **Neuigkeiten, Termine und Info-Seiten:** Der Genderstern bleibt stehen. Bisher wurde aus „Läufer\*innen und
  Trainer\*innen“ teilweise kursiver Text ohne Sterne. Listen behalten ihre Nummern, „3. Januar“ wird nicht mehr zu
  „1. Januar“.
- **Bilder:** Fotos mancher Handykameras (JPEG mit mehreren Bildern in einer Datei) lehnt der Server nicht mehr als
  unlesbar ab.
- **Links:** Adressen mit Klammern (z. B. `…/Lauf_(Sport)`) werden in Neuigkeiten und Terminen nicht mehr abgeschnitten.
- **Chat:** Zeilenumbrüche bleiben beim Einfügen und Schreiben erhalten. Das Eingabefeld wächst mit dem Text. Am Computer
  sendet Enter, Umschalt+Enter macht einen Umbruch; auf Handy und Tablet macht Enter einen Umbruch.
- **Chat:** Zu lange Nachrichten gehen nicht mehr beim Senden verloren. Ab 3.600 Zeichen zeigt das Eingabefeld, wie viel
  noch passt; über 4.000 Zeichen bleibt der Text stehen und lässt sich erst gekürzt senden.
  Mehr als 20.000 Zeichen nimmt das Feld nicht an und weist auf den Dateianhang hin.

## [0.7.0] - 2026-12-18

### Neu
- **Anmeldung ohne Passwort** ([Anmeldung](docs/betrieb/anmeldung.md), [SPEC-anmeldung](docs/spec/docs/SPEC-anmeldung.md)):
  Link und sechsstelliger Code per Mail an jede Adresse eines Mitglieds aus der Mitgliederquelle. Der Code funktioniert
  auf jedem Gerät, der Link öffnet erst eine Bestätigung (Mailprogramme öffnen Links vorab).
- **Anmeldewege je Verein** unter Verwaltung › Anmeldung: Google (auch nur für eine Workspace-Domain), Microsoft,
  Authentik, Keycloak, Zitadel oder ein anderer OIDC-Dienst, mit erlaubten Domains und verlangten Angaben im Token. Die
  Anmeldeseite zeigt je Weg einen Knopf.
- **Profil › Anmeldewege:** verknüpfte Konten sehen, weitere verknüpfen, selbst verknüpfte lösen.
- **Mitgliederquelle:** weitere easyVerein-Felder mit Adressen und Kennungen für Anmeldewege (z. B. eine Google-ID).
- **Termine:** Links in der Beschreibung sind anklickbar (Markdown-light wie bei Neuigkeiten), ein Ort, der eine
  Webadresse ist (z. B. `meet.google.com/…`), öffnet die Videokonferenz.
- **Mitgliederquelle:** Takt des easyVerein-Abgleichs wählbar (stündlich, alle 6 Stunden, täglich); Standard ist jetzt
  täglich statt stündlich.
- **Mitglieder ohne Anmeldung** (Verwaltung › Standardwerte, beides Standard aus): Mitglieder erst nach ihrer ersten
  Anmeldung im Verzeichnis, in Gruppen und als Chatpartner zeigen; keine Mails vor der ersten Anmeldung. Die
  Mitgliederliste der Verwaltung filtert nach „Noch nie angemeldet“.
- **Eigene Schrift des Vereins:** Liegt eine Schrift auf dem Vereinsserver (`CLUB_CUSTOM_FONT_*`, Dateien in
  `deploy/branding/fonts`), lässt sie sich in der Verwaltung unter Verein › Marke wählen. App, Desktop-App und die Seiten
  zu Datenschutz und Kontolöschung laden sie vom Vereinsserver; ohne Schrift bleibt alles wie bisher.

### Betrieb
- **Zitadel ist optional** (Compose-Profil `zitadel`). Neue Installationen kommen ohne `--login` ohne Zitadel aus und
  brauchen einen SMTP-Zugang; App und Sync genügen als DNS-Namen. `update.sh` trägt bei bestehenden Installationen
  `COMPOSE_PROFILES=…zitadel` und `CF_LOGIN_SITE=zitadel` in `deploy/.env` ein, damit Zitadel weiterläuft. Wer
  `docker compose` ohne `update.sh` startet, ergänzt beides vorher selbst, sonst fallen die Zitadel-Dienste weg.
- Caddy: Die Anmeldeseite von Zitadel steht in `caddy/login-zitadel.caddy` (eingebunden über `CF_LOGIN_SITE`);
  `Caddyfile.public` und `compose.public.yaml` aus dem Repo übernehmen.
- Notzugang ohne Mail: `deploy/admin.sh --link <adresse>` gibt einen Anmelde-Link aus (15 Minuten, einmal).
- `backup.sh` sichert die Zitadel-Datenbank nur mit Zitadel; `restore.sh` spielt sie zurück, wenn das Backup sie enthält.
- **Neue Mindestversion der App: 0.7.0.** Ältere Apps bitten um ein Update, weil sich die Anmeldung geändert hat.
- Neue Variablen `CLUB_CUSTOM_FONT_*` im Dienst `api`; die Caddyfiles erlauben Schriften auf `/datenschutz` und
  `/konto-loeschen`. Beide aus dem Repo übernehmen.
- **Umzug in die Organisation Karlsruher-Lemminge:** Repository jetzt `github.com/Karlsruher-Lemminge/clubforge`,
  Projektseite <https://karlsruher-lemminge.github.io/clubforge-site/>, GHCR-Image
  `ghcr.io/karlsruher-lemminge/clubforge`. Unter `ghcr.io/cygnusb/clubforge` bleibt es bei 0.6.1. Installer und Update
  prüfen Signaturen beider Herkünfte.
- **Docker Hub jetzt `docker.io/clubforgeapp/clubforge`**; unter `cygnusbn/clubforge` bleibt es bei 0.6.1. Das
  `update.sh` bis 0.6.1 kennt den neuen Namen noch nicht: vor dem Update auf 0.7.0 in `deploy/.env`
  `CLUBFORGE_IMAGE=docker.io/clubforgeapp/clubforge` setzen (oder `ghcr.io/karlsruher-lemminge/clubforge`), dann wie
  gewohnt `deploy/update.sh`. Ab 0.7.0 wählt `update.sh` den Namen je Version selbst, auch beim Rollback.

### Behoben
- **Desktop-App:** Das Vereinslogo erscheint jetzt auch, wenn es als SVG auf dem Vereinsserver liegt; das Symbol in der
  macOS-Menüleiste ist einfarbig wie die übrigen Symbole dort.

## [0.6.1] - 2026-10-28

### Neu
- **Desktop-App für macOS und Windows** (Vorschau, noch ohne Signatur): eine App für alle Vereine wie am Handy, mit
  Anmeldung im System-Browser, Systemmitteilungen, Zahl am Symbol, Weiterlaufen im Hintergrund und Autostart
  ([SPEC-desktop](docs/spec/docs/SPEC-desktop.md)).
- **Push-Gateway** (`push-gateway`, eigener Dienst im Image): nimmt Web Push der Vereinsserver an und reicht ihn
  Ende-zu-Ende verschlüsselt an die Desktop-App weiter. Vereinsserver melden es über `CF_PUSH_GATEWAY` im Manifest.

### Betrieb
- Die API erlaubt CORS für die Desktop-App (`CF_DESKTOP_ORIGINS`, ohne Cookies); Caddy liefert die Kartenkacheln unter
  `/maps/` mit CORS aus. Neue Caddyfiles übernehmen.

## [0.6.0] - 2026-10-27

### Sicherheit
- **Termine:** Wer einen Termin bearbeitet, braucht für eine weitere Zielgruppe (vereinsweit, andere Gruppen,
  Eingeladene) dieselben Rechte wie beim Anlegen; Verantwortliche ändern die Zielgruppe nicht mehr.
- **Schreibsperre und Verhaltensregeln** gelten jetzt auch für Neuigkeiten, Themen, Umfrage-Optionen, Mitfahrten,
  Kommentare zur Zusage und Profiltexte; Bearbeiten einer Nachricht prüft dieselben Regeln wie das Schreiben.
- **Anmeldung:** Sitzungen enden mit ihrem Ablauf auch für Zugangstoken. In der App gilt ein Anmeldenachweis nur einmal
  und nur zehn Minuten; die App verbindet nur Vereine, deren Schnittstelle unter der eingegebenen Adresse liegt, und
  nutzt immer die eigene Rückleitung des Vereins.
- **Web:** Endet die Sitzung (Sperre, Austritt, Ablauf), löscht der Browser die lokalen Daten.
- **Benachrichtigungen:** Push und Mail zu Nachrichten gehen nicht mehr raus, wenn die Person die Unterhaltung nicht mehr
  lesen darf, die Nachricht gemeldet, entfernt oder der Autor blockiert ist. Gelöschte und entfernte Nachrichten
  verschwinden auch aus Glocke und Zustellaufträgen. „Neuer Termin“ nennt private Gruppen nur deren Mitgliedern.
- **Sync:** Nach dem Austritt endet die Synchronisierung sofort, nicht erst mit dem Ablauf des Tokens.
- **Datenbank:** Login-Adressen und Sperrgründe liest nur die Person selbst und die Vereinsverwaltung; Schreibregeln
  prüfen auch den Zustand nach der Änderung; interne Funktionen sind für die Schnittstelle gesperrt.
- **Uploads:** Speicherobergrenze je Person (2 GB) und Begrenzung abgelehnter Uploads; bei Last kommt „Gerade werden
  viele Dateien verarbeitet“. Logos werden neu kodiert, SVG-Prüfung strenger. Die PDF-Vorschau folgt keinen Verweisen
  aus der Sandbox.
- **Private Gruppen:** Termine und Neuigkeiten verraten die Kennung privater Ziel-Gruppen nur noch deren Mitgliedern.
- **Termine für mehrere Gruppen:** Das Recht, Termine anzulegen, in einer Zielgruppe genügt weiter; weitere
  Zielgruppen gehen nur noch, wenn man dort Mitglied ist (vorher auch fremde und private Gruppen).
- **Links ohne Anmeldung:** Der Download-Link des Datenexports gilt 10 Minuten (die App holt beim Tippen einen neuen, der
  Export bleibt 48 Stunden abrufbar). Abmelde-Links gelten 13 Monate ab Versand und nur für aktive Mitglieder.

### Geändert
- **Gruppen-Direktnachrichten:** Wer neu hinzukommt, sieht die bisherigen Nachrichten nicht mehr. Die Verwaltung kann
  das unter „Standardwerte“ wieder einschalten; es gilt für alle, die ab dann hinzukommen. Wer eine Unterhaltung
  verlässt, verliert wie bisher alle Nachrichten auf dem Gerät.
- Wiederholungen, die nie einen Termin ergeben, und Termine außerhalb 1970–2100 werden abgelehnt.
- Terminfindung: Ja-Stimmen werden nur für die Zeit der gewählten Option als Zusage übernommen.
- Reaktionen sind nur noch Emojis.
- Dauerhafte Serverfehler halten die Warteschlange der App nicht mehr auf („Der Server konnte das nicht ausführen“).
- Die Warnung zur Mindestteilnehmerzahl zählt Gäste mit; die Suche auf dem Server blendet gemeldete Nachrichten aus.

### Behoben
- Der Einladungslink funktioniert auch in Browsern mit anderer Sprache.
- Ein einzelnes fehlerhaftes Ereignis hält Benachrichtigungen nicht mehr auf (wird nach drei Versuchen übersprungen).

### Betrieb
- Zitadel nutzt eine eigene Datenbankrolle statt des Superusers; der neue Dienst `prepare` stellt bestehende Instanzen
  beim ersten Start um. Der Masterkey steht nicht mehr auf der Befehlszeile.
- Die API sieht den Admin-Zugang von Zitadel nicht mehr; der Worker liest Schlüssel nur noch.
- Caddy: Größenlimits für Anfragen, Content-Security-Policy und weitere Sicherheits-Kopfzeilen; Verwaltung von Zitadel
  nur noch über eine Positivliste (`CONSOLE_ALLOW`), Admin-Schnittstelle von PowerSync gesperrt.
- Alle Dienste ohne zusätzliche Capabilities und mit `no-new-privileges`, Speichergrenzen für die großen Dienste.
- Images per Digest gepinnt, Releases mit Provenienz, SBOM und cosign-Signatur; `install.sh`/`update.sh` prüfen sie, wenn
  cosign installiert ist. Das Laufzeit-Image enthält keine Testabhängigkeiten mehr (eigenes Ziel `test`).
- **Beim Update:** Für die Zitadel-Konsole von außen `CONSOLE_ALLOW` in `deploy/.env` setzen (sonst gesperrt). Wer sich
  gerade im Browser anmeldet, muss die Anmeldung einmal neu beginnen.

## [0.5.2] - 2026-10-26

### Geändert
- **„Minimalistisch“: Auswahl ohne Knopfreihen.** Gründe der Meldungen, Bereiche im Protokoll und die Erinnerung am
  Termin stehen als eine Zeile „Grund: alle ▾“, die eine Liste aufklappt; kurze Auswahlen (Freigaben, Hell/Dunkel,
  Zusammenfassung, Wiederholung, Anmeldeschluss, Umfrage-Einstellungen) als Wörter mit Unterstrich. Gleiche Einträge der
  Glocke („5 × Neue Meldung“) und aufeinanderfolgende Hinweise im Chat sind zusammengefasst und lassen sich aufklappen.
- **Monat im Kalender überarbeitet.** Am Handy heißt die Umschaltung „Liste | Kalender“ und steht mit dem Filter über den
  Tagen. Der Monat ist kompakter; ein Tipp auf einen Tag klappt ihn auf dessen Woche zu, darunter stehen gleich die
  Termine der Woche, die Pfeile blättern dann Wochen. „Termin anlegen“ ist dort ein runder Knopf und verdeckt keine Tage
  mehr. Am Desktop steht links die Kalenderwoche; ein Klick in einen Tag oder auf die KW öffnet die Woche mit diesem Tag
  statt nur eine Auswahl zu zeigen. In Woche und Monat steht der Kalender oben, Neuigkeiten (bis auf eine wichtige),
  Umfragen und Hinweise darunter.
- **Termin anlegen kürzer.** Das Formular zeigt oben Titel, Vorlagen und die Zeilen „Wann“, „Wo“ und „Für wen“ mit
  ihrem Wert; Wiederholung, Zusagen, Verantwortliche, Beschreibung und weitere Einstellungen stehen zugeklappt darunter
  und zeigen, was gilt. Tag, Beginn und Dauer werden nur noch über die Schnellwahl gesetzt; die Datums- und Zeitfelder
  erscheinen über „Anderer Tag“, „Andere Zeit“ oder „Ende wählen“. Plätze sind eine Auswahl statt eines Zählers.
  „Anlegen“ steht am Handy fest unten und ist grau mit Grund, solange etwas fehlt.

## [0.5.1] - 2026-10-26

### Geändert
- **Ansicht „Ruhig“ heißt jetzt „Minimalistisch“ und ist weiter reduziert** (auch „Minimalistisch und gut lesbar“): Die
  Vereinsfarbe füllt nur noch die Hauptaktion einer Seite (Termin anlegen, Speichern, Schreiben, Senden). Gewählte Knöpfe (Kanäle der Benachrichtigungen, Mail-Zusammenfassung, Tage und Uhrzeiten im
  Terminformular, „Deine Antwort“, Filter) sind hell mit dunklem Rahmen und Haken, Umschalter stehen als Reiter mit
  Unterstrich, Zähler sind dunkel. Neuigkeiten und Glocke stehen als flache Zeilen mit kleinem Vorschaubild statt als
  Karten. Eigene Nachrichten im Chat sind hell statt orange, die Chat-Liste zeigt Ungelesenes nur fett. Auf der
  Startseite stehen sofort die Termine; Integrationen folgen darunter unter „Vom Verein“ als aufklappbare Zeilen, der
  Hinweis zu den Gruppen als leise Textzeile.
- **„Minimalistisch“ am Desktop:** Der Kalender startet auch am Desktop in der Liste. Die Woche zeigt Termine als
  Flächen in der Gruppenfarbe ohne Kästen und ohne „+“ je Tag, daneben nur das Monatsblatt; der Monat zeigt kleine
  Farbbalken statt Kästen. Offene Umfragen stehen als eine aufklappbare Zeile unter den Tagen. Symbole, Kennzahlen,
  gewählte Menüpunkte und Karten in der Verwaltung, der Suche und im Profil sind dunkel statt in der Vereinsfarbe,
  Marken wie „Admin“ leiser Text; Protokoll und Meldungen stehen als flache Zeilen, Teilnehmende zeigen nur
  Abweichungen von „Dabei“.
- **„Minimalistisch“, letzte Farbreste:** Fokusrahmen, Textknöpfe und Auswahl in Umfragen sind dunkel, die Reiter einer
  Gruppe ebenso; Senden ohne Text ist grau. Im Formular „Neuer Termin“ sind die Überschriften kleiner und frühere
  Termine flache Zeilen, die Übersicht der Verwaltung zeigt Zeilen statt Kacheln. Neben „Deine Antwort“ steht der
  Status nur noch bei der Warteliste.
- **„Minimalistisch“ mit weniger Kästen und Erklärtext:** Fokusrahmen nur noch bei Bedienung mit der Tastatur;
  „Gast mitbringen“, „Beschreibung hinzufügen“, „Ältere Nachrichten laden“ und ähnliche Nebenaktionen als Textknöpfe;
  Umfrage-Optionen, Entwürfe und Module als schlichte Zeilen; Erklärsätze, die schon ein Knopf sagt, entfallen.

### Behoben
- **Schalter im Browser:** Eingeschaltete Schalter (auch unter Verwaltung › Module) hatten im Browser einen türkisen
  Knopf statt eines weißen.
- **Kanal einer Gruppe bei wenig Höhe:** Am Handy quer und bei 200 % Zoom verdeckte die Karte der neuesten Neuigkeit den
  ganzen Chat; bei wenig Höhe entfällt sie, die Neuigkeit steht weiter unter „Neuigkeiten“ der Gruppe.

## [0.5.0] - 2026-10-26

### Hinzugefügt
- **Ansicht „Ruhig“:** Eine zweite Darstellung neben dem bisherigen Aufbau. Der Kalender gliedert sich nach Tagen mit großer
  Ziffer, jeder Termin steht als Zeile in der kräftigen Farbe seiner Gruppe mit weißer Schrift (Uhrzeit, Titel, eigene
  Antwort als Marke); abgesagte Termine und „Nicht dabei“ treten als Rahmen zurück. Die Karte „Dein nächster Start“ und
  die Wochenleiste entfallen (am Termin von heute steht „in 3 Std.“), Neuigkeiten stehen als eine Zeile da. Auf allen
  anderen Seiten liegen Kopf, Reiter- und Seitenleiste auf dem Seitenhintergrund, Termin und Gruppe tragen ihre Farbe im
  Kopf, Abschnitte stehen ohne Kartenfläche. Alle Funktionen und die Navigation bleiben. Auch als „Ruhig und gut lesbar“.
  Zu wählen unter Profil › Darstellung.
- **Darstellung beim ersten Start:** Auf einem Gerät ohne gespeicherte Darstellung fragt die App einmal nach „Standard“,
  „Gut lesbar“, „Ruhig“ oder „Ruhig und gut lesbar“, jeweils mit Beispiel; „Standard“ ist vorgewählt und bleibt die
  Vorgabe. Geräte, auf denen schon hell/dunkel oder „Gut lesbar“ gespeichert ist, fragt sie nicht.

### Sicherheit
- **Sync und Anmeldeseite auf Node.js 24.22.1:** PowerSync 1.27.2 und Zitadel 4.20.0 (Anmeldung und Login-Oberfläche)
  schließen die Lücke im Brotli-Decoder von Node.js (CVE-2026-111497).
- **Bilder hochladen:** Pillow 13.0.0 schließt einen Pufferüberlauf beim Dekodieren (FlashPix) und Speicherlecks; der
  Server nimmt ohnehin nur JPEG, PNG, WebP und GIF an. Dazu filelock 4.2.4 (Sperrdateien der semantischen Suche).

### Behoben
- **Filter über Chats und Suche im Browser:** Die kompakten Filter hatten dort nur eine 34 px hohe Tippfläche; sie ist
  wieder 44 px hoch, sichtbar bleiben sie so klein wie in 0.4.2.
- **Verwaltung › Verein am Handy:** Die Spalte „Name und Farben“ ragte bei schmalem Bildschirm über den Rand.

## [0.4.2] - 2026-10-24

### Geändert
- **Schnellerer erster Abgleich auf neuen Geräten:** Der Server verdichtet den Sync-Speicher täglich nach dem Backup
  (`deploy/powersync-compact.sh`); ein neues Gerät lädt nur noch den aktuellen Stand statt aller früheren Änderungen.
  `check.sh` meldet, wenn das länger nicht gelaufen ist.
- **Datum mit Jahr:** Das Termindetail nennt das Jahr immer, Listen, Chat und Benachrichtigungen bei Tagen außerhalb
  des laufenden Jahres.
- **Chats und Suche übersichtlicher:** Personen erscheinen in der Chat-Liste rund mit Profilbild, Gruppen eckig, Themen
  mit Raute in der Farbe ihrer Gruppe. Die Filter über Chats und Suche sind kompakter, Art und Reihenfolge der
  Suchergebnisse stehen in einer Zeile. Ältere Termine aus der Suche zeigen ihr Datum mit Jahr.
- **Suche genauer:** Bei mehreren Wörtern findet die Suche nur noch, was alle enthält („baden marathon“ also nicht mehr
  alles mit „baden“ oder „marathon“), wie schon die Suche auf dem Gerät. Tippfehler gleicht sie nur noch aus, wenn es
  keine genauen Treffer gibt, und erst ab sechs Buchstaben.
- **Mehr Suchergebnisse:** Statt einer festen Grenze von 20 je Art lädt „Weitere laden“ die nächsten nach (bis 100).
  Wo eine Zahl nur eine Grenze ist, steht sie als „20+“ statt als Gesamtzahl.
- **Karte am Ort:** Die kleine Karte zeigt mehr Umgebung und öffnet sich zum Zoomen und Verschieben im Vollbild.

### Behoben
- **Ältere Termine zeigen, wer dabei war:** Termine vor dem Abgleich-Zeitraum nennen wieder die Teilnehmenden und
  Gäste, nicht nur die Zahl. Ist die Teilnehmerliste nur für Verantwortliche, bleibt es wie im Termin bei den Zahlen.
- **Kalender springt nicht mehr auf heute:** Aus einem Termin zurück stehen Ansicht, Woche bzw. Monat, der gewählte Tag
  und die Scrollposition wieder da.
- **Kalender in Farbe:** Monatsblatt, Monatsansicht und Wochenleiste zeigen die Punkte in den Farben der Gruppen wie die
  Wochenansicht. „Heute“ steht neben den Pfeilen immer da (die Pfeile springen beim Blättern nicht mehr), und das Blatt
  „Zu einem Datum springen“ hat immer sechs Wochen.
- **Chat blieb ungelesen:** Stand nach der Nachricht der anderen schon die eigene Antwort, wurde die Unterhaltung beim
  Öffnen nicht als gelesen markiert.

## [0.4.1] - 2026-10-24

### Hinzugefügt
- **Ältere Termine im Kalender:** Woche, Monat und Liste blättern online bis zum ersten Termin zurück, nicht nur
  30 Tage. Was vor dem Abgleich-Zeitraum liegt, kommt vom Server und bleibt nur im Speicher; auf dem Gerät liegen
  weiterhin nur die letzten 30 Tage und die kommenden 12 Monate. Ein solcher Termin öffnet sich zum Nachlesen, auch aus
  der Suche; ohne Verbindung sagt der Kalender, dass ältere Termine nur online kommen.

### Geändert
- **Startseite ruhiger:** Höchstens drei offene Umfragen, bald endende zuerst; Umfragen ohne Frist fallen nach 30 Tagen
  heraus (im Chat bleiben sie). Neuigkeiten stehen dort 30 Tage, „Wichtig“ 14 Tage vorn, angeheftete bleiben.
- **„Weitere Gruppen entdecken“ bleibt weg:** Einmal weggeklickt merkt sich der Server den Hinweis je Person, auf allen
  Geräten und nach neuer Anmeldung.

### Behoben
- **„Offline“ ohne Grund:** Die Web-App zeigte alle paar Minuten kurz „offline“, weil der Abgleich bei jeder Erneuerung
  der Anmeldung neu verbindet. Jetzt erscheint „offline“ erst, wenn die Verbindung länger als 10 Sekunden fehlt, oder
  sofort, wenn das Gerät selbst kein Netz hat.
- **Testdaten „triathlon“:** Die Testpersonen sind in vielen Gruppen, und Verhaltensregeln und Info-Seite dürfen in der
  Datei so lang sein wie in der Verwaltung.

## [0.4.0] - 2026-10-24

### Hinzugefügt
- **Testdaten „triathlon“:** Ein Seed-Thema für Vorführinstanzen mit rund 190 Mitgliedern, Trainingsgruppen,
  Liga- und Wettkampfterminen und zwei Jahren Vorlauf. Eigene Namen von Verein, Gruppen, Orten und Wettkämpfen kommen aus
  einer JSON-Datei auf dem Server (`CF_SEED_DATA`, siehe docs/betrieb/testdaten.md).
- **Suche verfeinern:** Treffer vom Gerät stehen sofort da, Älteres liefert der Server darunter nach (offline nur die
  vom Gerät). Filter für Zeitraum (Heute, Diese Woche, Letzte 30 Tage … oder eigene Tage), Person und Gruppe; beim
  Tippen schlägt die Suche passende Filter vor („von tom“, „gestern“, „im März“, „Termine“), übernommen werden sie erst
  per Tipp. „Nach Datum“ ordnet nach Heute, Kommende und Vergangene; bei Terminen zählt der Einzeltermin im Zeitraum.
  Ohne Treffer bietet die Suche an, einen Filter zu lockern. Am Computer stehen die Filter links und die Vorschau des
  gewählten Treffers rechts, ↑ ↓ wählt, Enter öffnet. Filter und Sortierung stehen in der Adresse.
- **Suche springt zur Nachricht:** Ein Treffer in einem Chat öffnet die Unterhaltung an der gefundenen Nachricht und hebt
  sie hervor, auch wenn sie älter ist als das, was auf dem Gerät liegt (der Server lädt den Verlauf bis dorthin ohne
  Lücke). Liegt sie weit zurück, zeigt der Chat ab dort; „Zu den neuesten Nachrichten“ führt zurück.
- **Tablet-Ansicht:** Ab 700 px Breite stehen Chats, Gruppen und Mitglieder zweispaltig da, links die Liste, rechts die
  Unterhaltung, die Gruppe bzw. das Profil. Gilt für iPad, Android-Tablets und breite Browserfenster (#6).
- **Web-App installierbar:** Der Server liefert ein Web-App-Manifest aus der Vereinsmarke (Name, Kurzname, Farbe) mit
  App-Symbolen aus dem ersten Rasterbild unter Favicon und Logos, ohne Rasterbild das clubforge-Symbol. Damit lässt sich
  die Web-App in Chrome und Edge installieren, und auf iPhone und iPad öffnet „Zum Home-Bildschirm“ eine eigenständige
  App mit Push ([Vereinsmarke](docs/betrieb/vereinsmarke.md), #4).
- **Am Computer als App:** Die installierte Web-App startet auch ohne Netz mit den zuletzt geladenen Daten, bietet nach
  einem Update „Neu laden“ an, statt mitten in der Sitzung zu wechseln, und zeigt ungelesene Benachrichtigungen am
  Symbol. Unter Profil › Geräte gibt es „Installieren“ (Chrome, Edge) bzw. den Hinweis „Zum Dock hinzufügen“ (Safari ab
  macOS 14). Anleitung: [Am Computer installieren](docs/betrieb/desktop-app.md) (#8).
- **Bearbeitungsverlauf für die Moderation:** Wer eine gemeldete Nachricht prüft, sieht unter „Frühere Fassungen“ jeden
  Stand vor einer Bearbeitung mit Zeitpunkt. Sonst sieht ihn niemand, auch nicht die Person selbst; im Datenexport stehen
  die eigenen früheren Fassungen. Gelöscht wird er mit der Nachricht, bei gelöschten Nachrichten nach 30 Tagen.
- **Neuigkeiten im Kanal der Gruppe:** Über dem Chat steht die angeheftete oder neueste Neuigkeit an die Gruppe der
  letzten 14 Tage als schmale Karte; ein Tipp öffnet sie, „Alle N“ die Neuigkeiten der Gruppe. Weggeklickt bleibt sie
  auf diesem Gerät weg, die nächste Neuigkeit erscheint wieder.
- **Datenschutzseite aus der Verwaltung:** Vereins-Admins pflegen die Angaben unter Verwaltung › „Datenschutz und
  Impressum“: Anschrift, Kontakt für Datenschutzfragen, Hosting-Anbieter und Serverstandort, eigene Seiten für
  Datenschutz, Impressum und Konto löschen (nur https) und eine Ergänzung zum Standardtext je Sprache. Sie gelten sofort
  für `/datenschutz`, `/konto-loeschen` und die Links in der App; `CF_PRIVACY_CONTACT`, `CF_CLUB_ADDRESS` und
  `CF_LEGAL_*` sind nur noch Startwerte.
- **Hinweis, wenn eine Zusage nicht geklappt hat:** Ist der Termin voll, die Anmeldefrist abgelaufen oder der Termin
  abgesagt, oder landet „Dabei“ auf der Warteliste, kommt eine Benachrichtigung, auch bei offline gesendeten Zusagen:
  Glocke sofort, Push nach zwei Minuten und nur, wenn der Hinweis in der App nicht gesehen wurde, Mail bei Beginn in
  weniger als 48 Stunden. In der Ruhezeit nur, wenn der Termin in weniger als 12 Stunden beginnt (#7).
- **HEIC-Fotos:** Bilder im HEIC-Format, etwa aus der Dateien-App auf dem iPhone, wandelt die App vor dem Hochladen in
  JPEG um. Kann ein Browser HEIC nicht öffnen, sagt er das, statt mit einem Upload-Fehler abzubrechen.
- **Info-Mail bei neuer Anmelde-Adresse:** Ändert die Mitgliederquelle die Login-Adresse in Zitadel, bekommt die Person
  eine Mail an die alte und die neue Adresse. So fällt eine Änderung auf, die nicht von ihr selbst kam.

### Behoben
- **Hostnamen nachträglich ändern:** Neue Adressen in `.env` genügen; `zitadel-bootstrap` trägt die Rückleitungen der
  Web-App nach und zieht Aussteller und Anmeldeseite mit. Bisher landete die Anmeldung danach auf dem alten Namen, und
  Zitadel musste neu eingerichtet werden ([Fehlerbehebung](docs/betrieb/fehlerbehebung.md#hostnamen-nachträglich-ändern)).
- **Suche neu indizieren:** Der Auftrag aus der Verwaltung blieb bei „Läuft gerade …“ stehen, weil der Worker den
  Suchindex der Mitfahrten nicht neu aufbauen durfte.
- **Suche zu unscharf:** Die Tippfehler-Toleranz richtete sich nach der Länge der ganzen Anfrage, fast jede Suche ließ
  so zwei Fehler je Wort zu, und kurze Wörter wie „zum“ trafen fast jeden Text. Jetzt zählt die Länge jedes Worts: bis 4
  Zeichen nur der Wortanfang, bis 8 Zeichen ein Fehler, darüber zwei.
- **Große Schrift und kleine Bildschirme:** Die Schriftgröße des Browsers wirkt jetzt auch in der Web-App; bei großer
  Schrift wird nichts mehr abgeschnitten, und keine Seite scrollt seitlich. Rund 20 Knöpfe (Umschalter, Filter,
  Reaktionen, Wochenleiste und weitere) haben jetzt mindestens 44 px Tippfläche (#5).
- **Anmeldung mit neuer Identität:** Ist das Mitglied schon mit einer anderen Anmeldung verknüpft, sagt die App das
  jetzt („Für dein Mitgliedskonto ist schon eine andere Anmeldung hinterlegt“) statt fälschlich „Diese Adresse gehört
  zu mehreren Mitgliedern“. In Verwaltung › Mitgliederquelle steht der Grund dabei, und „Zuordnen“ hat das Mitglied
  schon ausgewählt (#3).

### Geändert
- **Kalender:** Ab Tablet-Breite öffnet sich die Wochenansicht, Liste und Monat bleiben wählbar. Termin- und
  Neuigkeitsformular nutzen auf breiten Bildschirmen zwei Spalten (#6).
- **Mindestversionen:** Die nativen Apps laufen ab iOS/iPadOS 16.4 und Android 10 (#10, #11).
- **Datenschutz:** Das Protokoll der Ereignisse (wer wann was geändert hat, Grundlage für Benachrichtigungen und
  Integrationen) wird nach 13 Monaten gelöscht, sobald der Worker es verarbeitet hat. Die Datenschutzseite nennt die
  Frist.

## [0.3.0] - 2026-10-24

### Hinzugefügt
- **Farbschema mit Start des Vereins:** Lässt der Verein hell und dunkel wählen, legt er in Verwaltung › Verein ›
  Marke fest, womit alle starten, die nichts gewählt haben (wie das Gerät, hell oder dunkel). Unter Profil ›
  Darstellung heißt die Vorgabe dann „Wie der Verein (Dunkel)“; eine eigene Wahl geht vor. Startwert für Installationen:
  `CLUB_SCHEME_DEFAULT`. Ältere Apps folgen weiter dem Gerät.
- **Semantische Suche (optional):** Die Suche findet zusätzlich nach Bedeutung („Hauptversammlung“ findet die
  Mitgliederversammlung, „Flasche verloren“ die Frage nach der Trinkflasche) in Terminen, Nachrichten, Neuigkeiten und
  Mitfahrten, nur was die Person auch sonst sieht. Ein kleines Sprachmodell läuft auf dem eigenen Server, kein Text geht
  an Dritte. Einrichten mit `deploy/embeddings.sh` (Modell rund 130 MB, Arbeitsspeicher rund 550 MB); Vereins-Admins
  schalten sie unter Verwaltung › Suche ab. `check.sh` meldet, ob der Dienst rechnet und wie viel noch fehlt
  ([Suche](docs/betrieb/suche.md)).
- **Monatsansicht im Kalender:** Raster Montag bis Sonntag mit farbigen Punkten (am Desktop mit den ersten Terminen je
  Tag); ein Tipp auf einen Tag zeigt seine Termine darunter. Blättern geht so weit, wie Termine auf dem Gerät liegen.
  Am Handy über den Knopf im Kopf, am Desktop als dritte Ansicht neben Liste und Woche. „Meine Termine“ und die
  Vorschau anderer Gruppen gelten auch hier.
- **Profilbild in der Einführung:** Nach der Begrüßung kommt der Schritt „Profilbild“ (überspringbar, nur wenn der
  Server Anhänge annimmt).
- **Gäste je Termin:** Unter „Nur diesen Termin bearbeiten“ lassen sich Gäste für einen einzelnen Termin abweichend
  erlauben (mit eigener Höchstzahl) oder abschalten; „Wie sonst“ nimmt wieder die Einstellung des Events. Schon
  angemeldete Gäste bleiben.
- **Suche findet Mitfahrten und Dateien:** Treffpunkt und Hinweis einer Fahrt (mit Termin und Abfahrt) und Namen von
  Anhängen an Terminen, Nachrichten und Neuigkeiten, bei Dateien auch Wortteile („plan“ findet „Lageplan.png“).
  Profilbilder bleiben außen vor, abgeschaltete Module ebenso.

### Geändert
- **Wochen wechseln im Kalender:** Am Handy lässt sich die Wochenleiste zur Seite wischen (oder mit den Pfeilen
  blättern), „Oktober KW 43“ öffnet ein Monatsblatt zum Springen mit „Nächste Woche“, „Nächster Samstag“ und „In 4
  Wochen“, „Heute“ führt zurück. Ein Tipp auf einen Tag scrollt die Liste dorthin, statt sie zu filtern; Tage ohne
  Termin stehen als „Nichts geplant“ da. Am Desktop zeigt die Woche den Zeitraum mit Kalenderwoche als Titel, links ein
  Monatsblatt mit wählbaren Wochen und die Gruppen der Woche; ← → wechseln die Woche, T springt auf heute, Wischen mit
  zwei Fingern geht auch. Karten tragen die Farbe der Gruppe, die eigene Antwort als Punkt.
- **Suchergebnisse neu:** Oben steht der nächste passende Termin groß mit Uhrzeit, Strecke und direkter Antwort.
  Termine zeigen Datum und Gruppenfarbe, Mitfahrten wer fährt und die freien Plätze, Nachrichten Person, Unterhaltung und
  Zeit, GPX-Dateien die Linie mit Länge und Höhenmetern, Bilder ein Vorschaubild. Der Ausschnitt zeigt die Stelle mit dem
  Suchwort (auch Synonyme) und markiert es. Treffer nur nach Bedeutung tragen „ähnlich“, Arten nur mit solchen Treffern
  rücken nach hinten. Unter „Alle“ je Art drei, „Alle N“ öffnet die Art. Die API liefert dafür `terms`, bei Nachrichten
  und Neuigkeiten `author_id` und `at`.
- **Kleineres Image:** Der Paket-Cache von uv bleibt nicht mehr im Image (rund 300 MB weniger); trotz der neuen
  Bibliotheken für die semantische Suche ist es kleiner als 0.2.3.
- **Suche springt zum Treffer:** Ein Tipp auf einen Termin, eine Mitfahrt oder eine Datei öffnet den Termin, auf eine
  Nachricht die Unterhaltung. Die API liefert dafür Sprungziele und nimmt `types` als Filter; `limit` gilt je Art.

## [0.2.4] - 2026-10-23

### Behoben
- **App auf iPhone, iPad und Android:** Änderungen gingen still verloren, etwa Nachrichten und Antworten im Chat,
  Zusagen oder neue Termine. Der App fehlte auf Geräten der Zufallsgenerator für die IDs der Änderungen; im Browser trat
  das nie auf. Scheitert das Senden einer Nachricht künftig auf dem Gerät, bleibt der Text im Eingabefeld.
- **Versionsanzeige:** Server und Web-App nennen den Commit in der Kurzform (`2133bea` statt 40 Zeichen).

## [0.2.3] - 2026-10-23

### Hinzugefügt
- **Kalender „Meine Termine“:** Umschalter über der Terminliste zwischen allen Terminen und den eigenen (Zusage „Dabei“,
  „Vielleicht“, Warteliste oder eigene Fahrt bzw. Mitfahrt). Wochenleiste und Wochenansicht folgen der Wahl; sie bleibt
  auf dem Gerät gespeichert.

### Behoben
- **Kalender:** Uhrzeiten in der Terminliste brechen nicht mehr um („09:0 / 0“), und in „Dein nächster Start“ rutscht ein
  langer Titel unter die Uhrzeit, statt mitten im Wort zu brechen (vor allem mit „Gut lesbar“). In der App auf iPhone und
  Android war die große Uhrzeit oben abgeschnitten.
- **Tastatur auf dem iPhone:** Das Eingabefeld im Chat, „Neuer Chat“ und Formulare (Termin anlegen, Profil, Melden,
  Mitfahrt, Verein verbinden …) bleiben über der Tastatur; das aktive Feld scrollt ins Bild.

## [0.2.2] - 2026-10-23

### Geändert
- **Neues Erscheinungsbild „Startblock“:** ein Aufbau für alle Vereine mit Kopfzeile aus Logo, Titel, Suche und Glocke,
  großen Uhrzeiten, flachen Flächen und einer einheitlichen Rundung. Farben, Schrift und hell/dunkel kommen nur aus der
  Marke des Vereins. Ohne eigene Marke trägt die App die clubforge-Farben (bisher waren die Farben eines Vereins der
  Standard); Vereine, die ihre Farben nur über den Standard hatten, setzen sie jetzt in der Marke oder über `CLUB_*`.

### Hinzugefügt
- **Schrift und Farbschema in der Marke:** Verwaltung › Verein › Marke bietet zwei Schriftpaare (Fjalla One und Lato,
  Big Shoulders und Barlow Semi Condensed) und das Farbschema „Mitglieder wählen“, „Immer dunkel“ oder „Immer hell“
  (Startwerte `CLUB_FONT`, `CLUB_SCHEME`).
- **Darstellung im Profil:** „Gut lesbar“ (Atkinson Hyperlegible, größere Schrift, mehr Kontrast) und hell/dunkel, nur auf
  dem Gerät; legt der Verein das Farbschema fest, steht dort „Vom Verein festgelegt“.
- **Termin anlegen mit Vorlagen:** Oben stehen die eigenen früheren Termine als Vorlage (Titel, Ort, Gruppen, Dauer und
  Einstellungen werden übernommen); Schnellwahl für die Dauer, das Ende bleibt ein Eingabefeld.
- **Neuer Chat:** zeigt zuerst die Personen, mit denen man am häufigsten schreibt.
- **Termin teilen:** Knopf im Kopf des Termins: Link teilen und im Web den einzelnen Termin als Kalenderdatei (.ics) laden.
- **Deutsch und Englisch:** App, Mails, Glocke, Push und die Webseite. In der App folgt die Sprache dem Gerät, bis man sie im
  Profil festlegt; läuft die App auf Englisch, kommen auch Mails und Push nach dem ersten Sync auf Englisch. Fehlermeldungen
  des Servers mit Zahlen oder dem Begriff des Vereins („Höchstens 10 Anhänge“, „Die Gruppe ist archiviert“), Datumsangaben,
  Dauern, Größen und Strecken folgen ebenfalls der Sprache. Die Webseite folgt der Browsersprache, bis man oben rechts DE
  oder EN wählt; diese Wahl bleibt auf dem Gerät.
  Die deutschen Adressen bleiben. Begriffe des Vereins behalten im Englischen ihre Artikel ohne deutsche Fälle. Europäische
  Standorte von Hetzner bleiben die Empfehlung; Cloud-Server gibt es zusätzlich in Ashburn, Hillsboro und Singapur
  (ohne den kleinen ARM-Server und ohne Object Storage).
- **Installer mit Rückfragen:** `sudo bash install.sh` ohne weitere Angaben fragt im Terminal Schritt für Schritt nach
  Domain, Verein, Marke, erster Admin-Person, Mail und Anhängen. Er prüft die DNS-Einträge sofort (erneut prüfen oder
  ohne weiter), prüft jede Eingabe wie die Einrichtung selbst, liest Passwörter verdeckt und ändert erst nach einer
  Zusammenfassung etwas. Am Ende zeigt er denselben Aufruf ohne Rückfragen zum Aufheben. Mit `--yes` (cloud-init) und mit
  Angaben fragt er wie bisher nichts.
- **Projektseite:** Einrichtungs-Assistent (`einrichten/`), der aus Namen, Marke, Admin-Person, Mail und Anhängen die Befehle
  zusammenstellt: Aufruf für `install.sh`, ausgefüllte cloud-init-Datei für die Hetzner-Konsole oder `terraform.tfvars` für
  OpenTofu; alles im Browser, ohne Passwörter. Dazu eine Installationsanleitung (`anleitung/`), Kopieren-Knöpfe an allen
  Befehlen, ein einheitliches Menü und ein überarbeiteter Vergleich. Die Seite liefert `cloud-init.yaml` neben `install.sh` aus.

### Behoben
- **Termin bearbeiten:** Anmeldefrist, Farbe und „Absagen nach der Frist erlauben“ gingen beim Speichern einer Änderung
  verloren.
- **Anmeldung auf Android:** Die Rückkehr aus dem Browser öffnet wieder die App. Bisher erschien „Seite nicht gefunden“
  und die Anmeldung brach ab.
- **Termin anlegen:** Über dem grauen „Anlegen“ steht, was noch fehlt (Titel, Tag, Uhrzeit, Ende oder eine Gruppe).
  Liegt das Ende nicht nach dem Beginn, geht keine Vorschau mehr an den Server; bisher blieb davon nur ein roter
  Fehler `422` in der Konsole.

## [0.2.1] - 2026-10-16

### Hinzugefügt
- **Kalender erklärt, welche Termine er zeigt:** Oben im Kalender steht „Du siehst Termine des Vereins und deiner Gruppen
  (N)“ mit „Weitere Gruppen entdecken“. Das öffnet eine Liste der offenen und „auf Anfrage“-Gruppen, denen man direkt
  dort beitritt oder eine Anfrage schickt, ohne den Tab zu wechseln; nach dem Sync erscheinen die neuen Termine, auch
  wenn der Beitritt offline begonnen wurde. Der Hinweis lässt sich wegklicken (je Gerät). Ohne eigene Gruppen oder bei
  nur wenigen Terminen bleibt eine Erklärung mit Knopf stehen; gibt es nichts zum Beitreten, erscheint kein Hinweis.
  Private Gruppen werden nie vorgeschlagen, die Rechte bleiben unverändert.
- **Terminvorschau offener Gruppen:** Offene und „auf Anfrage“-Gruppen können in ihren Einstellungen (Info) ihre
  Termine allen Mitgliedern des Vereins als Vorschau zeigen; Standard ist aus, private Gruppen können es nicht. Im
  Kalender stehen Vorschauen gestrichelt mit „Vorschau“ und der Gruppe, nur mit Titel und Zeit, für die nächsten 90 Tage.
  Ein Tipp öffnet eine Seite mit „Beitreten“ bzw. „Anfragen“; danach steht der echte Termin mit Ort und Details im
  Kalender, ohne doppelten Eintrag. Ort, Beschreibung, Zusagen und Teilnehmende sieht weiterhin nur, wer Mitglied ist.
  Über „Termine anderer Gruppen zeigen“ im Kalender lassen sich Vorschauen je Gerät ausblenden. Für Vorschauen gibt es
  keine Benachrichtigungen und keinen Eintrag im Kalender-Abo, in der Mail-Zusammenfassung oder im Google-Kalender.
- **Termin direkt am Tag anlegen:** In der Wochenansicht des Kalenders hat jeder Tag ein „+“, das das Formular mit
  diesem Tag öffnet (für alle, die Termine anlegen dürfen).

### Geändert
- Ein Link auf einen Termin, den man nicht sehen darf, erklärt jetzt, dass Termine einer Gruppe nur ihre Mitglieder
  sehen, und bietet das Beitreten an. Welche Gruppe es ist, verrät die Seite nicht.
- Die Einführung sagt beim Schritt „Gruppen entdecken“, dass der Kalender Termine weiterer Gruppen erst nach dem Beitritt
  zeigt.
- **Datum und Uhrzeit auswählen statt eintippen:** Überall, wo bisher ein Tag als `JJJJ-MM-TT` oder eine Uhrzeit als
  Text einzugeben war, öffnet sich jetzt die Auswahl des Geräts bzw. Browsers: im Termin-Formular und beim Bearbeiten
  eines einzelnen Termins, bei Terminvorschlägen in Umfragen und deren Frist, bei Neuigkeiten (anheften bis,
  zeitgesteuert veröffentlichen), bei Mitfahrten, bei der Ruhezeit und bei Wartungsfenstern. Unter jedem Feld steht
  der Wert mit Wochentag, z. B. „Sa., 17. Okt. 2026“ und „19:30 Uhr“.
- **Termine mit Ende statt Dauer:** Statt einer Dauer in Minuten wählt man, wann der Termin endet; die Dauer steht
  darunter. Ein Ende vor dem Beginn oder mehr als 14 Tage danach wird gleich am Feld gemeldet.
- **Sinnvolle Vorgaben:** Ein neuer Termin beginnt heute zur nächsten vollen Stunde, das Ende folgt dem Beginn. Fristen,
  Anheften und Veröffentlichungszeitpunkte lassen keine vergangenen Tage zu; „Ganztägig“, „Keine Frist“ oder „Nicht
  anheften“ setzen ein Feld wieder zurück.
- **Neutrale Grundbegriffe als Standard:** Ohne eigene Einstellung heißen Gruppen jetzt „Gruppe“ bzw. „Gruppen“ statt
  „Rudel“, in App, Mails, Benachrichtigungen, Fehlermeldungen und der Verwaltung der Integrationen. Auch der
  Testverein nutzt die neutralen Begriffe.
  **Für Betreibende:** Wer „Rudel“ (oder einen anderen Begriff) behalten will, setzt ihn im Admin-Bereich unter
  Verwaltung › Verein › Begriffe oder bei der Installation mit `--group-one Rudel --group-other Rudel --group-gender n`
  (`deploy/branding.sh`, schreibt `CLUB_GROUP_*` in `deploy/.env`). Ein dort schon gesetzter Begriff gilt unverändert
  weiter.
- **Eine Reaktion pro Person:** Auf eine Nachricht oder eine Neuigkeit reagiert jede Person mit höchstens einem Emoji.
  Ein anderes ersetzt das bisherige, ein zweiter Tipp auf dasselbe nimmt es zurück. Ein Wechsel benachrichtigt nicht
  noch einmal. Bisherige Mehrfach-Reaktionen werden beim Update auf die jüngste reduziert.
- **Verständlichere Oberfläche:**
  - **Begriffe:** Die Begriffe des Vereins gelten jetzt auch dort, wo bisher fest „Termin“, „Mitglied“, „Abteilung“,
    „Kanal“ oder „Thema“ stand, etwa in den Reitern einer Gruppe, bei „Chat zum Termin“, „Termin anlegen“, in Filtern
    und Leerzuständen, in den Einstellungen der Benachrichtigungen, in Mails und in den Hilfetexten der Verwaltung.
  - **Rückfrage:** Endgültige Aktionen fragen einmal nach: Ort löschen, Rolle löschen, Termin löschen, Wartung absagen
    und Google-Kalender-Zuordnung entfernen. Verlassen, Archivieren und Entfernen auf der Seite einer Gruppe fragen
    genauso nach, mit „Abbrechen“.
  - **Farbauswahl:** Die Vereinsfarben lassen sich im Browser mit einer Farbauswahl wählen, nicht nur als Code eintippen.
  - **Protokoll:** Das Protokoll der Verwaltung zeigt je Änderung „Feld: vorher → nachher“ statt Rohdaten. Auch
    Aktionen rund um Integrationen, Google-Kalender, Mitgliederquelle und Löschanfragen haben jetzt deutsche Namen.
  - **Kleinigkeiten:** Gruppen mit einer Person zeigen „1 Mitglied“. Die Änderungen der Freigaben im Profil tragen den
    Zeitpunkt wie überall („Fr., 16.10., 09:55 Uhr“).
  - **Herkunft von Integrationen:** Karten, Abschnitte und Menüeinträge einer Integration nennen den Namen des
    Dienstkontos („Integration „Hallenbelegung““) statt des technischen Namespace; Umbenennen wirkt sofort. Weitere
    Angaben des Kontos kommen nicht aufs Gerät (Migration 0033).
  - **Gruppen ohne Abteilung** stehen unter „Für alle Abteilungen“ statt „Abteilungsübergreifend“; das passt zu jedem
    eigenen Begriff für Abteilungen.
  - **Status:** Die Mitgliederliste zeigt den Status als „aktiv“ bzw. „ausgetreten“.
  - **Passende Tastaturen:** Am Handy öffnet sich die passende Tastatur, für Zahlen (Plätze, Anzahl), Telefon,
    E-Mail und Adressen. E-Mail- und Adressfelder schreiben nicht mehr automatisch groß.
  - **Suche:** Die Suche zeigt „Suche läuft …“, solange sie wartet, statt vorschnell „Nichts gefunden“.
  - **Screenreader:** Die Pfeilknöpfe zum Sortieren haben eine Beschriftung, z. B. „Triathlon nach oben“.

### Behoben
- **Ort löschen:** Nutzt ein Termin, den der Admin selbst nicht sieht, den Ort, sagt die App jetzt ebenfalls „Der Ort wird
  verwendet; archivieren statt löschen“ statt einer allgemeinen Konfliktmeldung.
- **Meldungen sagen, was daraus wurde:** Online wartet der Melde-Dialog kurz auf den Server und zeigt dann „Danke“
  oder den Grund, etwa „Heute sind keine weiteren Meldungen möglich (Tageslimit)“, statt immer „Danke“. Offline sagt er
  „Die Meldung wird gesendet, sobald du online bist“; lehnt der Server sie später ab, erscheint ein Hinweis. Was man schon
  gemeldet hat, erkennt die App und sagt es gleich. Eine abgelehnte Meldung hält die übrigen Änderungen nicht mehr auf
  (bisher wartete die Warteschlange bis zum Ende des Tageslimits), und „außerdem blockieren“ gilt auch dann.
- **Fehlermeldungen:** Bei ungültigen Eingaben zeigt die App einen verständlichen Hinweis statt einer technischen
  Fehlerliste oder „Fehler 500“. Das gilt auch beim Datenexport.
- Zeitgesteuerte Neuigkeiten und „anheften bis“ richten sich jetzt nach der Uhrzeit des Vereins, nicht nach der
  Zeitzone des Geräts, auf dem sie geschrieben werden.
- `deploy/gen-env.sh` gab beim Anlegen der `.env` die Meldung „legal: Kommando nicht gefunden“ aus (Backticks in einem
  Kommentar). Die erzeugte `.env` war davon nicht betroffen.
- **Erster Start auf einem Gerät:** Bis die Daten zum ersten Mal geladen sind, zeigt der Kalender „Deine Daten werden
  geladen …“ statt „keine Termine“. Danach erschien gelegentlich die Begrüßung, obwohl man die Einführung schon
  erledigt hatte; das passiert nicht mehr.
- **Löschfrist für das Protokoll der Commands** (bekannte Einschränkung aus 0.2.0): Der Server merkt sich die Antwort
  auf eine Änderung aus der App nur noch 30 Tage, danach nur Status und Fehlercode. Den Eintrag selbst (wer wann welche
  Art von Änderung geschickt hat) löscht er nach 180 Tagen, so lange gilt eine Anmeldung höchstens. Bei der
  Anonymisierung ehemaliger Mitglieder fallen ihre Einträge sofort weg. Eine Änderung, die länger
  als diese Frist auf einem Gerät gewartet hat, übernimmt der Server nicht mehr: Die App zeigt „Diese Änderung war zu
  lange nicht übertragen und wurde verworfen.“ So kann eine alte Wiederholung nie doppelt wirken.

### Bekannte Einschränkungen

- Native Builds für iOS und Android und Tests auf echten Geräten stehen weiter aus. Die neue Datumsauswahl ist in den
  Apps deshalb nur per Typprüfung abgesichert; im Browser ist sie getestet.
- Hetzner Object Storage und Google-Kalender sind nur gegen Test-Dienste geprüft.
- Die App gibt es nur auf Deutsch.

## [0.2.0] - 2026-10-16

Eine große Erweiterung für den Vereinsalltag: Mitfahrten, Umfragen, Neuigkeiten, Anhänge und Karten, Moderation, eine
Verwaltung für Vereins-Admins, der Abgleich mit easyVerein, Datenschutz-Funktionen und Integrationen. Vor dem Update
bitte [Von 0.1.x auf 0.2.0](docs/betrieb/updates.md) lesen.

### Hinzugefügt

#### Mitfahrten

- **Fahrten zum Termin.** Wer mit dem Auto fährt, bietet im Termin freie Plätze an: Abfahrt, Treffpunkt (frei oder ein
  Vereinsort), Plätze, Notiz und Rückfahrt; dabei lässt sich gleich zusagen. Andere sehen die Belegung („1 von 3 frei“),
  steigen mit einem Tipp zu oder wieder aus, auch offline; ist die Fahrt inzwischen voll, sagt die App das. Wer fährt,
  kann die Fahrt ändern, Mitfahrende entfernen und mit Grund absagen.
- Wird der Termin abgesagt, sind seine Fahrten als „Termin abgesagt“ gekennzeichnet und leben wieder auf, wenn die
  Absage zurückgenommen wird. Wer fährt oder mitfährt, sieht den Termin weiter, auch nach dem Verlassen der Gruppe.
- Ist die Teilnehmerliste eingeschränkt, sehen nur Verantwortliche und die Person, die fährt, wer mitfährt; die Belegung
  sehen alle. Bei einer Person, die man blockiert hat oder von der man blockiert ist, fährt man nicht mit.
- **Hinweis in der Terminliste:** „Du fährst bei … mit, 07:30 ab …“, „Du fährst, 2 Mitfahrende“ oder die freien Plätze.
- **Fahrt-Chat** für die Person, die fährt, und die Mitfahrenden. Wer aussteigt, sieht neue Nachrichten nicht mehr; wer
  neu zusteigt, liest den bisherigen Verlauf.
- **Benachrichtigungen:** neue Fahrt (an Zugesagte ohne Fahrt), jemand steigt zu oder aus (an die Person, die fährt),
  Fahrt geändert sowie Fahrt abgesagt oder aus der Fahrt entfernt (an die Mitfahrenden, kurz vor der Abfahrt mit hoher
  Priorität).

#### Umfragen und Terminfindung

- **Umfragen** in Kanälen, Themen, Event-Chats, Fahrt-Chats und Direktnachrichten, angelegt über das Symbol neben dem
  Eingabefeld: Einfach- oder Mehrfachauswahl (2–20 Optionen), optional anonym, mit Frist, „Mitglieder dürfen Optionen
  ergänzen“ und Ergebnissen sofort, nach der eigenen Stimme oder nach dem Ende. Abgestimmt wird direkt in der Nachricht,
  auch offline; die Stimme lässt sich bis zur Frist ändern. Wer die Umfrage angelegt hat, kann sie beenden und wieder
  öffnen. In Kanal und Thema braucht es das Recht „Umfragen anlegen“.
- **Terminfindung** mit Datum, Datum und Zeit oder Zeitspanne, Antworten Ja / Wenn nötig / Nein, Ergebnis-Matrix und
  markierter bester Option. „Termin anlegen“ öffnet das Termin-Formular vorbelegt und kann alle mit „Ja“ direkt als
  „Dabei“ vormerken (sie werden benachrichtigt).
- **Offene Umfragen** auf der Startseite: Umfragen, bei denen man noch nicht abgestimmt hat.
- Benachrichtigungen „Neue Umfrage in abonnierter Unterhaltung“ und „Umfrage-Erinnerung“ (24 Stunden vor der Frist an
  alle, die noch nicht abgestimmt haben).

#### Neuigkeiten

- **Ankündigungen** an den Verein oder an eine oder mehrere Gruppen: Wer darf (Vorstand für den ganzen Verein, Gruppen-Admins
  für ihre Gruppe), schreibt Titel und Text (fett, kursiv, Links, Listen, Überschriften) – sofort, als Entwurf oder zu
  einem festen Zeitpunkt. Optionen: oben anheften bis zu einem Datum, Kommentare erlauben, „Wichtig“.
- Die Startseite zeigt die angehefteten und die neuesten drei, „Alle Neuigkeiten“ lässt sich nach Gruppe filtern;
  Mitglieder reagieren mit Emojis und kommentieren. Neuigkeiten erscheinen in der Suche.
- **„Wichtig“** dürfen nur Vereinsrollen mit Freigabe (Vorstand) setzen, nach der Rückfrage „An N Personen senden?“. Die
  Mail mit dem ganzen Text geht dann an alle in der Zielgruppe, auch an Personen, die Mails abgeschaltet haben.
- Nach dem Veröffentlichen bleibt die Zielgruppe fest. Fehlt zum geplanten Zeitpunkt das Recht, bleibt die Neuigkeit ein
  Entwurf und die Glocke sagt Bescheid. Benachrichtigung „Neue Neuigkeit“ per Push und Glocke.

#### Gäste

- **„+ Gast“ zur Zusage**, wenn ein Termin Gäste erlaubt: mit Namen und optionaler Notiz („Probetraining“), höchstens so
  viele wie eingestellt. Gäste zählen zum Limit („12 von 16 dabei, davon 2 Gäste“) und stehen in der Teilnehmerliste als
  „Gast von …“. Wer absagt, nimmt seine Gäste mit; von der Warteliste rückt nach, wer mit seinen Gästen in die freien
  Plätze passt. Gästenamen werden drei Monate nach dem Termin entfernt.

#### Anhänge, Strecken und Karten

- **Anhänge** (optional, braucht Object Storage): Bilder und Dateien (PDF, Office, ZIP, GPX) in Nachrichten (bis 10), an
  Terminen und Events (bis 10) und an Neuigkeiten (bis 10 Bilder, 20 Anhänge); Bilder bis 10 MB und 25 Megapixel, andere
  Dateien bis 20 MB. Bilder erscheinen als Vorschau, ein Tipp öffnet sie groß; PDF-Anhänge zeigen ihre erste Seite.
  Nachrichten dürfen nur aus Anhängen bestehen („📷 Foto“ bzw. „📎 Datei“ in Chat-Liste und Benachrichtigung).
- In der App für iOS und Android: Foto aufnehmen, aus der Mediathek wählen (iPhone-Fotos im HEIC-Format kommen als JPEG
  an) oder eine Datei aus der Dateien-App anhängen. Ohne Netz zeigen Bilder einen Platzhalter und Dateien einen Hinweis;
  war eine Datei beim Senden nicht mehr da (lange offline), kommt der Text trotzdem an.
- **Profilbild:** im Profil hochladen oder entfernen; es erscheint in Listen und im Verzeichnis. Profilbilder
  ausgetretener Mitglieder sind nicht mehr zu sehen.
- **Strecken (GPX) an Terminen:** Distanz, Höhenmeter, Rundkurs, Linie und Höhenprofil direkt im Termin, auch offline.
  Wer hochlädt, erfährt, ob die Datei Zeitstempel enthält, und kann Start und Ziel (je 300 m) ausblenden; Zeitstempel,
  Puls und Gerätedaten speichert der Server nicht. Strecken eines Termins ersetzen die des Events. Benachrichtigung
  „Strecke hinzugefügt oder geändert“ an alle mit Zusage (Push nur, wenn der Termin in weniger als 24 Stunden beginnt).
- **Karten** (optional, vom Server des Vereins): Strecken auf einer Karte mit Start, Ziel und Zoom auf die ganze
  Strecke, auf Wunsch im Vollbild; ein Tipp ins Höhenprofil zeigt die Stelle samt Distanz und Höhe. Am Termin zeigt eine
  kleine Karte den Vereinsort, bei Mitfahrten den Treffpunkt; „Route planen“ öffnet die Karten-App des Geräts. Kein
  fremder Kartendienst sieht, wer was anschaut. Ohne Netz bleibt die Linie ohne Hintergrund. In den Apps für iOS und
  Android braucht die Karte eine neue App-Version.
- **Vereinsort im Termin-Formular:** Beim Anlegen und Bearbeiten lässt sich ein Vereinsort wählen (der Freitext „Ort“
  bleibt möglich); der Termin zeigt dann die Karte und „Route planen“.

#### Moderation

- **Inhalte melden:** Nachrichten (auch Umfragen, Fahrt-Chats und Kommentare), Neuigkeiten, Profile und Bilder (aus der
  Großansicht) lassen sich melden: Grund wählen, optional ein Text und „Person außerdem blockieren“, auch offline. Der
  Inhalt ist danach für einen selbst zugeklappt; melden drei Personen dieselbe Nachricht, ist sie bis zur Entscheidung
  für alle zugeklappt („Wird geprüft“). Die gemeldete Person erfährt nicht, wer gemeldet hat. Höchstens 10 Meldungen am
  Tag.
- **Prüfen und entscheiden:** Meldungen aus Kanälen, Themen, Event-Chats und Neuigkeiten einer Gruppe prüfen deren
  Admins auf der Gruppenseite, alles andere die Vereins-Admins in der Verwaltung („Meldungen und Verhaltensregeln“). Nach
  48 Stunden geht eine offene Meldung zusätzlich an die Vereins-Admins, ebenso alle Meldungen aus einer Gruppe ohne
  andere aktive Admins. Wer gemeldet wurde, prüft Meldungen gegen sich nie, auch nicht als Admin.
- Die Prüfansicht zeigt den Inhalt mit seinen Anhängen (auch nach Ablauf selbstlöschender Nachrichten und ohne Leserecht
  für die Unterhaltung), Kontext in Gruppen, Gründe und frühere bestätigte Meldungen. Der Text entfernter Inhalte bleibt
  höchstens 30 Tage im Beleg der Meldung.
- **Entscheidungen** mit Begründung: verwerfen, Inhalt entfernen („Von der Moderation entfernt“; Anhänge gehen mit, bei
  Profilen das Profilbild; eine entfernte Neuigkeit lässt sich danach nur noch löschen), verwarnen, Schreibsperre für 1,
  7 oder 30 Tage (in der Gruppe oder vereinsweit; in der Gruppe gilt sie auch beim Bearbeiten, im Event-Chat und für Kommentare zu
  Neuigkeiten der Gruppe) und App-Zugang sperren. Eine App-Sperre beendet Anmeldung, Sitzungen, Kalender-Abo und
  Synchronisation sofort; Push und Mail gibt es danach keine mehr (bis auf die Mail über die Sperre selbst). Die
  Mitgliedschaft bleibt unberührt. Jede Entscheidung steht im Protokoll.
- **Verhaltensregeln** pflegen die Vereins-Admins; alle bestätigen sie vor dem ersten Schreiben und nach jeder neuen
  Fassung (bis dahin nur lesen). Regeln und Kontakt stehen unter Profil › Hilfe & Regeln, eigene Meldungen mit Ergebnis
  unter Profil › Meine Meldungen.
- Benachrichtigungen „Neue Meldung“, „Meldung seit 48 h offen“, „Ergebnis meiner Meldung“ und „Inhalt entfernt,
  Verwarnung oder Sperre“, ohne den gemeldeten Inhalt in Push und Mail.

#### Wartung und Hinweise

- Vereins-Admins kündigen eine **Wartung** an (Verwaltung › Wartung und Hinweise oder `deploy/maintenance.sh`), auf
  Wunsch mit Eintrag in der Glocke, der Änderungen und Absagen folgt. Die Geräte zeigen ab 48 Stunden vorher einen
  Hinweis und während der Wartung „Wartungsarbeiten im Gange“, auch ohne Verbindung; Änderungen warten so lange in der
  Warteschlange.
- **Systemhinweise** für alle mit Text, Stufe und Ablauf.

#### Verwaltung für Vereins-Admins

Im Web in der Seitenleiste, in der App unter Profil › Verwaltung:

- **Verein:** Name, Kurzname, Farben und Logos (bis 512 KB) sowie die Begriffe für Gruppe, Abteilung, Mitglied, Termin,
  Kanal und Thema mit grammatischem Geschlecht („Gruppe“ statt „Rudel“, „Training“ statt „Termin“). Die Apps übernehmen
  Marke und Begriffe beim nächsten Laden; Farben und Logos im PNG-, JPEG- oder WebP-Format gehen auch an die
  Anmeldeseite (sichtbar nach spätestens etwa einer Stunde). SVG-Logos prüft der Server über eine Positivliste (keine
  Skripte, Editor-Daten oder Verweise nach außen).
- **Module:** Mitfahrten, Umfragen, Neuigkeiten, Anhänge, Gäste, Direktnachrichten, Verzeichnis, Kalender-Abo,
  Integrationen und Google-Kalender lassen sich je Verein ein- und ausschalten. Ausgeschaltet verschwinden sie aus der
  App und der Server lehnt sie ab; Daten bleiben erhalten.
- **Inhalte:** Infoseiten (Markdown) und Links (https) für Seitenleiste und Profil.
- **Standards:** Erinnerung, Anmeldeschluss, Warteliste und Gäste für neue Termine; Standardkanäle der
  Benachrichtigungen.
- **Profil und Sportarten:** welche Profilfelder angeboten werden und welche Sportarten zur Auswahl stehen.
- **Mitglieder:** Suche, Status, letzte Anmeldung, Vereinsrollen, Vereins-Admin (die letzte Admin-Person bleibt), alle
  Sitzungen beenden, App sperren und entsperren (mit Grund; Vereins-Admins erst nach Entzug des Rechts; Entsperren zeigt
  vorher alle offenen Sperren, auch aus Meldungen). Gibt es nur eine aktive Vereins-Admin-Person, warnt die Verwaltung:
  Meldungen gegen sie könnte sonst niemand prüfen.
- **Struktur:** Abteilungen (Name, Reihenfolge, zugeordnete Gruppen) und Vereinsrollen (auch „darf Wichtig senden“).
- **Orte** anlegen, ändern, archivieren und, solange kein Termin und keine Fahrt sie nutzt, löschen.
- **Suche:** Synonyme („rad“ findet auch „Fahrrad“) und Neuindizierung im Hintergrund mit Statusanzeige.
- **Löschanfragen** von Mitgliedern mit der Zahl offener Anfragen (siehe Datenschutz).
- **Protokoll:** jede Änderung in der Verwaltung, an Wartung und Hinweisen und in der Moderation mit Person, Zeit, Stand
  vorher und nachher; Filter nach Bereich und Zeitraum. Einträge bleiben zwei Jahre.

#### Mitgliederquelle (easyVerein oder CSV)

- Vereins-Admins richten unter Verwaltung › Mitgliederquelle ein, woher die Mitglieder kommen. easyVerein wird stündlich
  und auf Knopfdruck abgeglichen; eine CSV-Datei (Vorlage zum Herunterladen) wird nach einem Probelauf übernommen.
- Der Abgleich legt Mitglieder an, gleicht Namen, Adressen, Eintrittsjahr und Gruppen der Abteilungen an und deaktiviert
  Ausgetretene sofort (Sitzungen enden). Vor dem ersten Einschalten und vor jeder CSV-Übernahme ist ein Probelauf mit
  Vorschau Pflicht. Würden mehr als 5 % der Mitglieder deaktiviert, bricht der Lauf ab, bis ein Admin die Zahl
  bestätigt.
- **Konflikte:** Mehrdeutiges (geteilte Adressen, unklare Zuordnung, abgelehnte Anmeldungen) und einzelne Mitglieder,
  die sich nicht übernehmen ließen, erscheinen als Konflikt, der Rest des Laufs gilt. Eine abgelehnte Anmeldung lässt
  sich einem Mitglied zuordnen. Benachrichtigung „Abgleich-Konflikt oder -Fehler“ an die Vereins-Admins (Mail und
  Glocke).
- **Konten in Zitadel:** Neue Mitglieder bekommen ein Konto mit bestätigter Adresse und auf Wunsch eine
  Willkommens-Mail; Adressänderungen werden übernommen, Ausgetretene gesperrt und bei Wiedereintritt entsperrt. Ein
  schon vorhandenes Konto mit derselben Adresse wird nur übernommen, wenn es zum Mitglied gehört, sonst entsteht ein
  Konflikt.
- Der easyVerein-Schlüssel liegt verschlüsselt in der Datenbank und wird vom Server selbst erneuert; nach einer neuen
  easyVerein-Adresse ist ein neuer Schlüssel nötig.

#### Datenschutz

- **Konto und Daten löschen** (Vorgabe der App-Stores): Profil › Konto und Daten löschen erklärt, dass das Konto zur
  Mitgliedschaft gehört, und schickt auf Wunsch eine Löschanfrage an die Vereins-Admins (Mail und Glocke), optional mit
  dem Wunsch, auch die Inhalte der eigenen Nachrichten zu löschen. Die Anfrage lässt sich zurückziehen. Admins
  bearbeiten sie unter Verwaltung › Löschanfragen. Öffentliche Seite `/konto-loeschen` ohne Anmeldung für Google Play.
- **Anonymisierung 30 Tage nach dem Austritt:** Das Mitglied wird zu „Ehemaliges Mitglied“. Gelöscht werden Profil,
  Profilbild, Adressen, Einstellungen, Gruppen, Sanktionen, Daten von Integrationen zur Person, Geräte und das
  Zitadel-Konto, dazu künftige Zusagen und Mitfahrten (Verantwortliche, Fahrer:in und Mitfahrende werden benachrichtigt,
  von der Warteliste rückt nach). Nachrichten bleiben ohne Namen; mit Löschwunsch auch ohne Inhalt, ohne Anhänge und
  ohne eigene Umfragen. Eigene Meldungen bleiben ohne Kommentar. Wer innerhalb der 30 Tage wieder eintritt, behält
  alles; wer später wiederkommt, beginnt mit einem neuen Profil.
- **Meine Daten herunterladen:** ZIP mit JSON (Profil, Zusagen, eigene Nachrichten, Reaktionen, Stimmen, Mitfahrten,
  Neuigkeiten, Einstellungen, Geräte, eigene Meldungen, Daten von Integrationen zur Person und eine Liste der eigenen
  Dateien ohne deren Inhalt), ohne Inhalte anderer. Kleine Exporte sind sofort fertig, große melden sich in der Glocke;
  der Link gilt 48 Stunden, höchstens drei Exporte am Tag.
- **Datenschutzseite** `/datenschutz` mit neutralem Standardtext aus der Vereinskonfiguration (Kontakt, Anschrift) oder
  Weiterleitung auf die Seite des Vereins; verlinkt im Profil und auf der Anmeldeseite.
- **Aufbewahrungsfristen:** Glocke und Zustellaufträge nach 90 Tagen, abgelaufene Sitzungen nach 90 Tagen, erledigte
  Konflikte der Mitgliederquelle nach 30 Tagen. Zusagen gibt es 24 Monate nach dem Termin nur noch als Zählung; danach
  nimmt der Server auch keine neuen mehr an. Verzeichnis der Fristen in
  [docs/betrieb/datenschutz.md](docs/betrieb/datenschutz.md).

#### Integrationen (optional)

- Vereins-Admins legen unter Verwaltung › Integrationen **Dienstkonten** für externe Werkzeuge an: mit Rechten (Termine
  lesen, Mitglieder mit ihren freigegebenen Feldern lesen, Benachrichtigungen senden, eigene Daten schreiben), auf
  Wunsch auf eine Gruppe beschränkt, mit Tokens, die nur einmal angezeigt werden, ablaufen und sich widerrufen lassen, und
  mit einer Grenze für Anfragen pro Minute.
- Werkzeuge legen über die Integrations-API eigene **Karten** auf die Startseite, Abschnitte in Termine und Einträge ins
  Menü (festes Format mit Titel, Text, Kennzahlen, Liste, Link und Knopf). Mitglieder sehen sie auch offline; ein
  Knopfdruck geht auch offline raus und landet beim Werkzeug.
- **Webhooks** melden ausgewählte Ereignisse (Termine, Zusagen, Neuigkeiten, Gruppen-Mitgliedschaften) signiert an eine
  öffentliche https-Adresse, mit Wiederholung, Abschalten nach anhaltenden Fehlern und Zustell-Log.
- **Grenzen:** Private Gruppen bleiben für Dienstkonten unsichtbar. Zusagen zu Terminen mit eingeschränkter
  Teilnehmerliste melden Webhooks nur als Zählung; App-gesperrte Personen fehlen in der Mitgliederliste.
  Benachrichtigungen haben ein eigenes Kontingent (6 je Stunde, an den ganzen Verein 2 am Tag). Eigene Daten je Werkzeug
  höchstens 5000 Einträge und 2 MB; Knöpfe höchstens 10 Mal pro Minute; Links in Karten nur per https. Alles Schreiben
  steht im Protokoll. Anleitung mit Beispiel: [docs/integrationen.md](docs/integrationen.md).

#### Google-Kalender (optional)

- Termine an den Verein gehen automatisch in einen gemeinsamen Google-Kalender des Vereins, Termine offener Gruppen nur in
  Kalender, die der Gruppe oder ihrer Abteilung ausdrücklich zugeordnet sind; private Termine und Namen von
  Teilnehmenden nie. Beim Ausschalten lässt sich alles Übertragene aus Google entfernen. Einrichtung durch
  Vereins-Admins in der Verwaltung, Anleitung in [docs/betrieb/google-kalender.md](docs/betrieb/google-kalender.md).

#### Mail-Zusammenfassung, Einführung und Weiteres

- **Mail-Zusammenfassung:** täglich (morgens) oder wöchentlich (montags) die nächsten Termine mit der eigenen Antwort,
  neue Termine der eigenen Gruppen, Neuigkeiten, Mitfahrten, offene Umfragen und ungelesene Nachrichten je Unterhaltung.
  Ohne Inhalt geht keine Mail raus; Texte selbstlöschender Nachrichten und ausgeschaltete Module stehen nie darin.
  Einstellbar unter Profil › Benachrichtigungen (Standard: wöchentlich), abbestellbar direkt aus der Mail.
- **Einführung beim ersten Login:** Begrüßung, Gruppen entdecken und beitreten, Benachrichtigungen erlauben,
  Verhaltensregeln bestätigen (falls nötig) und Mail-Zusammenfassung wählen. Jeder Schritt lässt sich überspringen;
  unter Profil › „Einführung erneut ansehen“ jederzeit wieder aufrufbar.
- **Teilnehmerliste exportieren:** Verantwortliche eines Termins und Admins seiner Gruppen laden im Termin eine CSV-Datei
  für Excel (Name, Status, Warteliste, Kommentar, Gäste als „Gast von …“, Mitfahrt). Nur online; jeder Export wird
  protokolliert.
- Benachrichtigung „Zusage entfernt (Mitglied ausgetreten)“ an die Verantwortlichen eines Termins.

### Geändert

- Die Anmeldung erkennt ein Mitglied an jeder seiner Adressen aus der Mitgliederquelle (dienstlich, privat, Workspace),
  nicht nur an der ersten. Passt eine Adresse auf mehrere Mitglieder, wird die Anmeldung abgelehnt und als Konflikt
  gemeldet, außer genau eines davon ist aktiv.
- Die Sportarten im Profil kommen aus der Verwaltung statt aus dem Code. Bestehende Installationen behalten beim Update
  die bisherige Liste; eine neue Installation startet ohne Sportarten.
- Ist der Server nicht erreichbar, warten die Apps mit wachsenden Pausen, statt im Takt neu zu senden.
- Die Web-App merkt sich die zuletzt angemeldete Person: Beim Neuladen ohne Server zeigt sie die lokalen Daten statt der
  Anmeldung (wie die App).
- Wird ein Mitglied von Hand auf „ausgetreten“ gesetzt, zählt das Austrittsdatum ab dann (Grundlage der Anonymisierung).

### Behoben

- Wird das Teilnehmerlimit eines Termins erhöht, rücken Wartende jetzt nach.
- Bei Terminen mit „Teilnehmerliste nur für Verantwortliche“ griff das Teilnehmerlimit nicht, die Warteliste rückte
  nicht nach und die Belegung zeigte falsche Zahlen, wenn ein Mitglied ohne Verantwortung zu- oder absagte.
- Ohne Standard für den Anmeldeschluss ließ sich kein Termin anlegen. Der Server nimmt jetzt auch einen leeren
  Anmeldeschluss an (ältere Apps schicken ihn) und setzt dann den Vereinsstandard bzw. keinen.

### Sicherheit

- Adressen aus der Mitgliederquelle sehen nur die Person selbst und Vereins-Admins.
- Eine zweite Anmeldung, die nur über die Adresse zu einem Mitglied mit schon hinterlegter Anmeldung passt, wird
  abgelehnt (Admins können sie zuordnen). Ein vorhandenes Zitadel-Konto übernimmt die Mitgliederquelle nur, wenn es zur
  Person gehört. Eine neue easyVerein-Adresse verwirft den gespeicherten Schlüssel, damit er nicht an eine andere
  Adresse geht.
- Download-Links des Datenexports sowie Kalender-Abo- und Abmelde-Links stehen nicht mehr im Zugriffslog des Servers.
- Datenbankfunktionen mit erweiterten Rechten dürfen nur noch die Dienste aufrufen, die sie brauchen.
- Anhänge: Der Server prüft den Dateityp am Inhalt, nicht am Namen, und entfernt Ortsangaben und andere Metadaten aus
  Fotos. GPX-Dateien speichert er nur neu geschrieben, Dateien, die nur GPX heißen, lehnt er ab; Dateien außer Fotos
  kommen immer als Download. Dateinamen bekommen die Endung des erkannten Typs, unsichtbare Richtungszeichen fallen weg.
  Je Person höchstens 50 noch nicht angehängte Uploads bzw. 200 MB am Tag.
- PDF-Vorschauen entstehen in einem abgeschotteten Dienst ohne Netz und ohne Zugangsdaten; Karten kommen nur vom eigenen
  Server.
- Der Merker für den SMTP-Zugang von Zitadel verrät das Passwort nicht mehr (HMAC statt einfachem Hash).

### Betrieb

- **Update von 0.1.x:** normales `update.sh --version 0.2.0` (mit `--announce 10m` bekommen die Geräte zehn Minuten
  Vorlauf). Die Datenbank geht von Migration `0013` auf `0030`. Alles Weitere in [Von 0.1.x auf
  0.2.0](docs/betrieb/updates.md).
- **Neuer Dienst `pdfrender`** für die PDF-Vorschau (dasselbe Image, ohne Netz, ohne Geheimnisse, schreibgeschützt,
  eigener Benutzer, Speicher- und Prozessgrenze). Läuft er nicht, gibt es keine Vorschau, sonst läuft alles weiter.
  `update.sh` startet ihn mit, `check.sh` prüft ihn.
- **Anhänge (optional)** brauchen S3-kompatiblen Speicher (`CF_S3_*`, empfohlen Hetzner Object Storage, getrennt von den
  Backups): `gen-env.sh --s3-…`, `install.sh`, cloud-init und die OpenTofu-Vorlagen nehmen die Angaben auf, `check.sh`
  prüft die Verbindung. Ohne Angaben blendet die App Anhänge aus. Im Testsystem speichert der optionale Dienst `s3`
  (VaultS3, Profil `s3`) die Dateien lokal. Siehe [docs/betrieb/anhaenge.md](docs/betrieb/anhaenge.md).
- **Karten (optional):** `deploy/maps.sh --region bw|de|de-alpen` (oder `--bbox`) lädt die Region einmalig in das Volume
  `maps-data` (Baden-Württemberg rund 1 GB, Deutschland 7,4 GB; mit `--maxzoom 14` etwa die Hälfte). Halbjährlich mit
  `--force` aktualisieren; `update.sh` lässt die Karte unberührt. `CF_MAPS_PMTILES` und `CF_MAPS_ASSETS` nehmen nur
  Pfade auf dem eigenen Server an. Siehe [docs/betrieb/karten.md](docs/betrieb/karten.md).
- **Neue `.env`-Variablen**, alle optional: `CF_S3_*` (Anhänge), `CF_MAPS_PMTILES` und `CF_MAPS_BUILD` (trägt `maps.sh`
  ein), `CF_PRIVACY_CONTACT` und `CF_CLUB_ADDRESS` (Datenschutzseite), `CF_LEGAL_PRIVACY_URL`, `CF_LEGAL_IMPRINT_URL`
  und `CF_LEGAL_ACCOUNT_DELETION_URL` (eigene Seiten des Vereins). Mitgliederquelle, Google-Kalender und Integrationen
  richten Vereins-Admins in der App ein.
- `CF_MODULES` ist nur noch der Startwert der Modulschalter, danach gilt die Verwaltung. Ohne Angabe sind alle Module an
  (Anhänge nur mit eingerichtetem Speicher); die alte Liste `events,rudel,chat,directory,notifications` schaltet nichts
  ab. Integrationen und Google-Kalender sind standardmäßig aus.
- Vereinsmarke aus `.env` und `deploy/branding/` sind nur noch Startwerte; was Vereins-Admins in der Verwaltung setzen,
  hat Vorrang.
- `zitadel-bootstrap` richtet den Mailversand von Zitadel aus den `CF_SMTP_*`-Werten ein (Einladungen, „Passwort
  vergessen“); ein von Hand eingetragener SMTP-Zugang wird dabei ersetzt.
- Ist der Server nicht erreichbar, antwortet Caddy für die API mit „503 Wartungsarbeiten“ und `Retry-After` statt mit
  einem leeren 502.

### Bekannte Einschränkungen

- Native Builds für iOS und Android und Tests auf echten Geräten stehen noch aus.
- Hetzner Object Storage und Google-Kalender sind nur gegen Test-Dienste geprüft.
- Das Protokoll der Commands (`command_log`) hat noch keine Löschfrist.
- Die App gibt es nur auf Deutsch.
- Meldungen laufen über die Warteschlange: Lehnt der Server eine Meldung ab (schon gemeldet, Tageslimit erreicht),
  zeigt die App trotzdem „Danke“.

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

[Unveröffentlicht]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.9.6...HEAD
[0.9.6]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.9.5...v0.9.6
[0.9.5]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.9.4...v0.9.5
[0.9.4]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.9.3...v0.9.4
[0.9.3]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.9.2...v0.9.3
[0.9.2]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.9.1...v0.9.2
[0.9.1]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.9.0...v0.9.1
[0.9.0]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.8.12...v0.9.0
[0.8.12]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.8.11...v0.8.12
[0.8.11]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.8.10...v0.8.11
[0.8.10]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.8.9...v0.8.10
[0.8.9]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.8.8...v0.8.9
[0.8.8]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.8.4...v0.8.8
[0.8.7]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.8.4...v0.8.8
[0.8.6]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.8.4...v0.8.8
[0.8.5]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.8.4...v0.8.8
[0.8.4]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.8.3...v0.8.4
[0.8.3]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.8.2...v0.8.3
[0.8.2]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.8.1...v0.8.2
[0.8.1]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.6.1...v0.7.0
[0.6.1]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.5.2...v0.6.0
[0.5.2]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.5.1...v0.5.2
[0.5.1]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.4.2...v0.5.0
[0.4.2]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.4.1...v0.4.2
[0.4.1]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.2.4...v0.3.0
[0.2.4]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.2.3...v0.2.4
[0.2.3]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/Karlsruher-Lemminge/clubforge/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/Karlsruher-Lemminge/clubforge/releases/tag/v0.1.0
