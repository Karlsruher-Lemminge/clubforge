// node --test test/   (nur erfundene Daten)
import assert from 'node:assert/strict';
import test from 'node:test';
import { alsCsv, alsHtml } from '../plugin/bericht.js';
import { cent, datum, dauer, entziffern, erkennen, positionen, spanne, uhrzeit, zahl } from '../plugin/einlesen.js';
import { preisAm, pruefe, reihen } from '../plugin/pruefen.js';
import { feiertag, monatsende, ortszeit, ostern, plusTage, stuecke, wochentag } from '../plugin/zeit.js';

const uid = (n) => `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`;
/** Ortszeit in Berlin → Zeitpunkt, wie ihn clubforge liefert */
const utc = (tag, zeit) => { for (const v of ['+02:00', '+01:00']) { const d = new Date(`${tag}T${zeit}:00${v}`); const o = ortszeit(d); if (o.datum === tag && o.min === Number(zeit.slice(0, 2)) * 60 + Number(zeit.slice(3))) return d.toISOString(); } throw new Error(tag); };
let nr = 1000;
const termin = (reihe, tag, von, bis, mehr = {}) => ({ id: uid(++nr), event_id: uid(reihe), title: 'Schwimmen', start_at: utc(tag, von), end_at: utc(tag, bis), all_day: false, location: 'Musterbad', cancelled_at: null, cancel_reason: null, ...mehr });
const abgesagt = (grund) => ({ cancelled_at: '2026-10-01T08:00:00.000Z', cancel_reason: grund });
const slot = (mehr = {}) => ({ id: 's1', bad: 'Musterbad', becken: 'Sportbecken', wochentag: 1, von: '18:00', bis: '19:30', bahnen: 2, einheit_min: 60, preise: [{ cent: 1200 }], reihen: [{ event_id: uid(1), titel: 'Schwimmen' }], ...mehr });
const pos = (tag, mehr = {}) => ({ zeile: ++nr, datum: tag, von: 1080, bis: 1170, ort: 'Musterbad Sportbecken', menge: 3, preis: 1200, betrag: 3600, ...mehr });
const lauf = (mehr) => pruefe({ slots: [slot()], termine: [], positionen: [], von: '2026-10-01', bis: '2026-10-31', jetzt: '2027-01-01T00:00:00Z', ...mehr });
const arten = (r) => r.befunde.map((b) => b.art);
const anker = termin(1, '2026-10-12', '18:00', '19:30'); // hält die Reihe sichtbar
const ankerPos = () => pos('2026-10-12');

test('Zahlen, Daten und Zeiten in deutschen Schreibweisen', () => {
  assert.deepEqual(['1.234,56 €', '-12,00', '12,00-', '1.200', '12.5', 'EUR 7,50', 'abc', ''].map(zahl), [1234.56, -12, -12, 1200, 12.5, 7.5, null, null]);
  assert.equal(cent('1,15'), 115); assert.equal(cent('0,29'), 29);
  assert.deepEqual(['05.10.2026', 'Mo, 5.10.26', '2026-10-05', '31.02.2026', '05.10.'].map((x) => datum(x)), ['2026-10-05', '2026-10-05', '2026-10-05', null, null]);
  assert.equal(datum('05.10.', 2026), '2026-10-05');
  assert.deepEqual(['18:00-19:30', '18.00 bis 19.30 Uhr', '18 – 20 Uhr', '05.10.2026', '1-2', '05.10.2026 18:00 - 19:30', '23:00-00:30'].map(spanne), [[1080, 1170], [1080, 1170], [1080, 1200], null, null, [1080, 1170], [1380, 1470]]);
  assert.deepEqual(['18:00', '18.30 Uhr', '18:00:00', 'x'].map(uhrzeit), [1080, 1110, 1080, null]);
  assert.deepEqual(['1,5 Std', '90 min', '1:30', '90', '2', '1,5'].map(dauer), [90, 90, 90, 90, 120, 90]);
  assert.equal(entziffern(new Uint8Array([0x47, 0x65, 0x62, 0xfc, 0x68, 0x72])), 'Gebühr');
});

