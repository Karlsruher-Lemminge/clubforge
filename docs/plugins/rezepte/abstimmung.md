# Abstimmung „Mitglied des Jahres“

**Ergebnis:** Jede Person stimmt einmal ab und kann ihre Stimme ändern. Das Ergebnis sieht nur die Wahlleitung.

**Grundlage:** [Vorlage `web-app`](../../../plugins/vorlagen/web-app). Kopiere den Ordner und ersetze drei Dateien.

Datei `clubforge-plugin.json`:

```json clubforge-plugin.json
{
  "manifest": 1,
  "id": "mitglied-des-jahres",
  "version": "1.0.0",
  "min_clubforge": "0.8.0",
  "name": { "de": "Mitglied des Jahres" },
  "description": { "de": "Eine Stimme je Person. Die Wahlleitung sieht die Stimmen mit einer Kennung, nicht mit dem Namen." },
  "publisher": { "name": "Beispielverein" },
  "roles": [
    { "id": "wahlleitung", "label": { "de": "Wahlleitung" } }
  ],
  "settings": [
    { "key": "vorschlaege", "type": "text", "page": true, "required": true, "label": { "de": "Vorschläge, mit Komma getrennt" } }
  ],
  "pages": [
    { "id": "start", "title": { "de": "Mitglied des Jahres" }, "kind": "app", "path": "index.html" },
    { "id": "ergebnis", "title": { "de": "Ergebnis" }, "kind": "app", "path": "index.html" }
  ],
  "slots": [
    { "slot": "nav.more", "page": "ergebnis", "visible_to": ["wahlleitung"] }
  ],
  "collections": {
    "stimmen": {
      "schema": {
        "type": "object",
        "additionalProperties": false,
        "required": ["wahl"],
        "properties": { "wahl": { "type": "string", "minLength": 1, "maxLength": 80 } }
      },
      "owner": "member",
      "read": ["author", "role:wahlleitung"],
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
    <title>Mitglied des Jahres</title>
    <link rel="stylesheet" href="style.css">
  </head>
  <body>
    <main>
      <p id="meldung" role="alert"></p>
      <button id="weiter" hidden>Abstimmen</button>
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
const say = (text) => ($('meldung').textContent = text);
const collection = 'stimmen';
let bridge;
let names;

const item = (text, ...more) => {
  const li = Object.assign(document.createElement('li'), { textContent: text });
  li.append(...more);
  return li;
};

async function vote() {
  const { records } = await bridge.call('records.list', { collection, mine: true, limit: 1 });
  let mine = records[0];
  const draw = () => {
    say(mine ? `Deine Stimme: ${mine.data.wahl}` : 'Du hast noch nicht abgestimmt.');
    $('liste').replaceChildren(
      ...names.map((wahl) => {
        const b = Object.assign(document.createElement('button'), { textContent: `Für ${wahl} stimmen`, disabled: mine?.data.wahl === wahl });
        b.onclick = async () => {
          for (const x of $('liste').querySelectorAll('button')) x.disabled = true; // ein Doppelklick wären zwei Stimmen
          try {
            const change = mine ? { id: mine.id, version: mine.version } : {};
            mine = await bridge.call('records.put', { collection, owner: mine?.owner ?? { type: 'member' }, data: { wahl }, ...change });
            draw();
          } catch (e) {
            draw();
            say(`Das hat nicht geklappt (${e.details?.problem ?? e.code}).`);
          }
        };
        return item('', b);
      }),
    );
  };
  draw();
}

/** Zählt je Person nur die neueste Stimme. Wessen Kennung fehlt, der hat die Zustimmung zurückgezogen. */
async function count() {
  const last = new Map();
  let unknown = 0;
  let cursor;
  do {
    const page = await bridge.call('records.list', { collection, limit: 200, ...(cursor ? { cursor } : {}) });
    for (const r of page.records) {
      if (r.author === null) unknown++;
      else if (!last.has(r.author)) last.set(r.author, r.data.wahl); // neueste zuerst
    }
    cursor = page.next_cursor;
  } while (cursor);
  const votes = [...last.values()];
  say(`Gültige Stimmen: ${votes.filter((v) => names.includes(v)).length}, ohne Kennung: ${unknown}`);
  $('liste').replaceChildren(...names.map((n) => item(`${n}: ${votes.filter((v) => v === n).length}`)));
}

try {
  bridge = await connect();
  const context = await useTheme(bridge);
  names = String(context.settings?.vorschlaege ?? '').split(',').map((n) => n.trim()).filter(Boolean);
  if (context.page === 'ergebnis') await count();
  else {
    try {
      await vote();
    } catch (e) {
      if (e.code !== 'consent_required') throw e;
      $('weiter').hidden = false;
      $('weiter').onclick = async () => {
        try {
          await bridge.call('identity.token', {}); // fragt die Person, ob das Plugin sie wiedererkennen darf
          $('weiter').hidden = true;
          await vote();
        } catch (x) {
          say(x.code === 'consent_denied' ? 'Ohne Zustimmung lässt sich nicht prüfen, ob du schon abgestimmt hast.' : `Das hat nicht geklappt (${x.code}).`);
        }
      };
    }
  }
} catch (e) {
  say(`Das hat nicht geklappt (${e.code ?? e.message}).`);
}
```

Die Vorschläge trägst du nach der Freigabe ein: unter **Verwaltung › Plugins** auf das Plugin tippen, damit es aufklappt, bei **Einstellungen** zum Beispiel
`Person A, Person B` schreiben und **Einstellungen speichern**.

## Was du wissen musst

- **Eine Stimme je Person** entsteht beim Zählen: clubforge selbst verhindert nicht, dass jemand mit etwas Technikwissen mehrere
  Datensätze anlegt. Gezählt wird je Kennung nur der neueste, mehr als eine Stimme bringt das also nicht.
- **Geheim ist die Wahl nicht ganz.** Die Wahlleitung sieht Kennungen statt Namen. Kennt das Plugin über ein anderes Recht auch Namen
  (etwa `members:read`), lässt sich beides verbinden. Für eine Wahl nach Satzung ist das nichts.
- **Eine Frist** setzt der Server nicht durch. Zum Ende schaltest du das Plugin nicht ab, sondern lädst eine neue Fassung hoch, in der
  `write` nur noch `["role:wahlleitung"]` enthält. Sie wartet auf deine Freigabe, weil jetzt die
  Wahlleitung schreiben darf. Löschen kann jede Person ihre eigene Stimme danach immer noch.
