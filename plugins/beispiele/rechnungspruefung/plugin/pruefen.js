// Vergleicht Rechnungspositionen mit Terminen. Reine Funktionen ohne Uhr, ohne Brücke und ohne Seite; Tests: ../test/logik.test.mjs
import { alsMinuten, anzahl, feiertag, ortszeit, wochentag, zeigeTag, zeigeZeit, TAGE } from './zeit.js';

export const ARTEN = {
  neue_reihe: 'Neue Reihe mit gleichem Namen',
  berechnet_abgesagt: 'Berechnet, aber abgesagt', kein_termin: 'Berechnet, aber kein Termin', nicht_berechnet: 'Termin, aber nicht berechnet', doppelt: 'Doppelt berechnet',
  dauer: 'Dauer weicht ab', zeit: 'Uhrzeit weicht ab', preis: 'Preis je Einheit weicht ab', menge: 'Anzahl der Einheiten weicht ab', rechenfehler: 'Zeile falsch gerechnet',
  summe: 'Rechnungssumme stimmt nicht', feiertag: 'Feiertag', kein_slot: 'Keine Zuordnung', nicht_pruefbar: 'Nicht prüfbar', zukunft: 'Termin steht noch bevor',
  gutschrift: 'Gutschrift', ohne_zeit: 'Ohne Uhrzeit', ausserhalb: 'Außerhalb des Zeitraums', reihe_fehlt: 'Terminreihe nicht zu sehen',
};
const MAX_ABSTAND = 180; // Minuten: weiter entfernte Zeiten gehören nicht zum selben Slot
const euro = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' });
export const zeigeGeld = (c) => euro.format(c / 100).replace(/\u00a0/g, ' ');
const zeigeSpanne = ([von, bis]) => `${zeigeZeit(von)}–${zeigeZeit(bis)}`;
const zeigeMenge = (n) => String(Math.round(n * 100) / 100).replace('.', ',');
export const slotName = (s) => `${[s.bad, s.becken].filter(Boolean).join(', ')} · ${TAGE[s.wochentag]} ${s.von}–${s.bis}`;
const inZeit = (datum, ab, bis) => (!ab || datum >= ab) && (!bis || datum <= bis);
const norm = (t) => String(t ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, ' ').trim();

/** Eine Zeile je Terminreihe. Der Titel darf sich ändern, die Reihe erkennt man an `event_id`. */
export function reihen(termine) {
  const alle = new Map();
  for (const t of [...termine].sort((a, b) => a.start_at.localeCompare(b.start_at))) {
    const r = alle.get(t.event_id) ?? { event_id: t.event_id, titel: [], anzahl: 0, abgesagt: 0, zeiten: new Set(), orte: new Set() };
    const { datum, min } = ortszeit(t.start_at);
    if (r.titel.at(-1) !== t.title) r.titel.push(t.title);
    r.anzahl++;
    if (t.cancelled_at) r.abgesagt++;
    r.zeiten.add(`${wochentag(datum)} ${zeigeZeit(min)}`);
    if (t.location) r.orte.add(t.location);
    alle.set(t.event_id, r);
  }
  return [...alle.values()].map((r) => ({ ...r, titel: r.titel.at(-1), fruehere: [...new Set(r.titel.slice(0, -1))].filter((x) => x !== r.titel.at(-1)), zeiten: [...r.zeiten], orte: [...r.orte] }));
}

/**
 * Reihen, die niemandem zugeordnet sind, aber heißen wie eine des Slots. Ändert jemand eine Serie mit „ab hier alle“, teilt clubforge sie,
 * und der hintere Teil bekommt eine neue `event_id`. Der Name allein genügt nicht zum Zuordnen: „Training“ gibt es oft zweimal.
 */
export function neueReihen(slot, slots, liste) {
  const vergeben = new Set(slots.flatMap((s) => s.reihen.map((r) => r.event_id)));
  const namen = new Set(slot.reihen.flatMap((r) => { const jetzt = liste.find((x) => x.event_id === r.event_id); return [r.titel, ...(jetzt ? [jetzt.titel, ...jetzt.fruehere] : [])]; }).map(norm));
  return liste.filter((r) => !vergeben.has(r.event_id) && [r.titel, ...r.fruehere].some((t) => namen.has(norm(t))));
}

export function preisAm(slot, datum) {
  return [...slot.preise].filter((p) => !p.ab || p.ab <= datum).sort((a, b) => (a.ab ?? '').localeCompare(b.ab ?? '')).at(-1)?.cent ?? null;
}