test('Sommerzeit: beide Umstelltage, unabhängig von der Uhr des Geräts', () => {
  assert.deepEqual(ortszeit('2026-10-19T16:00:00Z'), { datum: '2026-10-19', min: 1080 });
  assert.deepEqual(ortszeit('2026-10-26T17:00:00Z'), { datum: '2026-10-26', min: 1080 });
  assert.deepEqual(ortszeit('2026-03-30T16:00:00Z'), { datum: '2026-03-30', min: 1080 });
  assert.deepEqual(ortszeit('2026-10-04T22:30:00Z'), { datum: '2026-10-05', min: 30 });
  const tage = ['2026-10-05', '2026-10-12', '2026-10-19', '2026-10-26'];
  const r = lauf({ termine: tage.map((t) => termin(1, t, '18:00', '19:30')), positionen: tage.map((t) => pos(t)) });
  assert.deepEqual(r.befunde, []); assert.equal(r.stimmt.length, 4); assert.equal(r.summe, 14400);
});

test('Mehrere Monate über Jahreswechsel und beide Umstellungen, Abfrage in Stücken', () => {
  const tage = Array.from({ length: 80 }, (_, i) => plusTage('2025-09-01', i * 7));
  const r = lauf({ von: '2025-09-01', bis: '2027-03-31', jetzt: '2027-04-01T00:00:00Z', termine: tage.map((t) => termin(1, t, '18:00', '19:30')), positionen: tage.filter((t) => t !== '2026-03-30').map((t) => pos(t)) });
  assert.deepEqual(r.befunde.filter((b) => b.art !== 'feiertag').map((b) => [b.art, b.datum]), [['nicht_berechnet', '2026-03-30']]);
  assert.deepEqual(stuecke('2026-10-01', '2026-10-31'), [['2026-09-30', '2026-11-02']]);
  for (const bis of ['2026-01-25', '2027-02-18', '2027-02-19', '2027-02-20', '2027-02-21', '2028-08-08']) {
    const s = stuecke('2026-01-25', bis);
    assert.ok(s[0][0] < '2026-01-25' && s.at(-1)[1] > bis && s.every(([a, b], i) => b > a && b <= plusTage(a, 400) && (!i || a === s[i - 1][1])), bis);
  }
});

test('Feiertage', () => {
  assert.deepEqual([2024, 2025, 2026, 2027, 2038].map(ostern), ['2024-03-31', '2025-04-20', '2026-04-05', '2027-03-28', '2038-04-25']);
  assert.equal(feiertag('2026-10-03'), 'Tag der Deutschen Einheit'); assert.equal(feiertag('2026-05-14'), 'Christi Himmelfahrt'); assert.equal(feiertag('2026-05-25'), 'Pfingstmontag');
  assert.equal(feiertag('2026-06-04', 'BW'), 'Fronleichnam'); assert.equal(feiertag('2026-06-04', 'HH'), null);
  assert.deepEqual(['2025-11-19', '2026-11-18', '2027-11-17'].map((d) => feiertag(d, 'SN')), Array(3).fill('Buß- und Bettag'));
  assert.equal(monatsende('2028-02-03'), '2028-02-29'); assert.equal(monatsende('2026-12-01'), '2026-12-31'); assert.equal(wochentag('2026-10-04'), 7); assert.equal(plusTage('2026-10-25', 1), '2026-10-26');
});

