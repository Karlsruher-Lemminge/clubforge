// Zeichnet das Formular aus formular.json und speichert je Person eine Antwort.
import { $, element, run, start } from './gemeinsam.js';

let bridge;
let form;
let mine = null; // die eigene Antwort, falls es schon eine gibt
const key = crypto.randomUUID(); // damit ein wiederholter Versuch keine zweite Antwort anlegt

function input(f) {
  const props = { name: f.field, required: form.required.includes(f.field) && f.kind !== 'boolean' };
  if (f.kind === 'multiline') return element('textarea', '', { ...props, rows: 3 });
  if (f.kind === 'boolean') return element('input', '', { ...props, type: 'checkbox' });
  if (f.kind === 'number' || f.kind === 'date') return element('input', '', { ...props, type: f.kind });
  if (f.kind !== 'select') return element('input', '', { ...props, type: 'text' });
  const select = element('select', '', props);
  select.append(element('option', 'Bitte wählen', { value: '' }), ...f.options.map((o) => element('option', o.label, { value: o.value })));
  return select;
}

function draw() {
  const el = $('formular');
  el.replaceChildren(element('h1', form.title), element('p', form.text ?? ''));
  for (const f of form.fields) {
    const label = element('label', `${f.label}${form.required.includes(f.field) ? ' *' : ''} `);
    const field = input(f);
    const old = mine?.data[f.field];
    if (f.kind === 'boolean') field.checked = old === true;
    else field.value = old ?? '';
    label.append(field);
    el.append(label);
  }
  el.append(element('button', form.submit));
  el.hidden = false;
  $('oeffnen').hidden = true;
}

/** Nur ausgefüllte Felder; Zahlen als Zahl, sonst lehnt das Schema der Sammlung sie ab */
function values() {
  const data = {};
  for (const f of form.fields) {
    const field = $('formular').elements[f.field];
    if (f.kind === 'boolean') data[f.field] = field.checked;
    else if (field.value !== '') data[f.field] = f.kind === 'number' ? Number(field.value) : field.value;
  }
  return data;
}

async function read() {
  const { records } = await bridge.call('records.list', { collection: form.collection, mine: true, limit: 1 });
  mine = records[0] ?? null;
}

async function open() {
  await read();
  draw();
}

async function save(data) {
  const put = (more) => bridge.call('records.put', { collection: form.collection, owner: mine?.owner ?? { type: 'member' }, data, ...more });
  const change = () => put(mine ? { id: mine.id, version: mine.version } : {});
  if (mine) return change();
  try {
    return await put({ key });
  } catch (e) {
    if (e.code === 'invalid_params') return put({}); // ältere App oder älteres clubforge: kennt `key` noch nicht
    if (!['record_key_used', 'record_id_taken'].includes(e.details?.problem)) throw e;
    await read(); // der erste Versuch kam doch an: jetzt diese Antwort ändern
    return change();
  }
}

$('formular').addEventListener('submit', (e) => {
  e.preventDefault();
  run(async () => {
    mine = await save(values());
    await bridge.call('ui.toast', { text: 'Gespeichert', kind: 'success' });
  });
});
$('oeffnen').onclick = () =>
  run(async () => {
    await bridge.call('identity.token', {}); // clubforge fragt, ob das Plugin die Person wiedererkennen darf
    await open();
  });

run(async () => {
  ({ bridge, form } = await start());
  try {
    await open();
  } catch (e) {
    if (e.code !== 'consent_required') throw e;
    $('oeffnen').hidden = false; // erst fragen, wenn die Person selbst weitergeht
  }
});
