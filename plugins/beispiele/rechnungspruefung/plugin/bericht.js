// Bericht zum Herunterladen. Reine Funktionen: Prüfung (wie in der Sammlung `pruefungen`) → Text
import { ARTEN, zeigeGeld } from './pruefen.js';
import { anzahl, zeigeTag } from './zeit.js';

const html = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** Beginnt eine Zelle mit = + - @, rechnet Excel damit. Titel und Gründe schreiben andere Leute. */
const zelle = (t) => `"${String(t ?? '').replace(/^(?=[\s]*[=+\-@])/, "'").replaceAll('"', '""')}"`;

export function alsCsv(p) {
  const zeilen = p.befunde.map((b) => [b.stufe === 'klaeren' ? 'Zu klären' : 'Hinweis', b.datum ? zeigeTag(b.datum) : '', b.ort, ARTEN[b.art] ?? b.art, b.text, b.erledigt ? 'erledigt' : 'offen', b.notiz]);
  return `\ufeff${[['Stufe', 'Datum', 'Ort', 'Auffälligkeit', 'Beschreibung', 'Stand', 'Notiz'], ...zeilen].map((z) => z.map(zelle).join(';')).join('\r\n')}\r\n`;
}

export function alsHtml(p) {
  const teil = (stufe, titel) => {
    const liste = p.befunde.filter((b) => b.stufe === stufe);
    if (!liste.length) return '';
    return `<h2>${titel} (${liste.length})</h2><table><tr><th>Datum</th><th>Ort</th><th>Auffälligkeit</th><th>Stand</th></tr>${liste.map((b) =>
      `<tr><td>${html(b.datum ? zeigeTag(b.datum) : '')}</td><td>${html(b.ort)}</td><td><b>${html(ARTEN[b.art] ?? b.art)}</b><br>${html(b.text)}${b.notiz ? `<br><i>Notiz: ${html(b.notiz)}</i>` : ''}</td><td>${b.erledigt ? 'erledigt' : 'offen'}</td></tr>`).join('')}</table>`;
  };
  return `<!doctype html><html lang="de"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${html(p.titel)}</title>
<style>body{font:14px/1.45 system-ui,sans-serif;max-width:900px;margin:24px auto;padding:0 16px}table{border-collapse:collapse;width:100%}th,td{border:1px solid #999;padding:6px;text-align:left;vertical-align:top}tr{break-inside:avoid}</style>
<h1>${html(p.titel)}</h1><p>Zeitraum ${zeigeTag(p.von)} bis ${zeigeTag(p.bis)}, geprüft am ${zeigeTag(p.erstellt)}.<br>${anzahl(p.positionen, 'Position', 'Positionen')}, zusammen ${zeigeGeld(p.summe_cent)}${p.gesamt_cent === undefined ? '' : `; Rechnungssumme ${zeigeGeld(p.gesamt_cent)}`}. ${anzahl(p.stimmt, 'Tag', 'Tage')} ohne Auffälligkeit.</p>
${teil('klaeren', 'Zu klären')}${teil('hinweis', 'Hinweise')}${p.befunde.length ? '' : '<p>Keine Auffälligkeiten.</p>'}
<p><small>„Im Kalender“ heißt: in clubforge eingetragen und nicht abgesagt. Ob jemand da war, weiß clubforge nicht.</small></p></html>`;
}