test('Tabelle aus Excel, CSV mit Kopf, Summe, Leerzellen und Abschnitten', () => {
  const t = 'Musterbad GmbH\t\t\t\t\t\nDatum\tUhrzeit\tBecken\tMenge\tEinzelpreis\tGesamtpreis\n05.10.2026\t18:00 - 19:30\tSportbecken\t3,00\t12,00 €\t36,00 €\n12.10.2026\t18:00 - 19:30\t\t3,00\t12,00 €\t36,00 €\nHinweis ohne Datum\t\t\t\t\t5,00 €\nSumme\t\t\t\t\t72,00 €';
  const e = erkennen(t);
  assert.deepEqual(e.spalten, ['datum', 'zeit', 'ort', 'menge', 'preis', 'betrag']);
  const r = positionen(e);
  assert.equal(r.positionen.length, 2); assert.deepEqual({ ...r.positionen[0], zeile: 0 }, { zeile: 0, datum: '2026-10-05', von: 1080, bis: 1170, ort: 'Sportbecken', menge: 3, preis: 1200, betrag: 3600 });
  assert.equal(r.gesamt, 7200); assert.deepEqual(r.uebersprungen.map((u) => u.zeile), [5]);
  const c = positionen(erkennen('Datum;Beginn;Dauer;Objekt;Betrag\n"05.10.2026";18:00;"1,5";"Musterbad; Halle ""A""";1.036,00\n12.10.2026;18:00;1,5;Musterbad;36,00\n'));
  assert.deepEqual([c.positionen[0].bis, c.positionen[0].ort, c.positionen[0].betrag], [1170, 'Musterbad; Halle "A"', 103600]);
});

test('Tabelle ohne Kopf und mit umgestellten Spalten', () => {
  const e = erkennen('05.10.2026;18:00-19:30;Sportbecken;12,00;36,00\n12.10.2026;18:00-19:30;Sportbecken;12,00;36,00');
  assert.deepEqual(e.spalten, ['datum', 'zeit', 'ort', 'preis', 'betrag']);
  assert.equal(positionen({ ...e, spalten: ['datum', 'zeit', 'ort', '', 'preis'] }).positionen[0].betrag, null);
});

test('Freitext, wie er aus einer PDF kommt; nichts verschwindet still', () => {
  const r = positionen(erkennen(['Rechnung Nr. 2026-117', 'Leistungszeitraum 01.10.2026 - 31.10.2026', 'Musterbad, Sportbecken', '1 Mo 05.10.2026 18:00 - 19:30 Uhr 3,00 12,00 € 36,00 €', '2 Mo 12.10.2026 18:00 - 19:30 Uhr 2 Bahnen 3 Std. 12,00 36,00',
    'Lehrschwimmbecken', '3 Di 06.10.2026 17.00 bis 18.00 Uhr 20,00', 'Zwischensumme 92,00', 'Nettobetrag 1.092,00 €', 'zzgl. 7 % MwSt 6,44', 'Rechnungsbetrag 98,44 €'].join('\n')));
  assert.deepEqual(r.positionen.map((p) => [p.datum, p.von, p.bis, p.menge, p.preis, p.betrag]), [['2026-10-05', 1080, 1170, 3, 1200, 3600], ['2026-10-12', 1080, 1170, 3, 1200, 3600], ['2026-10-06', 1020, 1080, null, null, 2000]]);
  assert.match(r.positionen[0].ort, /Musterbad, Sportbecken/); assert.match(r.positionen[2].ort, /Lehrschwimmbecken/);
  assert.equal(r.gesamt, 109200); assert.equal(r.uebersprungen.length, 2);
});

test('berechnet, aber abgesagt: mit Grund; abgesagt und nicht berechnet ist in Ordnung', () => {
  const termine = [anker, termin(1, '2026-10-05', '18:00', '19:30', abgesagt('Technik defekt')), termin(1, '2026-10-19', '18:00', '19:30', abgesagt(null))];
  const r = lauf({ termine, positionen: [pos('2026-10-05'), ankerPos()] });
  assert.deepEqual(arten(r), ['berechnet_abgesagt']); assert.match(r.befunde[0].text, /36,00 €.*Technik defekt/); assert.equal(r.stimmt.length, 2);
});

