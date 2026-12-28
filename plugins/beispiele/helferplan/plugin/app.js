import { connect } from './clubforge-plugin.js';
import { useTheme } from './farben.js';
import { copyYear, firstYear, isoDay, KINDS, ofYear, ROLES, status, years } from './plan.js';
import { TEXTE } from './texte.js';

const $ = (id) => document.getElementById(id);
const signForm = $('eintragen').querySelector('form');
const editForm = $('bearbeiten').querySelector('form');
let bridge;
let t = TEXTE[navigator.language.startsWith('en') ? 'en' : 'de']; // bis die App ihre Sprache nennt
let group = null; // { id, name, admin }
let events = null; // null: noch nicht geladen
let entries = [];
let year = null;
let view = 'plan';
let onlyOpen = false;
let current = null; // Veranstaltung im offenen Dialog, null beim Anlegen
let busy = false;
let again = null; // was der Knopf an der Meldung wiederholt; null: Er schließt sie nur
const keys = new Map(); // je Versuch ein Schlüssel: Nach einem Abbruch entsteht beim zweiten Mal nichts doppelt
const today = () => isoDay(new Date());

// ---------------------------------------------------------------- Brücke

const waits = (e) => e.code === 'offline' || e.code === 'timeout';
const message = (e) => {
  const code = waits(e) ? 'offline' : (e.details?.problem ?? e.code);
  return t.errors[code] ?? t.failed(code ?? e.message);
};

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
  const dialog = document.querySelector('dialog[open]');
  if (dialog) dialog.querySelector('.fehler').textContent = '';
  document.body.setAttribute('aria-busy', 'true');
  try {
    await action();
  } catch (e) {
    console.error(e);
    if (!waits(e) && events) await load().catch(() => {}); // jemand war schneller: gleich den neuen Stand zeigen
    again = waits(e) || !events ? action : null;
    if (dialog?.open && e.code !== 'conflict') dialog.querySelector('.fehler').textContent = message(e);
    else {
      dialog?.close();
      say(message(e));
    }
  }
  document.body.removeAttribute('aria-busy');
  busy = false;
  draw();
}

async function all(collection) {
  const records = [];
  let cursor;
  do {
    const page = await bridge.call('records.list', { collection, limit: 200, ...(cursor ? { cursor } : {}) });
    records.push(...page.records);
    cursor = page.next_cursor;
  } while (cursor);
  return records.reverse(); // älteste zuerst
}

async function load() {
  [events, entries] = [await all('veranstaltungen'), await all('eintragungen')];
  year ??= firstYear(events, today());
}

async function create(collection, data) {
  const attempt = JSON.stringify([collection, data]);
  if (!keys.has(attempt)) keys.set(attempt, crypto.randomUUID());
  try {
    const made = await bridge.call('records.put', { collection, owner: { type: 'rudel', id: group.id }, data, key: keys.get(attempt) });
    keys.delete(attempt);
    return made;
  } catch (e) {
    if (!waits(e)) keys.delete(attempt); // sonst vielleicht doch gespeichert: Schlüssel behalten
    throw e;
  }
}
const change = (r, data) => bridge.call('records.put', { collection: r.collection, id: r.id, owner: r.owner, version: r.version, data });
async function remove(r) {
  try {
    await bridge.call('records.delete', { collection: r.collection, id: r.id });
  } catch (e) {
    if (e.code !== 'not_found') throw e; // schon weg ist auch gut
  }
}
const toast = (text) => bridge.call('ui.toast', { text: text.slice(0, 200), kind: 'success' });

// ---------------------------------------------------------------- Zeichnen

/** Text immer als Text, nie als HTML: Namen schreiben andere Leute */
function el(tag, props = {}, ...children) {
  const { aria = {}, ...rest } = props;
  const e = Object.assign(document.createElement(tag), rest);
  for (const [k, v] of Object.entries(aria)) e.setAttribute(k.startsWith('data-') || k === 'role' || k === 'scope' ? k : `aria-${k}`, v);
  e.append(...children.filter((c) => c !== null && c !== false));
  return e;
}
/** `id` ist je Knopf fest, damit der Fokus das Neuzeichnen überlebt */
const button = (id, text, onclick, className = '', aria = {}) => el('button', { id, type: 'button', className, textContent: text, onclick, aria });

const format = (day, options) => new Date(`${day}T12:00`).toLocaleDateString(document.documentElement.lang, options);
const long = (day) => format(day, { weekday: 'short', day: 'numeric', month: 'long' });
const person = (x) => (x.name ?? t.noName) + (x.mine ? ` (${t.you})` : '');

