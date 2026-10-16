# clubforge – Sportdateien: weitere Streckenformate und Trainingseinheiten

> Status: **Entwurf v0.1** · Stand: 2026-10-16 · Ergänzt [`SPEC.md`](SPEC.md) (F-EVT-10, F-EVT-11) und
> [`SPEC-plattform.md`](SPEC-plattform.md)

Diese Spec beschreibt zwei Erweiterungen rund um Termine:

1. **Weitere Formate für Strecken** (Teil A): FIT und TCX hochladen, Strecken als GPX, FIT oder TCX herunterladen.
2. **Trainingseinheiten mit Struktur** (Teil B): geplante Einheiten am Termin, etwa Intervalle auf dem Rad, Tempoläufe oder
   Schwimm-Sets. Eingegeben werden sie als kurzer Text, angezeigt als Grafik bzw. Liste. Sie lassen sich für Uhr, Radcomputer
   und Rolle exportieren und aus gängigen Formaten importieren.

Begriffe wie in der App: „Gruppe“ steht für den Begriff, den der Verein eingestellt hat (SPEC-plattform § 4.6).

---

## 0. Entscheidungen und Grundsätze

| Thema | Entscheidung |
|---|---|
| Datenschutz der Strecken | Unverändert wie F-EVT-11 AK5: Gespeichert wird nur eine neu geschriebene Strecke mit Name, Koordinaten und Höhe, egal in welchem Format sie kam. Das Original wird nicht aufbewahrt. |
| Persönliche Leistungswerte | Der Server speichert **keine** persönlichen Werte wie FTP, Schwellenpace oder Pulszonen. Einheiten nennen ihre Ziele relativ (% FTP, Zone, RPE) oder als festen Bereich (Pace). Eigene Werte zum Umrechnen bleiben nur auf dem Gerät (B1 AK6). |
| Absolvierte Aktivitäten | Kein Ziel dieser Spec. FIT/TCX einer Aufzeichnung werden wie heute bei GPX nur als Strecke ausgewertet; Zeit, Puls und Leistung fallen weg. |
| Hersteller-Schnittstellen | Kein direktes Schreiben in Garmin Connect, COROS, Wahoo, TrainingPeaks o. Ä. Der Weg aufs Gerät ist die Datei über das Teilen-Menü. Eine spätere Anbindung käme von außen über Integrationen (SPEC-plattform § 4). |
| Eine App, ein Image | Alles ist Teil des zentralen Produkts. Trainingseinheiten haben einen eigenen Modulschalter (B1 AK8). |
| Offline | Trainingseinheiten werden wie Termine synchronisiert und sind offline lesbar, exportierbar und per Text bearbeitbar. Datei-Upload und Strecken-Download brauchen Netz, wie heute. |

**Nicht in dieser Spec** (mögliche spätere Schritte):
- KML/KMZ und GeoJSON als Streckenformate.
- Trainingspläne aus CSV oder ICS importieren.
- Absolvierte Aktivitäten teilen, Statistiken, Bestenlisten.
- Synchronisation mit Hersteller-Plattformen.

---

## Teil A – Weitere Streckenformate

### F-EVT-12: Strecken aus FIT und TCX

Als Verantwortliche:r hänge ich die Runde so an, wie meine Uhr oder mein Radcomputer sie exportiert. Vorher in GPX umwandeln
muss ich nicht.

- AK1: **Formate**
  - **FIT** (Flexible and Interoperable Data Transfer, u. a. Garmin, Wahoo, COROS, Hammerhead): Kurse (`course`) und
    Aktivitäten (`activity`). Positionen aus den `record`-Nachrichten, Höhe aus `enhanced_altitude`, sonst `altitude`.
  - **TCX** (Training Center XML): `Courses/Course/Track` und `Activities/Activity/Lap/Track`, Namensraum egal wie bei GPX.
  - Erkannt wird am Inhalt (FIT-Kopf `.FIT`, XML-Wurzel `TrainingCenterDatabase`), nicht an der Dateiendung. Endung und
    Inhalt müssen zusammenpassen, sonst gilt die Datei als ungültig.
- AK2: **Wie GPX**: Es gelten alle Regeln aus F-EVT-11:
  - wo hochgeladen werden darf (Event, Termin, Chat) und wer;
  - bis zu 5 Strecken je Termin;
  - Auswertung, Anzeige, Benachrichtigung, „Start und Ziel ausblenden“, Grenzen von 20 MB und 100.000 Punkten.

  Der Name kommt aus der Datei (FIT `course.name` bzw. `file_id`, TCX `Name`/`Id`), sonst aus dem Dateinamen.