/** 2: Bad und Becken passen, 1: nur eines davon genannt oder gar nichts, 0: die Rechnung nennt etwas anderes */
function ortPasst(text, slot, slots) {
  const t = ` ${norm(text)} `;
  const hat = (wort) => norm(wort) !== '' && norm(wort).split(' ').every((w) => t.includes(` ${w} `));
  if (slot.rechnungsname) return t.includes(` ${norm(slot.rechnungsname)} `) ? 3 : 0;
  if (slots.some((s) => s.rechnungsname && t.includes(` ${norm(s.rechnungsname)} `))) return 0;
  const anderes = (feld) => slots.some((s) => norm(s[feld]) !== norm(slot[feld]) && hat(s[feld]));
  const bad = hat(slot.bad), becken = hat(slot.becken);
  if ((!bad && anderes('bad')) || (!becken && anderes('becken'))) return 0;
  return bad && (becken || !slot.becken) ? 2 : 1;
}

/** Ordnet Termine den Slots zu: Schlüssel „Slot|Datum“ → alle Termine dieses Tages, auch aus mehreren Reihen */
function sitzungen(slots, termine, von, bis) {
  const alle = new Map();
  for (const t of termine) {
    const start = ortszeit(t.start_at), ende = ortszeit(t.end_at);
    const { datum } = start;
    if (!inZeit(datum, von, bis)) continue;
    const passend = slots.filter((s) => inZeit(datum, s.ab, s.bis_datum) && s.reihen.some((r) => r.event_id === t.event_id && inZeit(datum, r.ab, r.bis)));
    // Eine Reihe kann an mehreren Wochentagen laufen. Ein verlegter Termin (anderer Tag) geht an den Slot mit der nächsten Uhrzeit.
    const amTag = passend.filter((s) => s.wochentag === wochentag(datum));
    const slot = (amTag.length ? amTag : passend).sort((a, b) => Math.abs(alsMinuten(a.von) - start.min) - Math.abs(alsMinuten(b.von) - start.min))[0];
    if (!slot) continue;
    const key = `${slot.id}|${datum}`;
    const s = alle.get(key) ?? { slot, datum, gilt: [], abgesagt: [] };
    s[t.cancelled_at ? 'abgesagt' : 'gilt'].push({ titel: t.title, grund: t.cancel_reason, von: start.min, bis: ende.datum > datum ? ende.min + 1440 : ende.min, ende: t.end_at, ort: t.location ?? '' });
    alle.set(key, s);
  }
  return alle;
}

/** Streicht Paare aus Position und gleich hoher Gutschrift */
function verrechnen(liste) {
  const offen = liste.filter((p) => !(p.betrag < 0));
  const rest = [];
  let verrechnet = 0;
  for (const g of liste.filter((p) => p.betrag < 0)) {
    const i = offen.findIndex((p) => p.betrag === -g.betrag);
    if (i < 0) rest.push(g);
    else { offen.splice(i, 1); verrechnet++; }
  }
  return { offen, rest, verrechnet };
}

/**
 * `positionen` aus einlesen.js, `slots` = [{ id, …Datensatz }], `termine` aus `events.list`, `von`/`bis` als Datum, `jetzt` als Zeitpunkt,
 * `gesamt` in Cent oder null. „Stattgefunden“ heißt hier immer: im Kalender und nicht abgesagt. Mehr weiß clubforge nicht.
 */
