// Skript der Host-Seite `/plugins/open` (src/plugins/open/main.ts) als eine Datei. Der Dockerfile legt sie neben
// server/clubforge/plugins/handoff.py, das sie ausliefert. Aus den Katalogen kommen nur die Texte, die sie braucht.
//
// Aufruf: node scripts/build-plugin-open.mjs [Zieldatei]
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const out = process.argv[2] ?? path.join(root, 'dist', 'plugin-open.js');
const messages = path.join(root, '../../packages/core/src/i18n/messages');
const NAMESPACES = ['common', 'plugins'];

const catalog = {
  name: 'katalog',
  setup(b) {
    b.onResolve({ filter: /^\.\/catalog$/ }, () => ({ path: 'katalog', namespace: 'katalog' }));
    b.onLoad({ filter: /.*/, namespace: 'katalog' }, () => ({
      resolveDir: messages,
      contents: `${['de', 'en'].flatMap((l) => NAMESPACES.map((n) => `import ${l}_${n} from './${l}/${n}.json';`)).join('\n')}
export const catalogs = { ${['de', 'en'].map((l) => `${l}: { ${NAMESPACES.map((n) => `${n}: ${l}_${n}`).join(', ')} }`).join(', ')} };`,
    }));
  },
};

const r = await build({
  entryPoints: [path.join(root, 'src/plugins/open/main.ts')],
  bundle: true,
  format: 'iife',
  minify: true,
  target: ['es2020', 'safari15'],
  outfile: out,
  plugins: [catalog],
  metafile: true,
  logLevel: 'warning',
});
console.log(`${path.relative(process.cwd(), out)}: ${Math.round(Object.values(r.metafile.outputs)[0].bytes / 1024)} KB`);
