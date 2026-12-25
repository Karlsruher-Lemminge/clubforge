#!/usr/bin/env node
// Eigene Termine der nächsten sieben Tage, dazu die offenen Antworten. Node 18 oder neuer, keine Pakete.
//
//   export CLUBFORGE_URL=https://verein.example.org CLUBFORGE_KEY=cfk_...   # Recht „Lesen“ genügt
//   node naechste-termine.mjs

async function read(name, inputs = {}) {
  const url = new URL(`/api/v1/personal/${name}`, process.env.CLUBFORGE_URL);
  url.search = new URLSearchParams(inputs);
  const answer = await fetch(url, { headers: { Authorization: `Bearer ${process.env.CLUBFORGE_KEY}` } });
  const body = await answer.json();
  if (!answer.ok) throw new Error(`${body.code}: ${body.detail}`);
  return body;
}

const when = new Intl.DateTimeFormat('de-DE', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Berlin' });
const agenda = await read('my_agenda', { days: 7 });
for (const [heading, events] of [['Deine Termine', agenda.events], ['Noch ohne Antwort', agenda.unanswered]]) {
  console.log(heading);
  for (const event of events) console.log(`  ${when.format(new Date(event.start_at))}  ${event.content.title}  (${event.going} Zusagen)`);
}
if (agenda.hidden_private) console.log(`Dazu ${agenda.hidden_private} private Termine, die nur in der App stehen.`);
