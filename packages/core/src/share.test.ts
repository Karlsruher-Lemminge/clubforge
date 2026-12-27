import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

import { beforeEach, describe, expect, it } from 'vitest';

import { nativeRoute } from './clubs';
import {
  appendShared,
  type ChatWrite,
  chatWriteBlock,
  matchesChat,
  parseShareMeta,
  SHARE_TTL_MS,
  sharedFileProblem,
  sharedText,
  sharedTooMany,
  type ShareMetaFile,
} from './share';

const MB = 1024 * 1024;

describe('Text', () => {
  const t = (title: string, text: string, url: string, files: ShareMetaFile[] = []) => sharedText({ title, text, url, files });
  it('setzt Titel, Text und Adresse zusammen, ohne etwas doppelt zu nennen', () => {
    expect(t('Seite', '', 'https://example.org/a')).toBe('Seite\nhttps://example.org/a');
    expect(t('Seite', 'Seite https://example.org/a', 'https://example.org/a')).toBe('Seite https://example.org/a');
    expect(t('https://example.org/a', '', 'https://example.org/a')).toBe('https://example.org/a');
    expect(t('', '  ', '')).toBe('');
  });
  it('lässt zu Dateien den Titel weg, den Text nicht', () => {
    const f = [{ name: 'a.jpg', type: 'image/jpeg', size: 1, stored: true }];
    expect(t('Bild teilen', '', '', f)).toBe('');
    expect(t('Bild teilen', 'Vom Lauf', '', f)).toBe('Vom Lauf');
  });
  it('hängt an einen Entwurf an und ersetzt ihn nie', () => {
    expect(appendShared('', 'neu')).toBe('neu');
    expect(appendShared('Schaut mal:  ', 'neu')).toBe('Schaut mal:\nneu');
    expect(appendShared('Entwurf ', '')).toBe('Entwurf ');
  });
});

describe('Ablage', () => {
  const now = 1_800_000_000_000;
  const meta = { id: '0b3c6a52-7a51-4a7e-9d1f-0a7f3f1c2d3e', at: now, title: '', text: 'x', url: '', files: [] };
  it('nimmt nur, was passt und nicht abgelaufen ist', () => {
    expect(parseShareMeta(meta, now)).toEqual(meta);
    for (const bad of [null, 'x', {}, { ...meta, id: '../x' }, { ...meta, id: '' }, { ...meta, at: '1' }]) expect(parseShareMeta(bad, now)).toBeNull();
    expect(parseShareMeta(meta, now + SHARE_TTL_MS + 1)).toBeNull();
    expect(parseShareMeta({ ...meta, at: now + SHARE_TTL_MS + 1 }, now)).toBeNull();
  });
  it('macht aus kaputten Dateiangaben harmlose', () => {
    expect(parseShareMeta({ ...meta, files: [{ name: 3, size: -1, stored: 'ja' }, null] }, now)?.files).toEqual([
      { name: '', type: '', size: 0, stored: false },
      { name: '', type: '', size: 0, stored: false },
    ]);
  });
});

describe('Dateien wie im Chat', () => {
  const o = { attachments: true, videoSeconds: 60, imageMax: 50 * MB };
  const f = (name: string, type: string, size: number, stored = true) => ({ name, type, size, stored });
  it('lässt Erlaubtes durch', () => {
    expect(sharedFileProblem(f('a.jpg', 'image/jpeg', MB), o)).toBeNull();
    expect(sharedFileProblem(f('a.pdf', 'application/pdf', MB), o)).toBeNull();
    expect(sharedFileProblem(f('a.mp4', 'video/mp4', MB), o)).toBeNull();
  });
  it('nennt den Grund mit den Meldungen des Chats', () => {
    expect(sharedFileProblem(f('a.jpg', 'image/jpeg', MB), { ...o, attachments: false })?.key).toBe('attachments.err.off');
    expect(sharedFileProblem(f('a.mp3', 'audio/mpeg', 1), o)?.key).toBe('attachments.err.type');
    expect(sharedFileProblem(f('a.pdf', 'application/pdf', 21 * MB), o)?.key).toMatch(/^attachments\.err\./);
    expect(sharedFileProblem(f('a.mp4', 'video/mp4', MB), { ...o, videoSeconds: null })?.key).toMatch(/^attachments\.err\./);
    expect(sharedFileProblem(f('a.pdf', 'application/pdf', MB, false), o)?.key).toBe('share.unreadable');
  });
  it('sagt, wenn nicht alle an eine Nachricht passen', () => {
    expect(sharedTooMany(10)).toBeNull();
    expect(sharedTooMany(11)?.vars).toEqual({ count: 10 });
  });
});

