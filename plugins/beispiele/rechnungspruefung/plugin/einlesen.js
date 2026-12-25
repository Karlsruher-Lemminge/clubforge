// Macht aus eingefügtem Text, CSV oder dem Text einer PDF Rechnungspositionen. Reine Funktionen.
// Eine Position: { zeile, datum, von, bis, ort, menge, preis, betrag }; Zeiten in Minuten, Geld in Cent, Unbekanntes ist null.
// Was sich nicht lesen lässt, steht in `uebersprungen`. Es darf nie still verschwinden.
import { gibtEs } from './zeit.js';

export const FELDER = {
  '': 'nicht benutzen', datum: 'Datum', zeit: 'Uhrzeit von–bis', von: 'Beginn', bis: 'Ende', dauer: 'Dauer', ort: 'Bad, Becken, Beschreibung',
  menge: 'Anzahl Einheiten', preis: 'Preis je Einheit', betrag: 'Betrag',
};
/** Reihenfolge zählt: „Gesamtpreis“ ist ein Betrag, „Preis“ ein Einzelpreis, „von-bis“ keine Spalte „von“ */
const KOPF = [
  ['betrag', /gesamt|betrag|summe|total|netto/], ['preis', /preis|^ep$|satz|tarif/], ['zeit', /uhrzeit|zeitraum|nutzungszeit|von.*bis|^zeit/], ['datum', /datum|^tag$|^termin/],
  ['dauer', /dauer|stunden|^std|minuten|^min$/], ['menge', /menge|anzahl|einheit|^ue$|bahnen/], ['von', /^von|beginn|start/], ['bis', /^bis|ende/],
  ['ort', /bad|becken|objekt|ort|halle|bereich|beschreibung|bezeichnung|leistung|artikel|bahn|text/],
];
const TRENNER = '\\s*(?:-|–|—|bis)\\s*';
const UHR = '([01]?\\d|2[0-4])(?:[:.]([0-5]\\d))?';
const SPANNE = new RegExp(`(?<![\\d.,])${UHR}\\s*(?:uhr)?${TRENNER}${UHR}(?:\\s*uhr)?(?![\\d,]|\\.\\d)`, 'i');
const GELD = /(?<![\d.,])-?(?:\d{1,3}(?:\.\d{3})+|\d+),\d{2}(?!\d)-?/g;
const SUMME = /^\W*(zwischensumme|gesamt|summe|rechnungs(betrag|summe)|end(betrag|summe)|zu zahlen|zahlbetrag|netto|brutto|(zzgl\.?|inkl\.?|\d+ ?%)?.{0,12}\b(mwst|ust|mehrwertsteuer|umsatzsteuer))/i;

