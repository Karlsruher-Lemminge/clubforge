// Slots pflegen: gemietete Zeit ↔ Terminreihen
import { cent } from './einlesen.js';
import { $, all, button, element, field, Hinweis, loadEvents, remove, run, save, sureButton, toast } from './gemeinsam.js';
import { neueReihen, reihen as alsReihen, slotName, zeigeGeld } from './pruefen.js';
import { anzahl, ortszeit, plusTage, TAGE, wochentag, zeigeTag, zeigeZeit } from './zeit.js';

let slots = [];
let bekannt = []; // Terminreihen der letzten und nächsten Monate
let old = null;
let kennung;
const form = $('slot-formular');
const f = form.elements;
const alsZahl = (feld) => (feld.value === '' ? undefined : Number(feld.value));

export async function open(vorschlag) {
  const heute = ortszeit(Date.now()).datum;
  // Von einer älteren Rechnung aus zählt deren Zeit, nicht heute
  const mitte = vorschlag && vorschlag.datum < heute ? vorschlag.datum : heute;
  const [datensaetze, termine] = await Promise.all([all('slots'), loadEvents(plusTage(mitte, -400), plusTage(heute, 180))]);
  bekannt = alsReihen(termine);
  slots = datensaetze.sort((a, b) => a.data.bad.localeCompare(b.data.bad, 'de') || a.data.wochentag - b.data.wochentag || a.data.von.localeCompare(b.data.von));
  form.hidden = true;
  zeichne();
  if (vorschlag) bearbeite(null, { bad: vorschlag.ort.slice(0, 80), wochentag: wochentag(vorschlag.datum), von: vorschlag.von === null ? '' : zeigeZeit(vorschlag.von), bis: vorschlag.bis === null ? '' : zeigeZeit(vorschlag.bis), preise: vorschlag.preis > 0 ? [{ cent: vorschlag.preis }] : [] });
}

export function setup() {
  f.wochentag.append(...TAGE.slice(1).map((t, i) => element('option', t, { value: i + 1 })));
  $('neuer-slot').onclick = () => bearbeite(null, {});
  $('neuer-preis').onclick = () => preisZeile({});
  $('neue-reihe').onclick = () => reihenZeile({});
  $('slot-abbrechen').onclick = () => { form.hidden = true; $('neuer-slot').focus(); };
  form.onsubmit = (e) => { e.preventDefault(); run(speichern, open); };
}

const zeitraum = ({ ab, bis }) => [ab && `ab ${zeigeTag(ab)}`, bis && `bis ${zeigeTag(bis)}`].filter(Boolean).join(' ');

function zeichne() {
  $('keine-slots').hidden = slots.length > 0;
  $('slots').replaceChildren(...slots.map((r) => {
    const s = r.data;
    const li = element('li');
    const preis = s.preise.map((p) => `${zeigeGeld(p.cent)}${p.ab ? ` ab ${zeigeTag(p.ab)}` : ''}`).join(', ');
    li.append(element('strong', slotName(s)), element('p', [anzahl(s.bahnen, 'Bahn', 'Bahnen'), preis && `${preis} je Einheit`, zeitraum({ ab: s.ab, bis: s.bis_datum })].filter(Boolean).join(' · ')));
    for (const x of s.reihen) {
      const jetzt = bekannt.find((b) => b.event_id === x.event_id);
      const name = jetzt && jetzt.titel !== x.titel ? `${jetzt.titel} (bisher „${x.titel}“)` : x.titel;
      li.append(element('p', `Termine: ${name} ${zeitraum(x)}${jetzt ? '' : ' (zurzeit nicht zu sehen)'}`.trim(), { className: jetzt ? '' : 'warnung' }));
    }
    if (!s.reihen.length) li.append(element('p', 'Noch keine Terminreihe zugeordnet', { className: 'warnung' }));
    const alle = slots.map((x) => ({ id: x.id, ...x.data }));
    for (const neu of neueReihen(s, alle, bekannt)) {
      li.append(element('p', `Neue Reihe mit gleichem Namen: ${neu.titel} (${neu.zeiten.map((t) => `${TAGE[t[0]].slice(0, 2)} ${t.slice(2)}`).join(', ')}). Sie entsteht, wenn jemand die Serie mit „ab hier alle“ ändert.`, { className: 'warnung' }),
        button(`${neu.titel} dazunehmen`, () => run(async () => {
          await save('slots', { ...s, reihen: [...s.reihen, { event_id: neu.event_id, titel: neu.titel }] }, r);
          await open();
          toast('Terminreihe dazugenommen');
        }, open)));
    }
    const aendern = button('Ändern', () => bearbeite(r, s));
    aendern.setAttribute('aria-label', `${slotName(s)} ändern`);
    li.append(aendern, sureButton('Löschen', () => run(async () => { await remove('slots', r); await open(); }, open)));
    return li;
  }));
}

