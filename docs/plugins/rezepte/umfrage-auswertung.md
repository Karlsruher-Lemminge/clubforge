# Umfrage mit Auswertung für ausgewählte Rollen

**Ergebnis:** Alle Mitglieder füllen ein Formular aus. Die Antworten sieht nur, wer im Plugin eine bestimmte Rolle hat, auch
Vereins-Admins nicht von selbst.

**Grundlage:** [Vorlage `formular`](../../../plugins/vorlagen/formular). Kopiere den Ordner und ersetze zwei Dateien. Code änderst du
nicht. Wie du packst und freigibst, zeigt der [Schnellstart Formular](../schnellstart/formular.md).

Datei `clubforge-plugin.json`:

```json clubforge-plugin.json
{
  "manifest": 1,
  "id": "trainingszeiten",
  "version": "1.0.0",
  "min_clubforge": "0.8.2",
  "name": { "de": "Trainingszeiten" },
  "description": { "de": "Umfrage zu den Trainingszeiten. Deine Antwort sehen nur du und die Sportleitung." },
  "publisher": { "name": "Beispielverein" },
  "roles": [
    { "id": "auswertung", "label": { "de": "Sportleitung" } }
  ],
  "pages": [
    { "id": "start", "title": { "de": "Trainingszeiten" }, "kind": "app", "path": "index.html" },
    { "id": "auswertung", "title": { "de": "Antworten" }, "kind": "app", "path": "auswertung.html" }
  ],
  "slots": [
    { "slot": "nav.more", "page": "auswertung", "visible_to": ["auswertung"] }
  ],
  "collections": {
    "wuensche": {
      "schema": {
        "type": "object",
        "additionalProperties": false,
        "required": ["tag"],
        "properties": {
          "tag": { "type": "string", "enum": ["montag", "mittwoch", "samstag"] },
          "ab": { "type": "string", "format": "date" },
          "wunsch": { "type": "string", "maxLength": 300 }
        }
      },
      "owner": "member",
      "read": ["author", "role:auswertung"],
      "write": ["author"]
    }
  }
}
```

Datei `formular.json`:

```json formular.json
{
  "collection": "wuensche",
  "title": "Wann möchtest du trainieren?",
  "text": "Eine Antwort je Person. Du kannst sie später ändern.",
  "submit": "Antwort speichern",
  "fields": [
    { "field": "tag", "label": "Lieblingstag", "kind": "select", "options": [
      { "value": "montag", "label": "Montag" },
      { "value": "mittwoch", "label": "Mittwoch" },
      { "value": "samstag", "label": "Samstag" }
    ] },
    { "field": "ab", "label": "Ab wann?", "kind": "date" },
    { "field": "wunsch", "label": "Was sollen wir noch wissen?", "kind": "multiline" }
  ],
  "required": ["tag"],
  "count": "tag"
}
```

## So hängt es zusammen

- `read` nennt, wer Antworten lesen darf: wer sie geschrieben hat (`author`) und wer die Rolle `auswertung` hat. Das setzt der
  Server durch, nicht die Seite.
- Der Eintrag unter `slots` mit `visible_to` sorgt dafür, dass andere die Seite „Antworten“ nicht öffnen können. Bei
  der Rolle steht sie unter **Apps**, bei allen anderen nicht.
- Wer zur Rolle gehört, legt ein Vereins-Admin bei der Freigabe unter **Rollen** fest, über Vereinsrollen oder einzelne Personen.
- `count` in `formular.json` nennt das Auswahlfeld, das über der Tabelle gezählt wird.
- In der Tabelle steht kein Name, solange du nicht danach fragst. Brauchst du ihn, nimm wie in der Vorlage ein Feld „Dein Name“ auf. Mehr dazu unter [Namen anzeigen](namen-anzeigen.md).

**Anonym ist das nicht:** Wer das Plugin öffnet und zustimmt, bekommt eine Kennung, und die steht an der Antwort. Für wirklich
namenlose Rückmeldungen nimm den [Kummerkasten](kummerkasten.md).
