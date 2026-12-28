# Namen anzeigen

**Ergebnis:** In einer Liste steht bei jedem Eintrag, von wem er ist, etwa wer welchen Kuchen mitbringt.

clubforge gibt einer Seite zu jedem Eintrag nur eine Kennung (`author`), keinen Namen, und zu einer Kennung lässt sich auch keiner nachschlagen. Der Name muss also beim Speichern mit in
den Datensatz. Es gibt zwei Wege:

| | Weg 1: Die Person tippt ihn | Weg 2: clubforge nennt ihn |
|---|---|---|
| Recht | keines | `identity:name`, und die Person stimmt zu |
| Name | was jemand eintippt, auch ein Spitzname | der Anzeigename aus clubforge |
| Passt, wenn | es auf den genauen Namen nicht ankommt | Tippfehler stören oder die Leute nichts tippen sollen |

Das Beispiel kann beides: Hat der Verein das freiwillige Recht erteilt, steht der Name schon da, sonst tippt ihn die Person.

**Grundlage:** [Vorlage `web-app`](../../../plugins/vorlagen/web-app). Kopiere den Ordner und ersetze drei Dateien.

Datei `clubforge-plugin.json`:

```json clubforge-plugin.json
{
  "manifest": 1,
  "id": "kuchenliste",
  "version": "1.0.0",
  "min_clubforge": "0.8.2",
  "name": { "de": "Kuchenliste" },
  "description": { "de": "Wer bringt was mit? Alle Mitglieder sehen die Einträge mit Namen." },
  "publisher": { "name": "Beispielverein" },
  "optional_scopes": ["identity:name"],
  "pages": [
    { "id": "start", "title": { "de": "Kuchenliste" }, "kind": "app", "path": "index.html" }
  ],
  "collections": {
    "kuchen": {
      "schema": {
        "type": "object",
        "additionalProperties": false,
        "required": ["kuchen", "name"],
        "properties": {
          "kuchen": { "type": "string", "minLength": 1, "maxLength": 80 },
          "name": { "type": "string", "minLength": 1, "maxLength": 200 }
        }
      },
      "owner": "club",
      "read": ["viewers"],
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
    <title>Kuchenliste</title>
    <link rel="stylesheet" href="style.css">
  </head>
  <body>
    <main>
      <p id="meldung" role="alert"></p>
      <button id="weiter" hidden>Etwas eintragen</button>
      <form id="formular" hidden>
        <label>Was bringst du mit? <input name="kuchen" required maxlength="80"></label>
        <label>Dein Name, für alle sichtbar <input name="name" required maxlength="200"></label>
        <button>Eintragen</button>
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
const collection = 'kuchen';
let bridge;
let key = crypto.randomUUID(); // für den nächsten neuen Eintrag

function message(e) {
  if (e.code === 'consent_denied') return 'Ohne deine Zustimmung geht das nicht.';
  if (e.details?.problem === 'record_key_used') return 'Dein erster Versuch war schon gespeichert und steht in der Liste.';
  return `Das hat nicht geklappt (${e.details?.problem ?? e.code ?? e.message}).`;
}

async function run(action) {
  $('meldung').textContent = '';
  try {
    await action();
  } catch (e) {
    console.error(e);
    $('meldung').textContent = message(e);
  }
}

/** Name aus dem Plugin-Token, leer ohne das Recht `identity:name`. Fragt beim ersten Mal nach der Zustimmung. */
async function ownName() {
  const { token } = await bridge.call('identity.token', {});
  const part = token.split('.')[1].replaceAll('-', '+').replaceAll('_', '/'); // base64url
  const bytes = Uint8Array.from(atob(part), (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes)).name ?? ''; // ohne TextDecoder würden Umlaute zu Zeichensalat
}

async function load() {
  const { records } = await bridge.call('records.list', { collection, limit: 200 });
  $('liste').replaceChildren(
    ...records.map((r) => {
      // Ohne Kennung hat die Person ihre Zustimmung zurückgezogen: Dann zeigen wir auch den Namen nicht mehr
      const li = Object.assign(document.createElement('li'), { textContent: `${r.data.kuchen} (${r.author ? r.data.name : 'ohne Namen'}) ` });
      if (r.mine) {
        const button = Object.assign(document.createElement('button'), { className: 'leise', textContent: 'Löschen' });
        button.onclick = () => run(async () => {
          await bridge.call('records.delete', { collection, id: r.id });
          await load();
        });
        li.append(button);
      }
      return li;
    }),
  );
}

/** Legt an, auch bei einer Wiederholung nur einmal: `key` bleibt, bis gespeichert ist */
async function create(data) {
  const put = (more) => bridge.call('records.put', { collection, owner: { type: 'club' }, data, ...more });
  try {
    await put({ key });
  } catch (e) {
    if (e.code === 'invalid_params') await put({}); // ältere App oder älteres clubforge: kennt `key` noch nicht
    else if (e.details?.problem === 'record_key_used') {
      key = crypto.randomUUID(); // der erste Versuch kam an, danach wurde der Text geändert
      await load();
      throw e;
    } else if (e.details?.problem !== 'record_id_taken') throw e; // `record_id_taken`: ist schon angelegt
  }
  key = crypto.randomUUID();
}

$('weiter').onclick = () => run(async () => {
  const input = $('formular').elements.name;
  input.value = await ownName();
  input.readOnly = input.value !== '';
  $('weiter').hidden = true;
  $('formular').hidden = false;
  await load();
});
$('formular').addEventListener('submit', (e) => {
  e.preventDefault();
  run(async () => {
    const { kuchen, name } = Object.fromEntries(new FormData(e.target));
    await create({ kuchen, name });
    e.target.elements.kuchen.value = '';
    await load();
  });
});

run(async () => {
  bridge = await connect();
  await useTheme(bridge);
  $('weiter').hidden = false; // erst jetzt hat ein Tipp eine Wirkung
  await load();
});
```

Für Weg 2 schaltet der Vereins-Admin bei der Freigabe das freiwillige Recht **Den Namen der Person erfahren** ein. Von selbst ist es aus.

## Was du wissen musst

- **Der Name ist nicht beglaubigt, auf keinem der beiden Wege.** Den Datensatz schreibt die Seite. Wer sich auskennt, kann einen anderen Namen hineinschreiben, auch wenn das Feld
  gesperrt ist. Muss der Name stimmen, etwa bei Geld oder einer Wahl, braucht es einen [Dienst](../schnellstart/dienst.md): Er prüft die Unterschrift des Tokens und speichert selbst.
- **Der Name überlebt einen Widerruf.** Für clubforge ist er gewöhnlicher Text. Zieht jemand die Zustimmung zurück, verschwindet nur die Kennung. Diese Seite blendet den Namen dann aus,
  gespeichert bleibt er, und lesen kann ihn weiter, wer nachsieht. Biete deshalb **Löschen** an und schreib es in die `description`.
- **Der Name altert.** Ändert ihn jemand in clubforge, bleibt in alten Einträgen der bisherige.
- Sollen nur einige die Namen lesen, gehören sie in eine eigene Sammlung: [Buchen mit Belegung](buchen-mit-belegung.md).
- Mit dem Recht `members:read` sucht [`members.search`](../referenz/bruecke.md#memberssearch) Mitglieder nach dem Namen, etwa um jemand anderen einzutragen. Zu einer Kennung findet es
  keinen Namen.
