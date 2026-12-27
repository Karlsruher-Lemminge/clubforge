import { connect } from './clubforge-plugin.js';
import { useTheme } from './farben.js';

const COLLECTION = 'eintraege'; // wie im Manifest unter "collections"
const $ = (id) => document.getElementById(id);
let bridge;
let cursor = null;
let key = crypto.randomUUID(); // für den nächsten neuen Eintrag

/** Was die Person bei einem Fehler liest. Die Codes stehen in docs/plugins/fehlersuche.md. */
const MESSAGES = {
  consent_denied: 'Ohne deine Zustimmung geht das nicht. Lade die Seite neu, wenn du es dir anders überlegst.',
  conflict: 'Der Eintrag wurde inzwischen geändert. Die Liste ist jetzt aktuell.',
  forbidden: 'Das darfst du hier nicht.',
  offline: 'Keine Verbindung. Bitte später noch einmal versuchen.',
  quota_exceeded: 'Das Brett ist voll.',
};
function message(e) {
  if (e.details?.problem === 'blocked_word') return 'Der Text enthält ein Wort, das hier nicht erlaubt ist.';
  if (e.details?.problem === 'record_key_used') return 'Dein erster Versuch war schon gespeichert und steht in der Liste.';
  return MESSAGES[e.code] ?? `Das hat nicht geklappt (${e.details?.problem ?? e.code ?? e.message}).`;
}

/** Führt eine Aktion aus und zeigt einen Fehler an, statt ihn zu verschlucken */
async function run(action) {
  $('fehler').textContent = '';
  try {
    await action();
  } catch (e) {
    console.error(e);
    $('fehler').textContent = message(e);
    if (e.code === 'conflict') await load();
  }
}

/** Text immer über textContent: Einträge schreiben andere Leute, HTML darin darf nie wirken */
function element(tag, text, props = {}) {
  return Object.assign(document.createElement(tag), { textContent: text, ...props });
}

function row(record) {
  const li = element('li', '');
  li.append(element('strong', record.data.titel), element('div', record.data.text ?? ''));
  li.append(element('small', new Date(record.created_at).toLocaleDateString(document.documentElement.lang)));
  if (record.mine) {
    const remove = element('button', 'Löschen', { className: 'leise', type: 'button' });
    remove.onclick = () =>
      run(async () => {
        await bridge.call('records.delete', { collection: COLLECTION, id: record.id, version: record.version });
        await load();
      });
    li.append(element('div', ''), remove);
  }
  return li;
}

async function load(more = false) {
  const page = await bridge.call('records.list', { collection: COLLECTION, limit: 50, ...(more ? { cursor } : {}) });
  if (!more) $('liste').replaceChildren();
  $('liste').append(...page.records.map(row));
  cursor = page.next_cursor;
  $('mehr').hidden = cursor === null;
  $('leer').hidden = $('liste').children.length > 0;
  // `mine` ist null, solange die Person nicht zugestimmt hat: Dann weiß die Seite nicht, was von ihr ist
  $('meine').hidden = !page.records.some((r) => r.mine === null);
}

/** Legt an, auch bei einer Wiederholung nur einmal: `key` bleibt, bis gespeichert ist */
async function create(data) {
  const put = (more) => bridge.call('records.put', { collection: COLLECTION, owner: { type: 'club' }, data, ...more });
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

$('neu').addEventListener('submit', (e) => {
  e.preventDefault();
  const form = e.target;
  run(async () => {
    const { titel, text } = Object.fromEntries(new FormData(form));
    await create(text ? { titel, text } : { titel });
    form.reset();
    await bridge.call('ui.toast', { text: 'Eingetragen', kind: 'success' });
    await load();
  });
});
$('meine').onclick = () =>
  run(async () => {
    await bridge.call('identity.token', {}); // clubforge fragt die Person, falls sie noch nicht zugestimmt hat
    await load();
  });
$('mehr').onclick = () => run(() => load(true));

run(async () => {
  bridge = await connect();
  await useTheme(bridge);
  $('neu').hidden = false; // erst jetzt: Ein früherer Klick auf „Eintragen“ ginge ins Leere
  await load();
});