- AK3: **Bereinigt gespeichert**:
  - Aus jeder Datei wird eine **GPX-Strecke** mit Name, Koordinaten und Höhe erzeugt; nur sie wird gespeichert, das
    Original verworfen.
  - Auswertung, Karte, Höhenprofil und Download laufen danach unverändert über die GPX-Strecke.
- AK4: **Hinweis auf Aufzeichnungen**: Enthält die Datei Zeitstempel, also eine aufgezeichnete Aktivität, weist die App vor
  dem Speichern darauf hin, wie bei GPX. Zeit, Puls, Trittfrequenz, Leistung, Gerät, Seriennummer und Personenangaben
  fallen weg.
- AK5: **Mehrere Abschnitte**:
  - Eine FIT-Aktivität mit mehreren Sportarten (z. B. Triathlon mit Wechselzonen) wird je `session` mit Positionen zu einer
    eigenen Strecke („Rad“, „Lauf“; Name aus der Sportart). Abschnitte ohne Positionen, etwa Schwimmen im Becken, fallen weg.
  - Mehrere Kurse bzw. Aktivitäten in einer TCX-Datei werden zu je einer Strecke.
  - In beiden Fällen gilt die Grenze von 5 Strecken je Termin; darüber hinaus nimmt die App die ersten 5 und sagt das.
- AK6: **Fehler**:
  - Kein gültiges FIT/TCX, keine Positionen oder zu groß: Die Datei bleibt normaler Anhang, mit dem Hinweis „Strecke
    konnte nicht gelesen werden“ (F-EVT-11 AK6).
  - FIT mit falscher Prüfsumme (CRC) oder widersprüchlichen Definitionen gilt als ungültig.
- AK7: **Sicherheit**:
  - Der FIT-Leser ist ein Binärparser für Dateien von außen. Er prüft Längen und Anzahl der Definitionen und Nachrichten
    vor jedem Lesen, hat ein Zeitlimit und wird mit einem Korpus kaputter Dateien getestet (Fuzzing).
  - Ob er wie `pdfrender` in einem eigenen Dienst ohne Netz und Geheimnisse läuft, entscheidet die Umsetzung nach Aufwand.
    Die Empfehlung ist: ja, wenn eine fremde Bibliothek genutzt wird.
  - TCX wird mit demselben sicheren XML-Leser wie GPX gelesen: ohne DTD, ohne Entitäten, ohne externe Verweise.

### F-EVT-13: Strecke in anderen Formaten herunterladen

Als Mitglied lade ich die Strecke in dem Format, das mein Gerät am besten versteht.

- AK1: **Formate**: An jeder Strecke gibt es „Herunterladen als …“ mit:
  - **GPX**, wie bisher (F-EVT-11 AK4);
  - **FIT-Kurs**, für Garmin Edge, Wahoo und Uhren, die Kurse als FIT erwarten;
  - **TCX-Kurs**.
- AK2: **Inhalt**: Name, Koordinaten, Höhe und die laufende Distanz. Der FIT- bzw. TCX-Kurs bekommt Start und Ziel als
  Kurspunkte. Es gibt keine erfundenen Zeitstempel bzw. Geschwindigkeiten, außer wenn ein Format sie zwingend verlangt; dann
  eine feste, neutrale Geschwindigkeit, die im Code dokumentiert ist.
- AK3: **Erzeugung**: Der Server erzeugt die Dateien aus der gespeicherten GPX-Strecke bei der ersten Anfrage und legt sie
  neben die GPX-Datei. Ändert sich die Strecke, fallen die abgeleiteten Dateien weg.
- AK4: **Teilen**: Auf dem Smartphone öffnet „Herunterladen als …“ das Teilen-Menü, wie bisher bei GPX. Der Dateiname ist
  `<Streckenname>.<gpx|fit|tcx>`, bereinigt um Zeichen, die Dateisysteme nicht mögen.
- AK5: **Kompatibilität**: Die erzeugten FIT-Kurse werden in der Umsetzung mit dem offiziellen FIT-SDK-Prüfwerkzeug
  validiert und auf mindestens einem Garmin- und einem Wahoo-Gerät importiert, bevor die Funktion in die App kommt.

