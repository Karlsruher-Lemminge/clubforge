# Anfragen von außen

**Ergebnis:** Ein Link für die Website des Vereins. Wer zum Probetraining kommen möchte, füllt dort ein Formular aus, ganz ohne Konto. Die
Rolle „Empfang“ sieht die Anfragen in der App und übernimmt sie oder lehnt sie ab.

**Grundlage:** keine Vorlage. Das Plugin besteht nur aus dem Manifest, du lädst die Datei ohne ZIP hoch.

Datei `clubforge-plugin.json`:

```json clubforge-plugin.json
{
  "manifest": 1,
  "id": "probetraining",
  "version": "1.0.0",
  "min_clubforge": "0.8.6",
  "name": { "de": "Probetraining" },
  "description": { "de": "Anfragen für ein Probetraining über einen öffentlichen Link. Der Empfang prüft jede Anfrage." },
  "publisher": { "name": "Beispielverein" },
  "roles": [
    { "id": "empfang", "label": { "de": "Empfang" } }
  ],
  "collections": {
    "anfragen": {
      "schema": {
        "type": "object",
        "additionalProperties": false,
        "required": ["name", "mail", "sparte"],
        "properties": {
          "name": { "type": "string", "minLength": 2, "maxLength": 80 },
          "mail": { "type": "string", "minLength": 5, "maxLength": 200 },
          "sparte": { "type": "string", "enum": ["schwimmen", "rad", "laufen"] },
          "nachricht": { "type": "string", "maxLength": 1000 }
        }
      },
      "owner": "club",
      "read": ["role:empfang"],
      "write": ["role:empfang"]
    }
  },
  "public_forms": [
    {
      "id": "anfrage",
      "title": { "de": "Probetraining anfragen" },
      "text": { "de": "Wir melden uns per Mail mit einem Termin. Deine Angaben nutzen wir nur dafür." },
      "collection": "anfragen",
      "fields": [
        { "field": "name", "label": { "de": "Dein Name" }, "kind": "text" },
        { "field": "mail", "label": { "de": "Mailadresse" }, "kind": "text" },
        {
          "field": "sparte",
          "label": { "de": "Was interessiert dich?" },
          "kind": "select",
          "options": [
            { "value": "schwimmen", "label": { "de": "Schwimmen" } },
            { "value": "rad", "label": { "de": "Rad" } },
            { "value": "laufen", "label": { "de": "Laufen" } }
          ]
        },
        { "field": "nachricht", "label": { "de": "Möchtest du uns noch etwas sagen?" }, "kind": "multiline" }
      ],
      "submit": { "de": "Anfrage senden" },
      "done": { "de": "Danke! Wir melden uns in den nächsten Tagen." },
      "review": ["empfang"],
      "keep_days": 30
    }
  ]
}
```

## Einrichten

1. Lade die Datei unter **Verwaltung › Plugins** hoch und gib das Plugin frei.
2. Gib mindestens einer Person die Rolle **Empfang**, sonst prüft niemand die Anfragen.
3. Schalte am Plugin unter **Formulare für Leute ohne Konto** das Formular ein, bestätige mit **Formular öffnen** und kopiere den Link auf die Website.
4. Kommt eine Anfrage, bekommt der Empfang eine Benachrichtigung. Er findet sie auch im Menü unter **Einsendungen prüfen**.

Übernommene Anfragen zeigt das Plugin noch nirgends an. Dafür nimmst du eine Seite dazu, wie in [Liste mit Bearbeiten](liste-bearbeiten.md), oder die
Verwaltung lädt die Sammlung als CSV herunter.

Regeln, Grenzen und Datenschutz: [Öffentliche Formulare](../referenz/oeffentlich.md).
