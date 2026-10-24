// Offline-Start der Web-App (Issue #8): trägt nach `expo export` die App-Hülle in dist/sw.js ein. Jede Datei steht mit
// ihrer Prüfsumme in PRECACHE, BUILD ist die Prüfsumme der ganzen Liste: Ändert sich eine Datei, ist sw.js eine andere
// Datei, der Browser installiert die neue Fassung, und die App bietet „Neu laden“ an. Unveränderte Dateien übernimmt
// der Service Worker aus dem alten Cache, statt sie neu zu laden.
// Nicht vorgeladen: Source Maps, metadata.json, sw.js selbst und die Varianten von wa-sqlite mit Verschlüsselung
// (mc-*, nur mit encryptionKey; die App nutzt sie nicht).
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const SKIP = [/\.map$/, /^metadata\.json$/, /^sw\.js$/, /(^|\/)mc-wa-sqlite[^/]*$/];

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const entries = walk(dist)
  .map((p) => relative(dist, p).split(sep).join('/'))
  .filter((rel) => !SKIP.some((re) => re.test(rel)))
  .sort()
  .map((rel) => {
    const rev = createHash('sha256').update(readFileSync(join(dist, rel))).digest('hex').slice(0, 16);
    // index.html unter „/“: Caddy leitet /index.html auf / um, und ein umgeleitetes Ergebnis taugt nicht als Seite
    return [rel === 'index.html' ? '/' : `/${rel}`, rev];
  });
if (!entries.some(([p]) => p === '/')) throw new Error('build-sw: dist/index.html fehlt');

const build = createHash('sha256').update(JSON.stringify(entries)).digest('hex').slice(0, 12);
const file = join(dist, 'sw.js');
let sw = readFileSync(file, 'utf8');
const marks = [
  [/const BUILD = 'dev';/, `const BUILD = '${build}';`],
  [/const PRECACHE = \[\];/, `const PRECACHE = ${JSON.stringify(entries)};`],
];
for (const [re, value] of marks) {
  if (!re.test(sw)) throw new Error(`build-sw: Marke ${re} fehlt in sw.js`);
  sw = sw.replace(re, value);
}
writeFileSync(file, sw);
const bytes = entries.reduce((n, [p]) => n + statSync(join(dist, p === '/' ? 'index.html' : p.slice(1))).size, 0);
console.log(`sw.js: Build ${build}, ${entries.length} Dateien (${(bytes / 1048576).toFixed(1)} MB) für den Offline-Start`);