---

## Teil B – Trainingseinheiten

### Überblick

Eine **Trainingseinheit** ist der geplante Ablauf eines Trainings, etwa so:

```
Rad · 75 min · Schwelle
Einfahren       15 min   50–65 %
4×  Belastung    8 min   95–100 %
    Pause        4 min   55 %
Ausfahren       12 min   50 %
```

Sie hängt an einem Event, gilt dann für alle Termine, oder an einem einzelnen Termin und ersetzt dort die des Events, genau
wie Strecken. Pro Termin gibt es **höchstens eine** Einheit. Mehrere Varianten (z. B. „Gruppe A / Gruppe B“) stehen als
Abschnitte in derselben Einheit.

```
┌ Termin: Radtraining · Do., 23. Okt. 2026 · 18:30 Uhr ─────────┐
│ …                                                             │
│ Trainingseinheit                                  Rad · 75 min│
│ ▁▁▂▂▅▅▅█████▃▃█████▃▃█████▃▃█████▃▃▂▂▁▁                       │
│ Einfahren 15 min · 4× 8 min 95–100 % / 4 min · Ausfahren      │
│ [Herunterladen als …]  [Text anzeigen]                        │
└───────────────────────────────────────────────────────────────┘
```

### F-EVT-14: Trainingseinheit am Termin

Als Trainer:in hinterlege ich, was im Training passiert, damit alle sich vorbereiten und die Einheit auf ihr Gerät laden
können.

- AK1: **Wer**: Anlegen, ändern und entfernen darf, wer den Termin bzw. das Event bearbeiten darf (SPEC.md § 4.3). Sehen
  dürfen alle, die den Termin sehen. Es gibt keine neuen Rechte, nur die vorhandenen an den drei Stellen (authz, RLS,
  Sync-Regeln).
- AK2: **Inhalt** (Modell siehe § B.1):
  - Sportart: Rad, Lauf, Schwimmen oder Sonstiges, etwa Kraft oder Athletik;
  - optional ein Titel, z. B. „Schwelle“;
  - Abschnitte mit Dauer bzw. Distanz, Ziel und Notiz;
  - Wiederholungsblöcke.
- AK3: **Anzeige im Termin**:
  - **Rad, Lauf**: Balkengrafik der Intensität über die Zeit. Ist die Dauer nur als Distanz bekannt, über die Distanz.
  - **Schwimmen**: Liste der Sets (F-EVT-16).
  - Darunter die Kurzfassung (Text, F-EVT-15) sowie Gesamtdauer bzw. Gesamtdistanz.
  - Abschnitte mit Notiz zeigen sie beim Antippen.
- AK4: **In Listen**: In Kalender und Terminliste steht bei Terminen mit Einheit ein Badge wie bei Strecken, z. B.
  „Rad · 75 min“ oder „Schwimmen · 2.400 m“.
- AK5: **Serien**: Eine Einheit am Event gilt für alle Termine. „Für diesen Termin ändern“ legt eine Kopie am Termin an; „Für
  alle ändern“ ändert die am Event. Termine mit eigener Einheit bleiben davon unberührt, wie bei Strecken.
- AK6: **Eigene Werte (nur auf dem Gerät)**:
  - Unter Profil › Trainingswerte kann ich FTP, Schwellenpace (Lauf, /km), Schwimm-Schwellenpace (/100 m) und maximale
    Herzfrequenz eintragen.
  - Die Werte bleiben auf dem Gerät, werden nicht synchronisiert und nicht an den Server geschickt; das sagt die App dort
    auch.
  - Sind sie gesetzt, zeigt die Einheit zusätzlich absolute Werte („95–100 % · 238–250 W“), und Exporte, die absolute Werte
    brauchen (ERG, F-EVT-17), nutzen sie.
- AK7: **Benachrichtigung**:
  - Bei neuer oder geänderter Einheit gibt es eine Mitteilung „Trainingseinheit hinzugefügt bzw. geändert“ an alle mit
    Zusage, wie bei Strecken (Push nur, wenn der Termin in weniger als 24 Stunden beginnt).
  - Tippfehler-Korrekturen innerhalb von 10 Minuten lösen keine zweite Mitteilung aus.
