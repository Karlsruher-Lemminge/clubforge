# Schnellstart Formular

Du baust eine Rückmeldung zum Sommerfest: Mitglieder füllen ein Formular aus, das Festteam sieht die Antworten. Code schreibst du keinen.

**Dauer:** etwa 15 Minuten. **Vorher:** [Integrationen einschalten](README.md#einmal-vorbereiten-integrationen-einschalten).

## 1. Vorlage kopieren

Im Ordner dieses Repos:

```sh
cp -R plugins/vorlagen/formular ~/mein-formular
```

**Erwartet:** In `mein-formular` in deinem Benutzerordner liegen unter anderem `clubforge-plugin.json` (das Manifest) und `formular.json` (die Fragen).

## 2. Anpassen

Für den ersten Durchgang kannst du alles lassen, wie es ist. Willst du eine Frage ändern, dann an **zwei** Stellen:

| Datei | Was dort steht |
|---|---|
| `formular.json` | was Menschen lesen: `label`, Art des Feldes (`kind`), Auswahl (`options`), Pflichtfelder (`required`) |
| `clubforge-plugin.json`, unter `collections` › `antworten` › `schema` | was der Server annimmt: dieselben Feldnamen und Werte |

Diese Arten von Feldern gibt es:

| `kind` | Eintrag im `schema` |
|---|---|
| `text`, `multiline` | `{ "type": "string", "maxLength": 500 }` |
| `number` | `{ "type": "integer", "minimum": 0, "maximum": 100 }` |
| `date` | `{ "type": "string", "format": "date" }` |
| `select` | `{ "type": "string", "enum": ["ja", "nein"] }`, dieselben Werte wie `value` in `options` |
| `boolean` | `{ "type": "boolean" }`, nie Pflicht |

Fehlt ein Feld im Schema, antwortet das Formular später mit `invalid_record`.

## 3. Packen

Vorher kannst du die Seiten ohne Testverein ansehen: `python3 scripts/plugin.py serve ~/mein-formular` zeigt sie [im Browser](../referenz/bruecke.md#ohne-testverein-ausprobieren). Das ist ein Nachbau, endgültig zählt der Testverein.

```sh
python3 scripts/plugin.py pack ~/mein-formular
```

**Erwartet:** `Gepackt: …sommerfest-1.0.0.zip`. Die Datei liegt im aktuellen Ordner. Fehler nennt das Werkzeug mit der Stelle im Manifest. Läuft auf deinem Rechner kein Docker, hänge
`--quick` an; dann prüft erst clubforge beim Hochladen alles.

## 4. Hochladen

1. Öffne im Browser **Verwaltung › Plugins**.
2. **Plugin hochladen** und `sommerfest-1.0.0.zip` wählen.

**Erwartet:** „Sommerfest 1.0.0 hochgeladen. Es wartet auf deine Freigabe.“ Darunter steht „Vor der Installation prüfen“.

## 5. Freigeben

1. Lies **Was das Plugin tut**. Dort steht, was gespeichert wird und wer es lesen darf.
2. **Wer darf es nutzen?** bleibt auf **Alle**.
3. Wähle **Im ganzen Verein**. Vorher lässt sich der Knopf unten nicht drücken.
4. Unter **Rollen** bei **Festteam**: Tippe in **Person für „Festteam“ suchen** deinen Namen und wähle dich aus. Ohne diese Zuordnung sieht
   niemand die Antworten, auch kein Vereins-Admin.
5. **Freigeben und aktivieren**.

**Erwartet:** „Sommerfest ist aktiv.“

## 6. Ausprobieren

Lade clubforge neu. Unter **Apps** steht jetzt „Sommerfest“: am großen Bildschirm in der Seitenleiste, am Handy unter **Verein** und unter **Ich › Dein Verein**.

1. Mit dem zweiten Konto: **Apps › Sommerfest**. In der Handy-App tippst du dort auf **Im Browser öffnen**.
2. **Weiter zum Formular**. clubforge fragt „Sommerfest möchte wissen, wer du bist“. **Zustimmen**. Das Plugin bekommt nur eine Kennung, nicht den
   Namen.
3. Ausfüllen und **Antwort speichern**.

**Erwartet:** Kurz erscheint „Sommerfest: Gespeichert“. Lädst du neu, steht deine Antwort wieder da, und du kannst sie ändern.

4. Als Festteam: **Apps › Antworten**

**Erwartet:** Oben die Zählung, etwa „Ja: 1 · Nein: 0 · Weiß ich noch nicht: 0“, darunter eine Tabelle. Beim zweiten Konto fehlt der Eintrag. Öffnet es die Adresse `/plugin/sommerfest/auswertung` trotzdem, liest es
„Diese Seite gibt es nicht, das Plugin ist abgeschaltet oder nicht für dich freigegeben.“

## 7. Mitgliedern den Weg zeigen

Der Menüeintrag kommt aus `slots` im Manifest und ist bei allen da, die die Seite öffnen dürfen. Willst du zusätzlich in einer Neuigkeit darauf hinweisen, verlinke
`https://app.example.org/plugin/sommerfest/start` (mit deiner Adresse).

## Wie weiter?

- Etwas geändert? Erhöhe `version` im Manifest, packe neu, lade es genauso hoch.
- [Umfrage mit Auswertung für ausgewählte Rollen](../rezepte/umfrage-auswertung.md) zeigt ein zweites Formular aus derselben Vorlage.
- Was ein Schema noch kann: [Sammlungen](../referenz/sammlungen.md)
- [Fehlersuche](../fehlersuche.md), wenn etwas nicht so aussieht wie hier.
- Aufräumen: **Verwaltung › Plugins**, auf das Plugin tippen, **Entfernen** und **Samt allen Daten entfernen**.