test('nicht berechnet, kein Termin, doppelt', () => {
  const termine = [anker, termin(1, '2026-10-05', '18:00', '19:30'), termin(1, '2026-10-26', '18:00', '19:30')];
  const r = lauf({ termine, positionen: [ankerPos(), ankerPos(), pos('2026-10-19'), pos('2026-10-26')] });
  assert.deepEqual(arten(r), ['nicht_berechnet', 'doppelt', 'kein_termin']); assert.match(r.befunde[1].text, /Zu viel wären 36,00 €/);
});

test('mehrere Zeilen sind nicht immer doppelt: je Bahn eine, zwei Hälften hintereinander', () => {
  const jeBahn = lauf({ termine: [anker], positionen: [1, 2].map(() => pos('2026-10-12', { menge: 1.5, betrag: 1800 })) });
  assert.deepEqual(arten(jeBahn), []);
  const halb = lauf({ termine: [anker], positionen: [pos('2026-10-12', { bis: 1125, menge: 1.5, betrag: 1800 }), pos('2026-10-12', { von: 1125, menge: 1.5, betrag: 1800 })] });
  assert.deepEqual(arten(halb), []);
});

test('Minuten verschoben: innerhalb der Toleranz still, darüber gemeldet', () => {
  const mit = (von, bis, toleranz) => lauf({ termine: [termin(1, '2026-10-05', von, bis)], positionen: [pos('2026-10-05')], toleranz });
  assert.deepEqual(arten(mit('18:05', '19:35')), []); assert.deepEqual(arten(mit('18:06', '19:36')), ['zeit']); assert.deepEqual(arten(mit('18:10', '19:40', 10)), []);
  assert.deepEqual([mit('18:06', '19:30'), mit('18:00', '19:36'), mit('18:05', '19:30'), mit('18:00', '19:35')].map((r) => arten(r).length), [1, 1, 0, 0]);
  const kurz = mit('18:00', '19:00'); assert.deepEqual(arten(kurz), ['dauer']); assert.equal(kurz.befunde[0].stufe, 'hinweis'); // berechnet wie vereinbart
  const lang = lauf({ termine: [anker], positionen: [pos('2026-10-12', { bis: 1200, menge: 4, betrag: 4800 })] });
  assert.deepEqual([lang.befunde[0].art, lang.befunde[0].stufe], ['dauer', 'klaeren']);
});

test('Preis, Rechenfehler, Menge, Summe und Steuer', () => {
  const p = (m, mehr = {}) => lauf({ termine: [anker], positionen: [pos('2026-10-12', m)], ...mehr });
  assert.deepEqual(arten(p({ preis: 1300, betrag: 3900 })), ['preis']); assert.match(p({ preis: 1300, betrag: 3900 }).befunde[0].text, /Unterschied 3,00 €/);
  assert.deepEqual(arten(p({ betrag: 3700 })), ['rechenfehler']); assert.deepEqual(arten(p({ menge: 4, betrag: 4800 })), ['menge']);
  assert.deepEqual(arten(p({}, { gesamt: 3600 })), []); assert.deepEqual(p({}, { gesamt: 4000 }).befunde.map((b) => [b.art, b.stufe]), [['summe', 'klaeren']]);
  assert.deepEqual(p({}, { gesamt: 3852 }).befunde.map((b) => [b.art, b.stufe]), [['summe', 'hinweis']]);
  assert.deepEqual([preisAm(slot({ preise: [{ cent: 1200 }, { ab: '2026-10-10', cent: 1400 }] }), '2026-10-09'), preisAm(slot({ preise: [{ ab: '2026-10-10', cent: 1400 }, { cent: 1200 }] }), '2026-10-10')], [1200, 1400]);
  const bahnen = lauf({ termine: [termin(1, '2026-10-12', '18:00', '19:30', { location: 'Musterbad, 3 Bahnen' })], positionen: [pos('2026-10-12', { menge: 4.5, betrag: 5400 })] });
  assert.deepEqual(arten(bahnen), []); // der Ort des Termins überstimmt die Bahnen des Slots
});

