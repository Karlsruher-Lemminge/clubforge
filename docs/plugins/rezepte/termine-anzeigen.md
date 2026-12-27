# Termine anzeigen

**Ergebnis:** Eine Seite listet die Termine der nächsten 30 Tage. Ein Klick öffnet den Termin in clubforge.

**Grundlage:** [Vorlage `web-app`](../../../plugins/vorlagen/web-app). Kopiere den Ordner und ersetze drei Dateien.

Datei `clubforge-plugin.json`:

```json clubforge-plugin.json
{
  "manifest": 1,
  "id": "naechste-termine",
  "version": "1.0.0",
  "min_clubforge": "0.8.2",
  "name": { "de": "Nächste Termine" },
  "description": { "de": "Die Termine der nächsten 30 Tage auf einen Blick." },
  "publisher": { "name": "Beispielverein" },
  "scopes": ["events:read"],
  "pages": [
    { "id": "start", "title": { "de": "Nächste Termine" }, "kind": "app", "path": "index.html" }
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
    <title>Nächste Termine</title>
    <link rel="stylesheet" href="style.css">
  </head>
  <body>
    <main>
      <p id="meldung" role="alert"></p>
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

const DAYS = 30;
const list = document.getElementById('liste');
const say = (text) => (document.getElementById('meldung').textContent = text);

try {
  const bridge = await connect();
  const { locale } = await useTheme(bridge);
  const from = new Date();
  const range = { from: from.toISOString(), to: new Date(from.getTime() + DAYS * 86_400_000).toISOString() };
  let cursor;
  do {
    const page = await bridge.call('events.list', { ...range, ...(cursor ? { cursor } : {}) });
    for (const o of page.occurrences) {
      const day = new Date(o.start_at).toLocaleString(locale, { weekday: 'short', day: 'numeric', month: 'short', ...(o.all_day ? {} : { hour: '2-digit', minute: '2-digit' }) });
      const button = Object.assign(document.createElement('button'), { className: 'leise', textContent: o.title });
      button.onclick = () => bridge.call('ui.navigate', { path: `/events/${o.id}` });
      const li = document.createElement('li');
      li.append(button, `${day} · ${o.cancelled_at ? 'abgesagt' : `${o.going} dabei`}`);
      list.append(li);
    }
    cursor = page.next_cursor;
  } while (cursor);
  if (!list.children.length) say('In den nächsten 30 Tagen steht nichts an.');
} catch (e) {
  say(`Das hat nicht geklappt (${e.code ?? e.message}).`);
}
```

## So hängt es zusammen

- `events:read` erteilt der Vereins-Admin bei der Freigabe. Die einzelne Person muss dafür nicht zustimmen.
- Jede Person sieht nur Termine, die sie auch in clubforge sieht. Eine Rolle im Plugin ändert daran nichts; Termine aller Gruppen gibt es nur mit [`club: true`](../referenz/bruecke.md#eventslist). Private Termine und Termine nur an private Gruppen fehlen immer.
- Speichere die Liste nicht in einer Sammlung, die alle lesen: Darin stünden auch Termine, die nur manche sehen dürfen ([warum](../datenschutz.md#nicht-mehr-zeigen-als-die-app)).
- `from` und `to` brauchen eine Zeitzone, wie sie `toISOString()` liefert, und liegen höchstens 400 Tage auseinander.
- `id` gehört zum einzelnen Tag, `event_id` zur Serie. Nach „ab hier alle“ hat der hintere Teil eine neue `event_id` ([Einzelheiten](../referenz/bruecke.md#eventslist)).
- Ein größeres Beispiel vergleicht Termine mit einer Rechnung: [`rechnungspruefung`](../../../plugins/beispiele/rechnungspruefung/README.md).
