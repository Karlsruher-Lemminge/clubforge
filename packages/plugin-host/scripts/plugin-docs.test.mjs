import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, describe, expect, it } from 'vitest';

import { files, REPO, TARGET } from './plugin-docs.mjs';

const made = files();
const dir = mkdtempSync(join(tmpdir(), 'plugin-docs-'));
afterAll(() => rmSync(dir, { recursive: true }));

/** Beispiele der Doku, die die Brücke benutzen (```js oder ```ts), je Block eine Datei */
function examples() {
  const out = [];
  for (const name of readdirSync(join(REPO, 'docs/plugins'), { recursive: true })) {
    if (!name.endsWith('.md')) continue;
    const text = readFileSync(join(REPO, 'docs/plugins', name), 'utf8');
    for (const m of text.matchAll(/^```(?:js|ts)\n(.*?)^```$/gms)) {
      if (!/\bbridge\.(call|on|close)\(|\bconnect\(/.test(m[1])) continue;
      out.push({ where: `${name}:${text.slice(0, m.index).split('\n').length + 1}`, code: m[1] });
    }
  }
  return out;
}

function problems(names) {
  const program = ts.createProgram(names.map((n) => join(dir, n)), {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ['lib.es2022.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'], types: [], noEmit: true, allowJs: true, checkJs: true, strict: false,
  });
  return ts.getPreEmitDiagnostics(program).map((d) => `${d.file?.fileName.split('/').pop()}: ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`);
}

describe('docs/plugins/sdk', () => {
  it.each(Object.keys(made))('%s ist aktuell (sonst scripts/plugin-docs.sh ausführen)', (name) => {
    expect(readFileSync(join(TARGET, name), 'utf8') === made[name]).toBe(true);
  });

  it('die Einzeldatei lädt und gibt dasselbe weiter wie das SDK', async () => {
    const one = await import(/* @vite-ignore */ join(TARGET, 'clubforge-plugin.js'));
    const sdk = await import('@clubforge/plugin-sdk');
    expect(Object.keys(one).sort()).toEqual(Object.keys(sdk).sort());
    expect(JSON.stringify(one.METHODS)).toBe(JSON.stringify(sdk.METHODS));
  });

  it('die Typen und alle Beispiele der Doku passen zur Brücke', { timeout: 60_000 }, () => {
    writeFileSync(join(dir, 'clubforge-plugin.d.ts'), made['clubforge-plugin.d.ts']);
    writeFileSync(join(dir, 'clubforge-plugin.js'), made['clubforge-plugin.js']);
    // Gegenprobe: Ein falscher Parameter fällt auf
    const intro = "import { connect, BridgeError } from './clubforge-plugin.js';\n";
    const open = 'const bridge = await connect();\n';
    writeFileSync(join(dir, 'falsch.js'), `${intro}${open}await bridge.call('ui.toast', { txt: 'x' });\n`);
    expect(problems(['falsch.js']).join()).toContain('txt');

    const names = examples().map(({ where, code }) => {
      const name = `${where.replace(/[^a-z0-9]+/gi, '-')}.js`;
      const own = code.includes('clubforge-plugin.js');
      writeFileSync(join(dir, name), `${own ? '' : intro}${/\bconnect\(/.test(code) ? '' : open}${code}\nexport {};\n`);
      return name;
    });
    expect(problems(names)).toEqual([]);
  });
});
