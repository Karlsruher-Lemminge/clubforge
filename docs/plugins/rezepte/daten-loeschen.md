# Daten bei Widerruf und Austritt löschen

**Ergebnis:** Wer dem Plugin nicht mehr vertraut oder den Verein verlässt, hinterlässt keine Daten.

## Was clubforge selbst erledigt

| Daten | Widerruf | Austritt | Plugin entfernt |
|---|---|---|---|
| Sammlungen des Plugins in clubforge | bleiben; das Plugin sieht keine Kennung mehr dazu | gelöscht mit der Anonymisierung, 30 Tage nach dem Austritt | sofort gelöscht |
| Was dein **Dienst** gespeichert hat | löschst du | löschst du | löschst du |

Der Widerruf löscht Einträge in Sammlungen also **nicht**. Gib den Leuten deshalb einen Knopf dafür (unten).

## Im Dienst

Diese Ereignisse bekommt jeder Dienst, auch wenn das Manifest sie nicht nennt und selbst dann, wenn das Plugin abgeschaltet ist:

| Ereignis | Was du tust |
|---|---|
| `MemberDeactivated` | nichts mehr für diese Person tun |
| `MemberAnonymized` | alles zu `person` löschen |
| `ConsentRevoked`, `scope` leer und `kind` nicht `actions` | alles zu `person` löschen |
| `ConsentRevoked`, `kind` ist `actions` | die Kennung aus Knöpfen und Formularen nicht mehr benutzen |
| `ConsentRevoked` mit `scope` | nur dieses eine Recht nicht mehr nutzen |
| `ExtensionDeleted` | deine Kopie des Datensatzes `record_id` löschen |
| `PluginUninstalled` | alles löschen und Tokens von vorher nicht mehr annehmen |

Die [Vorlage `dienst`](../../../plugins/vorlagen/dienst/dienst.py) setzt das in `handle()` um. Was leicht schiefgeht:

- **Erst löschen, dann mit 2xx antworten.** Antwortest du vorher und stürzt ab, kommt das Ereignis nicht wieder.
- **Backups und Protokolle** gehören dazu. Halte sie kurz oder lass sie ohne Kennungen.
- Ist dein Dienst nicht erreichbar, versucht es clubforge bei `MemberAnonymized` und `ConsentRevoked` rund sieben Tage. Danach steht in der
  Verwaltung, dass ein Löschhinweis nicht ankam, und jemand muss dich anschreiben.
- **Ein Token gilt nach dem Widerruf noch bis zu fünf Minuten.** Eine offene Seite könnte damit neu speichern, und dafür käme kein zweiter Hinweis. Merke dir deshalb je Kennung
  `occurred_at` des Widerrufs plus fünf Sekunden und nimm Tokens, deren `iat` nicht danach liegt, nicht mehr zum Speichern an. Nach einer Stunde kann der Merker weg.
- **Warum fünf Sekunden?** `occurred_at` ist der Beginn des Widerrufs, wirksam wird er einen Moment später. Ein Token von dazwischen hat noch die alte Zustimmung. Wer
  sofort wieder zustimmt, kann deshalb erst nach fünf Sekunden mit einem neuen Token speichern.
- **Ein verspäteter Widerruf** kann eintreffen, wenn die Person längst wieder zugestimmt hat. Speichere zu jedem Eintrag das `iat` des Tokens und lösche nur, was nicht jünger ist als
  `occurred_at` plus dieselben fünf Sekunden. Vergleiche nicht mit deiner eigenen Uhr: `iat` und `occurred_at` stammen beide von clubforge, deine geht vielleicht anders.
- **Auch nach `PluginUninstalled`** gelten Tokens noch bis zu fünf Minuten. Merke dir den Zeitpunkt (wieder plus fünf Sekunden) für alle Personen. Wer nur löscht, auch die Merker, bekommt aus einer
  offenen Seite sofort wieder Daten, und niemand fordert dich mehr auf, sie zu löschen.
- **Speicherst du das `iat` erst seit einem Update?** Dann ergänze die Spalte beim Start und trag bei alten Einträgen 0 ein. Ohne Wert (`NULL`) fände der Vergleich sie nie, und ein Widerruf
  ließe sie stehen.

Das alles macht die Vorlage in `write_note()`, `forget()`, `forget_everyone()` und `update_database()`.

## Auf der Seite: „Meine Daten löschen“

**Grundlage:** [Vorlage `web-app`](../../../plugins/vorlagen/web-app). Datei `clubforge-plugin.json`:

```json clubforge-plugin.json
{
  "manifest": 1,
  "id": "trikotgroesse",
  "version": "1.0.0",
  "min_clubforge": "0.8.2",
  "name": { "de": "Trikotgröße" },
  "description": { "de": "Merkt sich deine Trikotgröße. Löschen kannst du sie jederzeit selbst." },
  "publisher": { "name": "Beispielverein" },
  "pages": [
    { "id": "start", "title": { "de": "Trikotgröße" }, "kind": "app", "path": "index.html" }
  ],
  "collections": {
    "groessen": {
      "schema": {
        "type": "object",
        "additionalProperties": false,
        "required": ["groesse"],
        "properties": { "groesse": { "type": "string", "enum": ["S", "M", "L", "XL"] } }
      },
      "owner": "member",
      "read": ["author"],
      "write": ["author"]
    }
  }
}
```

Datei `index.html`:

```html index.html
<!doctype html>
<html lang="de">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Trikotgröße</title>
    <link rel="stylesheet" href="style.css">
  </head>
  <body>
    <main>
      <p id="meldung" role="status"></p>
      <button id="eintragen" hidden>Größe M eintragen</button>
      <button id="loeschen" class="leise" hidden>Meine Daten löschen</button>
    </main>
    <script type="module" src="app.js"></script>
  </body>
</html>
```

Datei `app.js`:

```js app.js
import { connect } from './clubforge-plugin.js';
import { useTheme } from './farben.js';

const collection = 'groessen';
const say = (text) => (document.getElementById('meldung').textContent = text);
const bridge = await connect();
await useTheme(bridge);

function on(id, action) {
  const button = document.getElementById(id);
  button.hidden = false; // erst jetzt hat ein Tipp eine Wirkung
  button.onclick = async () => {
    try {
      await bridge.call('identity.token', {}); // ohne Zustimmung weiß die Seite nicht, was von dieser Person ist
      say(await action());
    } catch (e) {
      say(`Das hat nicht geklappt (${e.code ?? e.message}).`);
    }
  };
}

on('eintragen', async () => {
  await bridge.call('records.put', { collection, owner: { type: 'member' }, data: { groesse: 'M' } });
  return 'Eingetragen.';
});

on('loeschen', async () => {
  let gone = 0;
  for (;;) {
    const { records } = await bridge.call('records.list', { collection, mine: true, limit: 200 });
    if (!records.length) return `Gelöscht: ${gone}`;
    for (const r of records) await bridge.call('records.delete', { collection, id: r.id });
    gone += records.length;
  }
});
```

Eigene Einträge darf jede Person immer löschen, auch wenn sie in `write` nicht mehr vorkommt. Wichtig ist die Reihenfolge: **erst löschen,
dann widerrufen**. Nach dem Widerruf erkennt die Seite die eigenen Einträge nicht mehr.