- AK8: **Modul**:
  - Neuer Modulschalter `workouts` („Trainingseinheiten“) in `club_config.MODULES`, standardmäßig **an**.
  - Ist er aus, verschwinden Anzeige, Badge und Bearbeiten; gespeicherte Einheiten bleiben erhalten.
  - Das Modul braucht keinen Object Storage (anders als Anhänge und Strecken).
- AK9: **Grenzen**:
  - höchstens 200 Abschnitte nach dem Ausrollen der Wiederholungen;
  - Wiederholungen höchstens zwei Ebenen tief;
  - 16 KB im gespeicherten Format;
  - Notizen je Abschnitt höchstens 200 Zeichen.
- AK10: **Datenschutz**: Die Einheit enthält keine personenbezogenen Daten außer Autor:in und Änderungszeit, wie andere
  Termindaten. Sie wird mit dem Termin gelöscht.

### F-EVT-15: Eingabe als Text

Als Trainer:in schreibe ich die Einheit so schnell auf, wie ich sie auf ein Whiteboard schreiben würde.

- AK1: **Editor**:
  - ein Textfeld mit Live-Vorschau (Grafik bzw. Liste und Gesamtdauer);
  - Fehler werden in der Zeile markiert, mit verständlichem Hinweis („Zeile 3: Dauer fehlt, z. B. ‚8 min‘“);
  - dazu ein Spickzettel mit Beispielen.
- AK2: **Schreibweise** (Beispiele; die vollständige Grammatik legt die Umsetzung mit Testfällen fest):

  ```
  Rad: Schwelle
  Einfahren
  - 15 min 50-65%
  4x
  - 8 min 95-100%
  - 4 min 55%
  Ausfahren
  - 12 min 50%
  ```

  ```
  Lauf: Bahn
  - 2 km locker Z2
  6x
  - 400 m 3:40-3:50/km
  - 90 s Trabpause
  - 10 min auslaufen RPE 3
  ```

  - **Dauer**: `s`, `min`, `h` oder `1:30` (mm:ss); Distanz `m`, `km`. Ohne Dauer heißt ein Abschnitt „bis Taste“
    (offen, z. B. `- bis Taste locker`).
  - **Ziele**:
    - `%` = % FTP (Rad) bzw. % Schwellenpace (Lauf);
    - `Z1`…`Z5` = Zone (Herzfrequenz, außer anders angegeben);
    - `3:40/km` bzw. `1:45/100m` = Pace;
    - `RPE 1–10`;
    - `90rpm` = Trittfrequenz;
    - Bereiche mit `-`.
  - **Blöcke**:
    - `4x` am Zeilenanfang wiederholt die folgenden eingerückten bzw. mit `-` beginnenden Zeilen bis zur nächsten
      Überschrift oder Leerzeile;
    - eine Zeile ohne `-` ist eine Abschnittsüberschrift (Einfahren, Hauptteil …);
    - Schlüsselwörter wie Einfahren, Einlaufen, Ausfahren, Auslaufen, Pause und locker setzen die Art des Abschnitts
      (Aufwärmen, Belastung, Pause, Abwärmen).
  - **Notiz**: Text nach den erkannten Angaben bleibt als Notiz am Abschnitt („- 8 min 95% sitzend, hohe Kadenz“).
- AK3: **Gleiches Ergebnis auf Gerät und Server**:
  - Der Parser läuft in der App (Vorschau, offline) und auf dem Server (Prüfung beim Speichern).
  - Beide nutzen dieselben Testfälle (Text → erwartetes Modell als JSON), die in Vitest und pytest laufen.
  - Gespeichert wird das Modell und der Text, wie ihn die Person geschrieben hat. Der Text wird beim nächsten Bearbeiten
    wieder angezeigt.
- AK4: **Ohne Text**: Importierte Einheiten (F-EVT-18) erzeugen einen Text aus dem Modell, damit sie genauso bearbeitet
  werden können.

### F-EVT-16: Schwimm-Sets

Als Trainer:in einer Schwimmgruppe schreibe ich die Sets auf und drucke sie für den Beckenrand aus.

