import { addDays, between, free, isoDay, nextFree } from './belegung.js';
import { connect } from './clubforge-plugin.js';
import { useTheme } from './farben.js';
import { TEXTE } from './texte.js';

const DAYS = 84; // so weit im Voraus lässt sich ausleihen
const $ = (id) => document.getElementById(id);
const form = $('bearbeiten').querySelector('form');
let bridge;
let t = TEXTE[navigator.language.startsWith('en') ? 'en' : 'de']; // bis die App ihre Sprache nennt
let manage = false; // Seite „Material verwalten“, sie sieht nur der Zeugwart
let material = null; // null: noch nicht geladen
let loans = [];
let names = []; // zu jeder Ausleihe ein Name; lesbar nur für die Person selbst und den Zeugwart
let known = false; // hat die Person zugestimmt? Sonst wissen wir nicht, was ihr gehört
let von = isoDay(new Date());
let bis = von;
let half = false; // erster Tag getippt, der letzte darf noch folgen
let editing = null; // Datensatz im Dialog, null beim Anlegen
let busy = false;
let again = null; // was der Knopf an der Meldung wiederholt; null: Er schließt sie nur
const keys = new Map(); // je Versuch ein Schlüssel: Nach einem Abbruch entsteht beim zweiten Mal nichts doppelt

const today = () => isoDay(new Date());

// ---------------------------------------------------------------- Brücke

const wait = (e) => e.code === 'offline' || e.code === 'timeout';

function message(e) {
  const code = e.details?.problem ?? e.code;
  return t.errors[wait(e) ? 'offline' : code] ?? t.failed(code ?? e.message);
}

function say(text) {
  $('meldung').hidden = !text;
  $('meldung').firstElementChild.textContent = text;
  $('nochmal').textContent = again ? t.retry : t.ok;
}

/** Eine Sache nach der anderen; Fehler stehen am unteren Rand, bei offenem Dialog darin */
async function run(action) {
  if (busy) return;
  busy = true;
  say('');
  $('dialogfehler').textContent = '';
  document.body.setAttribute('aria-busy', 'true');
  try {
    await action();
  } catch (e) {
    console.error(e);
    // Jemand war schneller, oder der Verein hat etwas geändert: gleich den neuen Stand zeigen
    if (!wait(e) && material) await load().catch(() => {});
    again = wait(e) || !material ? action : null;
    if (e.code === 'conflict') $('bearbeiten').close(); // der Dialog zeigt noch den alten Stand
    if ($('bearbeiten').open) $('dialogfehler').textContent = message(e);
    else say(message(e));
  }
  document.body.removeAttribute('aria-busy');
  busy = false;
  draw();
}

async function all(collection, filter = {}) {
  const records = [];
  let cursor;
  do {
    const page = await bridge.call('records.list', { collection, limit: 200, ...filter, ...(cursor ? { cursor } : {}) });
    records.push(...page.records);
    cursor = page.next_cursor;
  } while (cursor);
  return records.reverse(); // ältestes zuerst
}

async function create(collection, type, data) {
  const attempt = JSON.stringify([collection, data]);
  if (!keys.has(attempt)) keys.set(attempt, crypto.randomUUID());
  try {
    return await bridge.call('records.put', { collection, owner: { type }, data, key: keys.get(attempt) });
  } catch (e) {
    if (wait(e)) throw e; // vielleicht doch gespeichert: Schlüssel behalten
    keys.delete(attempt);
    throw e;
  }
}

async function remove(collection, id) {
  try {
    await bridge.call('records.delete', { collection, id });
  } catch (e) {
    if (e.code !== 'not_found') throw e; // schon weg ist auch gut
  }
}

async function load() {
  try {
    names = await all('namen', manage ? {} : { mine: true }); // vor den Ausleihen: Zu jedem Namen gab es dann schon eine
    known = true;
  } catch (e) {
    if (e.code !== 'consent_required' && e.code !== 'consent_denied') throw e;
    [names, known] = [[], false];
  }
  [loans, material] = [await all('ausleihen'), await all('material')];
  for (const n of names.filter((x) => !loans.some((l) => l.id === x.data.ausleihe))) await remove('namen', n.id);
}

