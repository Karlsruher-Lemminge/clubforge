import { describe, expect, it } from 'vitest';

import { translate } from './i18n';
import { browserName, buildReport, finishReport, githubText, identify, osMajor, orNull, type ProblemReport, reportLabelKey, reportRef, reportRows, type ReportSource, reportText } from './problem-report';

const NOW = Date.parse('2026-12-22T10:00:00.000Z');
const source = (over: Partial<ReportSource> = {}): ReportSource => ({
  id: '019b4d6e-0000-7000-8000-0000a1b2c3d4',
  app: { version: '0.8.0', build: 'abc1234', platform: 'ios', os: 'iOS 27', locale: 'de' },
  server: { version: '0.8.0', modules: ['rides', 'news'] },
  sync: {
    connected: false,
    first_sync_done: true,
    last_synced_at: new Date(NOW - 3600_000),
    download_error: 'TypeError',
    upload_error: 'Error',
    pending: [{ name: 'commitment.set', created_at: new Date(NOW - 90 * 60_000).toISOString() }, { name: 'message.send', created_at: new Date(NOW).toISOString() }],
    failed: [{ name: 'ride.join', code: 'ride_full', created_at: '2026-12-22T09:00:00.000Z' }],
  },
  crash: { at: '2026-12-22T09:30:00.000Z', kind: 'render', type: 'TypeError', code: 'other', stack: ['renderRow entry-0a1b2c3d.js:1:2', '? index-00c0ffee.js:3:4'] },
  log: ['2026-12-22T09:59:00.000Z sync.disconnected', '2026-12-22T09:59:30.000Z command.retry command=commitment.set status=503'],
  now: NOW,
  ...over,
});

/** Setzt aus den angezeigten Zeilen wieder ein Objekt zusammen. */
function rebuild(rows: { path: string; value: unknown }[]): unknown {
  const root: Record<string, unknown> = {};
  for (const { path, value } of rows) {
    const keys = path.split('.');
    let at: Record<string, unknown> = root;
    keys.forEach((k, i) => {
      if (i === keys.length - 1) at[k] = value;
      else at = (at[k] ??= /^\d+$/.test(keys[i + 1]!) ? [] : {}) as Record<string, unknown>;
    });
  }
  return root;
}

describe('Anzeige gleich Nutzlast', () => {
  const variants: [string, ProblemReport][] = [
    ['voll', finishReport(buildReport(source()), 'Der Kalender bleibt leer', true)],
    ['mit Person', finishReport(buildReport(source({ member_id: 'm-1' })), 'x', true)],
    ['ohne Protokoll', finishReport(buildReport(source()), '', false)],
    ['vor dem Verbinden', finishReport(buildReport(source({ server: null, sync: null, crash: null, log: [] })), 'x', true)],
    ['Datenbank antwortet nicht', finishReport(buildReport(source({ sync: { connected: true, first_sync_done: true, pending: null, failed: null } })), 'x', true)],
    ['nichts wartet', finishReport(buildReport(source({ sync: { connected: true, first_sync_done: false, pending: [], failed: [] } })), 'x', true)],
  ];
  it.each(variants)('%s: die Zeilen ergeben genau das, was gesendet wird', (_name, report) => {
    const sent = JSON.parse(JSON.stringify(report)) as unknown;
    expect(rebuild(reportRows(report))).toEqual(sent);
    for (const r of reportRows(report).filter((x) => x.path !== 'member_id')) expect(reportText(report)).toContain(`${r.path}: ${r.value}`);
  });

  it('sendet immer mit, wessen Protokoll es ist, teilt es aber nicht', () => {
    const report = finishReport(buildReport(source({ member_id: 'm-1' })), 'x', false);
    expect(report.member_id).toBe('m-1');
    expect(reportText(report)).not.toContain('m-1');
  });

  it('zeigt auch ein Feld, das erst später dazukommt', () => {
    const report = { ...buildReport(source()), neu: { feld: 1 } } as ProblemReport;
    expect(reportRows(report)).toContainEqual({ path: 'neu.feld', value: 1 });
  });

  it('hat für jede Zeile eine Beschriftung in beiden Sprachen', () => {
    for (const r of variants.flatMap(([, v]) => reportRows(v))) {
      for (const locale of ['de', 'en'] as const) expect(translate(locale, reportLabelKey(r.path)), `${locale} ${r.path}`).not.toBe(reportLabelKey(r.path));
    }
  });
});

