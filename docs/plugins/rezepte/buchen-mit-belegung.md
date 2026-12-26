# Buchen mit Belegung

**Ergebnis:** Mitglieder buchen für einen Tag ein Vereinszelt. Alle sehen, wie viele noch frei sind. Wer gebucht hat, liest nur die Zeugwartin oder der Zeugwart. Dasselbe
Muster passt für Vereinsbus, Bootsplätze oder Schlüssel. Mehr als vorhanden vergibt clubforge nie, auch wenn zwei im selben Moment buchen.

`read` gilt immer für die **ganze** Sammlung, einzelne Felder verbergen geht nicht. Deshalb besteht jede Buchung aus zwei Datensätzen:

| Sammlung | Inhalt | Wer liest |
|---|---|---|
| `buchungen` | Tag und Name. Sie ist maßgeblich | die Person selbst und die Rolle `zeugwart` |
| `belegung` | nur Tag und `id` der Buchung | alle |

**Grundlage:** [Vorlage `web-app`](../../../plugins/vorlagen/web-app). Kopiere den Ordner und ersetze drei Dateien.

Datei `clubforge-plugin.json`:

```json clubforge-plugin.json
{
  "manifest": 1,
  "id": "zeltausleihe",
  "version": "1.0.0",
  "min_clubforge": "0.8.3",
  "name": { "de": "Zeltausleihe" },
  "description": { "de": "Vereinszelte für einen Tag buchen. Deinen Namen lesen nur du und der Zeugwart. Alle sehen, wann wie viele Zelte vergeben sind." },
  "publisher": { "name": "Beispielverein" },
  "roles": [
    { "id": "zeugwart", "label": { "de": "Zeugwart" } }
  ],
  "settings": [
    { "key": "anzahl", "type": "number", "page": true, "label": { "de": "Anzahl der Zelte" }, "help": { "de": "Ohne Angabe 1." } }
  ],
  "pages": [
    { "id": "start", "title": { "de": "Zelt buchen" }, "kind": "app", "path": "index.html" },
    { "id": "verwaltung", "title": { "de": "Alle Buchungen" }, "kind": "app", "path": "index.html" }
  ],
  "slots": [
    { "slot": "nav.more", "page": "verwaltung", "visible_to": ["zeugwart"] }
  ],
  "collections": {
    "buchungen": {
      "schema": {
        "type": "object",
        "additionalProperties": false,
        "required": ["tag", "name"],
        "properties": {
          "tag": { "type": "string", "format": "date" },
          "name": { "type": "string", "minLength": 1, "maxLength": 80 }
        }
      },
      "owner": "member",
      "read": ["author", "role:zeugwart"],
      "write": ["author", "role:zeugwart"],
      "limits": [
        { "id": "ausgebucht", "within": "collection", "by": ["tag"], "max": { "setting": "anzahl", "default": 1 } }
      ]
    },
    "belegung": {
      "schema": {
        "type": "object",
        "additionalProperties": false,
        "required": ["tag", "buchung"],
        "properties": {
          "tag": { "type": "string", "format": "date" },
          "buchung": { "type": "string", "format": "uuid" }
        }
      },
      "owner": "club",
      "read": ["viewers"],
      "write": ["author", "role:zeugwart"]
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
    <title>Zelt buchen</title>
    <link rel="stylesheet" href="style.css">
  </head>
  <body>
    <main>
      <p id="meldung" role="alert"></p>
      <form id="formular" hidden>
        <label>Tag <input name="tag" type="date" required></label>
        <p id="frei"></p>
        <label>Dein Name <input name="name" required maxlength="80"></label>
        <button>Buchen</button>
      </form>
      <h2 id="titel">Meine Buchungen</h2>
      <button id="meine" class="leise" hidden>Meine Buchungen anzeigen</button>
      <ul id="liste"></ul>
      <button id="alt" class="leise" hidden>Vergangene löschen</button>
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
const form = $('formular');
const now = new Date();
const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
let bridge;
let total; // so viele Zelte gibt es
let manage; // Seite „Alle Buchungen“
let taken = []; // Belegung, für alle lesbar
let key = crypto.randomUUID(); // dieselbe Buchung noch einmal geschickt bleibt eine
let bookings = null; // null: Die Person hat nicht zugestimmt, wir kennen ihre Buchungen nicht

async function run(action) {
  say('');
  form.querySelector('button').disabled = true;
  try {
    await action();
  } catch (e) {
    console.error(e);
    say(e.code ? `Das hat nicht geklappt (${e.details?.problem ?? e.code}).` : e.message);
  }
  form.querySelector('button').disabled = false;
}

async function all(collection, filter = {}) {
  const records = [];
  let cursor;
  do {
    const page = await bridge.call('records.list', { collection, limit: 200, ...filter, ...(cursor ? { cursor } : {}) });
    records.push(...page.records);
    cursor = page.next_cursor;
  } while (cursor);
  return records;
}

const add = (collection, type, data, more = {}) => bridge.call('records.put', { collection, owner: { type }, data, ...more });

async function remove(collection, id) {
  try {
    await bridge.call('records.delete', { collection, id });
  } catch (e) {
    if (e.code !== 'not_found') throw e; // schon weg ist auch gut
  }
}

/** Liest beides neu. Die Belegung zuerst: Zu jeder, die wir sehen, gab es dann schon eine Buchung. */
async function load() {
  taken = await all('belegung');
  try {
    bookings = await all('buchungen', manage ? {} : { mine: true });
  } catch (e) {
    if (e.code !== 'consent_required') throw e;
    bookings = null;
  }
  if (bookings && (await tidy())) taken = await all('belegung');
  draw();
}

/** Zieht die Belegung nach, falls beim letzten Mal etwas mittendrin abbrach. Maßgeblich ist immer die Buchung. */
async function tidy() {
  const open = new Map(bookings.map((b) => [b.id, b]));
  let changed = false;
  // Älteste zuerst: Von zwei gleichen bleibt die ursprüngliche
  for (const t of (manage ? taken : taken.filter((x) => x.mine)).sort(byAge)) {
    const b = open.get(t.data.buchung);
    // Die `id` der Buchung lesen alle, also kann jeder sie in eine eigene Belegung schreiben. Es zählt nur die von
    // derselben Person für denselben Tag, sonst verdrängt eine falsche die echte
    if (b && b.author === t.author && b.data.tag === t.data.tag) {
      open.delete(b.id);
      continue;
    }
    await remove('belegung', t.id); // Buchung gelöscht, falsch oder doppelt
    changed = true;
  }
  if (manage) return changed;
  for (const b of open.values()) {
    await add('belegung', 'club', { tag: b.data.tag, buchung: b.id });
    changed = true;
  }
  return changed;
}

const byAge = (a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);
const on = (tag) => taken.filter((t) => t.data.tag === tag).length;

async function cancel(id) {
  await remove('buchungen', id); // zuerst die maßgebliche, load() räumt die Belegung weg
  await load();
}

async function book() {
  const { tag, name } = Object.fromEntries(new FormData(form));
  await bridge.call('identity.token', {}); // fragt beim ersten Mal nach der Zustimmung
  let booking;
  try {
    booking = await add('buchungen', 'member', { tag, name }, { key });
  } catch (e) {
    if (e.details?.problem !== 'limit_reached') throw e;
    await load();
    throw new Error('An diesem Tag ist nichts mehr frei.');
  }
  try {
    await add('belegung', 'club', { tag, buchung: booking.id });
  } catch (e) {
    await remove('buchungen', booking.id).catch(() => {}); // geht auch das nicht, holt load() die Belegung später nach
    throw e;
  }
  key = crypto.randomUUID();
  await load();
  await bridge.call('ui.toast', { text: 'Gebucht', kind: 'success' });
}

const show = (tag) => new Date(`${tag}T12:00`).toLocaleDateString(document.documentElement.lang, { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' });

function draw() {
  const tag = form.elements.tag.value;
  $('frei').textContent = tag ? `Frei an diesem Tag: ${Math.max(0, total - on(tag))} von ${total}` : '';
  $('meine').hidden = bookings !== null;
  $('alt').hidden = !manage || !bookings.some((b) => b.data.tag < today);
  $('liste').replaceChildren(
    ...(bookings ?? []).sort((a, b) => a.data.tag.localeCompare(b.data.tag)).map((b) => {
      const li = Object.assign(document.createElement('li'), { textContent: manage ? `${show(b.data.tag)}: ${b.data.name} ` : `${show(b.data.tag)} ` });
      const button = Object.assign(document.createElement('button'), { className: 'leise', textContent: 'Stornieren' });
      button.onclick = () => run(() => cancel(b.id));
      li.append(button);
      return li;
    }),
  );
}

form.addEventListener('submit', (e) => {
  e.preventDefault();
  run(book);
});
form.addEventListener('input', () => {
  key = crypto.randomUUID(); // andere Angaben, andere Buchung
  draw();
});
$('meine').onclick = () => run(async () => {
  await bridge.call('identity.token', {});
  await load();
});
$('alt').onclick = () => run(async () => {
  for (const b of bookings.filter((x) => x.data.tag < today)) await remove('buchungen', b.id);
  await load();
});

run(async () => {
  bridge = await connect();
  const context = await useTheme(bridge);
  total = context.settings?.anzahl ?? 1;
  manage = context.page === 'verwaltung';
  $('titel').textContent = manage ? 'Alle Buchungen' : 'Meine Buchungen';
  form.elements.tag.min = today;
  form.elements.tag.value = today;
  await load();
  form.hidden = manage;
});
```

