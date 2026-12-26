# Formular und Liste ohne Programmieren

Am Termin steht ein kleines Formular „Ich bringe etwas mit“ und darunter, was schon da ist. Dafür genügt das Manifest: keine Seite, kein
Dienst. Die App zeigt beides selbst, auf allen Geräten und auch ohne Netz. Wer offline etwas einträgt, schickt es ab, sobald wieder
Verbindung da ist.

**Vorlage:** keine, das Plugin besteht aus dieser einen Datei.

```json clubforge-plugin.json
{
  "manifest": 1,
  "id": "mitbringliste",
  "version": "1.0.0",
  "min_clubforge": "0.8.7",
  "name": { "de": "Mitbringliste", "en": "Bring list" },
  "description": { "de": "Wer bringt was zum Termin mit?", "en": "Who brings what to the event?" },
  "publisher": { "name": "Beispielverein" },
  "collections": {
    "mitgebracht": {
      "owner": "occurrence",
      "sync": true,
      "read": ["viewers"],
      "write": ["author"],
      "schema": {
        "type": "object",
        "required": ["was", "portionen"],
        "properties": {
          "was": { "type": "string", "minLength": 1, "maxLength": 80 },
          "portionen": { "type": "integer", "minimum": 1, "maximum": 100 },
          "art": { "type": "string", "enum": ["kuchen", "herzhaft", "getraenk"] },
          "vegan": { "type": "boolean" }
        }
      }
    }
  },
  "blocks": [
    {
      "id": "eintragen",
      "type": "ui.form",
      "title": { "de": "Ich bringe etwas mit", "en": "I'm bringing something" },
      "collection": "mitgebracht",
      "submit": { "de": "Eintragen", "en": "Add" },
      "fields": [
        { "field": "was", "label": { "de": "Was?", "en": "What?" }, "kind": "text" },
        { "field": "portionen", "label": { "de": "Portionen", "en": "Servings" }, "kind": "number" },
        {
          "field": "art",
          "label": { "de": "Art", "en": "Kind" },
          "kind": "select",
          "options": [
            { "value": "kuchen", "label": { "de": "Kuchen", "en": "Cake" } },
            { "value": "herzhaft", "label": { "de": "Herzhaft", "en": "Savoury" } },
            { "value": "getraenk", "label": { "de": "Getränk", "en": "Drink" } }
          ]
        },
        { "field": "vegan", "label": { "de": "Vegan", "en": "Vegan" }, "kind": "boolean" }
      ]
    },
    {
      "id": "liste",
      "type": "ui.table",
      "title": { "de": "Das gibt es schon", "en": "Already on the list" },
      "collection": "mitgebracht",
      "columns": [
        { "field": "was", "label": { "de": "Was", "en": "What" } },
        { "field": "portionen", "label": { "de": "Portionen", "en": "Servings" } },
        { "field": "art", "label": { "de": "Art", "en": "Kind" } }
      ]
    }
  ],
  "pages": [{ "id": "alle", "title": { "de": "Alle Mitbringlisten", "en": "All bring lists" }, "kind": "blocks", "blocks": ["liste"] }],
  "slots": [
    { "slot": "event.section", "block": "eintragen" },
    { "slot": "event.section", "block": "liste" },
    { "slot": "nav.more", "page": "alle", "icon": "list" }
  ]
}
```

## Ausprobieren

1. Lade die Datei unter **Verwaltung › Plugins** hoch und gib sie frei, für den ganzen Verein oder nur für einzelne Gruppen.
2. Öffne einen Termin. **Erwartet:** Weiter unten stehen das Formular und die Liste.
3. Trage etwas ein. **Erwartet:** Es steht sofort in der Liste, auch auf den Geräten der anderen. Eigene Einträge kannst du dort löschen.
4. Schalte das Netz ab und trage noch etwas ein. **Erwartet:** Die App sagt, dass sie es später schickt.

## Gut zu wissen

- **Nichts Vertrauliches:** Mit `sync: true` liegt alles auf den Geräten aller, die den Termin sehen. Für Vertrauliches nimmst du `sync: false`; dann
  geht das Formular nur mit Verbindung.
- **Der Name steht nicht dabei.** Die Liste zeigt nur, was im Formular steht. Soll man sehen, wer etwas bringt, nimm ein Feld mit `"kind": "member"`.
- An privaten Terminen erscheint nichts, und das Formular sieht nur, wer dort schreiben darf.
- Reicht dir das nicht, etwa weil du rechnen oder Einträge ändern willst, nimm eine eigene Seite: [Liste mit Bearbeiten](liste-bearbeiten.md).

Felder und Stellen zum Nachschlagen: [Stellen und Blöcke](../referenz/stellen-und-bloecke.md#blöcke-im-manifest).