/** Fragt beim ersten Mal nach der Zustimmung und liefert den Namen aus clubforge */
async function ownName() {
  const { token } = await bridge.call('identity.token', {});
  const part = token.split('.')[1].replaceAll('-', '+').replaceAll('_', '/');
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(part), (c) => c.charCodeAt(0)))).name;
}

async function borrow(item) {
  const name = (await ownName()) || t.noName;
  const data = { stueck: item.id, von, bis };
  const loan = await create('ausleihen', 'club', data); // maßgeblich; mehr als vorhanden lehnt der Server ab
  try {
    await create('namen', 'member', { ausleihe: loan.id, name });
  } catch (e) {
    await remove('ausleihen', loan.id); // ohne Namen wüsste der Zeugwart nicht, wer es hat
    keys.delete(JSON.stringify(['ausleihen', data]));
    throw e;
  }
  keys.clear();
  await load();
  await bridge.call('ui.toast', { text: t.borrowed(item.data.name, range(von, bis)), kind: 'success' });
}

async function giveBack(loan, name) {
  await remove('ausleihen', loan.id);
  await load(); // räumt den Namen dazu weg
  await bridge.call('ui.toast', { text: t.returned(name), kind: 'success' });
}

// ---------------------------------------------------------------- Zeichnen

/** Text immer als Text, nie als HTML: Namen schreiben andere Leute */
function el(tag, props = {}, ...children) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
}

function picture(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'bild');
  svg.setAttribute('aria-hidden', 'true');
  svg.append(document.createElementNS(svg.namespaceURI, 'use'));
  svg.firstChild.setAttribute('href', `#${name}`);
  return svg;
}

/** `id` ist je Knopf fest, damit der Fokus das Neuzeichnen überlebt */
function button(id, text, label, action, className = '') {
  const b = el('button', { id, className, textContent: text, onclick: () => run(action) });
  if (label) b.setAttribute('aria-label', label);
  return b;
}

const format = (day, options) => new Date(`${day}T12:00`).toLocaleDateString(document.documentElement.lang, options);
const short = (day) => format(day, { weekday: 'short', day: 'numeric', month: 'short' });
const range = (a, b) => (a === b ? short(a) : `${short(a)} – ${short(b)}`);

function drawDays() {
  const first = today();
  if ($('tage').dataset.from !== first + document.documentElement.lang) {
    $('tage').dataset.from = first + document.documentElement.lang;
    $('tage').replaceChildren(...Array.from({ length: DAYS }, (_, i) => {
      const day = addDays(first, i);
      const newMonth = day.endsWith('-01');
      const b = el('button', { value: day }, el('small', { textContent: format(day, newMonth ? { month: 'short' } : { weekday: 'short' }) }), el('b', { textContent: Number(day.slice(8)) }));
      b.setAttribute('aria-label', format(day, { weekday: 'long', day: 'numeric', month: 'long' }));
      return b;
    }));
  }
  for (const b of $('tage').children) {
    const day = b.value;
    const inside = day >= von && day <= bis;
    b.setAttribute('aria-pressed', inside);
    b.tabIndex = day === bis ? 0 : -1; // Tab führt einmal in die Leiste, darin gehen die Pfeiltasten
    b.classList.toggle('erster', day === von);
    b.classList.toggle('letzter', day === bis);
    b.classList.toggle('frei', [0, 6].includes(new Date(`${day}T12:00`).getDay()));
    b.classList.toggle('meins', !manage && loans.some((l) => l.mine && l.data.von <= day && day <= l.data.bis));
  }
  $('zeitraum').textContent = range(von, bis);
  $('dauer').textContent = half ? t.longer : von === bis ? t.pickDays : t.days(between(von, bis) + 1);
}

