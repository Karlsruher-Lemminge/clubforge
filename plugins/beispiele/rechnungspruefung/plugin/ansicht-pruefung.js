// Rechnung einlesen, Spalten bestätigen, vergleichen
import { cent, entziffern, erkennen, FELDER, positionen } from './einlesen.js';
import { $, all, element, field, Hinweis, loadEvents, run, settings } from './gemeinsam.js';
import { pdfText } from './pdf.js';
import { pruefe, zeigeGeld } from './pruefen.js';
import { anzahl, monatsende, ortszeit, plusTage, zeigeTag, zeigeZeit } from './zeit.js';

let quelle; // Ergebnis von `erkennen`
let gelesen; // Ergebnis von `positionen`
let jahr;

export async function open() {
  $('ohne-slots').hidden = (await all('slots')).length > 0;
}

export function setup(zeige) {
  if (pdfText) {
    $('arten').textContent = 'CSV oder PDF';
    $('datei').accept += ',.pdf,application/pdf';
  }
  $('eingabe').onsubmit = (e) => { e.preventDefault(); run(einlesen); };
  // Nach dem Lesen einer Datei steht ihr Text im Feld. Neuer Text gilt dann statt der Datei.
  $('text').oninput = () => { $('datei').value = ''; };
  $('gelesen').onsubmit = (e) => { e.preventDefault(); run(() => vergleiche(zeige)); };
}

async function text() {
  const [datei] = $('datei').files;
  if (!datei) return $('text').value;
  if (datei.size > 20_000_000) throw new Hinweis('Die Datei ist größer als 20 MB. Ist es die richtige?');
  const bytes = new Uint8Array(await datei.arrayBuffer());
  if (String.fromCharCode(...bytes.slice(0, 5)) !== '%PDF-') {
    if (bytes[0] === 0x50 && bytes[1] === 0x4b) throw new Hinweis('Das ist eine Excel-Datei. Speichere sie als CSV, oder kopiere die Tabelle und füge sie hier ein.');
    return entziffern(bytes);
  }
  if (!pdfText) throw new Hinweis('PDF-Dateien liest diese Fassung nicht. Öffne die PDF, kopiere die Tabelle und füge sie unten ein.');
  let inhalt;
  try {
    inhalt = await pdfText(bytes);
  } catch (e) {
    console.error(e);
    throw new Hinweis('Diese PDF lässt sich hier nicht lesen. Öffne sie, kopiere die Tabelle und füge sie unten ein.');
  }
  if (!inhalt.trim()) throw new Hinweis('In dieser PDF steht kein Text, vermutlich ist sie gescannt. Tippe die Zeilen ab oder bitte das Bad um eine CSV.');
  return inhalt;
}

async function einlesen() {
  $('gelesen').hidden = true;
  const inhalt = await text();
  if (!inhalt.trim()) throw new Hinweis('Wähle eine Datei oder füge die Tabelle ein.');
  $('text').value = inhalt;
  quelle = erkennen(inhalt);
  jahr = /\b20\d\d\b/.exec(inhalt)?.[0];
  zeigeSpalten();
  auswerten(true);
  const { titel, gesamt } = $('gelesen').elements;
  const [erste] = gelesen.positionen.map((p) => p.datum).sort();
  titel.value = erste ? `Rechnung ${new Date(`${erste}T12:00:00Z`).toLocaleDateString('de-DE', { month: 'long', year: 'numeric', timeZone: 'UTC' })}` : '';
  gesamt.value = gelesen.gesamt === null ? '' : (gelesen.gesamt / 100).toFixed(2).replace('.', ',');
  $('gelesen').hidden = false;
  $('gelesen').querySelector('h2').focus();
}

/** Je Spalte der Tabelle eine Auswahl, mit Überschrift oder erstem Inhalt als Name */
function zeigeSpalten() {
  const breite = Math.max(0, ...quelle.zeilen.map((z) => z.length));
  const beispiel = (i) => quelle.zeilen.slice(quelle.kopf + 1).map((z) => z[i]).find(Boolean) ?? '';
  $('spalten').replaceChildren(...Array.from({ length: quelle.art === 'tabelle' ? breite : 0 }, (_, i) => {
    const l = field(`Spalte ${i + 1}: ${(quelle.zeilen[quelle.kopf]?.[i] || beispiel(i) || 'leer').slice(0, 40)}`, {}, 'select');
    const s = l.querySelector('select');
    s.append(...Object.entries(FELDER).map(([value, name]) => element('option', name, { value })));
    s.value = quelle.spalten[i] ?? '';
    s.onchange = () => { quelle.spalten[i] = s.value; auswerten(true); };
    return l;
  }));
}

