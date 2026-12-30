# Rezepte

Kurze Lösungen für häufige Aufgaben. Jedes Rezept enthält vollständige Dateien und nennt die Vorlage, auf der es aufbaut. Alle Dateien
hier prüft ein Test gegen einen laufenden Server; die Seiten laufen dabei in einem echten Browser.

**So benutzt du ein Rezept mit Seiten:** Kopiere die genannte Vorlage aus [`plugins/vorlagen`](../../../plugins/vorlagen), ersetze die
Dateien aus dem Rezept und packe den Ordner:

```sh
cp -R plugins/vorlagen/web-app ~/mein-plugin
# Dateien aus dem Rezept in ~/mein-plugin/ speichern
python3 scripts/plugin.py pack ~/mein-plugin
```

Hochladen und freigeben zeigen die [Schnellstarts](../schnellstart/README.md). `id`, Name und Herausgeber im Manifest passt du an.

Jedes Feld, jede Methode und jede Grenze zum Nachschlagen: [Referenz](../referenz/README.md).

| Rezept | Braucht einen Dienst |
|---|---|
| [Umfrage mit Auswertung für ausgewählte Rollen](umfrage-auswertung.md) | nein |
| [Formular und Liste ohne Programmieren](formular-ohne-code.md) | nein |
| [Liste mit Bearbeiten](liste-bearbeiten.md) | nein |
| [Belege mit Foto einreichen](belege-mit-foto.md) | nein |
| [Anfragen von außen, ohne Konto](anfragen-von-aussen.md) | nein |
| [Buchen mit Belegung](buchen-mit-belegung.md) | nein |
| [Namen anzeigen](namen-anzeigen.md) | nein |
| [Abstimmung „Mitglied des Jahres“](abstimmung.md) | nein |
| [Termine anzeigen](termine-anzeigen.md) | nein |
| [Nur für bestimmte Vereinsrollen](nur-fuer-rollen.md) | nein |
| [Plan als PDF ablegen](plan-als-pdf.md) | nein |
| [Karte in der App](karte-startseite.md) | ein Skript genügt |
| [Benachrichtigung senden](benachrichtigung-senden.md) | ein Skript genügt |
| [Mitglieder aus einem anderen Programm liefern](mitglieder-liefern.md) | ein Skript genügt |
| [Der Dienst reagiert auf Zusagen](auf-zusagen-reagieren.md) | ja, öffentlich erreichbar |
| [Anonymer Kummerkasten](kummerkasten.md) | ja, öffentlich erreichbar |
| [Daten bei Widerruf und Austritt löschen](daten-loeschen.md) | je nachdem |
| [Update mit neuen Rechten](update-neue-rechte.md) | – |
| [Sammlungsschema ändern](schema-aendern.md) | – |
