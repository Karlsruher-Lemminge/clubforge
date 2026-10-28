// Desktop-Export (SPEC-desktop § 2.1): Unter `tauri://` (macOS WKWebView) reicht WebKit Anfragen aus einem Worker nicht
// an den Handler der App weiter – weder `import()` weiterer Teile noch `fetch` der wasm-Datei. Deshalb wird der Worker
// von PowerSync in eine Datei gebündelt und die wasm-Datei eingebettet; ein kleiner fetch-Ersatz im Worker liefert sie
// aus dem Speicher. Eingebettet wird nur, was die Datenbank der App braucht (IDBBatchAtomicVFS → wa-sqlite-async).
//
// Aufruf: node scripts/inline-powersync-worker.mjs <Ordner mit worker.js, z. B. dist-desktop/@powersync>
import { build } from 'esbuild';
import { readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const dir = process.argv[2];
if (!dir) throw new Error('Ordner fehlt');
const NEEDED = /^wa-sqlite-async-[\w-]+\.wasm$/;

const wasm = readdirSync(path.join(dir, 'assets')).filter((f) => NEEDED.test(f));
if (wasm.length !== 1) {
  // Neue PowerSync-Fassung mit anderem Aufbau: lieber hier abbrechen als eine App ohne Datenbank ausliefern
  throw new Error(`erwartet genau eine wa-sqlite-async-*.wasm in ${dir}/assets, gefunden: ${wasm.join(', ') || 'keine'}`);
}
const worker = path.join(dir, 'worker.js');

const bundled = path.join(dir, 'worker.bundled.js');
await build({ entryPoints: [worker], bundle: true, format: 'esm', minify: true, outfile: bundled, logLevel: 'warning' });
const code = readFileSync(bundled, 'utf8');
if (!code.includes(wasm[0])) throw new Error(`gebündelter Worker verweist nicht auf ${wasm[0]}`);
if (/\bimport\(/.test(code)) throw new Error('gebündelter Worker lädt noch Teile nach (import())');

const assets = { [`/@powersync/assets/${wasm[0]}`]: readFileSync(path.join(dir, 'assets', wasm[0])).toString('base64') };
const shim = `const __cfAssets=${JSON.stringify(assets)};const __cfFetch=self.fetch.bind(self);
self.fetch=(input,init)=>{const u=new URL(typeof input==='string'?input:(input.url||String(input)),self.location.href);
const b=u.origin===self.location.origin&&__cfAssets[u.pathname];if(b){const bin=Uint8Array.from(atob(b),c=>c.charCodeAt(0));
return Promise.resolve(new Response(bin,{headers:{'content-type':'application/wasm'}}));}return __cfFetch(input,init);};\n`;
writeFileSync(bundled, shim + code);
renameSync(bundled, worker);
// Die Teile, die der Worker sonst nachlädt, braucht die App nicht mehr
for (const f of readdirSync(dir)) {
  if (f !== 'worker.js' && f !== 'assets' && f.endsWith('.js')) rmSync(path.join(dir, f));
  if (f.endsWith('.map')) rmSync(path.join(dir, f), { force: true });
}
for (const f of readdirSync(path.join(dir, 'assets'))) if (f.endsWith('.wasm')) rmSync(path.join(dir, 'assets', f));
console.log(`PowerSync-Worker gebündelt, ${wasm[0]} eingebettet`);