describe('Wohin', () => {
  const c = (x: Partial<ChatWrite>): ChatWrite => ({
    kind: 'channel', rudel_archived_at: null, my_role: 'member', club_admin: 0, channel_post: 0, locked: 0, admins_only_post: 0, participant_ids: null, in_ride: 0, ...x,
  });
  it.each([
    [{}, 'chat.blocked.channel'],
    [{ channel_post: 1 }, null],
    [{ my_role: 'admin' }, null],
    [{ club_admin: 1 }, null],
    [{ club_admin: 1, my_role: null }, 'chat.blocked.channel'],
    [{ channel_post: 1, rudel_archived_at: '2026-01-01' }, 'chat.blocked.archived'],
    [{ kind: 'topic' }, null],
    [{ kind: 'topic', locked: 1, my_role: 'admin' }, 'chat.blocked.topicLocked'],
    [{ kind: 'topic', admins_only_post: 1 }, 'chat.blocked.topicAdmins'],
    [{ kind: 'dm', participant_ids: '["ich","du"]' }, null],
    [{ kind: 'dm', participant_ids: '["du"]' }, 'chat.blocked.left'],
    [{ kind: 'ride' }, 'chat.blocked.ride'],
    [{ kind: 'ride', in_ride: 1 }, null],
    [{ kind: 'event' }, null],
    [{ kind: 'news', news_comments: 0 }, 'chat.blocked.news'],
  ] as [Partial<ChatWrite>, string | null][])('%o', (x, want) => expect(chatWriteBlock(c(x), 'ich')).toBe(want));

  it('sucht ohne Rücksicht auf Akzente und Reihenfolge', () => {
    expect(matchesChat('mull jorg', 'Jörg Müller')).toBe(true);
    expect(matchesChat('strasse', 'Straßenlauf')).toBe(true);
    expect(matchesChat('jörg x', 'Jörg Müller', null)).toBe(false);
    expect(matchesChat('  ', 'egal')).toBe(true);
  });
});

it('Zeichen der Teilen-Erweiterung öffnet keine Seite, andere Adressen bleiben', () => {
  for (const u of ['org.clubforge.app://share', 'org.clubforge.app:///share', '/share', 'share']) {
    expect(nativeRoute(u, true), u).toBe('/');
    expect(nativeRoute(u, false), u).toBeNull();
  }
  expect(nativeRoute('/shared', false)).toBe('/shared');
  expect(nativeRoute('/chats/1', true)).toBe('/chats/1');
});

