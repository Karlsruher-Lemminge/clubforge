import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ERROR_CODES, type EventCode, EVENTS, FIELD_KINDS, ROUTES } from './diag-events';
import { apiArea, CRASH_MS, DiagLog, type DiagStore, errorType, isLogLine, LOG_MAX, routeTemplate, scrub, shortStack, VERBOSE_MAX, VERBOSE_MS } from './diag-log';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
/** Was nie im Protokoll stehen darf: Name, Adresse, Telefon, Token, Suchbegriff, Nachricht, Host, ID. */
const SECRETS = [
  'Mia Beispiel', 'mia@example.org', '+49 721 1234567', '0721 1234567', 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln', 'Bearer abc.def',
  'Treffen um 18 Uhr bei mir', 'verein.example.org', '018f2c3a-7b1e-7c00-8000-1234567890ab', '/events/018f2c3a-7b1e-7c00-8000-1234567890ab?q=Knie',
];

class Memory implements DiagStore {
  data = new Map<string, string>();
  read(key: string) {
    return this.data.get(key) ?? null;
  }
  write(key: string, v: string | null) {
    if (v === null) this.data.delete(key);
    else this.data.set(key, v);
  }
}

let now = Date.parse('2026-12-22T10:00:00.000Z');
const clock = () => now;
let store: Memory;
let log: DiagLog;
beforeEach(() => {
  vi.useFakeTimers();
  now = Date.parse('2026-12-22T10:00:00.000Z');
  store = new Memory();
  log = new DiagLog(clock);
  log.attach(store);
});

const leaks = (text: string) => SECRETS.filter((s) => text.includes(s));

describe('was hineinkommt', () => {
  it('schreibt Zeit, Code und erlaubte Felder', () => {
    log.log('command.rejected', { command: 'commitment.set', status: 409, code: 'capacity_full' });
    expect(log.lines()).toEqual(['2026-12-22T10:00:00.000Z command.rejected command=commitment.set status=409 code=capacity_full']);
  });

  it('lässt über kein Feld eines Ereignisses einen freien Text durch', () => {
    log.setVerbose(true);
    for (const code of Object.keys(EVENTS) as EventCode[]) {
      for (const secret of SECRETS) {
        const fields = Object.fromEntries([...Object.keys(FIELD_KINDS), 'text', secret].map((k) => [k, secret]));
        log.log(code, fields as never);
        log.log(code, Object.fromEntries(Object.keys(FIELD_KINDS).map((k) => [k, { toString: () => secret }])) as never);
      }
    }
    const out = log.lines().join('\n') + [...store.data.values()].join('\n');
    expect(leaks(out)).toEqual([]);
    expect(out).not.toContain('text=');
  });

  it('verwirft unbekannte Ereignisse, auch geerbte Namen', () => {
    log.log('mia@example.org' as never);
    log.log('constructor' as never);
    log.log('toString' as never);
    expect(log.lines()).toEqual([]);
  });

  it('begrenzt Zahlen und verwirft, was keine ist', () => {
    log.log('api.failed', { method: 'GET', area: 'me', status: 721_1234567, code: null });
    log.log('api.failed', { status: NaN });
    expect(log.lines().map((l) => l.slice(25))).toEqual(['api.failed method=GET area=me status=599', 'api.failed']);
  });

  it('die Muster dahinter lassen jede gültige Zeile unverändert', () => {
    log.setVerbose(true);
    for (const code of Object.keys(EVENTS) as EventCode[]) {
      const fields = Object.fromEntries(Object.entries(FIELD_KINDS).map(([k, a]) => [k, typeof a === 'number' ? 0 : [...a].sort((x, y) => y.length - x.length)[0]]));
      log.log(code, fields as never);
    }
    const lines = log.lines();
    expect(lines).toHaveLength(Object.keys(EVENTS).length + 1);
    for (const l of lines) {
      expect(l).not.toMatch(/\[(mail|tel|token)\]/);
      expect(isLogLine(l), l).toBe(true);
    }
  });

  it('greifen auch, wenn eine Positivliste einmal etwas Falsches enthielte', () => {
    const codes = FIELD_KINDS.code as Set<string>;
    codes.add('mia@example.org');
    try {
      log.log('auth.login_failed', { code: 'mia@example.org' });
      expect(log.lines()[0]).toBe('2026-12-22T10:00:00.000Z auth.login_failed [mail]');
    } finally {
      codes.delete('mia@example.org');
    }
  });

  it('jede Positivliste besteht selbst nur aus unverfänglichen Werten', () => {
    for (const allowed of Object.values(FIELD_KINDS)) {
      if (typeof allowed === 'number') continue;
      for (const v of allowed) {
        expect(v).toMatch(/^[A-Za-z0-9_./[\]-]{1,50}$/);
        expect(scrub(v)).toBe(v);
      }
    }
  });
});