test('Zwei Reihen in einem Slot: gleichzeitig, nacheinander, eine abgesagt', () => {
  const slots = [slot({ reihen: [{ event_id: uid(1), titel: 'A' }, { event_id: uid(2), titel: 'B' }] })];
  const r = (a, b) => arten(lauf({ slots, termine: [a, b], positionen: [pos('2026-10-05')] }));
  assert.deepEqual(r(termin(1, '2026-10-05', '18:00', '19:30'), termin(2, '2026-10-05', '18:00', '19:30')), []);
  assert.deepEqual(r(termin(1, '2026-10-05', '18:00', '18:45'), termin(2, '2026-10-05', '18:45', '19:30')), []);
  assert.deepEqual(r(termin(1, '2026-10-05', '18:00', '19:30', abgesagt('krank')), termin(2, '2026-10-05', '18:00', '19:30')), []);
  assert.deepEqual(r(termin(1, '2026-10-05', '18:00', '19:30', abgesagt('krank')), termin(2, '2026-10-05', '18:00', '19:30', abgesagt('Bad zu'))), ['berechnet_abgesagt']);
});

test('Ersatzreihe ab einem Datum; umbenannte Reihe bleibt zugeordnet', () => {
  const slots = [slot({ reihen: [{ event_id: uid(1), titel: 'Alt', bis: '2026-10-11' }, { event_id: uid(2), titel: 'Neu', ab: '2026-10-12' }] })];
  const termine = [termin(1, '2026-10-05', '18:00', '19:30', { title: 'Alter Name' }), termin(1, '2026-10-12', '19:30', '21:00'), termin(2, '2026-10-12', '18:00', '19:30'), termin(2, '2026-10-05', '16:00', '17:00')]; // die alte Reihe läuft woanders weiter
  assert.deepEqual(arten(lauf({ slots, termine, positionen: [pos('2026-10-05'), pos('2026-10-12')] })), []);
  const [r] = reihen([termin(1, '2026-10-05', '18:00', '19:30', { title: 'Alter Name' }), termin(1, '2026-10-12', '18:00', '19:30', { title: 'Neuer Name' })]);
  assert.deepEqual([r.titel, r.fruehere, r.zeiten], ['Neuer Name', ['Alter Name'], ['1 18:00']]);
});

test('Serie geteilt („ab hier alle“): neue event_id, gleicher Name', () => {
  const termine = [termin(1, '2026-10-05', '18:00', '19:30'), termin(9, '2026-10-12', '18:00', '19:30'), termin(9, '2026-10-19', '18:00', '19:30'), termin(8, '2026-10-12', '18:00', '19:30', { title: 'Anderes' })];
  const positionen = [pos('2026-10-05'), pos('2026-10-12'), pos('2026-10-26')];
  const r = lauf({ termine, positionen });
  // Der 12. ist nicht prüfbar statt „kein Termin“, am 26. gibt es wirklich keinen
  assert.deepEqual(r.befunde.map((b) => [b.art, b.datum]), [['neue_reihe', undefined], ['nicht_pruefbar', undefined], ['kein_termin', '2026-10-26']]);
  const zwei = [{ event_id: uid(1), titel: 'Schwimmen' }, { event_id: uid(9), titel: 'Schwimmen' }];
  assert.deepEqual(arten(lauf({ termine, positionen, slots: [slot({ reihen: zwei })] })), ['nicht_berechnet', 'kein_termin']);
  assert.deepEqual(arten(lauf({ termine: termine.slice(0, 1), positionen: positionen.slice(0, 1) })), []);
  // Schon einem anderen Slot zugeordnet: kein Hinweis
  assert.equal(arten(lauf({ termine, positionen, slots: [slot(), slot({ id: 's2', wochentag: 4, reihen: [zwei[1]] })] })).includes('neue_reihe'), false);
});