function auswerten(neuerZeitraum) {
  gelesen = positionen(quelle, jahr);
  const { positionen: p, uebersprungen } = gelesen;
  const ohneBetrag = p.filter((x) => x.betrag === null).length;
  const ohneZeit = p.filter((x) => x.von === null || x.bis === null).length;
  $('gezaehlt').textContent = [`${anzahl(p.length, 'Position', 'Positionen')} gelesen, zusammen ${zeigeGeld(p.reduce((n, x) => n + (x.betrag ?? 0), 0))}.`,
    ohneBetrag && `${ohneBetrag} ohne Betrag.`, ohneZeit && `${ohneZeit} ohne vollständige Uhrzeit.`, uebersprungen.length && `${anzahl(uebersprungen.length, 'Zeile', 'Zeilen')} nicht verstanden, bitte unten ansehen.`].filter(Boolean).join(' ');
  const offen = $('offen-zeilen');
  offen.hidden = !uebersprungen.length;
  offen.open = uebersprungen.some((u) => /\d,\d\d/.test(u.text));
  offen.querySelector('summary').textContent = `Nicht als Position gelesen (${uebersprungen.length})`;
  offen.querySelector('ul').replaceChildren(...uebersprungen.map((u) => element('li', `Zeile ${u.zeile}: ${u.text}`)));
  const kopf = element('tr');
  kopf.append(...['Zeile', 'Datum', 'Zeit', 'Bad, Becken', 'Anzahl', 'Preis', 'Betrag'].map((t) => element('th', t)));
  $('tabelle').replaceChildren(kopf, ...p.map((x) => {
    const tr = element('tr');
    const zeit = x.von === null ? '–' : `${zeigeZeit(x.von)}–${x.bis === null ? '?' : zeigeZeit(x.bis)}`;
    tr.append(...[x.zeile, zeigeTag(x.datum), zeit, x.ort || '–', x.menge === null ? '–' : String(x.menge).replace('.', ','), x.preis === null ? '–' : zeigeGeld(x.preis), x.betrag === null ? '–' : zeigeGeld(x.betrag)].map((t) => element('td', String(t))));
    return tr;
  }));
  if (neuerZeitraum && p.length) {
    const tage = p.map((x) => x.datum).sort();
    $('gelesen').elements.von.value = `${tage[0].slice(0, 7)}-01`;
    $('gelesen').elements.bis.value = monatsende(tage.at(-1));
  }
}

async function vergleiche(zeige) {
  const f = $('gelesen').elements;
  const [von, bis] = [f.von.value, f.bis.value];
  const gesamt = f.gesamt.value.trim() ? cent(f.gesamt.value) : null;
  if (!gelesen.positionen.length) throw new Hinweis('Es gibt keine Position zu prüfen. Stell oben die Spalten ein: Gebraucht werden Datum und Uhrzeit oder Betrag.');
  if (bis < von) throw new Hinweis('Das Ende des Zeitraums liegt vor dem Anfang.');
  if (bis > plusTage(von, 1100)) throw new Hinweis('Der Zeitraum ist länger als drei Jahre. Ist ein Datum falsch gelesen?');
  if (f.gesamt.value.trim() && gesamt === null) throw new Hinweis('Die Rechnungssumme ist keine Zahl. Schreib sie zum Beispiel als 1.234,56.');
  const slots = (await all('slots')).map((r) => ({ id: r.id, ...r.data }));
  if (!slots.length) throw new Hinweis('Leg zuerst unter „Zuordnung“ mindestens einen Slot an.');
  const jetzt = new Date().toISOString();
  const toleranz = Number.isFinite(settings.toleranz) ? Math.max(0, settings.toleranz) : 5;
  const { befunde, stimmt, summe } = pruefe({ positionen: gelesen.positionen, slots, termine: await loadEvents(von, bis), von, bis, jetzt, land: settings.bundesland || null, toleranz, gesamt });
  await zeige('ergebnis', {
    data: {
      kennung: crypto.randomUUID(), titel: f.titel.value.trim() || 'Rechnung', erstellt: ortszeit(jetzt).datum, von, bis, summe_cent: summe, ...(gesamt === null ? {} : { gesamt_cent: gesamt }),
      positionen: gelesen.positionen.length, stimmt: stimmt.length,
      befunde: befunde.map(({ id, stufe, art, datum, ort, text }) => ({ id: id.slice(0, 200), stufe, art, ...(datum ? { datum } : {}), ...(ort ? { ort: ort.slice(0, 200) } : {}), text: text.length > 900 ? `${text.slice(0, 899)}…` : text })),
    },
    stimmt,
    vorschlaege: new Map(befunde.filter((b) => b.vorschlag).map((b) => [b.id.slice(0, 200), b.vorschlag])),
  });
}
