// Zeigt alle Antworten, die die Person lesen darf. Wer nicht zum Festteam gehört, bekommt diese Seite gar nicht.
import { $, all, element, run, start } from './gemeinsam.js';

const show = (f, value) => {
  if (value === undefined || value === null) return '–';
  if (f.kind === 'boolean') return value ? 'Ja' : 'Nein';
  return f.options?.find((o) => o.value === value)?.label ?? String(value);
};

run(async () => {
  const { bridge, form } = await start();
  const answers = await all(bridge, { collection: form.collection });
  $('titel').textContent = form.title;
  const counted = form.fields.find((f) => f.field === form.count);
  if (counted) $('summe').textContent = counted.options.map((o) => `${o.label}: ${answers.filter((a) => a.data[form.count] === o.value).length}`).join(' · ');
  const head = element('tr');
  head.append(...form.fields.map((f) => element('th', f.label)));
  $('kopf').append(head);
  for (const a of answers) {
    const tr = element('tr');
    tr.append(...form.fields.map((f) => element('td', show(f, a.data[f.field]))));
    $('zeilen').append(tr);
  }
  $('leer').hidden = answers.length > 0;
});
