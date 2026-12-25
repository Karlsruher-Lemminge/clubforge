# Rechnungsprüfung

Ein Plugin für Vereine, die Bahnen in Bädern mieten. Die Kasse liest die Rechnung ein und sieht, welche Positionen nicht zu den Terminen in clubforge passen.
Es kommt ohne Dienst aus: eine Seite, zwei Sammlungen, das Recht `events:read`. Alle Beispiele sind erfunden.

## Einrichten

1. `python3 scripts/plugin.py pack plugins/beispiele/rechnungspruefung/plugin -o rechnungspruefung.zip`, dann in clubforge unter Verwaltung › Plugins hochladen und das Recht „Termine lesen“ freigeben. Gib es im ganzen Verein frei, nicht nur für einzelne Gruppen.
2. Gib die Rolle **Kasse** den Personen, die Rechnungen prüfen. Nur sie öffnen die Seite und lesen die abgelegten Prüfungen. Schick ihnen die Adresse `/erweiterung/rechnungspruefung/start`, solange die App keinen Menüpunkt zeigt.
3. Stell das Bundesland ein (für Feiertage) und die erlaubte Abweichung in Minuten (ohne Angabe 5).
4. Leg unter „Zuordnung“ je gemieteter Zeit einen Slot an: Bad, Becken, Wochentag, Zeit, Bahnen, Preis, dazu die Terminreihen. Zwei Reihen in einem Slot sind möglich. Löst eine Reihe eine andere ab, bekommt die alte ein „bis“ und die neue ein „ab“.

**Wer prüft, muss in den Gruppen sein.** Das Plugin sieht nur Termine, die auch die Person an der Kasse in clubforge sieht: die des ganzen Vereins und die ihrer Gruppen, nie die privater Gruppen. Die Rolle Kasse ändert daran nichts. Ist die Kasse nicht in der Schwimmgruppe, fehlen deren Termine. Nimm sie dann in die Gruppe auf. Bis dahin meldet das Plugin für diese Reihe „nicht prüfbar“, nicht „kein Termin“.

**Geänderte Serien:** Ändert jemand eine Serie mit „ab hier alle“, führt clubforge die Termine ab diesem Tag als neue Reihe. Heißt sie wie die alte, weist das Plugin im Ergebnis und unter „Zuordnung“ darauf hin; ein Tipp nimmt sie dazu. Bekam sie zugleich einen anderen Namen, ordnest du sie selbst zu. Eine umbenannte Serie bleibt zugeordnet.

## Eine Rechnung prüfen

Datei wählen (CSV) oder die Tabelle einfügen, auch aus einer PDF kopiert, Spalten und Summe bestätigen, vergleichen. Zeilen, die das Plugin nicht versteht, zeigt es an. PDF- und Excel-Dateien liest es nicht.

| Meldung | Bedeutung |
|---|---|
| Berechnet, aber abgesagt | mit dem Absagegrund aus clubforge |
| Berechnet, aber kein Termin | die Reihe ist zu sehen, an dem Tag steht nichts |
| Neue Reihe mit gleichem Namen | wahrscheinlich eine geteilte Serie, siehe oben; ihre Termine zählen erst nach dem Zuordnen |
| Termin, aber nicht berechnet | an Feiertagen nur ein Hinweis |
| Doppelt berechnet | nicht, wenn die Zeilen einzelne Bahnen oder aufeinanderfolgende Zeiten sind |
| Uhrzeit oder Dauer weicht ab | nur ein Hinweis, wenn die vereinbarte Zeit berechnet ist |
| Preis, Anzahl, Zeile oder Summe falsch | passt die Summe zu 7 oder 19 % Umsatzsteuer, ist es ein Hinweis |
| Feiertag | berechnet und im Kalender: War das Bad offen? |

„Im Kalender“ heißt: eingetragen und nicht abgesagt. Ob jemand da war, weiß clubforge nicht. Wer einen Ausfall nicht absagt, bekommt ihn hier nicht gemeldet.

## Becken und Bahnen

Termine haben dafür kein Feld. Beides steht am Slot. Weicht ein einzelner Termin ab, schreibt es in seinen Ort: „Musterbad, Sportbecken, 3 Bahnen“. Die Zahl vor „Bahnen“ gilt dann an diesem Tag; das Becken im Ort wertet das Plugin nicht aus.

## Was gespeichert wird

Die Rechnung selbst nie. In clubforge liegen die Slots und, wenn du „Ablegen“ drückst, Zeitraum, Summen, Auffälligkeiten (mit Terminnamen und Absagegründen), Haken und Notizen. Eine abgelegte Prüfung wird nicht neu berechnet.
Grenze je Prüfung: 500 Auffälligkeiten oder rund 60 KB. Der Bericht (HTML, zum Drucken) und die CSV entstehen im Browser.

## Für Entwickler:innen

| Datei | Inhalt |
|---|---|
| `plugin/zeit.js`, `einlesen.js`, `pruefen.js`, `bericht.js` | reine Funktionen, ohne Brücke und Seite |
| `plugin/ansicht-*.js`, `gemeinsam.js`, `app.js` | Oberfläche und Brücke |
| `plugin/pdf.js` | Platzhalter, diese Fassung liest keine PDF, siehe unten |
| `test/logik.test.mjs` | Tests der reinen Funktionen |
| `test/bedienung.mjs` | Bedienung in Chrome und WebKit gegen `plugin.py serve`, braucht `playwright-core` (Pfad in `PLAYWRIGHT`) |
| `test/beispiele/` | erfundene Rechnung und Termine |

Ausprobieren mit den erfundenen Terminen, danach die Tests:

```sh
python3 scripts/plugin.py serve plugins/beispiele/rechnungspruefung/plugin --termine plugins/beispiele/rechnungspruefung/test/beispiele/termine.json
node --test plugins/beispiele/rechnungspruefung/test/logik.test.mjs
TEST_BROWSER=chrome node plugins/beispiele/rechnungspruefung/test/bedienung.mjs . 8437   # oder webkit
```

**PDF lesen:** Ersetze `null` in `plugin/pdf.js` durch `async (bytes) => text`, etwa mit [PDF.js](../../../docs/plugins/konzepte.md#abschottung). Lade es erst dort mit `import()`, dann bleibt die Seite klein. Aktualisiere es, wenn es Sicherheitslücken schließt: Es liest fremde Dateien.
