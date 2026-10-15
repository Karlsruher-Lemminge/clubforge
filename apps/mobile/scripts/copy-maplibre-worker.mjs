// Karten im Web (SPEC.md § 8.8): maplibre-gl startet seinen Web-Worker aus einer eigenen Datei, die Metro nicht
// bündelt. Worker und der gemeinsame Teil kommen aus dem installierten Paket nach public/maplibre/ (gleiche Version wie
// im Bundle); die App setzt die Adresse mit setWorkerUrl.
import { copyFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pkg = dirname(createRequire(import.meta.url).resolve('maplibre-gl/package.json'));
const out = join(here, '..', 'public', 'maplibre');
mkdirSync(out, { recursive: true });
for (const f of ['maplibre-gl-worker.mjs', 'maplibre-gl-shared.mjs']) copyFileSync(join(pkg, 'dist', f), join(out, f));
console.log(`maplibre-gl: Worker nach ${out}`);