describe('Fehler', () => {
  const message = `Zeile von ${SECRETS.join(' ')}\n    at Mia (mia.js:1:2)`;

  it('nennt nur die Klasse', () => {
    expect(errorType(new TypeError(message))).toBe('TypeError');
    expect(errorType(Object.assign(new Error('x'), { name: 'Mia Beispiel' }))).toBe('other');
    expect(errorType('mia@example.org')).toBe('other');
    expect(errorType(null)).toBe('other');
  });

  it('kürzt Stacktraces ohne Meldung und Adresse', () => {
    const chrome = `TypeError: ${message}\n    at renderRow (https://verein.example.org/_expo/static/js/web/entry-0a1b2c3d4e5f60718293a4b5c6d7e8f9.js?x=mia@example.org:12:3456)\n    at async https://verein.example.org/a.js:1:2`;
    expect(shortStack(Object.assign(new TypeError(message), { stack: chrome }))).toEqual(['renderRow entry-0a1b2c3d.js:12:3456', '? other:1:2']);
    const safari = 'renderRow@https://verein.example.org/entry.js:12:3456\n@tauri://localhost/x.js:1:2\nglobal code@https://verein.example.org/y.js:3:4';
    expect(shortStack(Object.assign(new Error('x'), { stack: safari }))).toEqual(['renderRow other:12:3456', '? other:1:2', '? other:3:4']);
    const hermes = 'Error: x\n    at anonymous (address at /data/user/0/org.clubforge.app/files/index.android.bundle:1:998877)';
    expect(shortStack(Object.assign(new Error('x'), { stack: hermes }))).toEqual(['anonymous index.android.bundle:1:998877']);
    expect(shortStack('kein Fehler')).toEqual([]);
  });

  it('hebt vom Absturz genau einen Eintrag höchstens 24 Stunden auf', () => {
    log.crash('uncaught', new RangeError(message));
    log.crash('render', Object.assign(new TypeError(message), { code: 'mia@example.org' }));
    expect([...store.data.keys()]).toEqual(['crash']);
    expect(leaks(store.data.get('crash')!)).toEqual([]);
    const later = new DiagLog(clock);
    later.attach(store);
    expect(later.lastCrash()).toMatchObject({ kind: 'render', type: 'TypeError', code: 'other', at: '2026-12-22T10:00:00.000Z' });
    now += CRASH_MS;
    expect(later.lastCrash()).toBeNull();
    expect(store.data.size).toBe(0);
  });

  it('löscht einen abgelaufenen Absturz schon beim Start', () => {
    log.crash('fatal', new Error('x'));
    now += CRASH_MS + 1;
    new DiagLog(clock).attach(store);
    expect(store.data.size).toBe(0);
  });

  it('prüft auch den gespeicherten Absturz', () => {
    store.write('crash', JSON.stringify({ at: '2026-12-22T09:00:00.000Z', kind: 'render', type: 'Mia Beispiel', code: 'mia@example.org', stack: ['mia@example.org', 'f index-00c0ffee.js:1:2', 7] }));
    expect(log.lastCrash()).toEqual({ at: '2026-12-22T09:00:00.000Z', kind: 'render', type: 'other', code: 'other', stack: ['f index-00c0ffee.js:1:2'] });
    store.write('crash', '{kaputt');
    expect(log.lastCrash()).toBeNull();
  });
});