function tile(item) {
  const { name, bild, anzahl } = item.data;
  const mine = loans.filter((l) => l.data.stueck === item.id);
  const spans = mine.map((l) => l.data);
  const left = free(anzahl, spans, von, bis, today());
  const own = !manage && mine.find((l) => l.mine && l.data.von <= bis && l.data.bis >= von);
  const status = left === 0 ? t.taken : left === anzahl ? t.free : t.left(left, anzahl);
  const bar = el('div', { className: 'balken' });
  const parts = Math.min(anzahl, 8);
  bar.append(...Array.from({ length: parts }, (_, i) => el('i', { className: i < Math.ceil((left / anzahl) * parts) ? 'ist-frei' : '' })));

  let action;
  if (manage) action = button(`b-${item.id}`, t.edit, t.editLabel(name), () => edit(item), 'leise');
  else if (left > 0) action = button(`b-${item.id}`, own ? t.another : t.borrow, t.borrowLabel(name, range(von, bis)), () => borrow(item), own ? 'leise' : '');
  else {
    const next = nextFree(anzahl, spans, von, bis, today(), DAYS - between(today(), bis) - 1);
    action = next
      ? button(`b-${item.id}`, t.from(short(next)), t.fromLabel(name, short(next)), () => choose(next, addDays(next, between(von, bis))), 'leise')
      : button(`b-${item.id}`, t.taken, '', () => {}, 'leise');
    action.disabled = !next;
  }
  const li = el('li', { className: left ? 'kachel' : 'kachel weg' }, picture(bild),
    el('div', {}, el('h3', { textContent: name }), el('span', { className: `stand ${left ? 'ja' : 'nein'}`, textContent: status }), bar, action));
  if (own) li.append(el('span', { className: 'marke', textContent: own.data.von > today() ? t.booked : t.withYou }));
  return li;
}

function row(loan) {
  const item = material.find((m) => m.id === loan.data.stueck);
  const name = item?.data.name ?? t.gone;
  const { von: from, bis: to } = loan.data;
  const now = today();
  const person = names.find((n) => n.data.ausleihe === loan.id && n.author && n.author === loan.author)?.data.name ?? t.noName;
  const state = to < now ? t.late(between(to, now)) : from > now ? t.starts(between(now, from)) : t.until(between(now, to));
  const text = from > now ? t.cancel : manage ? t.isBack : t.giveBack;
  return el('li', { className: 'ausleihe' }, picture(item?.data.bild ?? 'kiste'),
    el('h3', { textContent: manage ? person : name }),
    el('div', { className: 'klein' }, ...(manage ? [name, el('br')] : []), range(from, to), el('br'), el('span', { className: to < now ? 'spaet' : '', textContent: state }), item?.data.ort ? ` · ${item.data.ort}` : ''),
    button(`z-${loan.id}`, text, `${text}: ${name}${manage ? `, ${person}` : ''}`, () => giveBack(loan, name), 'leise'));
}

function draw() {
  for (const e of document.querySelectorAll('[data-t]')) e.textContent = t[e.dataset.t];
  document.title = manage ? t.all : t.material;
  $('tage').setAttribute('aria-label', t.pickDays);
  for (const b of $('ansichten').children) b.setAttribute('aria-pressed', b.dataset.view === document.body.dataset.view);
  document.body.classList.toggle('da', !!material);
  if (!material) {
    const waiting = () => el('li', { className: 'kachel wartet' });
    $('kacheln').replaceChildren(...($('meldung').hidden ? [waiting(), waiting(), waiting(), waiting()] : []));
    return;
  }
  const focus = document.activeElement?.id;
  if (von < today()) von = today(); // die Seite blieb über Mitternacht offen
  if (bis < von) bis = von;

  const shown = loans.filter((l) => manage || l.mine).sort((a, b) => a.data.bis.localeCompare(b.data.bis));
  const empty = material.length === 0;
  document.body.classList.toggle('leer', empty && !shown.length);
  $('leer').hidden = !empty;
  $('leer').querySelector('p').textContent = manage ? t.emptyManageText : t.emptyText;
  $('beispiele').hidden = $('erstes').hidden = !manage;
  $('zeit').hidden = empty;
  $('ansichten').hidden = $('ausleihen').hidden = empty && !shown.length;
  drawDays();
  $('kacheln').replaceChildren(...material.map(tile));
  if (manage && !empty) $('kacheln').append(el('li', { className: 'neu' }, button('neu', `+ ${t.add}`, '', () => edit(null), 'leise')));

  $('reiter').textContent = $('ausleihen').firstElementChild.textContent = manage ? t.all : t.mine;
  $('zahl').textContent = shown.length || '';
  $('liste').replaceChildren(...shown.map(row));
  $('hinweis').hidden = shown.length > 0;
  $('hinweis').firstElementChild.textContent = manage ? t.nothingAll : known ? t.nothingMine : t.askMine;
  $('zeigen').hidden = manage || known;
  if (focus && document.activeElement?.id !== focus) ($(focus) ?? $('ausleihen').firstElementChild).focus({ preventScroll: true });
}