/** sw.js wie im Browser, mit nachgebautem Cache. */
describe('Service Worker', () => {
  const ORIGIN = 'https://app.example.org';
  const source = readFileSync(new URL('../../../apps/mobile/public/sw.js', import.meta.url), 'utf8');
  let store: Map<string, Response>;
  let full: boolean;
  let onFetch: (e: unknown) => void;

  beforeEach(() => {
    store = new Map();
    full = false;
    const abs = (k: string | { url: string }) => new URL(typeof k === 'string' ? k : k.url, ORIGIN).href;
    const cache = {
      keys: () => Promise.resolve([...store.keys()].map((url) => ({ url }))),
      delete: (k: string | { url: string }) => Promise.resolve(store.delete(abs(k))),
      put: (k: string, r: Response) => (full && !k.includes('/meta') ? Promise.reject(new Error('Quota')) : Promise.resolve(void store.set(abs(k), r))),
    };
    const handlers: Record<string, (e: unknown) => void> = {};
    runInNewContext(source, {
      self: { location: new URL(ORIGIN), addEventListener: (n: string, h: (e: unknown) => void) => (handlers[n] = h) },
      caches: { open: () => Promise.resolve(cache) },
      crypto: globalThis.crypto,
      URL,
      Date,
      Response: Object.assign(function (body: BodyInit, init: ResponseInit) {
        return new Response(body, init);
      }, { redirect: (to: string, status: number) => ({ to, status }) }),
    });
    onFetch = handlers.fetch!;
  });

  const post = async (form: FormData | null, over: object = {}) => {
    let answer: Promise<{ to: string; status: number }> | null = null;
    onFetch({
      request: {
        method: 'POST',
        mode: 'navigate',
        destination: 'document',
        url: `${ORIGIN}/share`,
        formData: () => (form ? Promise.resolve(form) : Promise.reject(new Error('kaputt'))),
        ...over,
      },
      respondWith: (r: typeof answer) => (answer = r),
    });
    return answer as { to: string; status: number } | null;
  };
  const metaOf = async (to: string) => {
    const id = new URL(to, ORIGIN).searchParams.get('id')!;
    const key = [...store.keys()].find((k) => k.includes(`/share/${id}/meta`))!;
    return { id, meta: parseShareMeta(await store.get(key)!.clone().json(), Date.now()) };
  };
  const form = (files: File[] = [], fields: Record<string, string> = {}) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(fields)) f.append(k, v);
    for (const x of files) f.append('files', x);
    return f;
  };

  it('legt Text und Dateien ab und öffnet die Auswahl', async () => {
    const res = await post(form([new File(['abc'], 'a.pdf', { type: 'application/pdf' })], { title: 'T', text: 'X', url: 'https://example.org' }));
    expect(res!.status).toBe(303);
    const { id, meta } = await metaOf(res!.to);
    expect(meta).toMatchObject({ title: 'T', text: 'X', url: 'https://example.org', files: [{ name: 'a.pdf', type: 'application/pdf', size: 3, stored: true }] });
    expect(await store.get(`${ORIGIN}/share/${id}/0`)!.text()).toBe('abc');
  });

  it('nimmt höchstens zehn Dateien und nennt die übrigen', async () => {
    const res = await post(form(Array.from({ length: 12 }, (_, i) => new File(['x'], `${i}.png`))));
    const { meta } = await metaOf(res!.to);
    expect(meta!.files.map((f) => f.stored)).toEqual([...Array(10).fill(true), false, false]);
    expect(store.size).toBe(11);
  });

  it('meldet Dateien, für die kein Platz ist, und lässt leere Felder weg', async () => {
    full = true;
    const res = await post(form([new File(['x'], 'a.png'), new File([], '')], { text: 'bleibt' }));
    expect((await metaOf(res!.to)).meta).toMatchObject({ text: 'bleibt', files: [{ name: 'a.png', stored: false }] });
  });

  it('räumt Abgelaufenes, Verwaistes und Überzähliges weg', async () => {
    store.set(`${ORIGIN}/share/alt/meta?at=${Date.now() - SHARE_TTL_MS - 1}`, new Response('{}'));
    store.set(`${ORIGIN}/share/alt/0`, new Response('x'));
    store.set(`${ORIGIN}/share/waise/0`, new Response('x'));
    for (let i = 0; i < 8; i++) await post(form([], { text: String(i) }));
    expect([...store.keys()].some((k) => /alt|waise/.test(k))).toBe(false);
    expect(store.size).toBe(5);
  });

  it('führt bei einem kaputten Formular zur Seite mit der Erklärung', async () => {
    expect(await post(null)).toEqual({ to: '/share?failed=1', status: 303 });
  });

  it.each([
    ['anderer Pfad', { url: `${ORIGIN}/api/v1/me` }],
    ['anderer Ursprung', { url: 'https://example.com/share' }],
    ['aus einem Skript', { mode: 'cors', destination: '' }],
    ['in einem Rahmen', { destination: 'iframe' }],
  ])('greift nicht ein: %s', async (_, over) => {
    expect(await post(form([], { text: 'x' }), over)).toBeNull();
    expect(store.size).toBe(0);
  });
});