## So hängt es zusammen

- **Die Grenze** steht im Manifest unter [`limits`](../referenz/sammlungen.md#grenzen): je `tag` höchstens so viele Buchungen, wie der Admin bei **Anzahl der Zelte** einträgt.
  clubforge zählt die Buchungen selbst, auch die, die niemand außer der Person lesen darf. Die Seite muss nur `limit_reached` behandeln.
- **Die Belegung ist nur Anzeige.** Stimmt sie einmal nicht, steht dort eine falsche Zahl, vergeben wird trotzdem richtig.
- **Reihenfolge:** Beim Buchen erst die Buchung, dann die Belegung, beim Stornieren ebenso. Bricht es dazwischen ab, stimmt nur die Belegung nicht. `tidy()` bringt sie in
  Ordnung, sobald die Person oder der Zeugwart die Seite wieder öffnet.
- **Nichts glauben, was andere schreiben dürfen:** Die `id` einer Buchung steht in der Belegung, die alle lesen. `tidy()` prüft deshalb auch Person (`author`) und Tag. Sonst könnte jemand mit
  einer fremden `id` eine zweite Belegung anlegen, und beim Aufräumen verschwände die echte.
- **Warum die Belegung scheitern kann:** Schreibsperre und unbestätigte Verhaltensregeln prüft clubforge nur, wo andere mitlesen, also erst beim zweiten Schritt. Dann nimmt die
  Seite die Buchung zurück. Löschen geht auch mit Schreibsperre.
- **Aufräumen:** Vergangene Buchungen bleiben liegen, bis jemand sie löscht. Dafür gibt es auf der Seite „Alle Buchungen“ den Knopf **Vergangene löschen**. Lösche regelmäßig:
  Namen braucht danach niemand mehr, und je Person sind höchstens 500 Datensätze erlaubt, hier also 250 Buchungen.
- Bei der Freigabe **Im ganzen Verein** wählen, denn die Belegung hängt am Verein, und unter **Rollen** jemanden als **Zeugwart** eintragen. Wie diese Person ihre Seite findet, steht unter
  [Nur für bestimmte Vereinsrollen](nur-fuer-rollen.md#so-findet-die-rolle-ihre-seite).

## Was dieses Rezept nicht kann

- **Keine gemeinsame Speicherung.** clubforge speichert jeden Datensatz für sich. Zwei zusammen, ganz oder gar nicht, geht nicht. Mehr dazu:
  [Was Sammlungen nicht können](../referenz/sammlungen.md#was-sammlungen-nicht-können).
- **Die Anzeige lässt sich fälschen.** Wer sich auskennt, kann an der Seite vorbei eine Belegung ohne Buchung eintragen. Der Tag sieht dann voll aus, buchen lässt er sich
  trotzdem.
- **Die Belegung ist nicht anonym.** Alle, die sie lesen, bekommen in `author` die Kennung dazu. Die Seite zeigt sie nicht, wer nachsieht, erkennt aber, welche Belegungen von
  **derselben** Person sind. Weiß jemand von einer Buchung, wem sie gehört, kennt er auch die übrigen.
- **Der Name ist nur getippt.** Mehr dazu unter [Namen anzeigen](namen-anzeigen.md).

**Für mehrere Tage** nimm zwei Felder `von` und `bis` und in der Regel [`overlap`](../referenz/sammlungen.md#zeiträume) statt `by`.

**Ausgebaut** mit Zeiträumen, Stückzahl, Bildern und Verwaltung: das Beispiel [`materialausleihe`](../../../plugins/beispiele/materialausleihe/README.md).

**Du brauchst einen eigenen [Dienst](../schnellstart/dienst.md),** wenn es um Geld geht, wenn es eine Warteliste geben soll oder wenn niemand Buchungen derselben Person verbinden darf.
Er führt die Buchungen in seiner eigenen Datenbank und nennt der Seite nur Zahlen.
