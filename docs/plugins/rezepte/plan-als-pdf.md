# Plan als PDF ablegen

**Ergebnis:** Ein Plan aus deinem Plugin liegt als PDF im Ordner des Vereins, immer in derselben Datei und wenige Minuten nach der letzten
Änderung aktuell. Ist clubforge einmal nicht erreichbar, haben alle den letzten Stand.

Du übergibst Text und Tabellen, clubforge baut das PDF mit Logo, Stand und Seitenzahl. Den Ordner wählt ein Vereins-Admin unter
**Verwaltung › Google Drive**. Dein Plugin kennt den Speicher nicht und bekommt keinen Zugang dazu. Ohne Google Drive funktioniert alles bis auf das
Ablegen: Das PDF gibt es dann mit [`documents.read`](../referenz/bruecke.md#documentsread) zum Herunterladen.

**Fassung:** Dokumente gibt es ab clubforge 0.9.2, deshalb steht `min_clubforge` im Beispiel darauf.

**Grundlage:** [Vorlage `web-app`](../../../plugins/vorlagen/web-app). Kopiere den Ordner und ersetze drei Dateien.

Datei `clubforge-plugin.json`:

```json clubforge-plugin.json
{
  "manifest": 1,
  "id": "jahresplan",
  "version": "1.0.0",
  "min_clubforge": "0.9.2",
  "name": { "de": "Jahresplan" },
  "description": { "de": "Veranstaltungen des Jahres sammeln. Der Plan liegt immer aktuell als PDF im Ordner des Vereins." },
  "publisher": { "name": "Beispielverein" },
  "scopes": ["documents:write"],
  "roles": [
    { "id": "planung", "label": { "de": "Planung" } }
  ],
  "pages": [
    { "id": "start", "title": { "de": "Jahresplan" }, "kind": "app", "path": "index.html" }
  ],
  "collections": {
    "veranstaltungen": {
      "schema": {
        "type": "object",
        "additionalProperties": false,
        "required": ["tag", "titel"],
        "properties": {
          "tag": { "type": "string", "format": "date" },
          "titel": { "type": "string", "minLength": 1, "maxLength": 100 }
        }
      },
      "owner": "club",
      "read": ["viewers"],
      "write": ["role:planung"]
    }
  },
  "documents": [
    { "id": "plan", "title": { "de": "Jahresplan" }, "read": ["viewers"], "write": ["role:planung"] }
  ]
}
```

Datei `index.html`:

```html index.html
<!doctype html>
<html lang="de">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Jahresplan</title>
    <link rel="stylesheet" href="style.css">
  </head>
  <body>
    <main>
      <p id="fehler" role="alert"></p>
      <form id="formular">
        <label>Tag <input name="tag" type="date" required></label>
        <label>Veranstaltung <input name="titel" required maxlength="100"></label>
        <button>Eintragen</button>
      </form>
      <ul id="liste"></ul>
      <p id="ablage"></p>
      <button id="pdf" type="button" class="leise">Als PDF speichern</button>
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
const PLAN = { kind: 'plan', key: 'plan' };
const STATES = { waiting: 'wird gleich abgelegt', stored: 'ist abgelegt', failed: 'ließ sich noch nicht ablegen' };
const day = (iso) => new Date(`${iso}T12:00`).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
let bridge;

async function run(action) {
  $('fehler').textContent = '';
  try {
    await action();
  } catch (e) {
    $('fehler').textContent = e.code === 'forbidden' ? 'Das darf nur die Rolle „Planung“.' : `Das hat nicht geklappt (${e.code ?? e.message}).`;
  }
}

/** Immer der ganze Plan. Ist er unverändert, tut clubforge nichts. */
async function hand(records) {
  const rows = records.map((r) => [day(r.data.tag), r.data.titel]);
  const content = { sections: [{ table: { head: ['Tag', 'Veranstaltung'], widths: [1, 4], rows } }] };
  try {
    return await bridge.call('documents.put', { ...PLAN, title: 'Jahresplan', content });
  } catch (e) {
    if (e.code !== 'forbidden') throw e;
    return bridge.call('documents.status', PLAN); // wer nur liest
  }
}

async function load() {
  const { records } = await bridge.call('records.list', { collection: 'veranstaltungen', limit: 100 });
  records.sort((a, b) => a.data.tag.localeCompare(b.data.tag));
  $('liste').replaceChildren(...records.map((r) => Object.assign(document.createElement('li'), { textContent: `${day(r.data.tag)}: ${r.data.titel}` })));
  const { state, folder } = await hand(records);
  $('ablage').textContent = STATES[state] ? `Das PDF ${STATES[state]} (${folder}).` : '';
}

$('formular').addEventListener('submit', (e) => {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(e.target));
  run(async () => {
    await bridge.call('records.put', { collection: 'veranstaltungen', owner: { type: 'club' }, data });
    e.target.reset();
    await load();
  });
});

$('pdf').onclick = () => run(async () => {
  const { data, mime } = await bridge.call('documents.read', PLAN);
  const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([data], { type: mime })), download: 'Jahresplan.pdf' });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
});

run(async () => {
  bridge = await connect();
  await useTheme(bridge);
  await load();
});
```

## Was in `content` steht

```js
const content = {
  headline: 'Zwei Plätze sind noch frei', // das Ergebnis als Satz, steht groß oben
  subtitle: 'Alle Veranstaltungen mit Helfern',
  landscape: true, // Querformat
  sections: [
    { heading: 'Hinweise', text: 'Treffpunkt ist eine Stunde vor Beginn.', items: ['Warnweste mitbringen'] },
    { heading: 'Mai', table: { head: ['Tag', 'Helfer'], widths: [1, 4], rows: [['01.05.2027', [{ person, look: 'full' }, { text: 'frei', look: 'open' }]]] } },
  ],
};
```

## Grenzen

- Ein Abschnitt hat `heading`, `text`, `items` (Aufzählung) und `table`, alles freiwillig. HTML und Bilder gibt es nicht; `<b>` erscheint als Text.
- Ein Feld in `items` und `rows` ist ein Text, `{ person }` oder eine Liste daraus. Nimm für Mitglieder immer `{ person }` mit der Kennung aus
  deinem Plugin: Den Namen setzt clubforge ein, und wer den Verein verlässt und gelöscht wird, verschwindet auch aus dem PDF.
- `look` macht aus einem Feld einen Platz im Plan, mit `{ person, look }` oder `{ text, look }`: `full` ist vergeben (Vereinsfarbe), `light`
  vorläufig (hell), `open` noch frei (orange umrandet). Mehrere in einer Liste stehen untereinander. `headline` und `look` kennt clubforge erst
  nach 0.9.2; ältere Fassungen lehnen sie mit `rejected` ab.
- Höchstens 60 Abschnitte, 12 Spalten, 500 Zeilen je Tabelle, 500 Zeichen je Feld und 300 KB je Dokument, 200 Dokumente je Plugin. Darüber kommt
  `rejected` mit `document_too_large` oder `too_many_documents`.
- Abgelegt wird zehn Minuten nach der letzten Änderung, spätestens nach einer Stunde. `final: true` legt sofort ab und dazu eine zweite Datei mit
  Datum, die sich nicht mehr ändert, etwa für eine freigegebene Aufstellung.
- Wer den Ordner öffnen kann, sieht den Plan, auch ohne dein Plugin nutzen zu dürfen. `access` nennt Gruppen und die Zahl der Personen. Schreib keine
  Telefonnummern hinein, die in clubforge nur wenige sehen.
