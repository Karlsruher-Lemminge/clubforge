import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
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

  it('nimmt ohne Geheimnis nichts an', async () => {
    for (const env of [{}, { WHSEC: '' }, { WHSEC: '  ' }] as Record<string, string>[]) {
      const p = run('webhook-empfaenger.mjs', ['0'], env);
      const timer = setTimeout(() => p.child.kill(), 3000);
      expect(await p.done).toBe(1);
      clearTimeout(timer);
      expect(p.out.errors).toContain('WHSEC');
    }
  });

  it('übersteht abgebrochene und zu große Anfragen und zählt Wiederholungen einmal', async () => {
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const { port } = probe.address() as AddressInfo;
    await new Promise((resolve) => probe.close(resolve));
    const p = run('webhook-empfaenger.mjs', [String(port)], { WHSEC: SECRET });
    const raw = (text: string, hangUp: boolean) =>
      new Promise<string>((resolve) => {
        let answer = '';
        const s = connect(port, '127.0.0.1', () => {
          s.write(text);
          if (hangUp) setTimeout(() => s.destroy(), 100);
        });
        s.on('data', (d) => {
          answer += d;
          s.destroy();
        });
        s.on('error', () => undefined);
        s.on('close', () => resolve(answer));
      });
    const send = async (event: object, delivery: string) => {
      const body = JSON.stringify(event);
      const t = Math.floor(Date.now() / 1000);
      const v1 = createHmac('sha256', SECRET).update(`${t}.${body}`).digest('hex');
      const headers = { 'x-clubforge-signature': `t=${t},v1=${v1}`, 'x-clubforge-delivery': delivery };
      return (await fetch(`http://127.0.0.1:${port}/`, { method: 'POST', body, headers })).status;
    };
    try {
      await expect.poll(() => raw('GET / HTTP/1.1\r\nHost: x\r\n\r\n', false), { timeout: 5000 }).toContain('HTTP/1.1');
      await raw('POST / HTTP/1.1\r\nHost: x\r\nContent-Length: 1000\r\n\r\nhalb', true);
      const big = 'POST / HTTP/1.1\r\nHost: x\r\nContent-Length: 1000000000\r\n\r\n';
      expect(await raw(big, false)).toContain(' 413 ');
      const event = recorded('webhooks').CommitmentChanged.body;
      expect(await send(event, 'a')).toBe(204);
      expect(await send(event, 'b')).toBe(204);
      expect(await send({ ...event, id: 'zwei', delivery_id: 'zwei' }, 'a')).toBe(204);
      expect(p.child.exitCode, p.out.errors).toBeNull();
      // Die Antwort kann vor der letzten Ausgabezeile hier ankommen
      await expect.poll(() => p.out.text.trim().split('\n')).toHaveLength(2);
    } finally {
      p.child.kill();
    }
  }, 15_000);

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