function dates({ tag, bis_tag, zeitraum }) {
  if (!tag) return zeitraum ? `${zeitraum}, ${t.dayOpen}` : t.dayOpen;
  return bis_tag && bis_tag !== tag ? `${long(tag)} – ${long(bis_tag)}` : long(tag);
}
const time = ({ beginn, ende }) => (beginn ? t.clock(beginn, ende) : t.timeOpen);

function dayTile({ tag, zeitraum }) {
  if (!tag) return el('div', { className: 'tag offen', aria: { hidden: true } }, el('span', { textContent: zeitraum?.slice(0, 3) ?? '' }), el('b', { textContent: '?' }));
  return el('div', { className: 'tag', aria: { hidden: true } }, el('span', { textContent: format(tag, { weekday: 'short' }) }), el('b', { textContent: Number(tag.slice(8)) }), el('span', { textContent: format(tag, { month: 'short' }) }));
}

function names(list, needed) {
  if (!list.length) return el('span', { className: needed ? 'fehlt' : 'klein', textContent: needed ? t.stillOpen : t.nobody });
  return el('ul', {}, ...list.map((x) => el('li', { className: x.mine ? 'ich' : '' }, person(x), x.data.startet ? el('small', { textContent: ` ${t.starts}` }) : null)));
}

function card(e) {
  const s = status(e, entries, today());
  const d = e.data;
  const off = e.event?.cancelled && !!d.tag;
  const state = s.missing ? t.missing(s.missing) : s.leadMissing ? t.leadMissing : t.enough;
  const good = !s.missing && !s.leadMissing;
  const actions = el('div', { className: 'knopfreihe' });
  if (!s.past && !off) actions.append(s.mine
    ? button(`m-${e.id}`, t.change, () => openSign(e), 'leise', { label: `${d.titel}: ${t.change}` })
    : button(`m-${e.id}`, t.take, () => openSign(e), good ? 'leise' : '', { label: `${d.titel}: ${t.take}` }));
  if (e.event && !off) actions.append(button(`t-${e.id}`, t.toEvent, () => void run(() => goTo(e.event.path)), 'text', { label: `${d.titel}: ${t.toEvent}` }));
  return el('li', { className: `karte${s.past || off ? ' vorbei' : ''}` },
    dayTile(d),
    el('div', { className: 'wer' }, el('h2', { textContent: d.titel }),
      el('p', { className: 'klein' }, `${dates(d)}, ${time(d)}`, el('br'), d.ort || t.placeOpen),
      off || s.past ? el('p', { className: 'marke', textContent: off ? t.cancelled : t.past }) : d.art === 'oeffentlich' ? el('p', { className: 'marke', textContent: t.oeffentlich }) : null),
    el('div', { className: 'stand' }, el('p', {}, el('span', { textContent: t.count(s.count, d.helfer) }), ' ', el('strong', { className: good ? 'gut' : 'fehlt', textContent: state })),
      el('div', { className: `balken${good ? ' gut' : ''}`, aria: { hidden: true } }, ...Array.from({ length: Math.max(d.helfer, 1) }, (_, i) => el('i', { className: i < s.count ? 'voll' : '' })))),
    el('dl', {}, ...ROLES.filter((r) => r !== 'lehrling' || s.byRole[r].length).map((r) => el('div', {}, el('dt', { textContent: t[r] }), el('dd', {}, names(s.byRole[r], r === 'haupt' && !s.past && !off))))),
    actions);
}
const cap = (x) => x[0].toUpperCase() + x.slice(1);

function drawPlan(list) {
  const open = list.filter((e) => { const s = status(e, entries, today()); return !s.past && !e.event?.cancelled && (s.missing || s.leadMissing); });
  const shown = onlyOpen ? open : list;
  return [
    el('div', { className: 'zeile' }, el('p', { textContent: t.need(open.length, list.length) }),
      open.length && open.length < list.length ? button('offene', t.onlyOpen, () => { onlyOpen = !onlyOpen; draw(); }, 'pille', { pressed: onlyOpen }) : null),
    el('ul', { className: 'karten' }, ...shown.map(card)),
  ];
}

function drawTable(list) {
  const cell = (people, free) => el('td', { className: people.length || !free ? '' : 'fehlt' }, people.length ? people.map((x) => person(x) + (x.data.startet ? ` (${t.starts})` : '')).join(', ') : free ? t.free : '');
  const head = [t.event, t.date, t.haupt, t.helfer, t.lehrling];
  return [el('div', { className: 'rollen', tabIndex: 0, aria: { role: 'region', label: t.tabelle } }, el('table', {},
    el('thead', {}, el('tr', {}, ...head.map((h) => el('th', { textContent: h, aria: { scope: 'col' } })))),
    el('tbody', {}, ...list.map((e) => {
      const s = status(e, entries, today());
      return el('tr', {}, el('th', { aria: { scope: 'row' } }, e.data.titel, el('small', { textContent: e.data.ort || t.placeOpen })),
        el('td', {}, dates(e.data), el('small', { textContent: time(e.data) })),
        cell(s.byRole.haupt, true), cell(s.byRole.helfer, s.missing > 0), cell(s.byRole.lehrling, false));
    }))))];
}

