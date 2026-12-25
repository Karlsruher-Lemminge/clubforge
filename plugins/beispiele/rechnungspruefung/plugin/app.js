import * as ablage from './ansicht-ablage.js';
import * as ergebnis from './ansicht-ergebnis.js';
import * as pruefung from './ansicht-pruefung.js';
import * as zuordnung from './ansicht-zuordnung.js';
import { $, begin, Hinweis, run } from './gemeinsam.js';

const ansichten = { pruefung, zuordnung, ablage, ergebnis };
let warned = false;

/** Wechselt die Ansicht. Ein ungespeichertes Ergebnis geht erst beim zweiten Mal verloren. */
export const zeige = async (name, ...args) => {
  if (ergebnis.ungespeichert() && !$('ergebnis').hidden && name !== 'ergebnis' && !warned) {
    warned = true;
    throw new Hinweis('Das Ergebnis ist noch nicht abgelegt. Leg es ab, oder tippe noch einmal, um es zu verwerfen.');
  }
  warned = false;
  await ansichten[name].open(...args);
  for (const n of Object.keys(ansichten)) $(n).hidden = n !== name;
  for (const b of document.querySelectorAll('nav button')) {
    if (b.dataset.ansicht === name) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
  // Beim Öffnen der Seite hat noch niemand getippt; dann verbietet Chrome dem Rahmen den Fokus
  if (navigator.userActivation?.hasBeenActive ?? true) $(name).querySelector('h1').focus();
};
for (const a of Object.values(ansichten)) a.setup(zeige);
for (const b of document.querySelectorAll('nav button')) b.onclick = () => run(() => zeige(b.dataset.ansicht));
begin(() => zeige('pruefung'));
