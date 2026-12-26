import { describe, expect, it } from 'vitest';

import { refreshOnce } from './session-refresh';

const tick = (ms = 5) => new Promise<void>((r) => setTimeout(r, ms));

/** Server wie `auth._load_session`: Ein verbrauchtes Token beendet die Sitzung. */
function world() {
  const w = { stored: 't0' as string | null, valid: 't0', revoked: false, sent: 0 };
  const steps = {
    read: async () => (await tick(), w.stored),
    send: async (token: string) => {
      w.sent += 1;
      if (w.revoked || token !== w.valid) {
        w.revoked = true;
        return { status: 401, body: { next: '' } };
      }
      const next = (w.valid = `t${w.sent}`);
      await tick();
      return { status: 200, body: { next } };
    },
    save: async (s: { next: string }) => {
      await tick(20); // der Schlüsselbund lässt sich Zeit
      w.stored = s.next;
    },
    drop: async () => {
      w.stored = null;
    },
  };
  return { w, steps };
}

describe('refreshOnce', () => {
  it('gleichzeitige Anfragen verbrauchen das Token einmal, auch während noch gespeichert wird', async () => {
    const { w, steps } = world();
    const first = refreshOnce('a', steps);
    const second = refreshOnce('a', { ...steps }); // andere Auth-Instanz
    await tick(18); // Antwort ist da, das neue Token noch nicht gespeichert
    const third = refreshOnce('a', { ...steps });
    expect((await Promise.all([first, second, third])).map((r) => r?.status)).toEqual([200, 200, 200]);
    expect(w).toEqual({ stored: 't1', valid: 't1', revoked: false, sent: 1 });
  });

  it('danach und für andere Vereine wird neu erneuert', async () => {
    const [a, b] = [world(), world()];
    await Promise.all([refreshOnce('a', a.steps), refreshOnce('b', b.steps)]);
    await refreshOnce('a', a.steps);
    expect([a.w.sent, b.w.sent, a.w.revoked]).toEqual([2, 1, false]);
  });

  it('ohne Token nichts senden, bei 401 löschen, nach einem Netzfehler wieder frei', async () => {
    const { w, steps } = world();
    await expect(refreshOnce('a', { ...steps, send: () => Promise.reject(new Error('offline')) })).rejects.toThrow('offline');
    expect(w.stored).toBe('t0');
    w.revoked = true;
    expect((await refreshOnce('a', steps))?.status).toBe(401);
    expect(await refreshOnce('a', steps)).toBeNull();
    expect(w.sent).toBe(1);
  });
});
