/**
 * Erzeugt `docs/plugins/sdk/` aus SDK und Host: `node packages/plugin-host/scripts/plugin-docs.mjs [--check]`.
 *
 * - `clubforge-plugin.js` und `.d.ts`: das SDK als eine Datei ohne Abhängigkeiten, zum Hineinkopieren in ein Paket. Das
 *   Paket `@clubforge/plugin-sdk` liegt auf keiner Registry.
 * - `bridge.v1.json`: Methoden, Fehlercodes und Grenzen als Daten; daraus baut `scripts/plugin-docs.py` die Tabellen.
 *
 * Bewusst ohne Bundler: Die drei Quelldateien hängen nur voneinander ab und teilen keine Namen. Träfe das nicht mehr zu,
 * schlüge `plugin-docs.test.mjs` fehl, das die Datei lädt und die Typen prüft.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

import { ACT_COMMANDS, BRIDGE_VERSIONS, ERROR_CODES, EVENTS, METHODS } from '../../plugin-sdk/src/protocol.ts';
import { MAX_CHARS, MAX_DEPTH, MAX_NODES } from '../../plugin-sdk/src/schema.ts';
import { pluginHandlers, toBridgeError } from '../src/handlers.ts';
import { CALL_WINDOW_MS, CONSENT_TIMEOUT_MS, MAX_CALLS, MAX_IN_FLIGHT, TOKEN_TIMEOUT_MS } from '../src/host.ts';

export const REPO = join(dirname(fileURLToPath(import.meta.url)), '../../..');
export const TARGET = join(REPO, 'docs/plugins/sdk');
const SDK = join(REPO, 'packages/plugin-sdk');
const MODULES = ['schema', 'protocol', 'client']; // in der Reihenfolge ihrer Abhängigkeit

/** Was `index.ts` aus `schema.ts` weitergibt; alles Übrige bleibt in der Einzeldatei verborgen */
function shared() {
  const list = /export \{([^}]*)\} from '\.\/schema\.ts'/.exec(readFileSync(join(SDK, 'src/index.ts'), 'utf8'))[1];
  return new Set(list.split(',').map((x) => x.trim().replace(/^type /, '')));
}

function join3(parts) {
  const open = shared();
  const [schema, ...rest] = parts.map((x) =>
    x
      .replace(/^import [^;]*? from '\.\/\w+\.[jt]s';\n/gms, '')
      .replaceAll(/import\("\.\/\w+\.[jt]s"\)\./g, '')
      .trim(),
  );
  const hidden = schema.replace(/^export ((?:declare )?(?:const|function|interface|type|class) (\w+))/gm, (all, inner, name) => (open.has(name) ? all : inner));
  return [hidden, ...rest].join('\n\n');
}

function banner(what) {
  const { version } = JSON.parse(readFileSync(join(SDK, 'package.json'), 'utf8'));
  const license = readFileSync(join(SDK, 'LICENSE'), 'utf8').trim().split('\n').map((l) => ` * ${l}`.trimEnd()).join('\n');
  return `/*!\n * clubforge-Plugin-SDK ${version}, ${what}. Erzeugt aus packages/plugin-sdk, nicht von Hand ändern.\n *\n${license}\n */\n`;
}

function script() {
  const parts = MODULES.map(
    (m) =>
      ts.transpileModule(readFileSync(join(SDK, `src/${m}.ts`), 'utf8'), {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, removeComments: true, verbatimModuleSyntax: true },
      }).outputText,
  );
  return `${banner('ES-Modul ohne Abhängigkeiten')}${join3(parts)}\n`;
}

function types() {
  const parts = {};
  const program = ts.createProgram(
    MODULES.map((m) => join(SDK, `src/${m}.ts`)),
    { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, strict: true, skipLibCheck: true, types: [], lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'], allowImportingTsExtensions: true, declaration: true, emitDeclarationOnly: true },
  );
  program.emit(undefined, (name, text) => {
    parts[name.split('/').pop().replace('.d.ts', '')] = text;
  });
  return `${banner('Typen')}${join3(MODULES.map((m) => parts[m]))}\nexport {};\n`;
}

/** Hinter welchen Methoden heute etwas steht: gefragt wird der Host-Teil selbst, `context.get` beantwortet er ohne Handler */
function available(identity) {
  const nothing = {};
  return new Set(['context.get', ...Object.keys(pluginHandlers('beispiel', identity, nothing, nothing))]);
}

/** Was aus den Fehlercodes des Servers in der Brücke wird: gefragt wird die Übersetzung selbst. Die Codes liefert
 * `scripts/plugin-schema.sh`, das deshalb vorher läuft. */
function problems() {
  const { errors } = JSON.parse(readFileSync(join(REPO, 'server/clubforge/plugins/schema/referenz.v1.json'), 'utf8'));
  return errors.seite.map(({ status, code }) => ({ status, problem: code, code: toBridgeError({ status, code }).code }));
}

function bridge() {
  const works = { required: available('required'), none: available('none') };
  return {
    $comment: 'Erzeugt aus packages/plugin-sdk und packages/plugin-host, nicht von Hand ändern',
    versions: [...BRIDGE_VERSIONS],
    methods: Object.entries(METHODS).map(([name, m]) => ({
      name,
      identities: Object.keys(works).filter((i) => works[i].has(name)), // leer: noch nicht verfügbar
      scope: typeof m.scope === 'function' ? 'act:<command>' : m.scope,
      interactive: m.interactive,
      params: m.params.json,
      result: m.result.json,
    })),
    act_commands: [...ACT_COMMANDS],
    events: Object.keys(EVENTS),
    errors: ERROR_CODES,
    problems: problems(),
    limits: { MAX_IN_FLIGHT, MAX_CALLS, CALL_WINDOW_MS, TOKEN_TIMEOUT_MS, CONSENT_TIMEOUT_MS, MAX_CHARS, MAX_DEPTH, MAX_NODES },
  };
}

export const files = () => ({
  'clubforge-plugin.js': script(),
  'clubforge-plugin.d.ts': types(),
  'bridge.v1.json': `${JSON.stringify(bridge(), null, 2)}\n`,
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check');
  mkdirSync(TARGET, { recursive: true });
  for (const [name, content] of Object.entries(files())) {
    const path = join(TARGET, name);
    if (!check) writeFileSync(path, content);
    else if (readFileSync(path, 'utf8') !== content) {
      console.error(`veraltet: ${path}`);
      process.exitCode = 1;
    }
  }
}