- AK1: **Schreibweise** (zusätzlich zu F-EVT-15):

  ```
  Schwimmen: Ausdauer
  Einschwimmen
  - 400 locker
  - 4x50 Beine mit Brett P:15
  Hauptteil
  - 4x200 Kraul @3:20
  - 8x50 Lagen @1:00
  - 100 locker
  Ausschwimmen
  - 200 Wahl
  ```

  - Distanzen ohne Einheit gelten bei Schwimmen als Meter.
  - `4x200` heißt 4 Wiederholungen zu je 200 m.
  - `@3:20` ist die Abgangszeit, `P:15` die Pause in Sekunden.
  - **Lagen bzw. Übungen**: Kraul, Rücken, Brust, Delfin, Lagen, Wahl, Beine, Arme, Technik.
  - **Material**: Brett, Pullbuoy, Paddles, Flossen, Schnorchel.
  - Pace als `1:45/100m`.
- AK2: **Anzeige**:
  - eine Liste der Sets mit Gesamtmetern je Abschnitt und gesamt („2.400 m“);
  - die geschätzte Dauer, sofern Abgangszeiten angegeben sind;
  - nur im Hauptteil die Umrechnung in Bahnen, wenn der Ort eine Bahnlänge hat (25/50 m, Feld am Ort, optional).
- AK3: **Druckansicht**:
  - „Drucken bzw. PDF“ erzeugt eine A4-Seite (hochkant, große Schrift, kontrastreich) mit Termin, Ort, Sets und
    Gesamtmetern;
  - im Web über die Druckfunktion des Browsers, in der App über das System-Druckmenü;
  - funktioniert offline.
- AK4: **Laminierfreundlich**: Optional „kompakt“ mit zwei Einheiten auf einer Seite, z. B. für die ganze Woche.

### F-EVT-17: Export

Als Mitglied lade ich die Einheit auf mein Gerät oder in meine Trainings-App.

- AK1: **Formate**: Je nach Sportart bietet „Herunterladen als …“ an:

  | Format | Rad | Lauf | Schwimmen | Wofür |
  |---|---|---|---|---|
  | **FIT-Workout** | ✓ | ✓ | ✓ | Garmin, Wahoo, COROS und andere Geräte bzw. Apps, die FIT-Workouts importieren |
  | **ZWO** | ✓ | ✓ | – | Zwift und kompatible Apps |
  | **MRC** (relativ, % FTP) | ✓ | – | – | Rollentrainer-Software |
  | **ERG** (absolut, Watt) | ✓ | – | – | nur wenn eigene FTP gesetzt ist (F-EVT-14 AK6) |
  | **Text** | ✓ | ✓ | ✓ | Kopieren, Weiterleiten |
  | **Druck bzw. PDF** | ✓ | ✓ | ✓ | F-EVT-16 AK3, für alle Sportarten |

- AK2: **Auf dem Gerät erzeugt**: Exporte entstehen in der App aus der synchronisierten Einheit, auch offline. Der Server ist
  nicht beteiligt. Die App teilt die Datei über das Teilen-Menü bzw. lädt sie im Web herunter.
- AK3: **Abbildung**: Was ein Format nicht kann, geht nicht verloren, sondern wird bestmöglich abgebildet und benannt:
  - Ziele, die das Format nicht kennt (z. B. RPE in FIT), werden zum offenen Ziel. Die Angabe steht als Abschnittsname bzw.
    Notiz („RPE 6“).
  - Distanzabschnitte in ZWO bzw. MRC, die nur Zeit kennen, werden mit der eigenen Schwellenpace umgerechnet, falls gesetzt;
    sonst bietet die App das Format für diese Einheit nicht an.
  - Pace-Bereiche werden im FIT-Workout als Geschwindigkeitsziel geschrieben.
  - Die Abbildung je Format steht als Tabelle in der Umsetzung und wird mit Testfällen geprüft.
- AK4: **Prüfung**: FIT-Workouts werden mit dem FIT-SDK-Prüfwerkzeug validiert und auf mindestens einem Garmin-Gerät
  getestet. ZWO-Dateien werden in Zwift geöffnet. Das geschieht vor der Freigabe und dann bei Änderungen am Export.
- AK5: **Weg aufs Gerät** (ehrlich in der Hilfe beschreiben):
  - Je nach Hersteller führt der Weg über die Hersteller-App, über USB (`NewFiles` bei Garmin) oder über eine Drittanbieter-App.
  - Die App-Hilfe nennt die gängigen Wege, ohne Gewähr.

### F-EVT-18: Import

Als Trainer:in übernehme ich vorhandene Einheiten, statt sie neu zu tippen.

