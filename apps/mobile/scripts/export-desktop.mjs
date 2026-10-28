// Web-Export für die Desktop-App (apps/desktop, SPEC-desktop § 2.1) nach dist-desktop: dieselbe Oberfläche mit
// EXPO_PUBLIC_DESKTOP=1 (Metro nimmt die `.desktop.ts`-Module), ohne Service Worker, PowerSync-Worker gebündelt.
// Als Node-Skript statt `VAR=1 expo …`, damit es auch unter Windows (CI) läuft.
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const out = 'dist-desktop';
const run = (cmd, args, env = {}) =>
  execFileSync(cmd, args, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32', env: { ...process.env, ...env } });

run('pnpm', ['exec', 'powersync-web', 'copy-assets', '--output', 'public']);
run('node', ['scripts/copy-maplibre-worker.mjs']);
rmSync(path.join(root, out), { recursive: true, force: true });
run('pnpm', ['exec', 'expo', 'export', '-p', 'web', '--output-dir', out, '--clear'], { EXPO_PUBLIC_DESKTOP: '1', EXPO_NO_TELEMETRY: '1' });
// Service Worker gibt es in der Desktop-App nicht (pwa.desktop.ts); die Vorlage aus public/ nicht mitliefern
rmSync(path.join(root, out, 'sw.js'), { force: true });
run('node', ['scripts/inline-powersync-worker.mjs', path.join(out, '@powersync')]);