describe('Inhalt', () => {
  it('zählt Wartendes und nennt nur bekannte Codes', () => {
    const r = buildReport(source());
    expect(r.sync).toMatchObject({ pending: 2, oldest_pending: 'commitment.set', oldest_pending_min: 90, failed: [{ command: 'ride.join', code: 'ride_full' }] });
    expect(r.server?.modules).toEqual(['news', 'rides']);
  });

  it('lässt aus der lokalen Datenbank keinen Text durch', () => {
    const r = buildReport(source({
      app: { version: '0.8.0', platform: 'web', os: 'mia@example.org/https://verein.example.org', locale: 'de' },
      server: { version: 'https://verein.example.org', modules: ['Mia Beispiel'] },
      sync: { connected: true, first_sync_done: true, pending: [{ name: 'Mia Beispiel', created_at: 'gestern' }], failed: [{ name: 'mia@example.org', code: 'Kein Platz für Mia', created_at: 'x' }, { name: 'ride.join', code: '418', created_at: '2026-12-22T09:00:00Z' }] },
    }));
    const text = JSON.stringify(r);
    for (const s of ['@', '//', 'Mia']) expect(text).not.toContain(s);
    expect(r.sync?.failed?.map((f) => f.code)).toEqual(['other', '418']);
  });

  it('nennt eine stumme Datenbank, statt keine wartenden Änderungen zu behaupten', () => {
    const sync = { connected: true, first_sync_done: true, pending: [], failed: [] };
    expect(buildReport(source({ sync })).sync).toEqual({ connected: true, first_sync_done: true, pending: 0 });
    expect(buildReport(source({ sync: { ...sync, pending: null } })).sync).toEqual({ connected: true, first_sync_done: true, pending: 'unknown', db_error: true });
    expect(buildReport(source({ sync: { ...sync, failed: null } })).sync).toEqual({ connected: true, first_sync_done: true, pending: 0, db_error: true });
  });

  it('wartet nicht ewig auf die Datenbank', async () => {
    expect(await orNull(() => Promise.resolve([1]), 1000)).toEqual([1]);
    expect(await orNull(() => new Promise(() => undefined), 5)).toBeNull();
    expect(await orNull(() => Promise.reject(new Error('x')), 1000)).toBeNull();
    expect(await orNull(() => { throw new Error('geschlossen'); }, 1000)).toBeNull();
  });

  it('ohne Protokoll fehlt auch der Absturz', () => {
    const r = finishReport(buildReport(source()), ' ', false);
    expect(Object.keys(r).sort()).toEqual(['app', 'id', 'server', 'sync']);
  });
});

describe('erneut senden', () => {
  const draft = (note: string, withLog = true) => finishReport(buildReport(source()), note, withLog);

  it('behält die Kennung, solange der Inhalt gleich bleibt', () => {
    const first = identify(draft('leer'), [], 'id-1');
    expect(first.id).toBe('id-1');
    expect(identify(draft(' leer '), [first], 'id-2')).toEqual(first);
  });

  it('vergibt eine neue, sobald sich nach einem Versuch etwas ändert', () => {
    const first = identify(draft('leer'), [], 'id-1');
    const second = identify(draft('leer, jeden Tag'), [first], 'id-2');
    expect(second.id).toBe('id-2');
    expect(identify(draft('leer', false), [first, second], 'id-3').id).toBe('id-3');
    // zurück zum ersten Text: Der ist vielleicht schon angekommen
    expect(identify(draft('leer'), [first, second], 'id-3').id).toBe('id-1');
  });
});