describe('Standard: nur im Arbeitsspeicher', () => {
  it('behält die letzten 200 Einträge und schreibt nichts aufs Gerät', () => {
    for (let i = 0; i < LOG_MAX + 50; i++) log.log('api.failed', { status: i });
    vi.runAllTimers();
    expect(log.lines()).toHaveLength(LOG_MAX);
    expect(log.lines()[0]).toContain('status=50');
    expect(store.data.size).toBe(0);
  });

  it('lässt Ereignisse des ausführlichen Protokolls weg', () => {
    log.log('nav.open', { route: '/chats' });
    expect(log.lines()).toEqual([]);
  });
});

describe('ausführliches Protokoll', () => {
  it('liegt auf dem Gerät, übersteht einen Neustart und endet nach 7 Tagen', () => {
    log.log('app.start', { platform: 'web' });
    log.setVerbose(true);
    log.log('nav.open', { route: '/events/[id]' });
    vi.runAllTimers();
    const next = new DiagLog(clock);
    next.attach(store);
    next.log('nav.open', { route: '/chats' });
    expect(next.lines().map((l) => l.slice(25))).toEqual(['app.start platform=web', 'verbose.on', 'nav.open route=/events/[id]', 'nav.open route=/chats']);
    now += VERBOSE_MS;
    next.log('nav.open', { route: '/chats' });
    expect(next.verboseUntil()).toBeNull();
    expect(store.data.size).toBe(0);
  });

  it('wird beim nächsten Start gelöscht, wenn es inzwischen abgelaufen ist', () => {
    log.setVerbose(true);
    now += VERBOSE_MS + 1;
    new DiagLog(clock).attach(store);
    expect(store.data.size).toBe(0);
  });

  it('verlängert sich nicht über eine zurückgestellte Uhr', () => {
    log.setVerbose(true);
    now -= 1000;
    expect(log.verboseUntil()).toBeNull();
  });

  it('verliert mit zwei Tabs keine Einträge und endet in beiden', () => {
    log.setVerbose(true);
    const other = new DiagLog(clock);
    other.attach(store);
    now += 10;
    other.log('nav.open', { route: '/chats' });
    now += 10;
    log.log('nav.open', { route: '/groups' });
    vi.runAllTimers();
    expect(other.lines().map((l) => l.split(' ')[2]).slice(1)).toEqual(['route=/chats', 'route=/groups']);
    log.setVerbose(false);
    other.log('nav.open', { route: '/chats' });
    vi.runAllTimers();
    expect(store.data.size).toBe(0);
    expect(other.verboseUntil()).toBeNull();
  });

  it('ist begrenzt und prüft Gespeichertes beim Lesen', () => {
    log.setVerbose(true);
    for (let i = 0; i < VERBOSE_MAX + 20; i++) log.log('api.failed', { status: i });
    expect(log.lines()).toHaveLength(VERBOSE_MAX);
    store.write('verbose', JSON.stringify({ until: now + 1000, entries: [{ t: now, c: 'nav.open', f: { route: 'mia@example.org', x: 'Mia Beispiel' } }, { t: 'x' }, null, { t: now, c: 'Mia Beispiel' }] }));
    expect(log.lines()).toEqual(['2026-12-22T10:00:00.000Z nav.open route=other']);
  });

  it('vergisst beim Abmelden alles', () => {
    log.setVerbose(true);
    log.crash('render', new Error('x'));
    log.reset();
    expect([log.lines(), log.lastCrash(), log.verboseUntil(), store.data.size]).toEqual([[], null, null, 0]);
  });

  it('scheitert nie am Speicher', () => {
    const broken = new DiagLog(clock);
    broken.attach({ read: () => { throw new Error('gesperrt'); }, write: () => { throw new Error('voll'); } });
    broken.setVerbose(true);
    broken.log('sync.connected');
    broken.crash('fatal', new Error('x'));
    expect(broken.lines().join()).toContain('app.crash');
    expect(broken.lastCrash()?.kind).toBe('fatal');
  });
});

