import { describe, expect, it } from 'vitest';

import { createTransport, HTTP_FALLBACK_MS } from './sync-transport';

const SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.5 Mobile/15E148 Safari/604.1';
const CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
const SYNC = async () => 'https://sync.example.org';

function world(ua: string, net = { http: true, ws: true }) {
  const w = { net, stored: null as string | null, time: 1_000_000, probes: 0 };
  const store = { read: () => w.stored, write: (v: string) => void (w.stored = v) };
  const probe = { reachable: async () => w.net.http, opens: async () => ((w.probes += 1), w.net.ws) };
  const make = () => createTransport(ua, store, probe, () => w.time);
  return { w, make, t: make() };
}

describe('Verbindungsart des Sync', () => {
  it('Safari nimmt WebSocket, Chrome den HTTP-Stream', () => {
    expect(world(SAFARI).t.current()).toBe('websocket');
    expect(world(CHROME).t.current()).toBe('http');
  });

  it('fällt auf HTTP zurück, wenn nur WebSocket scheitert, auch für andere Tabs, und versucht es später wieder', async () => {
    const { w, make, t } = world(SAFARI, { http: true, ws: false });
    expect(await t.failed(SYNC)).toBe(true);
    expect([t.current(), make().current()]).toEqual(['http', 'http']);
    expect(await t.failed(SYNC)).toBe(false); // schon umgestellt
    w.time += HTTP_FALLBACK_MS + 1;
    expect(t.current()).toBe('websocket');
  });

  it('bleibt bei WebSocket ohne Netz, bei ausgefallenem Dienst und bei anderen Fehlern', async () => {
    for (const net of [{ http: false, ws: false }, { http: true, ws: true }]) {
      const { t } = world(SAFARI, net);
      expect(await t.failed(SYNC)).toBe(false);
      expect(t.current()).toBe('websocket');
    }
  });

  it('prüft nicht bei jedem Fehler und in Chrome nie', async () => {
    const a = world(SAFARI);
    await Promise.all([a.t.failed(SYNC), a.t.failed(SYNC)]);
    await a.t.failed(SYNC);
    expect(a.w.probes).toBe(1);
    a.w.time += 30_000;
    await a.t.failed(SYNC);
    expect(a.w.probes).toBe(2);
    const c = world(CHROME, { http: true, ws: false });
    expect(await c.t.failed(SYNC)).toBe(false);
    expect(c.w.probes).toBe(0);
  });

  it('ohne Sitzung (keine Adresse) keine Prüfung', async () => {
    const { w, t } = world(SAFARI, { http: true, ws: false });
    expect(await t.failed(async () => undefined)).toBe(false);
    expect([w.probes, t.current()]).toEqual([0, 'websocket']);
  });

  it('ein Merker weit in der Zukunft (verstellte Uhr) zählt nicht', () => {
    const { w, t } = world(SAFARI);
    w.stored = String(w.time + 10 * HTTP_FALLBACK_MS);
    expect(t.current()).toBe('websocket');
  });
});
