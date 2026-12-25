// Frühere Prüfungen: öffnen und löschen
import { $, all, button, element, remove, run, sureButton } from './gemeinsam.js';
import { zeigeGeld } from './pruefen.js';
import { zeigeTag } from './zeit.js';

let zeige;
export const setup = (z) => { zeige = z; };

export async function open() {
  const liste = (await all('pruefungen')).sort((a, b) => b.data.von.localeCompare(a.data.von) || b.created_at.localeCompare(a.created_at));
  $('keine-ablage').hidden = liste.length > 0;
  $('liste').replaceChildren(...liste.map((r) => {
    const li = element('li');
    const offen = r.data.befunde.filter((b) => !b.erledigt && b.stufe === 'klaeren').length;
    li.append(element('strong', r.data.titel), element('p', `${zeigeTag(r.data.von)} bis ${zeigeTag(r.data.bis)} · ${zeigeGeld(r.data.summe_cent)} · geprüft am ${zeigeTag(r.data.erstellt)} · ${offen ? `${offen} zu klären` : 'nichts mehr zu klären'}`),
      button('Öffnen', () => run(() => zeige('ergebnis', { data: structuredClone(r.data), record: r }))),
      sureButton('Löschen', () => run(async () => { await remove('pruefungen', r); await open(); }, open)));
    li.querySelector('button').setAttribute('aria-label', `${r.data.titel} öffnen`);
    return li;
  }));
}