describe('Besitzer: ein Gerät, mehrere Personen und Vereine', () => {
  const MIA = 'verein.example.org/mia';
  const TOM = 'verein.example.org/tom';
  const MIA_ELSEWHERE = 'zweiter.example.org/mia';
  const restart = () => {
    const next = new DiagLog(clock);
    next.attach(store);
    return next;
  };
  const events = (l: DiagLog) => l.lines().map((x) => x.split(' ')[1]);
  /** Mia nutzt die App mit ausführlichem Protokoll, dann stürzt sie ab. */
  const used = (owner: string) => {
    log.setOwner(owner);
    log.setVerbose(true);
    log.log('nav.open', { route: '/chats' });
    log.crash('render', new Error('x'));
  };
  const empty = (l: DiagLog) => expect([l.lines(), l.lastCrash(), l.verboseUntil(), store.data.size]).toEqual([[], null, null, 0]);

  it.each([['andere Person', TOM], ['anderer Verein', MIA_ELSEWHERE], ['Sitzung beendet', null]])('%s: Protokoll, Absturz und Schalter sind weg', (_name, next) => {
    used(MIA);
    log.setOwner(next);
    empty(log);
  });

  it.each([['andere Person', TOM], ['anderer Verein', MIA_ELSEWHERE], ['niemand', null]])('%s nach einem Neustart: Gespeichertes wird weder gezeigt noch fortgeschrieben', (_name, next) => {
    used(MIA);
    const later = restart();
    later.log('app.start', { platform: 'web' });
    // Vor der Entscheidung, wem das Protokoll gehört: nichts von Mia zeigen, noch nichts löschen
    expect([events(later), later.lastCrash()]).toEqual([['app.start'], null]);
    expect(store.data.size).toBe(2);
    later.setOwner(next);
    empty(later);
  });

  it('löscht Abgelaufenes schon beim Start, auch wenn noch niemand feststeht', () => {
    used(MIA);
    now += VERBOSE_MS + 1;
    restart();
    expect(store.data.size).toBe(0);
  });

  it('dieselbe Person nach einem Neustart behält alles', () => {
    used(MIA);
    const later = restart();
    later.log('nav.open', { route: '/groups' });
    later.setOwner(MIA);
    later.setOwner(MIA);
    expect(events(later)).toEqual(['verbose.on', 'nav.open', 'app.crash', 'nav.open']);
    expect(later.lastCrash()?.kind).toBe('render');
    expect(later.verboseUntil()).not.toBeNull();
  });

  it('Einträge von vor der Anmeldung gehen mit, wenn sie nach dem letzten Wechsel entstanden sind', () => {
    used(MIA);
    log.setOwner(null);
    log.log('auth.login_failed', { status: 401 });
    log.crash('uncaught', new Error('x'));
    log.setOwner(TOM);
    expect(events(log)).toEqual(['auth.login_failed', 'app.crash']);
    expect(log.lastCrash()?.kind).toBe('uncaught');
    // jetzt gehören sie Tom, auch auf dem Gerät
    const later = restart();
    later.setOwner(MIA);
    empty(later);
  });

  it('ein liegen gebliebener Tab der vorigen Person mischt sich nicht ein', () => {
    used(MIA);
    const tab = restart();
    tab.setOwner(null);
    tab.setOwner(TOM);
    tab.setVerbose(true);
    log.log('nav.open', { route: '/chats' });
    log.flush();
    log.crash('fatal', new Error('x'));
    expect(events(tab)).toEqual(['verbose.on']);
    expect(tab.lastCrash()).toBeNull();
  });

  it('ein liegen gebliebener Tab wechselt zur neuen Person, ohne deren Protokoll zu löschen', () => {
    used(MIA);
    const tab = restart();
    tab.setOwner(TOM);
    tab.setVerbose(true);
    log.setOwner(TOM);
    expect(events(log)).toEqual(['verbose.on']);
    expect(log.verboseUntil()).not.toBeNull();
    expect(log.lastCrash()).toBeNull();
  });

  it('sagt, wem es gehört, damit kein Bericht ein fremdes Protokoll mitnimmt', () => {
    expect(log.ownedBy(MIA)).toBe(false);
    log.setOwner(MIA);
    expect([log.ownedBy(MIA), log.ownedBy(TOM), log.ownedBy(MIA_ELSEWHERE)]).toEqual([true, false, false]);
    log.setOwner(null);
    expect(log.ownedBy(MIA)).toBe(false);
  });

  it('der Besitzer steht nie in einer Zeile oder im Absturz', () => {
    used(MIA);
    expect(JSON.stringify([log.lines(), log.lastCrash()])).not.toMatch(/example|mia/);
  });

  it('gilt auch ohne Speicher', () => {
    const bare = new DiagLog(clock);
    bare.setOwner(MIA);
    bare.log('sync.connected');
    bare.crash('render', new Error('x'));
    bare.setOwner(TOM);
    expect([bare.lines(), bare.lastCrash()]).toEqual([[], null]);
  });
});

