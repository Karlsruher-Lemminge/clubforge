import { connect } from './clubforge-plugin.js';
import { useTheme } from './farben.js';

const $ = (id) => document.getElementById(id);
let bridge;
let service;

/** Anfrage an den eigenen Dienst. Das Token gilt fünf Minuten; clubforge erneuert es, deshalb jedes Mal neu holen. */
async function call(method, body) {
  const { token } = await bridge.call('identity.token', {});
  const r = await fetch(`${service}/zettel`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body && JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`Der Dienst antwortet mit ${r.status}`);
  return r.json();
}

async function run(action) {
  $('fehler').textContent = '';
  try {
    await action();
  } catch (e) {
    console.error(e);
    $('fehler').textContent = e.code === 'consent_denied' ? 'Ohne deine Zustimmung weiß der Dienst nicht, welcher Zettel deiner ist.' : `Das hat nicht geklappt (${e.code ?? e.message}).`;
  }
}

$('oeffnen').onclick = () =>
  run(async () => {
    $('zettel').elements.text.value = (await call('GET')).text;
    $('zettel').hidden = false;
    $('oeffnen').hidden = true;
  });
$('zettel').addEventListener('submit', (e) => {
  e.preventDefault();
  run(async () => {
    await call('PUT', { text: $('zettel').elements.text.value });
    await bridge.call('ui.toast', { text: 'Gespeichert', kind: 'success' });
  });
});

run(async () => {
  bridge = await connect();
  const context = await useTheme(bridge);
  service = String(context.settings?.dienst ?? '').replace(/\/$/, '');
  if (!service) throw new Error('In den Einstellungen des Plugins fehlt die Adresse des Dienstes');
  $('oeffnen').hidden = false; // erst jetzt hat ein Tipp eine Wirkung
});