function weg(zeile) {
  zeile.append(button('Entfernen', () => zeile.remove()));
  return zeile;
}
function preisZeile({ cent: c, ab }) {
  const z = element('div', '', { className: 'zeile' });
  z.append(field('Preis in €', { name: 'preis', inputMode: 'decimal', value: c === undefined ? '' : (c / 100).toFixed(2).replace('.', ',') }), field('gültig ab (leer: schon immer)', { name: 'preis_ab', type: 'date', value: ab ?? '' }));
  $('preise').append(weg(z));
}
function reihenZeile({ event_id, titel, ab, bis }) {
  const z = element('div', '', { className: 'zeile' });
  const l = field('Terminreihe', { name: 'reihe' }, 'select');
  const s = l.querySelector('select');
  // Was zu Wochentag und Beginn passt, steht oben
  const passt = (r) => (r.zeiten.includes(`${f.wochentag.value} ${f.von.value}`) ? 0 : r.zeiten.some((t) => t.startsWith(`${f.wochentag.value} `)) ? 1 : 2);
  s.append(element('option', 'Bitte wählen', { value: '' }), ...[...bekannt].sort((a, b) => passt(a) - passt(b) || a.titel.localeCompare(b.titel, 'de')).map((r) =>
    element('option', [r.titel, r.zeiten.slice(0, 3).map((t) => `${TAGE[t[0]].slice(0, 2)} ${t.slice(2)}`).join(', '), r.orte[0], r.fruehere.length && `früher ${r.fruehere.at(-1)}`].filter(Boolean).join(' · '), { value: r.event_id })));
  if (event_id && !bekannt.some((r) => r.event_id === event_id)) s.append(element('option', `${titel} (zurzeit nicht zu sehen)`, { value: event_id }));
  s.value = event_id ?? '';
  s.dataset.titel = titel ?? '';
  z.append(l, field('ab (freiwillig)', { name: 'reihe_ab', type: 'date', value: ab ?? '' }), field('bis (freiwillig)', { name: 'reihe_bis', type: 'date', value: bis ?? '' }));
  $('reihen').append(weg(z));
}

function bearbeite(r, s) {
  old = r;
  kennung = r?.data.kennung ?? crypto.randomUUID();
  form.reset();
  form.querySelector('h2').textContent = r ? 'Slot ändern' : 'Neuer Slot';
  for (const name of ['bad', 'becken', 'rechnungsname', 'wochentag', 'von', 'bis', 'bahnen', 'einheit_min', 'ab', 'bis_datum']) if (s[name] !== undefined) f[name].value = s[name];
  if (!r) { f.bahnen.value ||= 1; f.einheit_min.value ||= 60; }
  form.querySelector('details').open = Boolean(s.ab || s.bis_datum);
  $('preise').replaceChildren();
  $('reihen').replaceChildren();
  for (const p of s.preise?.length ? s.preise : [{}]) preisZeile(p);
  for (const x of s.reihen?.length ? s.reihen : [{}]) reihenZeile(x);
  $('reihen-hinweis').textContent = bekannt.length ? 'Teilen sich zwei Gruppen die Zeit, wähle beide Reihen. Löst eine neue Reihe eine alte ab, setze bei der alten „bis“ und bei der neuen „ab“.' : 'Du siehst zurzeit keine Termine in clubforge. Ohne Terminreihe lässt sich nichts vergleichen. Lass dich in die Gruppen aufnehmen, deren Bahnen du prüfst.';
  form.hidden = false;
  form.querySelector('h2').focus();
}

async function speichern() {
  const zeilen = (id) => [...$(id).children].map((z) => Object.fromEntries([...z.querySelectorAll('input, select')].map((i) => [i.name, i])));
  const preise = zeilen('preise').filter((z) => z.preis.value.trim() || z.preis_ab.value).map((z) => {
    const c = cent(z.preis.value);
    if (c === null || c < 0) throw new Hinweis('Ein Preis ist keine Zahl. Schreib ihn zum Beispiel als 12,50.');
    return { cent: c, ...(z.preis_ab.value ? { ab: z.preis_ab.value } : {}) };
  });
  if (new Set(preise.map((p) => p.ab ?? '')).size < preise.length) throw new Hinweis('Zwei Preise gelten ab demselben Datum. Gib beim neueren an, ab wann er gilt.');
  const reihen = zeilen('reihen').filter((z) => z.reihe.value).map(({ reihe, reihe_ab: ab, reihe_bis: bis }) => {
    if (ab.value && bis.value && bis.value < ab.value) throw new Hinweis('Bei einer Terminreihe liegt „bis“ vor „ab“.');
    return { event_id: reihe.value, titel: (bekannt.find((r) => r.event_id === reihe.value)?.titel ?? reihe.dataset.titel).slice(0, 200), ...(ab.value ? { ab: ab.value } : {}), ...(bis.value ? { bis: bis.value } : {}) };
  });
  if (f.von.value === f.bis.value) throw new Hinweis('Beginn und Ende sind gleich.');
  if (f.ab.value && f.bis_datum.value && f.bis_datum.value < f.ab.value) throw new Hinweis('Der Slot endet vor seinem Beginn.');
  const data = { kennung, bad: f.bad.value.trim(), becken: f.becken.value.trim(), rechnungsname: f.rechnungsname.value.trim() || undefined, wochentag: Number(f.wochentag.value), von: f.von.value, bis: f.bis.value,
    bahnen: Number(f.bahnen.value), einheit_min: alsZahl(f.einheit_min), preise, reihen, ab: f.ab.value || undefined, bis_datum: f.bis_datum.value || undefined };
  if (!data.bad) throw new Hinweis('Bitte gib das Bad an.');
  await save('slots', JSON.parse(JSON.stringify(data)), old); // lässt leere Felder weg
  await open();
  toast('Slot gespeichert');
}