describe('Hilfen', () => {
  it('ersetzt Adressen, Telefonnummern und Tokens', () => {
    for (const s of ['mia@example.org', '+49 721 1234567', '0721/1234567', 'eyJhbGciOi.eyJz.c2ln', 'a'.repeat(40)]) expect(scrub(`x ${s} y`)).toMatch(/^x \[(mail|tel|token)\] y$/);
    expect(scrub('commitment.set status=409')).toBe('commitment.set status=409');
  });

  it('nimmt von Adressen nur Bereich und Vorlage', () => {
    expect(apiArea('https://verein.example.org/api/v1/search?q=Knie')).toBe('search');
    // Linkvorschau: weder Nachricht noch Bild, und nie die Adresse aus der Nachricht
    log.log('api.failed', { method: 'GET', area: apiArea('/api/v1/messages/018f2c3a-7b1e-7c00-8000-1234567890ab/link-preview/url'), status: 404 });
    expect(log.lines()[0]!.slice(25)).toBe('api.failed method=GET area=messages status=404');
    expect(apiArea('/healthz')).toBe('other');
    expect(routeTemplate(['events', '[id]'])).toBe('/events/[id]');
    expect(routeTemplate([])).toBe('/');
  });
});

describe('Listen bleiben vollständig', () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]));

  it('kennt jede Route der App', () => {
    const app = join(ROOT, 'apps/mobile/app');
    const routes = files(app)
      .map((f) => relative(app, f))
      .filter((f) => /\.tsx$/.test(f) && !/(^|\/)[_+]/.test(f))
      .map((f) => routeTemplate(f.replace(/\.tsx$/, '').split('/')));
    expect(routes.length).toBeGreaterThan(30);
    expect(routes.filter((r) => !ROUTES.has(r))).toEqual([]);
    expect([...ROUTES].filter((r) => !routes.includes(r))).toEqual([]);
  });

  it('kennt die Fehlercodes des Servers', () => {
    const dir = join(ROOT, 'server/clubforge');
    if (!existsSync(dir)) return;
    const src = readdirSync(dir).filter((f) => f.endsWith('.py')).map((f) => readFileSync(join(dir, f), 'utf8')).join('\n');
    const codes = [...src.matchAll(/Problem\(\s*\d{3},\s*"([a-z0-9_]+)"/g)].map((m) => m[1]!);
    expect(codes.length).toBeGreaterThan(50);
    expect([...new Set(codes)].filter((c) => !ERROR_CODES.has(c))).toEqual([]);
  });
});