// ---------------------------------------------------------------- Bedienung

function choose(a, b) {
  [von, bis, half] = [a, b, false];
  drawDays();
  $('tage').querySelector('.erster').scrollIntoView({ block: 'nearest', inline: 'start' });
}

$('tage').onclick = (e) => {
  const day = e.target.closest('button')?.value;
  if (!day) return;
  say(''); // „Noch einmal“ meinte den alten Zeitraum
  half = !(half && day > von);
  if (half) von = day;
  bis = day;
  draw();
};
$('tage').onkeydown = (e) => {
  const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
  const next = step && (step < 0 ? e.target.previousElementSibling : e.target.nextElementSibling);
  if (!next) return;
  e.preventDefault();
  next.focus();
};
$('ansichten').onclick = (e) => {
  const view = e.target.closest('button')?.dataset.view;
  if (!view) return;
  document.body.dataset.view = view;
  scrollTo(0, 0);
  draw();
};
$('nochmal').onclick = () => (again ? run(again) : say(''));
$('zeigen').onclick = () => run(async () => {
  await bridge.call('identity.token', {});
  await load();
});
$('beispiele').onclick = () => run(async () => {
  for (const [name, bild, anzahl, ort] of t.samples) await create('material', 'club', { name, bild, anzahl, ort });
  keys.clear();
  await load();
});
$('erstes').onclick = () => edit(null);

function edit(item) {
  editing = item;
  const { name = '', bild = 'kiste', anzahl = 1, ort = '' } = item?.data ?? {};
  $('bearbeiten-titel').textContent = item ? t.edit : t.add;
  $('bilder').replaceChildren(...Object.entries(t.pictures).map(([id, label]) => {
    const input = el('input', { type: 'radio', name: 'bild', value: id, checked: id === bild });
    input.setAttribute('aria-label', label);
    return el('label', { title: label }, input, picture(id));
  }));
  Object.assign(form.elements.name, { value: name });
  Object.assign(form.elements.anzahl, { value: anzahl });
  Object.assign(form.elements.ort, { value: ort });
  for (const b of form.querySelectorAll('[data-step]')) b.setAttribute('aria-label', b.dataset.step > 0 ? t.more : t.less);
  $('dialogfehler').textContent = '';
  const out = loans.some((l) => l.data.stueck === item?.id);
  Object.assign($('entfernen'), { hidden: !item || out, textContent: t.remove });
  $('nochweg').hidden = !out;
  $('bearbeiten').showModal();
}

form.onclick = (e) => {
  const step = Number(e.target.dataset.step);
  if (step) form.elements.anzahl.value = Math.min(99, Math.max(1, Number(form.elements.anzahl.value) + step));
};
form.onsubmit = (e) => {
  e.preventDefault();
  const { name, bild, anzahl, ort } = Object.fromEntries(new FormData(form));
  const data = { name: name.trim(), bild, anzahl: Number(anzahl), ...(ort.trim() ? { ort: ort.trim() } : {}) };
  void run(async () => {
    if (editing) await bridge.call('records.put', { collection: 'material', id: editing.id, owner: editing.owner, version: editing.version, data });
    else await create('material', 'club', data);
    keys.clear();
    await load();
    $('bearbeiten').close();
  });
};
$('abbrechen').onclick = () => $('bearbeiten').close();
$('entfernen').onclick = () => {
  if ($('entfernen').textContent !== t.reallyRemove) return void ($('entfernen').textContent = t.reallyRemove);
  void run(async () => {
    await remove('material', editing.id);
    await load();
    $('bearbeiten').close();
  });
};

document.onvisibilitychange = () => { // wieder da: Inzwischen kann jemand etwas geliehen haben
  if (!document.hidden && material && !$('bearbeiten').open && $('meldung').hidden) void run(load);
};

async function start() {
  if (!bridge) {
    bridge = await connect();
    const context = await useTheme(bridge);
    t = TEXTE[context.locale];
    manage = context.page === 'verwaltung';
    bridge.on('context.changed', ({ locale }) => {
      t = TEXTE[locale];
      draw();
    });
    draw();
  }
  await load();
}

draw();
void run(start);
