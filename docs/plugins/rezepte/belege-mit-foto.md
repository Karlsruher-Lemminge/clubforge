# Belege mit Foto einreichen

**Ergebnis:** Mitglieder reichen einen Beleg ein, als Foto vom Handy oder als PDF. Sie sehen ihre eigenen, die Rolle „Kasse“ sieht alle
und öffnet sie.

**Grundlage:** [Vorlage `web-app`](../../../plugins/vorlagen/web-app). Kopiere den Ordner und ersetze drei Dateien. Der Verein braucht einen
[Objektspeicher](../../betrieb/anhaenge.md).

Datei `clubforge-plugin.json`:

```json clubforge-plugin.json
{
  "manifest": 1,
  "id": "belege",
  "version": "1.0.0",
  "min_clubforge": "0.8.6",
  "name": { "de": "Belege" },
  "description": { "de": "Belege als Foto oder PDF einreichen. Die Kasse sieht alle, jede Person ihre eigenen." },
  "publisher": { "name": "Beispielverein" },
  "roles": [
    { "id": "kasse", "label": { "de": "Kasse" } }
  ],
  "pages": [
    { "id": "start", "title": { "de": "Belege" }, "kind": "app", "path": "index.html" }
  ],
  "collections": {
    "belege": {
      "schema": {
        "type": "object",
        "additionalProperties": false,
        "required": ["zweck", "datei"],
        "properties": {
          "zweck": { "type": "string", "minLength": 1, "maxLength": 100 },
          "datei": { "type": "string", "format": "file" }
        }
      },
      "owner": "club",
      "read": ["author", "role:kasse"],
      "write": ["author"],
      "files": { "types": ["image", "pdf"], "max_mb": 10 }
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
    <title>Belege</title>
    <link rel="stylesheet" href="style.css">
  </head>
  <body>
    <main>
      <p id="fehler" role="alert"></p>
      <button id="anfangen" hidden>Belege öffnen</button>
      <form id="formular" hidden>
        <label>Wofür <input name="zweck" required maxlength="100"></label>
        <label>Foto oder PDF <input name="datei" type="file" accept="image/jpeg,image/png,application/pdf" required></label>
        <button id="senden">Einreichen</button>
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
const REASONS = {
  too_large: 'Die Datei ist zu groß. Erlaubt sind 10 MB.',
  unsupported_type: 'Diese Art Datei geht hier nicht, nur Fotos und PDFs.',
  upload_quota: 'Du hast gerade sehr viel hochgeladen. Versuche es später noch einmal.',
  quota_exceeded: 'Der Platz für Belege ist voll. Bitte sag der Kasse Bescheid.',
  consent_denied: 'Ohne deine Zustimmung geht es nicht: Die Kasse muss wissen, von wem ein Beleg ist.',
  unavailable: 'Dieser Verein hat keinen Speicher für Dateien eingerichtet.',
};
let bridge;
let previews = []; // Bilder, die noch geladen werden

async function run(action) {
  $('fehler').textContent = '';
  try {
    await action();
  } catch (e) {
    const reason = e.details?.problem ?? e.code ?? e.message;
    $('fehler').textContent = REASONS[reason] ?? `Das hat nicht geklappt (${reason}).`;
  }
}

/** Adresse für den Inhalt; wer sie benutzt, gibt sie danach wieder frei */
async function address(record, variant) {
  const { data, mime } = await bridge.call('files.read', { collection: 'belege', record: record.id, id: record.files[0].id, variant });
  return URL.createObjectURL(new Blob([data], { type: mime }));
}

async function save(record) {
  const [file] = record.files;
  // Bilder speichert clubforge als WebP, der Name kommt noch vom Original
  const name = file.kind === 'image' ? `${file.name.replace(/\.[^.]+$/, '')}.webp` : file.name;
  const link = Object.assign(document.createElement('a'), { href: await address(record, 'full'), download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

function row(record) {
  const li = document.createElement('li');
  const [file] = record.files;
  if (file.kind === 'image') {
    const image = Object.assign(document.createElement('img'), { alt: `Beleg: ${record.data.zweck}`, width: 96 });
    image.onload = () => URL.revokeObjectURL(image.src);
    li.append(image, ' ');
    previews.push([record, image]);
  }
  const button = (text, action) => {
    const b = Object.assign(document.createElement('button'), { textContent: text, type: 'button', className: 'leise' });
    b.onclick = () => run(action);
    li.append(b);
  };
  li.append(`${record.data.zweck} `);
  button('Speichern', () => save(record));
  if (record.mine) button('Löschen', async () => {
    await bridge.call('records.delete', { collection: 'belege', id: record.id });
    await load();
  });
  return li;
}

async function load() {
  const { records } = await bridge.call('records.list', { collection: 'belege', limit: 50 });
  previews = [];
  $('liste').replaceChildren(...records.map(row));
  // eins nach dem anderen: Die Brücke nimmt nur wenige Aufrufe zugleich an
  const mine = previews;
  run(async () => {
    for (const [record, image] of mine) {
      if (mine !== previews) return; // inzwischen neu geladen
      image.src = await address(record, 'preview');
    }
  });
}

$('formular').addEventListener('submit', (e) => {
  e.preventDefault();
  const { zweck, datei } = Object.fromEntries(new FormData(e.target));
  run(async () => {
    $('senden').disabled = true;
    try {
      const { id } = await bridge.call('files.upload', { collection: 'belege', name: datei.name, data: await datei.arrayBuffer() });
      await bridge.call('records.put', { collection: 'belege', owner: { type: 'club' }, data: { zweck, datei: id } });
      e.target.reset();
      await load();
    } finally {
      $('senden').disabled = false;
    }
  });
});

$('anfangen').onclick = () => run(async () => {
  await bridge.call('identity.token', {}); // fragt nach der Zustimmung
  await load();
  $('anfangen').hidden = true;
  $('formular').hidden = false;
});

run(async () => {
  bridge = await connect();
  await useTheme(bridge);
  $('anfangen').hidden = false; // erst jetzt hat ein Tipp eine Wirkung
});
```

## So hängt es zusammen

- Hochladen und Speichern sind zwei Schritte. Bricht die Verbindung dazwischen ab, verschwindet die Datei nach 24 Stunden von selbst.
- Wer den Beleg liest, liest auch die Datei, sonst niemand. Dafür musst du nichts tun.
- Geprüft wird der Inhalt, nicht die Endung. `accept` im Formular ist nur eine Hilfe beim Auswählen.
- Mit genau diesem `accept` bieten Handys auch die Kamera an, und iPhones wandeln ihre HEIC-Fotos beim Auswählen in JPEG um. HEIC selbst
  nimmt clubforge nicht an.
- Ein Foto wird kleiner und verliert Aufnahmeort und Kameradaten. Ein PDF bleibt, wie es ist.
- Mehrere Dateien an einem Beleg: Mach aus `datei` eine Liste, `{ "type": "array", "maxItems": 5, "items": { "type": "string", "format": "file" } }`.
- Bei der Freigabe **Im ganzen Verein** wählen, denn die Einträge hängen am Verein (`"owner": "club"`).

Alles Weitere: [Dateien](../referenz/sammlungen.md#dateien).