function drawManage(list) {
  return [
    el('ul', { className: 'reihen' }, ...list.map((e) => el('li', {}, el('button', { id: `e-${e.id}`, type: 'button', onclick: () => openEdit(e), aria: { label: t.editLabel(e.data.titel) } },
      el('span', {}, el('b', { textContent: e.data.titel }), el('small', { textContent: `${dates(e.data)}, ${time(e.data)}` }), el('small', { textContent: e.data.ort || t.placeOpen })),
      el('span', { className: 'text', textContent: t.edit }))))),
    button('neu', `+ ${t.add}`, () => openEdit(null)),
  ];
}

function drawEmpty() {
  const last = ofYear(events, year - 1);
  const box = el('div', { id: 'leer' }, el('h2', { textContent: t.emptyTitle(year) }), el('p', { textContent: group.admin ? t.emptyManage : t.emptyText }));
  if (!group.admin) return [box];
  if (last.length) box.append(button('kopieren', t.copy(year - 1), () => void run(copy)), el('p', { className: 'klein', textContent: t.copyHelp }));
  box.append(button('neu', t.add, () => openEdit(null), last.length ? 'leise' : ''));
  return [box];
}

function draw() {
  for (const e of document.querySelectorAll('[data-t]')) e.textContent = t[e.dataset.t];
  editForm.elements.zeitraum.placeholder = t.aboutHint;
  for (const b of editForm.querySelectorAll('[data-step]')) b.setAttribute('aria-label', b.dataset.step > 0 ? t.more : t.less);
  document.body.classList.toggle('da', !!events);
  if (!events) {
    $('inhalt').replaceChildren(...($('meldung').hidden ? [el('p', { className: 'nur-vorlesen', textContent: t.wait }), ...[1, 2, 3].map(() => el('div', { className: 'wartet' }))] : []));
    return;
  }
  const focus = document.activeElement?.id;
  const views = ['plan', 'tabelle', ...(group.admin ? ['verwaltung'] : [])];
  $('ansichten').setAttribute('aria-label', t.views);
  $('ansichten').replaceChildren(...views.map((v) => button(`a-${v}`, t[v], () => { view = v; draw(); }, '', { pressed: v === view })));
  $('jahre').setAttribute('aria-label', t.year);
  $('jahre').replaceChildren(...years(events, today()).map((y) => button(`j-${y}`, String(y), () => { [year, onlyOpen] = [y, false]; draw(); }, 'pille', { pressed: y === year })));
  const list = ofYear(events, year);
  $('inhalt').replaceChildren(...(list.length ? { plan: drawPlan, tabelle: drawTable, verwaltung: drawManage }[view](list) : drawEmpty()));
  if (focus && document.activeElement?.id !== focus) $(focus)?.focus({ preventScroll: true });
}

// ---------------------------------------------------------------- Eintragen

/** In der App führt der Knopf zum Termin; im Browser des Handys gibt es die App dahinter nicht */
async function goTo(path) {
  try {
    await bridge.call('ui.navigate', { path });
  } catch (e) {
    if (e.code !== 'unavailable') throw e;
    await bridge.call('ui.toast', { text: t.noEvent, kind: 'info' });
  }
}

/** Ohne Zustimmung weiß die Seite nicht, welche Eintragung der Person gehört; gefragt wird erst, wenn sie sich einträgt */
function openSign(e) {
  void run(async () => {
    if (entries.some((x) => x.mine === null) || !entries.length) {
      await bridge.call('identity.token', {});
      await load();
    }
    current = events.find((x) => x.id === e.id);
    if (!current) return;
    const s = status(current, entries, today());
    const chosen = s.mine?.data.aufgabe ?? 'helfer';
    $('eintragen-titel').textContent = t.signUpFor(current.data.titel);
    $('aufgaben').replaceChildren(...ROLES.map((r) => {
      const full = r === 'haupt' && s.leadFull && chosen !== r;
      return el('label', { className: full ? 'aus' : '' }, el('input', { type: 'radio', name: 'aufgabe', value: r, checked: r === chosen, disabled: full }),
        el('span', {}, el('b', { textContent: t[`as${cap(r)}`] }), el('small', { textContent: full ? t.full : t[`help${cap(r)}`] })));
    }));
    signForm.elements.startet.checked = !!s.mine?.data.startet;
    $('eintragen-ok').textContent = s.mine ? t.save : t.signUp;
    const locked = s.closed && !group.admin;
    $('austragen').hidden = !s.mine || locked;
    $('zuspaet').hidden = !locked;
    signForm.querySelector('.fehler').textContent = '';
    $('eintragen').showModal();
  });
}

