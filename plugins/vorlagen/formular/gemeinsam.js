// Was Formular und Auswertung teilen. Zum Anpassen reicht formular.json; hier muss nichts geändert werden.
import { connect } from './clubforge-plugin.js';
import { useTheme } from './farben.js';

export const $ = (id) => document.getElementById(id);

const MESSAGES = {
  consent_denied: 'Ohne deine Zustimmung kann das Formular deine Antwort nicht speichern. Lade die Seite neu, wenn du es dir anders überlegst.',
  conflict: 'Deine Antwort wurde inzwischen woanders geändert. Bitte lade die Seite neu.',
  forbidden: 'Das darfst du hier nicht.',
  offline: 'Keine Verbindung. Bitte später noch einmal versuchen.',
};

export async function run(action) {
  $('fehler').textContent = '';
  try {
    await action();
  } catch (e) {
    console.error(e);
    $('fehler').textContent = MESSAGES[e.code] ?? `Das hat nicht geklappt (${e.details?.problem ?? e.code ?? e.message}).`;
  }
}

/** Element mit Text; nie innerHTML, denn Antworten schreiben andere Leute */
export function element(tag, text = '', props = {}) {
  return Object.assign(document.createElement(tag), { textContent: text, ...props });
}

export async function start() {
  const bridge = await connect();
  await useTheme(bridge);
  const form = await (await fetch('formular.json')).json();
  return { bridge, form };
}

/** Alle Datensätze, Seite für Seite */
export async function all(bridge, params) {
  const records = [];
  let cursor;
  do {
    const page = await bridge.call('records.list', { ...params, limit: 200, ...(cursor ? { cursor } : {}) });
    records.push(...page.records);
    cursor = page.next_cursor;
  } while (cursor);
  return records;
}