describe('für GitHub', () => {
  it('enthält weder Person noch Freitext noch Adresse', () => {
    const { id, note: _note, ...data } = finishReport(buildReport(source()), 'Mia Beispiel sieht verein.example.org nicht', true);
    // so, wie die Verwaltung die Zeile kennt: Person und Freitext liegen daneben und dürfen auch versehentlich nicht mit
    const text = githubText(id, { ...data, note: 'Mia Beispiel', name: 'Mia Beispiel', member_id: 'm-1' } as never);
    for (const s of ['Mia', 'verein.example.org', 'm-1', id]) expect(text).not.toContain(s);
    expect(text).toContain('A1B2-C3D4');
    expect(text).toContain('command.retry command=commitment.set status=503');
    expect(text).toContain('\n0a1b2c3d.js:1:2\n');
    expect(text).not.toContain('renderRow');
  });

  it('übernimmt alles, was die App selbst schreibt', () => {
    const { id, ...data } = buildReport(source());
    const text = githubText(id, data);
    expect(text).not.toContain('omitted');
    for (const r of reportRows({ ...data, id: '' }).filter((x) => /^(app|server|sync)/.test(x.path))) expect(text).toContain(`${r.path}: ${r.value}`);
    for (const line of [...data.log!, '0a1b2c3d.js:1:2', '00c0ffee.js:3:4']) expect(text).toContain(line);
  });

  it('lässt weg, was kein fester Wert ist, auch wenn der Server es angenommen hat', () => {
    const free = 'Mia Beispiel wohnt in Musterstadt';
    const text = githubText(source().id, {
      app: { version: free, build: free, platform: free, os: free, locale: free },
      server: { version: free, modules: ['news', free] },
      sync: { connected: true, first_sync_done: true, last_synced_at: free, download_error: free, pending: 'unknown', oldest_pending: free, failed: [{ command: free, code: free, at: free }] },
      crash: { at: free, kind: free, type: free, code: free, stack: [free, 'Mia_Beispiel index-0a1b2c3d.js:1:2', 'Mia Mia_Beispiel-00c0ffee.js:3:4', 'Mia_Beispiel verein.example.org:1:2', 'Mia.Beispiel 0721-1234567:1:2', 'f entry-0a1b2c3d.js:1:2\nMia'] },
      log: [free, `2026-12-22T09:59:00.000Z ${free}`, `2026-12-22T09:59:00.000Z nav.open route=${free}`, `2026-12-22T09:59:00.000Z sync.connected ${free}`, '2026-12-22T09:59:00.000Z sync.connected'],
    } as never);
    expect(text).not.toMatch(/Mia|Musterstadt|0721|example/);
    for (const kept of ['server.modules.0: news', 'sync.pending: unknown', '\n0a1b2c3d.js:1:2\n00c0ffee.js:3:4\n', 'sync.connected\n']) expect(text).toContain(kept);
    expect(text).toContain('25 values omitted');
  });

  it.each([['0721123456', '0.8.0'], ['1234567', '0.8.0'], ['0a1b2c3', '0.8.0-mia0721123']])('nimmt weder Nummern noch Namen als Build oder Version (%s, %s)', (build, version) => {
    const text = githubText(source().id, { app: { version, build, platform: 'web', locale: 'de' } });
    expect(text).not.toMatch(/0721|1234567|mia/);
    expect(text).toContain('1 values omitted');
  });

  it.each(['2026-12-22T0721123456Z', '2026-12-22T07:21:12.3456Z', '2026-13-45T07:21:12.345Z', '2026-02-30T07:21:12.345Z', '0721123456'])('nimmt eine als Uhrzeit getarnte Ziffernfolge nicht an (%s)', (at) => {
    const text = githubText(source().id, {
      app: { version: '0.8.0', platform: 'web', locale: 'de' },
      sync: { connected: true, first_sync_done: true, last_synced_at: at, pending: 0, failed: [{ command: 'commitment.set', code: '503', at }] },
      crash: { at, kind: 'uncaught', type: 'RangeError', stack: [] },
    } as never);
    expect(text).not.toContain(at);
    expect(text).toContain('3 values omitted');
  });

  it('kommt mit einem Bericht ohne Protokoll zurecht', () => {
    expect(githubText(source().id, { app: { version: '0.8.0', platform: 'web', locale: 'de' } })).not.toContain('Log');
  });
});

describe('Kennung und Versionen', () => {
  it('nimmt die letzten acht Stellen', () => expect(reportRef('019b4d6e-0000-7000-8000-0000a1b2c3d4')).toBe('A1B2-C3D4'));
  it('liest die Hauptversion', () => {
    expect([osMajor('27.2'), osMajor(16), osMajor('16'), osMajor(''), osMajor(null), osMajor('x')]).toEqual([27, 16, 16, null, null, null]);
  });
  it('kürzt den User-Agent auf den Browser', () => {
    expect(browserName('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36')).toBe('Chrome 140');
    expect(browserName('Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1')).toBe('Safari 27');
    expect(browserName('curl/8')).toBeNull();
  });
});