export function pruefe({ positionen, slots, termine, von, bis, jetzt, land = null, toleranz = 5, gesamt = null }) {
  const befunde = [];
  const stimmt = [];
  const melde = (stufe, art, schluessel, text, mehr = {}) => befunde.push({ id: `${art}|${schluessel}`, stufe, art, text, ...mehr });
  const tage = sitzungen(slots, termine, von, bis);
  const sichtbar = new Set(termine.map((t) => t.event_id));

  // Reihen, die gar nicht vorkommen: Dann wäre „kein Termin“ eine falsche Beschuldigung
  for (const s of slots) for (const r of s.reihen) {
    if (sichtbar.has(r.event_id) || (r.ab && r.ab > bis) || (r.bis && r.bis < von) || (s.ab && s.ab > bis) || (s.bis_datum && s.bis_datum < von)) continue;
    melde('hinweis', 'reihe_fehlt', `${s.id}|${r.event_id}`, `Von „${r.titel}“ ist im Zeitraum kein Termin zu sehen. Entweder gab es keinen, oder du bist in clubforge nicht in dieser Gruppe. Dann lass dich dort aufnehmen und prüfe noch einmal.`, { ort: slotName(s) });
  }

  // Geteilte Serien: Ohne diesen Hinweis sähe jeder Termin ab der Änderung aus wie „kein Termin“
  const neu = new Map();
  const alleReihen = reihen(termine.filter((t) => inZeit(ortszeit(t.start_at).datum, von, bis)));
  for (const s of slots) for (const r of neueReihen(s, slots, alleReihen)) {
    neu.set(s.id, [...(neu.get(s.id) ?? []), r.event_id]);
    melde('klaeren', 'neue_reihe', `${s.id}|${r.event_id}`, `„${r.titel}“ (${r.zeiten.map((t) => `${TAGE[t[0]]} ${t.slice(2)}`).join(', ')}) heißt wie eine Reihe dieses Slots, ist aber nicht zugeordnet. Das passiert, wenn jemand die Serie mit „ab hier alle“ ändert. Nimm sie unter „Zuordnung“ dazu, falls sie hierher gehört.`, { ort: slotName(s) });
  }
  const neuAm = (slot, datum) => termine.some((t) => neu.get(slot.id)?.includes(t.event_id) && ortszeit(t.start_at).datum === datum);

  // Jede Position bekommt den Slot mit dem passendsten Ort und der nächsten Uhrzeit, an Tagen mit Termin nach dessen Uhrzeit
  const zugeteilt = new Map();
  const fremd = new Map();
  for (const p of positionen) {
    if (!inZeit(p.datum, von, bis)) { melde('hinweis', 'ausserhalb', String(p.zeile), `Zeile ${p.zeile} liegt nicht im geprüften Zeitraum.`, { datum: p.datum, ort: p.ort }); continue; }
    const wahl = slots.map((slot) => {
      const key = `${slot.id}|${p.datum}`;
      const s = tage.get(key);
      if (!s && (slot.wochentag !== wochentag(p.datum) || !inZeit(p.datum, slot.ab, slot.bis_datum))) return null;
      const beginne = [alsMinuten(slot.von), ...(s ? [...s.gilt, ...s.abgesagt].map((t) => t.von) : [])];
      return { slot, key, ort: ortPasst(p.ort, slot, slots), abstand: p.von === null ? 0 : Math.min(...beginne.map((b) => Math.abs(b - p.von))) };
    }).filter((w) => w && w.ort > 0 && w.abstand <= MAX_ABSTAND).sort((a, b) => b.ort - a.ort || a.abstand - b.abstand);
    if (!wahl.length || (p.von === null && wahl[1]?.ort === wahl[0].ort)) {
      const key = `${norm(p.ort)}|${wochentag(p.datum)}|${p.von}|${p.bis}`;
      fremd.set(key, [...(fremd.get(key) ?? []), p]);
    } else zugeteilt.set(wahl[0].key, { slot: wahl[0].slot, liste: [...(zugeteilt.get(wahl[0].key)?.liste ?? []), p] });
  }
  for (const [key, liste] of fremd) {
    const p = liste[0];
    melde('klaeren', 'kein_slot', key, `${TAGE[wochentag(p.datum)]}${p.von === null ? '' : ` ${zeigeZeit(p.von)}${p.bis === null ? '' : `–${zeigeZeit(p.bis)}`}`}: ${anzahl(liste.length, 'Position', 'Positionen')} über ${zeigeGeld(liste.reduce((n, x) => n + (x.betrag ?? 0), 0))} ${liste.length === 1 ? 'passt' : 'passen'} zu keinem Slot (${liste.map((x) => zeigeTag(x.datum)).join(', ')}).`, { datum: p.datum, ort: p.ort, vorschlag: p });
  }

  const blind = new Map();
  for (const key of new Set([...tage.keys(), ...zugeteilt.keys()])) {
    const s = tage.get(key);
    const { slot } = s ?? zugeteilt.get(key);
    const datum = key.split('|').at(-1);
    const frei = feiertag(datum, land);
    const zusatz = frei ? ` An diesem Tag: ${frei}.` : '';
    const wo = { datum, ort: slotName(slot) };
    const vorher = befunde.length;
    const sage = (stufe, art, text) => melde(stufe, art, key, text, wo);
    const { offen, rest, verrechnet } = verrechnen(zugeteilt.get(key)?.liste ?? []);
    const betrag = offen.reduce((n, p) => n + (p.betrag ?? 0), 0);
    const zeilen = offen.map((p) => p.zeile).join(', ');
    if (rest.length) sage('hinweis', 'gutschrift', `Gutschrift über ${zeigeGeld(rest.reduce((n, p) => n - p.betrag, 0))} ohne gleich hohe Position am selben Tag. Gehört sie zu einem anderen Tag?`);

    const gilt = s?.gilt ?? [];
    const gruende = [...new Set((s?.abgesagt ?? []).map((t) => `„${t.titel}“ abgesagt${t.grund ? `: ${t.grund}` : ', kein Grund angegeben'}`))].join('; ');

    if (!offen.length) {
      if (gilt.length && !verrechnet) {
        if (gilt.every((t) => new Date(t.ende) > new Date(jetzt))) sage('hinweis', 'zukunft', `„${gilt[0].titel}“ ist noch nicht vorbei und nicht berechnet.${zusatz}`);
        else sage(frei ? 'hinweis' : 'klaeren', 'nicht_berechnet', `${gilt.map((t) => `„${t.titel}“ ${zeigeSpanne([t.von, t.bis])}`).join(' und ')} steht im Kalender, fehlt aber auf der Rechnung.${zusatz}${frei ? ' Vielleicht wurde nur der Termin nicht abgesagt.' : ''}`);
      } else if (gilt.length) sage('klaeren', 'nicht_berechnet', `Berechnet und wieder gutgeschrieben, der Termin steht aber im Kalender.${zusatz}`);
      else if (gruende || verrechnet) stimmt.push({ ...wo, text: verrechnet ? `Berechnet und gutgeschrieben. ${gruende}`.trim() : `Abgesagt und nicht berechnet. ${gruende}` });
      if (befunde.length === vorher && gilt.length === 0 && !gruende && !verrechnet) continue;
      continue;
    }

    // Mehrere Zeilen: je Bahn eine, nacheinander folgende Zeiten oder wirklich doppelt
    const mitZeit = offen.filter((p) => p.von !== null && p.bis !== null).sort((a, b) => a.von - b.von);
    const fenster = mitZeit.length ? [mitZeit[0].von, Math.max(...mitZeit.map((p) => p.bis))] : null;
    const bahnen = Number(/(\d+)\s*Bahn(en)?\b/i.exec(gilt.map((t) => `${t.ort} ${t.titel}`).join(' '))?.[1] ?? slot.bahnen);
    const soll = slot.einheit_min && fenster ? (bahnen * (fenster[1] - fenster[0])) / slot.einheit_min : null;
    const menge = offen.every((p) => p.menge !== null) ? offen.reduce((n, p) => n + p.menge, 0) : null;
    const jeBahn = soll !== null && menge !== null && Math.abs(menge - soll) < 0.01;
    const nacheinander = mitZeit.length === offen.length && mitZeit.every((p, i) => !i || p.von >= mitZeit[i - 1].bis);
    const doppelt = offen.length > 1 && !jeBahn && !nacheinander;
    if (doppelt) sage('klaeren', 'doppelt', `${offen.length} Positionen für dieselbe Zeit (Zeilen ${zeilen}), zusammen ${zeigeGeld(betrag)}. Zu viel wären ${zeigeGeld(betrag - Math.max(...offen.map((p) => p.betrag ?? 0)))}.`);

    if (!gilt.length) {
      const sieht = slot.reihen.some((r) => inZeit(datum, r.ab, r.bis) && sichtbar.has(r.event_id));
      if (gruende) sage('klaeren', 'berechnet_abgesagt', `${zeigeGeld(betrag)} berechnet (Zeile ${zeilen}). ${gruende}.${zusatz}`);
      else if (sieht && !neuAm(slot, datum)) sage('klaeren', 'kein_termin', `${zeigeGeld(betrag)} berechnet (Zeile ${zeilen}), im Kalender steht an diesem Tag nichts.${zusatz}`);
      else blind.set(slot.id, [...(blind.get(slot.id) ?? []), { datum, betrag, slot }]);
    } else {
      if (gilt.every((t) => new Date(t.ende) > new Date(jetzt))) sage('hinweis', 'zukunft', `${zeigeGeld(betrag)} schon berechnet, der Termin ist noch nicht vorbei.`);
      if (frei) sage('hinweis', 'feiertag', `${frei}: ${zeigeGeld(betrag)} berechnet, und der Termin steht im Kalender. War das Bad offen?`);
      const kalender = [Math.min(...gilt.map((t) => t.von)), Math.max(...gilt.map((t) => t.bis))];
      if (!fenster) sage('hinweis', 'ohne_zeit', `Die Rechnung nennt keine Uhrzeit (Zeile ${zeilen}). Zeit und Dauer sind nicht geprüft.`);
      else {
        const weit = (a, b) => Math.abs(a[0] - b[0]) > toleranz || Math.abs(a[1] - b[1]) > toleranz;
        if (weit(fenster, kalender)) {
          const vertrag = [alsMinuten(slot.von), alsMinuten(slot.bis)];
          if (vertrag[1] <= vertrag[0]) vertrag[1] += 1440;
          const lang = (f) => f[1] - f[0];
          const wieVereinbart = !weit(fenster, vertrag);
          sage(wieVereinbart ? 'hinweis' : 'klaeren', Math.abs(lang(fenster) - lang(kalender)) > toleranz ? 'dauer' : 'zeit',
            `Berechnet ${zeigeSpanne(fenster)} (${lang(fenster)} min), im Kalender ${zeigeSpanne(kalender)} (${lang(kalender)} min)${wieVereinbart ? '. Berechnet ist die vereinbarte Zeit' : `, vereinbart ${zeigeSpanne(vertrag)}`}.`);
        }
      }
    }

    const sollPreis = preisAm(slot, datum);
    for (const p of offen) {
      const preis = p.preis ?? (p.menge && p.betrag !== null ? Math.round(p.betrag / p.menge) : null);
      const nr = `${key}|${p.zeile}`;
      if (sollPreis !== null && preis !== null && preis !== sollPreis) melde('klaeren', 'preis', nr, `Zeile ${p.zeile}: ${zeigeGeld(preis)} je Einheit statt ${zeigeGeld(sollPreis)}${p.menge ? `, Unterschied ${zeigeGeld(Math.round((preis - sollPreis) * p.menge))}` : ''}.`, wo);
      if (p.preis !== null && p.menge !== null && p.betrag !== null && Math.abs(Math.round(p.preis * p.menge) - p.betrag) > 1) melde('klaeren', 'rechenfehler', nr, `Zeile ${p.zeile}: ${zeigeMenge(p.menge)} × ${zeigeGeld(p.preis)} sind ${zeigeGeld(Math.round(p.preis * p.menge))}, berechnet sind ${zeigeGeld(p.betrag)}.`, wo);
    }
    if (soll !== null && menge !== null && !jeBahn && !doppelt) sage('klaeren', 'menge', `${zeigeMenge(menge)} Einheiten berechnet, erwartet ${zeigeMenge(soll)} (${anzahl(bahnen, 'Bahn', 'Bahnen')}, ${fenster[1] - fenster[0]} min, je ${slot.einheit_min} min).`);
    if (befunde.length === vorher && !blind.get(slot.id)?.some((b) => b.datum === datum)) stimmt.push({ ...wo, text: `${zeigeGeld(betrag)}, ${gilt.map((t) => `„${t.titel}“`).join(' und ')}${gruende ? `. Außerdem ${gruende}` : ''}` });
  }
  for (const [id, liste] of blind) melde('klaeren', 'nicht_pruefbar', id, `${anzahl(liste.length, 'Position', 'Positionen')} über ${zeigeGeld(liste.reduce((n, b) => n + b.betrag, 0))}, aber kein zugeordneter Termin zu sehen für ${liste.map((b) => zeigeTag(b.datum)).join(', ')}. Prüfe die Zuordnung dieses Slots.`, { ort: slotName(liste[0].slot) });

  const summe = positionen.reduce((n, p) => n + (p.betrag ?? 0), 0);
  if (gesamt !== null && Math.abs(gesamt - summe) > 1) {
    const satz = [7, 19].find((x) => Math.abs(Math.round(summe * (1 + x / 100)) - gesamt) <= 2);
    if (satz) melde('hinweis', 'summe', 'steuer', `Die Positionen ergeben ${zeigeGeld(summe)}, die Rechnung ${zeigeGeld(gesamt)}. Das passt zu ${satz} % Umsatzsteuer.`);
    else melde('klaeren', 'summe', 'gesamt', `Die Positionen ergeben ${zeigeGeld(summe)}, die Rechnung nennt ${zeigeGeld(gesamt)}: Unterschied ${zeigeGeld(gesamt - summe)}.`);
  }
  const rang = Object.keys(ARTEN);
  befunde.sort((a, b) => (a.stufe === b.stufe ? 0 : a.stufe === 'klaeren' ? -1 : 1) || (a.datum ?? '').localeCompare(b.datum ?? '') || rang.indexOf(a.art) - rang.indexOf(b.art));
  stimmt.sort((a, b) => a.datum.localeCompare(b.datum));
  return { befunde, stimmt, summe };
}