- AK1: **Formate**:
  - **ZWO** (Zwift, XML): `Warmup`, `Cooldown`, `SteadyState`, `IntervalsT`, `Ramp`, `FreeRide`, `MaxEffort`, `textevent`
    (wird zur Notiz). Rad und Lauf.
  - **FIT-Workout**: Nachrichten `workout` und `workout_step`, mit Wiederholungen (`repeat_until_steps_cmplt`),
    Dauer (Zeit, Distanz, offen) und Zielen (Leistung, Herzfrequenz, Geschwindigkeit, Trittfrequenz, offen). Schwimm-Workouts
    mit Lage und Abschnittslänge.
  - **MRC** (relativ, % FTP) und **ERG** (absolut, Watt):
    - Abschnitte aus den Kurvendaten;
    - Rampen bleiben Rampen;
    - ERG wird mit einer beim Import abgefragten Bezugs-FTP in % umgerechnet, weil der Server keine absoluten Watt einer
      Person speichert.
  - **Text** in der Schreibweise aus F-EVT-15, zum Einfügen aus der Zwischenablage.
- AK2: **Ablauf**:
  - Datei wählen bzw. Text einfügen;
  - Vorschau mit dem erkannten Ablauf und Hinweisen auf Nicht-Übernommenes;
  - danach öffnet sich der Editor mit dem erzeugten Text (F-EVT-15 AK4);
  - gespeichert wird erst dort.
- AK3: **Wo geparst wird**:
  - Text, ZWO und MRC/ERG in der App, damit es offline geht.
  - FIT-Workouts auf dem Server über einen Endpunkt, der die Datei liest, das Modell zurückgibt und **nichts speichert**.
    Für ihn gelten dieselben Schutzmaßnahmen wie für FIT-Strecken (F-EVT-12 AK7).
  - Ist der FIT-Leser auch in der App sicher und klein machbar, darf die Umsetzung ihn dort nutzen. Die Testfälle bleiben
    dieselben.
- AK4: **Grenzen und Fehler**:
  - Dateien bis 1 MB; die Grenzen aus F-EVT-14 AK9 gelten.
  - Unbekannte Elemente werden übersprungen und in der Vorschau aufgeführt („3 Textereignisse übernommen, 1 unbekanntes
    Element übersprungen“).
  - Ungültige Dateien: „Datei konnte nicht gelesen werden“ mit dem Grund in Alltagssprache.
  - XML (ZWO) ohne DTD, Entitäten und externe Verweise; sonst abgelehnt.
- AK5: **Kein Personenbezug**: Name und Beschreibung aus der Datei werden übernommen, Autor- und Geräteangaben nicht.

---

## B.1 Datenmodell (Vorschlag)

Die Einheit wird als JSON in einer neuen Tabelle `workout` gespeichert und über die Sync-Regeln des Termins verteilt. Die
Bucket-Spalten (`aud_*`) werden wie bei `route` per Trigger vom Besitzer übernommen.

```
workout
  id            uuid
  owner_type    'event' | 'occurrence'
  owner_id      uuid
  sport         'bike' | 'run' | 'swim' | 'other'
  title         text NULL
  source_text   text         -- wie geschrieben bzw. aus dem Import erzeugt
  model         jsonb        -- siehe unten, ≤ 16 KB
  total_s       int NULL     -- berechnet, für Badge und Sortierung
  total_m       int NULL
  updated_by    uuid, updated_at timestamptz
  aud_*         …            -- wie route
  UNIQUE (owner_type, owner_id)
```

```json
{
  "v": 1,
  "sport": "bike",
  "steps": [
    {"section": "Einfahren"},
    {"kind": "warmup", "dur": {"s": 900}, "target": {"type": "ftp_pct", "lo": 50, "hi": 65}},
    {"repeat": 4, "steps": [
      {"kind": "work", "dur": {"s": 480}, "target": {"type": "ftp_pct", "lo": 95, "hi": 100}},
      {"kind": "rest", "dur": {"s": 240}, "target": {"type": "ftp_pct", "lo": 55, "hi": 55}}
    ]},
    {"kind": "cooldown", "dur": {"s": 720}, "target": {"type": "ftp_pct", "lo": 50, "hi": 50}, "note": "locker"}
  ]
}
```

- **`dur`**: `{"s": …}`, `{"m": …}` oder `{"open": true}`.
- **`target.type`**:
  - `ftp_pct`;
  - `threshold_pace_pct`;
  - `pace_s_per_km`;
  - `pace_s_per_100m`;
  - `hr_zone`;
  - `hr_max_pct`;
  - `rpe`;
  - `cadence`;
  - `none`.
