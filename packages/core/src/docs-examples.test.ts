import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// Die JavaScript-Beispiele aus docs/api laufen wirklich, gegen die aufgenommenen Antworten. Die in Python prüfen
// server/tests/test_api_docs.py und test_api_examples.py.
const docs = (path: string) => new URL(`../../../docs/api/${path}`, import.meta.url);
const recorded = (name: string) => JSON.parse(readFileSync(docs(`aufnahmen/${name}.json`), 'utf8'));
const SECRET = 'whsec_beispiel';

type Verify = (secret: string, header: string | undefined, body: Buffer, o?: { now?: number }) => boolean;

function run(file: string, args: string[], env: Record<string, string>) {
  const child = spawn(process.execPath, [fileURLToPath(docs(`beispiele/${file}`)), ...args], {
    env: { PATH: process.env.PATH, ...env },
  });
  const out = { text: '', errors: '' };
  child.stdout.on('data', (d) => (out.text += d));
  child.stderr.on('data', (d) => (out.errors += d));
  const done = new Promise<number | null>((resolve) => child.on('close', resolve));
  return { child, out, done };
}

describe('Beispiele der Doku in JavaScript', () => {
  it('prüft die Signatur einer echten Zustellung', async () => {
    const { verify } = (await import(/* @vite-ignore */ docs('beispiele/webhook-empfaenger.mjs').href)) as { verify: Verify };
    for (const r of Object.values<{ headers: Record<string, string>; body: unknown }>(recorded('webhooks'))) {
      const header = r.headers['X-Clubforge-Signature']!;
      const now = Number(/t=(\d+)/.exec(header)![1]);
      const body = Buffer.from(JSON.stringify(r.body));
      expect(verify(SECRET, header, body, { now })).toBe(true);
      expect(verify('whsec_anderes', header, body, { now })).toBe(false);
      expect(verify(SECRET, header, Buffer.concat([body, Buffer.from(' ')]), { now })).toBe(false);
      expect(verify(SECRET, header, body, { now: now + 301 })).toBe(false);
      for (const bad of [undefined, '', 't=1', `t=${now},v1=ü`]) expect(verify(SECRET, bad, body, { now })).toBe(false);
    }
  });

  it('zeigt die nächsten Termine', async () => {
    const agenda = recorded('persoenlich').my_agenda.response;
    let status = 200;
    const server = createServer((request, response) => {
      expect(request.url).toBe('/api/v1/personal/my_agenda?days=7');
      expect(request.headers.authorization).toBe('Bearer cfk_test');
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(status === 200 ? agenda : { code: 'invalid_key', detail: 'Unbekannter Key' }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const env = { CLUBFORGE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, CLUBFORGE_KEY: 'cfk_test' };
    try {
      const ok = run('naechste-termine.mjs', [], env);
      expect(await ok.done, ok.out.errors).toBe(0);
      expect(ok.out.text).toMatch(/18:30  Tempotraining  \(1 Zusagen\)/);
      status = 401;
      const failed = run('naechste-termine.mjs', [], env);
      expect(await failed.done).not.toBe(0);
      expect(failed.out.errors).toContain('invalid_key');
    } finally {
      server.close();
    }
  });
});