/** „1.234,56 €“, „-12,00“, „12,00-“ und „1234.56“ → Zahl, sonst null */
export function zahl(text) {
  let t = String(text ?? '').replace(/€|eur(o)?\b|[\s\u00a0']/gi, '').replace('−', '-');
  if (/^[\d.,]+-$/.test(t)) t = `-${t.slice(0, -1)}`;
  if (t.includes(',')) t = t.replaceAll('.', '').replace(',', '.');
  else if (/^-?\d{1,3}(\.\d{3})+$/.test(t)) t = t.replaceAll('.', '');
  return /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : null;
}
export const cent = (text) => { const n = zahl(text); return n === null ? null : Math.round(n * 100); };

/** Findet das erste Datum. `jahr` gilt, wenn die Rechnung nur „05.10.“ schreibt. */
export function datum(text, jahr) {
  const t = String(text ?? '');
  let m = /(\d{4})-(\d\d)-(\d\d)/.exec(t);
  if (m) return gibtEs(m[0]) ? m[0] : null;
  m = /(?<!\d)(\d{1,2})[./](\d{1,2})[./](\d{4}|\d{2})?(?!\d)/.exec(t);
  if (!m || (!m[3] && !jahr)) return null;
  const j = m[3] ? (m[3].length === 2 ? `20${m[3]}` : m[3]) : String(jahr);
  const d = `${j}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return gibtEs(d) ? d : null;
}
const OHNE_DATUM = /\d{4}-\d\d-\d\d|(?<!\d)\d{1,2}[./]\d{1,2}[./](?:\d{4}|\d{2}(?!\d))?/g;

export function uhrzeit(text) {
  const m = new RegExp(`^\\s*${UHR}(?:[:.]\\d\\d)?\\s*(?:uhr|h)?\\s*$`, 'i').exec(String(text ?? ''));
  return m ? Number(m[1]) * 60 + Number(m[2] ?? 0) : null;
}
/** „18:00-19:30 Uhr“, „18.00 bis 19.30“, „18-20 Uhr“ → [1080, 1170] */
export function spanne(text) {
  const m = SPANNE.exec(String(text ?? '').replace(OHNE_DATUM, ' '));
  if (!m || !(m[2] || m[4] || /uhr/i.test(m[0]))) return null; // „1-2“ könnte alles sein
  const von = Number(m[1]) * 60 + Number(m[2] ?? 0);
  const bis = Number(m[3]) * 60 + Number(m[4] ?? 0);
  return [von, bis <= von ? bis + 1440 : bis];
}
/** „1,5 Std“, „90 min“, „1:30“ → Minuten. Eine nackte Zahl bis 12 sind Stunden. */
export function dauer(text) {
  const t = String(text ?? '').trim();
  const m = /^(\d{1,2}):([0-5]\d)/.exec(t);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  const n = zahl(t.replace(/[a-zäöü. ]+$/i, ''));
  if (n === null || n <= 0) return null;
  return Math.round(/min/i.test(t) || (n > 12 && !/^[^a-z]*(h|st)/i.test(t)) ? n : n * 60);
}

/** Windows-Programme schreiben CSV oft nicht in UTF-8 */
export function entziffern(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** CSV mit Anführungszeichen, auch mit Umbrüchen darin */
export function zerlegen(text, trenner) {
  const zeilen = [];
  let zeile = [], feld = '', inText = false;
  const t = text.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (inText) {
      if (c !== '"') feld += c;
      else if (t[i + 1] === '"') { feld += '"'; i++; } else inText = false;
    } else if (c === '"' && feld.trim() === '') { inText = true; feld = ''; }
    else if (c === trenner) { zeile.push(feld.trim()); feld = ''; }
    else if (c === '\n') { zeilen.push([...zeile, feld.trim()]); zeile = []; feld = ''; }
    else feld += c;
  }
  return [...zeilen, [...zeile, feld.trim()]];
}

/** Trennzeichen, das in den meisten Zeilen vorkommt. Kommas zählen nur, wenn es viele sind: In „12,50“ steht auch eins. */
function trennzeichen(text) {
  const zeilen = text.split(/\r?\n/).filter((z) => z.trim());
  const anteil = (z, mindestens) => zeilen.filter((x) => x.split(z).length > mindestens).length / (zeilen.length || 1);
  if (anteil('\t', 2) >= 0.4) return '\t';
  if (anteil(';', 2) >= 0.4) return ';';
  return anteil(',', 3) >= 0.7 && !zeilen.some((z) => /\d,\d\d\s*(€|eur)/i.test(z.replace(/"[^"]*"/g, ''))) ? ',' : null;
}

function spaltenNachKopf(zeile) {
  const benutzt = new Set();
  return zeile.map((zelle) => {
    const t = zelle.toLowerCase().trim();
    if (!t || t.length > 40) return '';
    const feld = KOPF.find(([f, muster]) => muster.test(t) && (f === 'ort' || !benutzt.has(f)))?.[0] ?? '';
    benutzt.add(feld);
    return feld;
  });
}
/** Ohne Kopfzeile entscheidet, was in der Spalte steht */
function spaltenNachInhalt(zeilen) {
  const breite = Math.max(0, ...zeilen.map((z) => z.length));
  const felder = Array(breite).fill('');
  const meist = (i, test) => { const w = zeilen.map((z) => z[i]).filter(Boolean); return w.length > 0 && w.filter(test).length / w.length > 0.6; };
  const geld = [];
  for (let i = 0; i < breite; i++) {
    if (!felder.includes('datum') && meist(i, (w) => datum(w))) felder[i] = 'datum';
    else if (!felder.includes('zeit') && meist(i, spanne)) felder[i] = 'zeit';
    else if (meist(i, (w) => /^\D{0,4}\d+,\d\d\D{0,5}$/.test(w))) geld.push(i);
    else if (meist(i, (w) => /[a-zäöü]{3}/i.test(w))) felder[i] = 'ort';
  }
  if (geld.length) felder[geld.pop()] = 'betrag';
  if (geld.length) felder[geld.pop()] = 'preis';
  if (geld.length) felder[geld.pop()] = 'menge';
  return felder;
}

/** Erster Schritt: Tabelle mit vermuteten Spalten oder, ohne Trennzeichen, einzelne Zeilen Freitext */
export function erkennen(text) {
  const trenner = trennzeichen(text);
  if (!trenner) return { art: 'text', zeilen: text.split(/\r?\n/).map((z) => [z.trim()]), spalten: [], kopf: -1 };
  const zeilen = zerlegen(text, trenner);
  const kopf = zeilen.findIndex((z, i) => i < 30 && spaltenNachKopf(z).includes('datum') && spaltenNachKopf(z).filter(Boolean).length >= 3);
  return { art: 'tabelle', zeilen, kopf, spalten: kopf >= 0 ? spaltenNachKopf(zeilen[kopf]) : spaltenNachInhalt(zeilen) };
}

function ausTabelle(z, spalten, jahr) {
  const f = (name) => z.filter((_, i) => spalten[i] === name).join(' ').trim();
  const d = datum(f('datum'), jahr);
  if (!d) return null;
  let [von, bis] = spanne(f('zeit')) ?? spanne(f('datum')) ?? spanne(f('ort')) ?? [uhrzeit(f('von')), uhrzeit(f('bis'))];
  von ??= uhrzeit(f('zeit'));
  if (von !== null && bis === null && dauer(f('dauer'))) bis = von + dauer(f('dauer'));
  if (von !== null && bis !== null && bis <= von) bis += 1440;
  return { datum: d, von, bis, ort: f('ort'), menge: zahl(f('menge').replace(/[a-zäöü. ]+$/i, '')), preis: cent(f('preis')), betrag: cent(f('betrag')) };
}

function ausText(zeile, jahr) {
  const d = datum(zeile, jahr);
  if (!d) return null;
  const zeit = spanne(zeile);
  let rest = zeile.replace(OHNE_DATUM, ' ');
  if (zeit) rest = rest.replace(SPANNE, ' ');
  const geld = rest.match(GELD) ?? [];
  if (!geld.length) return null;
  const betrag = cent(geld.at(-1));
  // Mit drei Zahlen steht vorn die Menge („1,50  12,00  18,00“), mit zweien ist es eine ganze Zahl davor („2  12,00  24,00“)
  const preis = geld.length > 1 ? cent(geld.at(-2)) : null;
  let menge = geld.length > 2 ? zahl(geld.at(-3)) : null;
  if (menge === null && preis) {
    const davor = rest.slice(0, rest.lastIndexOf(geld.at(-2), rest.lastIndexOf(geld.at(-1)) - 1));
    const m = /(?<![\d.,])(\d+(?:,\d)?)\s*(?:x|×|std\.?|h|ue|einh\.?|einheiten|stk\.?)?\s*(?:à|a|zu)?\s*$/i.exec(davor);
    if (m) menge = zahl(m[1]);
  }
  const ort = rest.replace(GELD, ' ').replace(/€|\beur\b|\buhr\b/gi, ' ').replace(/^\W*\d{1,3}\s+/, '').replace(/^\W*(mo|di|mi|do|fr|sa|so)\b\.?,?/i, '').replace(/\s+/g, ' ').trim();
  return { datum: d, von: zeit?.[0] ?? null, bis: zeit?.[1] ?? null, ort, menge, preis, betrag };
}

/**
 * Zweiter Schritt: Positionen. Eine Zeile ohne Datum, die nur ein Bad oder Becken nennt („Musterbad, Sportbecken“), gilt als Überschrift für die
 * Zeilen darunter.
 */
export function positionen({ art, zeilen, spalten, kopf }, jahr) {
  const gelesen = [], uebersprungen = [], summen = [];
  let abschnitt = '';
  zeilen.forEach((z, i) => {
    const text = z.filter(Boolean).join(' ').trim();
    if (!text || i <= kopf) return;
    const p = art === 'tabelle' ? ausTabelle(z, spalten, jahr) : ausText(text, jahr);
    if (SUMME.test(text) && !(p && p.von !== null)) {
      const wert = text.replace(OHNE_DATUM, ' ').match(GELD)?.at(-1) ?? (art === 'tabelle' ? z.filter((x) => zahl(x) !== null).at(-1) : null);
      if (wert) summen.push({ text, cent: cent(wert) });
      else uebersprungen.push({ zeile: i + 1, text });
      return;
    }
    if (p && (p.betrag !== null || p.von !== null)) {
      const ort = abschnitt && !/bad/i.test(p.ort) && !(/becken/i.test(p.ort) && /becken/i.test(abschnitt)) ? `${abschnitt} ${p.ort}`.trim() : p.ort;
      gelesen.push({ zeile: i + 1, ...p, ort });
    } else if (!datum(text, jahr) && /bad|becken|halle/i.test(text) && text.search(GELD) < 0 && text.length < 90) abschnitt = text;
    else uebersprungen.push({ zeile: i + 1, text });
  });
  // „Netto“ oder „Summe“ passt zu den Positionen, der Bruttobetrag enthält die Steuer
  const gesamt = summen.find((s) => /netto/i.test(s.text)) ?? summen.filter((s) => !/zwischen|brutto|mwst|ust|steuer|zahl/i.test(s.text)).at(-1) ?? summen.filter((s) => !/zwischen|mwst|ust|steuer/i.test(s.text)).at(-1);
  return { positionen: gelesen, uebersprungen, summen, gesamt: gesamt?.cent ?? null };
}