- **Schwimmen**: zusätzlich `stroke`, `equipment[]`, `send_off_s` und `rest_s` je Abschnitt.
- **Commands**: `workout.set` (anlegen bzw. ersetzen, idempotent über die ID) und `workout.delete`. Sie laufen offline über
  die Warteschlange wie andere Termin-Commands. Der Server prüft Rechte, Grenzen und parst `source_text` erneut. Er
  speichert sein Ergebnis, sodass Gerät und Server nicht auseinanderlaufen.
- **Modul**: Modulschalter `workouts`, mit Commands `workout.` in `MODULE_COMMANDS`.

## B.2 Bedienung (Skizze)

```
┌ Trainingseinheit bearbeiten ──────────────────────────────┐
│ Sportart  [Rad ▾]     Titel [Schwelle            ]        │
│ ┌───────────────────────────────────────────────────────┐ │
│ │Einfahren                                              │ │
│ │- 15 min 50-65%                                        │ │
│ │4x                                                     │ │
│ │- 8 min 95-100%                                        │ │
│ │- 4 min 55%                                            │ │
│ │Ausfahren                                              │ │
│ │- 12 min 50%                                           │ │
│ └───────────────────────────────────────────────────────┘ │
│ Vorschau  ▁▂▅▅█████▃▃█████▃▃█████▃▃█████▃▃▂▁   75 min     │
│ [? Schreibweise]   [Importieren …]                        │
│                       [Für diesen Termin] [Für alle Termine]│
└───────────────────────────────────────────────────────────┘
```

---

## C. Umsetzung (Vorschlag)

| Paket | Inhalt | Abhängigkeit |
|---|---|---|
| S1 | F-EVT-12 TCX und F-EVT-13 TCX/GPX-Download | — |
| S2 | F-EVT-12 FIT lesen (Parser, Fuzzing, ggf. eigener Dienst) | — |
| S3 | F-EVT-13 FIT-Kurs schreiben (eigener schmaler Encoder oder Bibliothek), Gerätetest | S2 für gemeinsame FIT-Grundlagen |
| T1 | F-EVT-14 Modell, Tabelle, Commands, Rechte, Sync, Modulschalter, Anzeige, Badge | — |
| T2 | F-EVT-15 Parser (App und Server, gemeinsame Testfälle), Editor | T1 |
| T3 | F-EVT-16 Schwimm-Sets, Druckansicht | T2 |
| T4 | F-EVT-17 Export FIT-Workout, ZWO, MRC/ERG, Text | T2, S3 (FIT-Encoder) |
| T5 | F-EVT-18 Import ZWO, MRC/ERG, Text (App) und FIT (Server-Endpunkt) | T2, S2 (FIT-Leser) |

Reihenfolge: S1 → S2 → S3 parallel zu T1 → T2 → T3 → T4 → T5.

- **E2E**:
  - neue Spec für Strecken aus FIT und TCX;
  - neue Spec für Trainingseinheiten: Anlegen per Text, Anzeige, Serie gegen Termin, Export, Import, Modul aus.
- **Testdateien**: nur selbst erzeugte oder frei lizenzierte FIT-, TCX-, ZWO- und MRC-Dateien mit fiktiven Strecken. Keine
  Aufzeichnungen echter Personen.

## D. Offene Fragen

1. **Bibliotheken für FIT** (lesen und schreiben):
   - fremde Bibliothek (Lizenz mit AGPL-3.0 vereinbar? Pflege?) oder ein eigener schmaler Leser bzw. Encoder für die wenigen
     benötigten Nachrichten;
   - das FIT-Format ist im FIT SDK öffentlich beschrieben.
2. **Eigener Dienst** für den FIT-Leser (wie `pdfrender`) oder im Worker? Abhängig von Frage 1.
3. **Modul `workouts` standardmäßig an?** Vorschlag: an, weil die meisten Vereine Sportvereine sind und das Modul ohne Inhalt
   nichts anzeigt.
4. **Mehrere Einheiten pro Termin** (z. B. Leistungsgruppen) als eigene Einheiten statt als Abschnitte? Vorschlag v1:
   eine Einheit, Varianten als Abschnitte.
5. **Bahnlänge am Ort** (F-EVT-16 AK2) als neues optionales Feld an vereinseigenen Orten?