signForm.onsubmit = (e) => {
  e.preventDefault();
  const data = { veranstaltung: current.id, aufgabe: signForm.elements.aufgabe.value, ...(signForm.elements.startet.checked ? { startet: true } : {}) };
  void run(async () => {
    const { mine } = status(current, entries, today());
    await (mine ? change(mine, data) : create('eintragungen', data));
    await load();
    $('eintragen').close();
    await toast(mine ? t.saved : t.signedUp(current.data.titel));
  });
};
$('austragen').onclick = () => void run(async () => {
  await remove(status(current, entries, today()).mine);
  await load();
  $('eintragen').close();
  await toast(t.signedOut(current.data.titel));
});

// ---------------------------------------------------------------- Verwaltung

const FIELDS = ['titel', 'ort', 'tag', 'bis_tag', 'zeitraum', 'beginn', 'ende'];

function openEdit(e) {
  current = e;
  const d = e?.data ?? { art: 'intern', ...KINDS.intern };
  $('bearbeiten-titel').textContent = e ? t.edit : t.add;
  for (const f of FIELDS) editForm.elements[f].value = d[f] ?? '';
  editForm.elements.art.value = d.art;
  editForm.elements.helfer.value = d.helfer;
  editForm.elements.haupt.value = d.haupt;
  for (const f of ['tag', 'bis_tag']) Object.assign(editForm.elements[f], { min: `${year}-01-01`, max: `${year}-12-31` });
  editForm.querySelector('.fehler').textContent = '';
  Object.assign($('loeschen'), { hidden: !e, textContent: t.remove });
  drawPeople();
  drawDay();
  $('bearbeiten').showModal();
}

function drawPeople() {
  const list = current ? entries.filter((x) => x.data.veranstaltung === current.id) : [];
  $('personen').hidden = !list.length;
  $('personen').querySelector('ul').replaceChildren(...list.map((x) => el('li', {}, el('span', {}, person(x), el('small', { textContent: t[`as${cap(x.data.aufgabe)}`] })),
    button(`p-${x.id}`, t.leave, () => void run(async () => { await remove(x); await load(); drawPeople(); }), 'leise', { label: t.removePerson(person(x)) }))));
}

function drawDay() {
  const fixed = !!editForm.elements.tag.value;
  $('ungefaehr').hidden = fixed;
  editForm.querySelector('.mit-tag').hidden = !fixed;
}
editForm.elements.tag.oninput = drawDay;
for (const r of editForm.elements.art) r.onchange = () => {
  for (const [f, v] of Object.entries(KINDS[r.value])) editForm.elements[f].value = v;
};
editForm.addEventListener('click', (e) => {
  const step = Number(e.target.dataset?.step);
  if (!step) return;
  const input = e.target.parentElement.querySelector('input');
  input.value = Math.min(input.max, Math.max(input.min, Number(input.value) + step));
});
editForm.onsubmit = (e) => {
  e.preventDefault();
  const v = Object.fromEntries(new FormData(editForm));
  const data = { titel: v.titel.trim(), jahr: current?.data.jahr ?? year, art: v.art, helfer: Number(v.helfer), haupt: Number(v.haupt) };
  for (const f of FIELDS.slice(1)) if (v[f]?.trim()) data[f] = v[f].trim();
  if (data.tag) delete data.zeitraum;
  else delete data.bis_tag;
  if (data.bis_tag === data.tag) delete data.bis_tag;
  void run(async () => {
    await (current ? change(current, data) : create('veranstaltungen', data));
    await load();
    $('bearbeiten').close();
    await toast(t.saved);
  });
};
$('loeschen').onclick = () => {
  if ($('loeschen').textContent !== t.reallyRemove) return void ($('loeschen').textContent = t.reallyRemove);
  void run(async () => {
    await remove(current);
    await load();
    $('bearbeiten').close();
    await toast(t.removed);
  });
};

async function copy() {
  const list = copyYear(events, year - 1, (day) => format(day, { month: 'long' }));
  for (const data of list) await create('veranstaltungen', data);
  await load();
  await toast(t.copied(list.length));
}

// ---------------------------------------------------------------- Start

for (const b of document.querySelectorAll('.zu')) b.onclick = () => b.closest('dialog').close();
$('nochmal').onclick = () => (again ? void run(again) : say(''));
document.onvisibilitychange = () => { // wieder da: Inzwischen kann sich jemand eingetragen haben
  if (!document.hidden && events && !document.querySelector('dialog[open]') && $('meldung').hidden) void run(load);
};

async function start() {
  if (!bridge) {
    bridge = await connect();
    const context = await useTheme(bridge);
    t = TEXTE[context.locale];
    group = context.group;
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
