// Ergebnis zeigen, abhaken, ablegen, herunterladen. Dieselbe Ansicht für neue und frühere Prüfungen.
import { alsCsv, alsHtml } from './bericht.js';
import { $, bridge, button, download, element, field, Hinweis, run, save, toast } from './gemeinsam.js';
import { ARTEN, zeigeGeld } from './pruefen.js';
import { anzahl, zeigeTag } from './zeit.js';

let p; // Inhalt des Datensatzes
let record; // null, solange nicht abgelegt
let extra;
let geaendert = new Map(); // id → { erledigt, notiz }, nur was hier geändert wurde
let zeige;

export const ungespeichert = () => Boolean(p) && (!record || geaendert.size > 0);

export async function open(neu) {
  ({ data: p, record = null } = neu);
  extra = neu;
  geaendert = new Map();
  $('nur-offen').checked = false;
  zeichne();
}

export function setup(z) {
  zeige = z;
  $('nur-offen').onchange = zeichne;
  $('ablegen').onclick = () => run(ablegen);
  $('bericht').onclick = () => download(`${p.titel}.html`, alsHtml(p), 'text/html');
  $('csv').onclick = () => download(`${p.titel}.csv`, alsCsv(p), 'text/csv');
}

function zeichne() {
  $('ergebnis').querySelector('h1').textContent = p.titel;
  for (const [stufe, liste, titel, name] of [['klaeren', 'klaeren', 'klaeren-titel', 'Zu klären'], ['hinweis', 'hinweise', 'hinweis-titel', 'Hinweise']]) {
    const alle = p.befunde.filter((b) => b.stufe === stufe);
    $(titel).hidden = !alle.length;
    $(titel).textContent = `${name} (${alle.length})`;
    $(liste).replaceChildren(...alle.filter((b) => !$('nur-offen').checked || !b.erledigt).map(zeile));
  }
  const s = $('stimmt');
  s.hidden = !extra.stimmt?.length;
  s.querySelector('summary').textContent = `Ohne Auffälligkeit (${extra.stimmt?.length ?? 0})`;
  s.querySelector('ul').replaceChildren(...(extra.stimmt ?? []).map((x) => element('li', `${zeigeTag(x.datum)} · ${x.ort}: ${x.text}`)));
  zaehle();
}

function zaehle() {
  const offen = (stufe) => p.befunde.filter((b) => b.stufe === stufe && !b.erledigt).length;
  $('kurz').textContent = `${zeigeTag(p.von)} bis ${zeigeTag(p.bis)}: ${anzahl(p.positionen, 'Position', 'Positionen')}, zusammen ${zeigeGeld(p.summe_cent)}. ${p.befunde.length ? `Offen: ${offen('klaeren')} zu klären, ${anzahl(offen('hinweis'), 'Hinweis', 'Hinweise')}.` : 'Keine Auffälligkeiten.'} ${anzahl(p.stimmt, 'Tag', 'Tage')} ohne Auffälligkeit.`;
  $('ablegen').hidden = !ungespeichert();
  $('ablegen').textContent = record ? 'Änderungen speichern' : 'Ablegen';
  $('stand').textContent = !record ? 'Noch nicht abgelegt.' : geaendert.size ? 'Änderungen noch nicht gespeichert.' : 'Abgelegt.';
}

function zeile(b) {
  const li = element('li');
  li.classList.toggle('klaeren', b.stufe === 'klaeren');
  li.classList.toggle('erledigt', Boolean(b.erledigt));
  const haken = element('label', '', { className: 'haken' });
  const box = element('input', '', { type: 'checkbox', checked: Boolean(b.erledigt) });
  haken.append(box, 'Erledigt');
  const notiz = field('Notiz', { value: b.notiz ?? '', maxLength: 500 });
  const merke = () => {
    b.erledigt = box.checked;
    b.notiz = notiz.querySelector('input').value.trim();
    geaendert.set(b.id, { erledigt: b.erledigt, notiz: b.notiz });
    li.classList.toggle('erledigt', b.erledigt);
    zaehle();
  };
  box.onchange = merke;
  notiz.querySelector('input').oninput = merke;
  li.append(element('strong', ARTEN[b.art] ?? b.art), element('br'), element('small', [b.datum && zeigeTag(b.datum), b.ort].filter(Boolean).join(' · ')), element('p', b.text));
  const v = extra.vorschlaege?.get(b.id);
  if (v) li.append(button('Slot dafür anlegen', () => run(() => zeige('zuordnung', v))));
  li.append(haken, notiz);
  return li;
}

async function ablegen() {
  if (p.befunde.length > 500) throw new Hinweis('Mehr als 500 Auffälligkeiten lassen sich nicht ablegen. Prüfe einen kürzeren Zeitraum oder die Zuordnung.');
  if (new TextEncoder().encode(JSON.stringify(p)).length > 60_000) throw new Hinweis('Das Ergebnis ist zu groß zum Ablegen. Prüfe einen kürzeren Zeitraum, oder lade den Bericht herunter.');
  try {
    record = await save('pruefungen', p, record);
  } catch (e) {
    if (e.code !== 'conflict') throw e;
    // Jemand hat inzwischen andere Punkte abgehakt: dessen Stand nehmen und nur die eigenen Änderungen darauf setzen
    const neu = await bridge.call('records.get', { collection: 'pruefungen', id: record.id });
    p = neu.data;
    for (const b of p.befunde) Object.assign(b, geaendert.get(b.id));
    record = await save('pruefungen', p, neu);
  }
  geaendert = new Map();
  zeichne();
  toast('Prüfung abgelegt');
}
