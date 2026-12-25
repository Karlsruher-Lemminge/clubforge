// Was alle Ansichten teilen: Brücke, Fehlertexte, Speichern, Termine laden, Herunterladen
import { connect } from './clubforge-plugin.js';
import { useTheme } from './farben.js';
import { stuecke } from './zeit.js';

export const $ = (id) => document.getElementById(id);
export let bridge;
export let settings = {};

const MESSAGES = {
  consent_required: 'Dafür muss die Rechnungsprüfung wissen, wer du bist. Bitte stimme zu, wenn clubforge fragt.',
  consent_denied: 'Ohne deine Zustimmung geht das nicht. Lade die Seite neu, wenn du es dir anders überlegst.',
  conflict: 'Jemand anderes hat den Eintrag inzwischen geändert. Bitte sieh noch einmal nach.',
  forbidden: 'Speichern ist nicht erlaubt. Du brauchst die Rolle Kasse, und das Plugin muss im ganzen Verein freigegeben sein, nicht nur für einzelne Gruppen.',
  not_found: 'Diesen Eintrag gibt es nicht mehr. Die Liste ist jetzt aktuell.',
  offline: 'Keine Verbindung. Deine Eingaben sind noch da, bitte versuche es gleich noch einmal.',
  timeout: 'Das hat zu lange gedauert. Deine Eingaben sind noch da, bitte versuche es noch einmal.',
  quota_exceeded: 'Der Speicher ist voll. Lade alte Prüfungen als Bericht herunter und lösche sie hier.',
  rate_limited: 'Das ging zu schnell. Bitte warte ein paar Sekunden.',
  unavailable: 'Die Rechnungsprüfung ist gerade abgeschaltet.',
  closed: 'Die Verbindung zu clubforge ist beendet. Bitte lade die Seite neu.',
};
const REJECTED = {
  open_to_everyone: 'Das Plugin ist für alle Mitglieder freigegeben. Dann zeigt clubforge ihm nicht die Termine aller Gruppen. Ein Vereins-Admin muss es unter Verwaltung › Plugins auf Personen oder Rollen beschränken, zum Beispiel auf die Kasse.',
  limited_to_groups: 'Das Plugin ist nur für einzelne Gruppen freigegeben. Zum Speichern muss ein Vereins-Admin es im ganzen Verein freigeben.',
  blocked_word: 'Der Text enthält ein Wort, das hier nicht erlaubt ist.',
  muted: 'Du hast gerade eine Schreibsperre.',
  rules_not_accepted: 'Bitte bestätige zuerst in clubforge die Verhaltensregeln.',
  invalid_record: 'Eine Eingabe passt nicht. Bitte prüfe Zahlen, Datum und Textlänge.',
};
/** Ein Fehler, dessen Text schon für die Kasse geschrieben ist */
export class Hinweis extends Error {}
const message = (e) => (e instanceof Hinweis ? e.message : REJECTED[e.details?.problem] ?? MESSAGES[e.code] ?? `Das hat nicht geklappt (${e.details?.problem ?? e.code ?? e.message}).`);

let busy = false;
/** Führt eine Aktion aus, sperrt so lange alle Knöpfe (Doppelklick) und zeigt Fehler an */
export async function run(action, reload) {
  if (busy) return;
  busy = true;
  const buttons = [...document.querySelectorAll('button:not(:disabled)')];
  for (const b of buttons) b.disabled = true;
  $('fehler').textContent = '';
  try {
    await action();
  } catch (e) {
    console.error(e);
    if (reload && ['conflict', 'not_found'].includes(e.code)) await reload().catch(console.error);
    $('fehler').textContent = message(e);
  } finally {
    for (const b of buttons) b.disabled = false;
    busy = false;
  }
}

/** Text immer über textContent: Titel und Gründe schreiben andere Leute */
export const element = (tag, text = '', props = {}) => Object.assign(document.createElement(tag), { textContent: text, ...props });
export function button(text, action, props = {}) {
  const b = element('button', text, { type: 'button', className: 'leise', ...props });
  b.onclick = action;
  return b;
}
/** Fragt im Knopf selbst nach, `confirm()` zeigt der Rahmen nicht */
export function sureButton(text, action) {
  const b = button(text, () => {
    if (b.textContent !== text) return action();
    b.textContent = `Wirklich ${text.toLowerCase()}?`;
    setTimeout(() => (b.textContent = text), 5000);
  });
  return b;
}
export function field(text, props, tag = 'input') {
  const label = element('label', `${text} `);
  label.append(element(tag, '', props));
  return label;
}

/** Verbindet und lädt. Klappt das nicht, bleibt ein Knopf zum Wiederholen stehen. */
export function begin(load) {
  const attempt = () => run(async () => {
    $('nochmal').hidden = true;
    try {
      bridge ??= await connect();
      ({ settings = {} } = await useTheme(bridge));
      bridge.on('context.changed', (c) => { settings = c.settings ?? {}; });
      await load();
      $('inhalt').hidden = false;
    } catch (e) {
      $('nochmal').hidden = false;
      if (!bridge && e.code === 'timeout') throw new Hinweis('Diese Seite funktioniert nur innerhalb von clubforge.');
      throw e;
    }
  });
  $('nochmal').onclick = attempt;
  attempt();
}

async function pages(method, params, list) {
  const rows = [];
  let cursor;
  do {
    const page = await bridge.call(method, { ...params, ...(cursor ? { cursor } : {}) });
    rows.push(...page[list]);
    cursor = page.next_cursor;
  } while (cursor);
  return rows;
}
export const all = (collection) => pages('records.list', { collection, limit: 200 }, 'records');

const unsure = new Set();
/**
 * Legt an (ohne `old`) oder ändert. Nach `offline` und `timeout` kann ein neuer Datensatz trotzdem gespeichert sein. Beim nächsten Versuch
 * suchen wir ihn deshalb an seiner `kennung`, statt ihn doppelt anzulegen.
 */
export async function save(collection, data, old) {
  if (!old && unsure.has(data.kennung)) old = (await all(collection)).find((r) => r.data.kennung === data.kennung);
  try {
    return await bridge.call('records.put', { collection, data, ...(old ? { id: old.id, owner: old.owner, version: old.version } : { owner: { type: 'club' } }) });
  } catch (e) {
    if (old) throw e;
    if (e.details?.problem === 'record_id_taken') return (await all(collection)).find((r) => r.data.kennung === data.kennung);
    if (['offline', 'timeout'].includes(e.code)) unsure.add(data.kennung);
    throw e;
  }
}
export const remove = (collection, record) => bridge.call('records.delete', { collection, id: record.id, version: record.version });
export const toast = (text) => bridge.call('ui.toast', { text, kind: 'success' }).catch(console.error);

/** Einzeltermine aller nicht privaten Gruppen zwischen zwei Tagen (`club`). Ganztägige belegen keine Bahn. */
export async function loadEvents(von, bis) {
  const found = new Map();
  for (const [start, end] of stuecke(von, bis)) {
    for (const t of await pages('events.list', { from: `${start}T00:00:00.000Z`, to: `${end}T00:00:00.000Z`, club: true }, 'occurrences')) if (!t.all_day) found.set(t.id, t);
  }
  return [...found.values()];
}

export function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = element('a', '', { href: url, download: name.replace(/[^\p{L}\p{N}._-]+/gu, '-') });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
