/**
 * Jeder angemeldete Aufruf der App nennt die Person, die der Tab zeigt (SPEC-v2 § 2.5): Das Cookie im Browser kann
 * inzwischen jemand anderem gehören. Rohe Aufrufe an `apiGet`/`apiSend` vorbei findet dieser Test. Er steht hier, weil
 * apps/mobile keine eigenen Vitest-Läufe hat.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

const APP = fileURLToPath(new URL('../../../apps/mobile/', import.meta.url));
const NAMED = /auth\.headers\(|\bown\(|\.\.\.own\b|ownHeaders\(|'X-CF-Member'/;
/** Ohne Anmeldung, an fremde Adressen oder an eigene Dateien; dazu das Token, an dem der Tab den Wechsel erkennt. */
const OPEN = [
  "src/auth/auth.web.ts: '/api/v1/auth/token'",
  'src/auth/auth.web.ts: path', // send: Anmelden per Mail
  'src/auth/broker.ts: `${apiUrl}${path}`', // Anmeldung der App, Token als Argument
  'src/auth/broker.ts: `${p.apiUrl}/api/v1/me/identities/link`', // ebenso
  'src/auth/broker.ts: `${p.apiUrl}/api/v1/auth/second-factor/${path}`', // ebenso
  'src/auth/types.ts: url', // fetchJson selbst
  'src/clubs/context.tsx: SAME_ORIGIN ? MANIFEST_PATH : manifestUrl(host)',
  "src/files.ts: file.uri ?? ''",
  'src/image-prepare.native.ts: saved.uri',
  'src/plugins/open/main.ts: path', // Host-Seite im Browser: ohne Cookie, die Sitzung gehört dem Plugin
  'src/push.native.ts: url',
  'src/ui/fonts.ts: file.woff2',
  'src/ui/login-methods.tsx: `${apiBase}/api/v1/auth/config`',
];

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : /\.tsx?$/.test(f) ? [join(dir, f)] : []));

/** Argumente der `fetch`- und `fetchJson`-Aufrufe, bis zur schließenden Klammer; `first` ist die Adresse. */
function calls(src: string): { first: string; all: string }[] {
  return [...src.matchAll(/(?<!function )\bfetch(?:Json)?(?:<[^(]*>)?\(/g)].map((m) => {
    const from = m.index + m[0].length;
    let first = -1;
    let depth = 0;
    let i = from;
    for (; i < src.length; i++) {
      if ('([{'.includes(src[i])) depth++;
      else if (')]}'.includes(src[i]) && --depth < 0) break;
      else if (src[i] === ',' && depth === 0 && first < 0) first = i;
    }
    return { first: src.slice(from, first < 0 ? i : first).trim(), all: src.slice(from, i) };
  });
}

it('kein roher Aufruf ohne die gezeigte Person', () => {
  const unnamed = ['app', 'src'].flatMap((d) =>
    files(join(APP, d)).flatMap((f) =>
      calls(readFileSync(f, 'utf8'))
        .filter((c) => !NAMED.test(c.all))
        .map((c) => `${relative(APP, f)}: ${c.first}`),
    ),
  );
  expect([...new Set(unnamed)].sort()).toEqual([...OPEN].sort());
});

/** `fetch` meldet keinen Fortschritt, deshalb laden Videos über XMLHttpRequest hoch: die Funktion um den Aufruf. */
const xhrs = (src: string): string[] => src.split(/^(?=export |function |async function )/m).filter((part) => part.includes('new XMLHttpRequest('));

it('auch XMLHttpRequest nennt die Person', () => {
  const found = ['app', 'src'].flatMap((d) => files(join(APP, d)).flatMap((f) => xhrs(readFileSync(f, 'utf8')).map((part) => ({ file: relative(APP, f), named: NAMED.test(part) }))));
  expect(found).toEqual([{ file: 'src/files.ts', named: true }]);
});

it('erkennt einen neuen Aufruf ohne Person', () => {
  const found = calls("await fetchJson<{ a: string }>(`${x}/api/v1/me`, { headers: { a: 'b' } }); fetch(url, { headers: await auth.headers() })");
  expect(found.map((c) => [c.first, NAMED.test(c.all)])).toEqual([
    ['`${x}/api/v1/me`', false],
    ['url', true],
  ]);
});

// Die Desktop-App ruft über CORS ohne `Allow-Credentials` auf: Mit `include` sperrt der Browser jede Antwort. Am eigenen
// Ursprung schickt `same-origin` das Cookie genauso mit.
it('nur das reine Web verlangt Cookies über Ursprünge hinweg', () => {
  const dirs = [join(APP, 'app'), join(APP, 'src'), fileURLToPath(new URL('.', import.meta.url))];
  const found = dirs.flatMap(files).filter((f) => !/\.(web|test)\.tsx?$/.test(f) && /credentials: 'include'|withCredentials = true/.test(readFileSync(f, 'utf8')));
  expect(found.map((f) => relative(APP, f))).toEqual([]);
});

// Ohne `key` blieben beim Wechsel der Unterhaltung die nachgeladenen Seiten der vorigen stehen
it('die Bilder zum Blättern gehören zu einer Unterhaltung', () => {
  expect(readFileSync(join(APP, 'src/ui/chat.tsx'), 'utf8')).toMatch(/<ChatImages key=\{conversationId\}/);
});