test('Eine Reihe an zwei Tagen, zwei Becken zur selben Zeit, verlegter Termin', () => {
  const slots = [slot(), slot({ id: 's2', wochentag: 4 }), slot({ id: 's3', becken: 'Lehrbecken', reihen: [{ event_id: uid(3), titel: 'Kurs' }] })];
  const termine = [termin(1, '2026-10-05', '18:00', '19:30'), termin(1, '2026-10-08', '18:00', '19:30'), termin(3, '2026-10-05', '18:00', '19:30')];
  assert.deepEqual(arten(lauf({ slots, termine, positionen: [pos('2026-10-05'), pos('2026-10-08'), pos('2026-10-05', { ort: 'Musterbad Lehrbecken' })] })), []);
  const verlegt = lauf({ termine: [termin(1, '2026-10-06', '18:00', '19:30')], positionen: [pos('2026-10-06')] });
  assert.deepEqual(arten(verlegt), []);
});

test('Nicht sichtbare Reihe beschuldigt niemanden, unbekannte Positionen werden gesammelt', () => {
  const r = lauf({ positionen: [pos('2026-10-05'), pos('2026-10-12')] });
  assert.deepEqual(arten(r), ['nicht_pruefbar', 'reihe_fehlt']);
  const fremd = lauf({ termine: [anker], positionen: [ankerPos(), ...['2026-10-07', '2026-10-14'].map((t) => pos(t, { ort: 'Waldbad' }))] });
  assert.deepEqual(arten(fremd), ['kein_slot']); assert.match(fremd.befunde[0].text, /2 Position/);
  assert.deepEqual(arten(lauf({ termine: [anker], positionen: [ankerPos(), pos('2026-10-12', { ort: 'Musterbad Lehrbecken' })], slots: [slot(), slot({ id: 's4', wochentag: 2, becken: 'Lehrbecken', reihen: [] })] })), ['kein_slot']);
  assert.deepEqual(arten(lauf({ slots: [slot({ rechnungsname: 'SB 25m' })], termine: [anker], positionen: [pos('2026-10-12', { ort: 'SB 25m' })] })), []);
});

test('Feiertag, Zukunft, Gutschrift, ohne Uhrzeit, außerhalb', () => {
  const frei = { von: '2026-05-01', bis: '2026-05-31', termine: [termin(1, '2026-05-25', '18:00', '19:30')] };
  assert.deepEqual(arten(lauf({ ...frei, positionen: [pos('2026-05-25')] })), ['feiertag']);
  const nicht = lauf(frei); assert.deepEqual([nicht.befunde[0].art, nicht.befunde[0].stufe], ['nicht_berechnet', 'hinweis']);
  assert.deepEqual(arten(lauf({ termine: [anker], jetzt: '2026-10-01T00:00:00Z' })), ['zukunft']);
  const ab = termin(1, '2026-10-05', '18:00', '19:30', abgesagt('zu'));
  assert.deepEqual(arten(lauf({ termine: [ab], positionen: [pos('2026-10-05'), pos('2026-10-05', { betrag: -3600 })] })), []);
  assert.deepEqual(arten(lauf({ termine: [ab], positionen: [pos('2026-10-05', { betrag: -1000 })] })), ['gutschrift']);
  assert.deepEqual(arten(lauf({ termine: [anker], positionen: [pos('2026-10-12', { von: null, bis: null })] })), ['ohne_zeit']);
  assert.deepEqual(arten(lauf({ termine: [anker], positionen: [ankerPos(), pos('2026-11-02')] })), ['ausserhalb']);
});

test('Bericht: fremder Text wirkt weder als HTML noch als Formel', () => {
  const p = { titel: '<b>Okt</b>', erstellt: '2026-11-02', von: '2026-10-01', bis: '2026-10-31', summe_cent: 3600, positionen: 1, stimmt: 0, befunde: [{ id: 'x', stufe: 'klaeren', art: 'doppelt', datum: '2026-10-05', ort: '=1+1', text: '<script>x</script>', notiz: ' @SUM(A1)' }] };
  assert.doesNotMatch(alsHtml(p), /<script|<b>Okt/); assert.match(alsCsv(p), /"'=1\+1"/); assert.match(alsCsv(p), /"' @SUM/); assert.ok(alsCsv(p).startsWith('\ufeff'));
});
