# Sammlungsschema ändern

**Ergebnis:** Eine Sammlung bekommt neue Felder, und die alten Einträge funktionieren weiter.

**Das Wichtigste zuerst:** clubforge prüft nur beim **Schreiben**. Ein neues Schema ändert keinen vorhandenen Datensatz und fragt den
Vereins-Admin nicht. Alte Einträge kommen so zurück, wie sie gespeichert sind.

## Ein Feld dazunehmen

Fassung 1.0.0, `clubforge-plugin.json`:

```json 1/clubforge-plugin.json
{
  "manifest": 1,
  "id": "fahrtenbuch",
  "version": "1.0.0",
  "min_clubforge": "0.8.2",
  "name": { "de": "Fahrtenbuch" },
  "description": { "de": "Fahrten mit dem Vereinsbus." },
  "publisher": { "name": "Beispielverein" },
  "collections": {
    "fahrten": {
      "schema": {
        "type": "object",
        "additionalProperties": false,
        "required": ["ziel"],
        "properties": { "ziel": { "type": "string", "maxLength": 80 } }
      },
      "owner": "club",
      "read": ["viewers"],
      "write": ["author"]
    }
  }
}
```

Fassung 1.1.0 kennt zusätzlich die Kilometer:

```json 2/clubforge-plugin.json
{
  "manifest": 1,
  "id": "fahrtenbuch",
  "version": "1.1.0",
  "min_clubforge": "0.8.2",
  "name": { "de": "Fahrtenbuch" },
  "description": { "de": "Fahrten mit dem Vereinsbus." },
  "publisher": { "name": "Beispielverein" },
  "collections": {
    "fahrten": {
      "schema": {
        "type": "object",
        "additionalProperties": false,
        "required": ["ziel"],
        "properties": {
          "ziel": { "type": "string", "maxLength": 80 },
          "kilometer": { "type": "integer", "minimum": 0, "maximum": 5000 }
        }
      },
      "owner": "club",
      "read": ["viewers"],
      "write": ["author"]
    }
  }
}
```

Nimm das neue Feld **nicht** unter `required` auf und rechne im Code damit, dass es fehlt:

```js
const km = record.data.kilometer ?? 'unbekannt';
```

## Was geht und was nicht

| Änderung | Alte Einträge | Empfehlung |
|---|---|---|
| neues Feld, freiwillig | lesbar und änderbar | einfach machen |
| neues Pflichtfeld | lesbar; ändern geht nur, wenn das Feld dabei ergänzt wird | Seite beim Ändern danach fragen lassen |
| Feld entfernen | das Feld steht weiter in den Daten; beim Ändern muss es weg (`invalid_record`) | nur bekannte Felder zurückschicken |
| Feld umbenennen | wie entfernen plus neu | neues Feld dazunehmen, beim Lesen beide kennen |
| Text kürzer, Auswahl kleiner | lesbar; ändern nur mit passenden Werten | vorher aufräumen |
| [Grenze](../referenz/sammlungen.md#grenzen) dazunehmen oder verschärfen | bleiben, auch über der Grenze; Neues geht erst, wenn wieder Platz ist | vorher aufräumen, falls die Grenze sofort stimmen soll |
| `owner` ändern | **nicht mehr lesbar**, sie bleiben aber gespeichert | neue Sammlung anlegen |
| `sync` von `true` auf `false` | nicht möglich (`sync_fixed`) | neue Sammlung anlegen |

Neue Sammlungen, ein geänderter `owner` und ein größerer Kreis in `read` oder `write` warten auf die Freigabe, siehe
[Update mit neuen Rechten](update-neue-rechte.md). Zurückdrehen ändert ebenfalls keine Daten: Einträge mit dem neuen Feld bleiben lesbar, die
alte Fassung kann sie aber erst speichern, wenn das Feld fehlt.
