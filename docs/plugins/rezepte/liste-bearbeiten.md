# Liste mit Bearbeiten

**Ergebnis:** Alle sehen eine Materialliste. Wer die Rolle „Zeugwart“ hat, legt Einträge an und ändert sie. Ändern zwei gleichzeitig
denselben Eintrag, geht nichts verloren.

**Grundlage:** [Vorlage `web-app`](../../../plugins/vorlagen/web-app). Kopiere den Ordner und ersetze drei Dateien.

Datei `clubforge-plugin.json`:

```json clubforge-plugin.json
{
  "manifest": 1,
  "id": "materialliste",
  "version": "1.0.0",
  "min_clubforge": "0.8.0",
  "name": { "de": "Materialliste" },
  "description": { "de": "Was der Verein an Material hat. Ändern können es nur die Zeugwarte." },
  "publisher": { "name": "Beispielverein" },
  "roles": [
    { "id": "zeugwart", "label": { "de": "Zeugwart" } }
  ],
  "pages": [
    { "id": "start", "title": { "de": "Material" }, "kind": "app", "path": "index.html" },
    { "id": "bearbeiten", "title": { "de": "Material bearbeiten" }, "kind": "app", "path": "index.html" }
  ],
  "slots": [
    { "slot": "nav.more", "page": "bearbeiten", "visible_to": ["zeugwart"] }
  ],
  "collections": {
    "material": {
      "schema": {
        "type": "object",
        "additionalProperties": false,
        "required": ["name", "anzahl"],
        "properties": {
          "name": { "type": "string", "minLength": 1, "maxLength": 80 },
          "anzahl": { "type": "integer", "minimum": 0, "maximum": 10000 }
        }
      },
      "owner": "club",
      "read": ["viewers"],
      "write": ["role:zeugwart"]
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
    <title>Material</title>
    <link rel="stylesheet" href="style.css">
  </head>
  <body>
    <main>
      <p id="fehler" role="alert"></p>
      <form id="formular" hidden>
        <h1 id="titel">Neues Material</h1>
        <label>Name <input name="name" required maxlength="80"></label>
        <label>Anzahl <input name="anzahl" type="number" min="0" max="10000" required></label>
        <button>Speichern</button>
        <button id="abbrechen" class="leise" type="reset">Abbrechen</button>
      </form>
      <ul id="liste"></ul>
    </main>
    <script type="module" src="app.js"></script>
  </body>
</html>
```

Datei `app.js`:

```js app.js
import { connect } from './clubforge-plugin.js';
import { useTheme } from './farben.js';

const $ = (id) => document.getElementById(id);
let bridge;
let editable = false;
let current = null; // der Datensatz, der gerade im Formular steht

async function run(action) {
  $('fehler').textContent = '';
  try {
    await action();
  } catch (e) {
    if (e.code === 'conflict') {
      await load();
      $('fehler').textContent = 'Jemand war schneller. Die Liste ist aktuell, bitte sieh dir den Eintrag noch einmal an.';
    } else $('fehler').textContent = `Das hat nicht geklappt (${e.details?.problem ?? e.code ?? e.message}).`;
  }
}

function edit(record) {
  current = record;
  $('titel').textContent = record ? 'Material ändern' : 'Neues Material';
  $('formular').elements.name.value = record?.data.name ?? '';
  $('formular').elements.anzahl.value = record?.data.anzahl ?? '';
}

function row(record) {
  const li = document.createElement('li');
  li.append(`${record.data.anzahl} × ${record.data.name} `);
  if (!editable) return li;
  const button = (text, action) => {
    const b = Object.assign(document.createElement('button'), { textContent: text, type: 'button', className: 'leise' });
    b.onclick = () => run(action);
    li.append(b);
  };
  button('Ändern', async () => edit(record));
  button('Löschen', async () => {
    await bridge.call('records.delete', { collection: 'material', id: record.id, version: record.version });
    await load();
  });
  return li;
}

async function load() {
  const { records } = await bridge.call('records.list', { collection: 'material', limit: 200 });
  records.sort((a, b) => a.data.name.localeCompare(b.data.name));
  $('liste').replaceChildren(...records.map(row));
  edit(null);
}

$('formular').addEventListener('submit', (e) => {
  e.preventDefault();
  const { name, anzahl } = Object.fromEntries(new FormData(e.target));
  const change = current ? { id: current.id, version: current.version } : {};
  run(async () => {
    await bridge.call('records.put', { collection: 'material', owner: { type: 'club' }, data: { name, anzahl: Number(anzahl) }, ...change });
    await load();
  });
});
$('abbrechen').onclick = () => edit(null);

run(async () => {
  bridge = await connect();
  const context = await useTheme(bridge);
  editable = context.page === 'bearbeiten';
  await load(); // leert das Formular, deshalb erst danach zeigen
  $('formular').hidden = !editable;
});
```

## So hängt es zusammen

- Jeder Datensatz hat eine `version`. Schickst du sie beim Ändern mit und ist der Datensatz inzwischen neuer, antwortet clubforge mit
  `conflict`, statt zu überschreiben.
- Beim Ändern schickst du immer **alle** Felder. Was in `data` fehlt, ist danach weg.
- Zwei Seiten des Manifests dürfen dieselbe Datei nennen. `context.page` sagt, welche geöffnet ist.
- Die Knöpfe zu verstecken, ist nur Anzeige. Dass andere nichts ändern können, steht in `write` und gilt auf dem Server.
- Das Beispiel lädt höchstens 200 Einträge. Für mehr wiederholst du den Aufruf mit `cursor`, wie es `all()` in der
  [Vorlage `formular`](../../../plugins/vorlagen/formular/gemeinsam.js) tut.
- Bei der Freigabe **Im ganzen Verein** wählen, denn die Einträge hängen am Verein (`"owner": "club"`).
