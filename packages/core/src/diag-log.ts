/**
 * Protokoll der App (Entwurf Diagnose § 3.2). Es kennt nur Ereignisse aus diag-events.ts; jeder Wert läuft über deren
 * Positivlisten. Standard: die letzten 200 Einträge, nur im Arbeitsspeicher. Zwei Dinge liegen auf dem Gerät:
 * - ein einziger Eintrag über den letzten Absturz, höchstens 24 Stunden,
 * - das ausführliche Protokoll, das die Person selbst einschaltet und das nach 7 Tagen von allein endet.
 * Beides trägt den Besitzer (Verein und Mitglied, `setOwner`): Wechselt er, ist alles weg, auch der Arbeitsspeicher.
 * Nichts davon verlässt das Gerät, außer die Person schickt einen Fehlerbericht (problem-report.ts).
 */
import { ERROR_CODES, ERROR_TYPES, type EventCode, type EventFields, EVENTS, FIELD_KINDS, type FieldKind } from './diag-events';

export const LOG_MAX = 200;
export const VERBOSE_MAX = 500;
export const VERBOSE_MS = 7 * 24 * 3600_000;
export const CRASH_MS = 24 * 3600_000;
export const STACK_MAX = 12;
const FLUSH_MS = 2000;

/** Kleiner Speicher auf dem Gerät, synchron, damit ein Absturz noch hineinkommt. `null` löscht. */
export interface DiagStore {
  read(key: 'verbose' | 'crash'): string | null;
  write(key: 'verbose' | 'crash', value: string | null): void;
}

export type CrashKind = 'render' | 'fatal' | 'uncaught';
export const CRASH_KINDS: ReadonlySet<string> = new Set<CrashKind>(['render', 'fatal', 'uncaught']);

export interface CrashEntry {
  at: string;
  kind: CrashKind;
  type: string;
  code?: string;
  stack: string[];
}

interface Entry {
  t: number;
  c: EventCode;
  f: Record<string, string | number>;
}

/** Zweite Sicherung hinter den Positivlisten: Adressen, Telefonnummern und Tokens werden ersetzt. */
export function scrub(text: string): string {
  return text
    .replace(/[^\s@()<>"']{1,80}@[^\s@()<>"']{1,80}/g, '[mail]')
    .replace(/\bBearer\s+\S+/gi, '[token]')
    .replace(/\beyJ[\w-]+(\.[\w-]*){0,2}/g, '[token]')
    .replace(/(?:\+|\b0)[\d][\d ()/-]{5,}\d/g, '[tel]')
    .replace(/[A-Za-z0-9_-]{32,}/g, '[token]');
}

/** Klasse des Fehlers aus der Positivliste, sonst `other`; nie die Meldung. */
export function errorType(e: unknown): string {
  const name = e instanceof Error || (typeof e === 'object' && e !== null) ? (e as { name?: unknown }).name : null;
  return typeof name === 'string' && ERROR_TYPES.has(name) ? name : 'other';
}

/** Dateien der App: Teile des Web-Exports mit gekürztem Hash, Service Worker, native Bündel. STACK in diagnose.py folgt dem. */
const OWN_FILE = /^(?:sw\.js|main\.jsbundle|index\.android\.bundle|[A-Za-z_][A-Za-z_-]{0,40}-[0-9a-f]{8}\.js)$/;

const FRAME = /([^/\\()\s@:?#]+)(?:[?#][^\s()]*)?:(\d{1,7}):(\d{1,9})\)?$/;

/**
 * Stacktrace auf Funktion, Dateiname, Zeile und Spalte gekürzt. Die Meldung und die Adresse der Datei (im Web der
 * Verein) fallen weg; Zeilen, die kein Aufruf sind, ebenso.
 */
export function shortStack(e: unknown): string[] {
  const { stack, message } = (typeof e === 'object' && e !== null ? e : {}) as { stack?: unknown; message?: unknown };
  if (typeof stack !== 'string') return [];
  // Die Meldung kann mehrzeilig sein und selbst wie ein Aufruf aussehen: zuerst ganz heraus. Kurze nur am Anfang, sonst
  // träfe sie Datei- und Funktionsnamen
  const said = typeof message === 'string' ? message : '';
  const at = said ? stack.indexOf(said) : -1;
  const header = at >= 0 && /^[\w$ [\]]*: $/.test(stack.slice(0, at));
  const text = header ? stack.slice(at + said.length) : said.length >= 8 ? stack.split(said).join('') : stack;
  const out: string[] = [];
  for (const raw of text.slice(0, 20_000).split('\n')) {
    const line = raw.trim();
    const loc = FRAME.exec(line);
    if (!loc) continue;
    const fn = /^at (?:async )?(?:new )?([^\s(]+) \(/.exec(line)?.[1] ?? /^([^@\s]+)@/.exec(line)?.[1] ?? '';
    const file = loc[1]!.replace(/([0-9a-f]{8})[0-9a-f]{8,}/gi, '$1');
    const okFile = OWN_FILE.test(file);
    const okFn = /^[\w$.<>[\]]{1,60}$/.test(fn);
    out.push(`${okFn ? scrub(fn) : '?'} ${okFile ? scrub(file) : 'other'}:${loc[2]}:${loc[3]}`);
    if (out.length === STACK_MAX) break;
  }
  return out;
}

/** Bereich einer API-Adresse (`/api/v1/<bereich>/…`), für das Feld `area`. */
export function apiArea(url: string): string {
  return /\/api\/v1\/([a-z-]+)/.exec(url)?.[1] ?? 'other';
}

/** Vorlage der Route aus den Segmenten von expo-router (`['events', '[id]']` → `/events/[id]`). */
export function routeTemplate(segments: readonly string[]): string {
  return `/${segments.filter((s) => s !== 'index' && !/^\(.*\)$/.test(s)).join('/')}`;
}

function value(kind: FieldKind, v: unknown): string | number | null {
  if (v === null || v === undefined) return null;
  const allowed = FIELD_KINDS[kind];
  if (typeof allowed === 'number') {
    return typeof v === 'number' && Number.isFinite(v) ? Math.min(allowed, Math.max(0, Math.round(v))) : null;
  }
  return typeof v === 'string' && allowed.has(v) ? v : 'other';
}

/** Eintrag nur aus erlaubten Teilen; `null` bei unbekanntem Ereignis. Gilt auch für Gespeichertes beim Lesen. */
function entry(t: unknown, code: unknown, fields: unknown): Entry | null {
  if (typeof t !== 'number' || !Number.isFinite(t) || t < 0 || t > 8e15) return null;
  if (typeof code !== 'string' || !Object.hasOwn(EVENTS, code)) return null;
  const c = code as EventCode;
  const given = (typeof fields === 'object' && fields !== null ? fields : {}) as Record<string, unknown>;
  const f: Entry['f'] = {};
  for (const kind of EVENTS[c].fields as readonly FieldKind[]) {
    const v = value(kind, Object.hasOwn(given, kind) ? given[kind] : null);
    if (v !== null) f[kind] = v;
  }
  return { t, c, f };
}

const lineOf = (e: Entry): string => `${new Date(e.t).toISOString()} ${scrub([e.c, ...Object.entries(e.f).map(([k, v]) => `${k}=${v}`)].join(' '))}`;

/** Ist die Zeile genau so aus dem Protokoll einer App gekommen? Alles andere gilt als freier Text. */
export function isLogLine(line: string): boolean {
  const [at = '', code, ...rest] = line.split(' ');
  const fields = Object.fromEntries(rest.map((p) => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)]).map(([k, v]) => [k, /^\d+$/.test(v!) ? Number(v) : v]));
  const e = entry(Date.parse(at), code, fields);
  return e !== null && lineOf(e) === line;
}

/** Zeile aus `shortStack` */
export function isStackLine(line: string): boolean {
  const m = /^[\w$.<>?[\]]{1,60} ([\w.-]{1,60}):\d{1,7}:\d{1,9}$/.exec(line);
  return m !== null && (m[1] === 'other' || OWN_FILE.test(m[1]!));
}

const parse = (raw: string | null): Record<string, unknown> | null => {
  try {
    const v: unknown = JSON.parse(raw ?? 'null');
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

/** Besitzer des Protokolls für `setOwner` */
export const logOwner = (host: string, memberId: string): string => `${host}/${memberId}`;

export class DiagLog {
  private memory: Entry[] = [];
  /** Noch nicht auf dem Gerät (nur im ausführlichen Protokoll) */
  private pending: Entry[] = [];
  private store: DiagStore | null = null;
  private until: number | null = null;
  private crashEntry: string | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** `undefined`: seit dem Start noch nicht entschieden; `null`: niemand angemeldet */
  private owner: string | null | undefined = undefined;

  constructor(private readonly now: () => number = Date.now) {}

  /** Speicher des Geräts anbinden; ein noch laufendes ausführliches Protokoll geht weiter, ein abgelaufenes wird gelöscht. */
  attach(store: DiagStore): void {
    this.store = store;
    this.resume();
    if (this.read('crash') !== null && !this.freshCrash(parse(this.read('crash')))) this.clearCrash();
  }

  /**
   * Wem das Protokoll ab jetzt gehört (Verein und Mitglied; `null` ohne Sitzung). Vor dem ersten Eintrag der neuen Sitzung
   * aufrufen. Was einer anderen Person oder einem anderen Verein gehört, wird gelöscht; was seit dem letzten Wechsel ohne
   * Sitzung entstand, geht auf die Person über, die sich anmeldet. Der Besitzer bleibt auf dem Gerät, nie im Bericht.
   */
  setOwner(owner: string | null): void {
    if (this.owner === owner) return;
    const adopt = !this.owner; // ohne Sitzung entstanden: geht auf die Person über, die sich anmeldet
    const other = this.foreign('verbose', owner) || this.foreign('crash', owner);
    // Hat ein anderer Tab die neue Person schon angemeldet, gehört ihr der Speicher: nur, was ihr nicht gehört, löschen
    for (const key of ['verbose', 'crash'] as const) {
      const by = parse(this.read(key))?.owner ?? null;
      if (by === null ? !adopt : by !== owner) this.write(key, null);
    }
    if (!adopt || other) {
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
      this.until = null;
      this.pending = [];
      this.memory = [];
      this.crashEntry = null;
    }
    this.owner = owner;
    if (this.until === null) this.resume();
    for (const key of ['verbose', 'crash'] as const) {
      const v = parse(this.read(key));
      if (v && owner) this.write(key, JSON.stringify({ ...v, owner }));
    }
  }

  /** Gehört das Protokoll dieser Person in diesem Verein? Sonst darf es nicht in ihren Bericht. */
  ownedBy(owner: string): boolean {
    return this.owner === owner;
  }

  log<C extends EventCode>(code: C, fields?: EventFields<C>): void {
    const e = entry(this.now(), code, fields);
    if (!e) return;
    const verbose = this.verboseUntil() !== null;
    if ('verbose' in EVENTS[code] && !verbose) return;
    this.memory = [...this.memory, e].slice(-LOG_MAX);
    if (!verbose) return;
    this.pending = [...this.pending, e].slice(-VERBOSE_MAX);
    this.timer ??= setTimeout(() => this.flush(), FLUSH_MS);
  }

  /** Zeilen, wie sie der Bericht zeigt und sendet, älteste zuerst. */
  lines(): string[] {
    if (this.verboseUntil() === null) return this.memory.map(lineOf);
    this.flush();
    return (this.stored()?.entries ?? this.memory).map(lineOf);
  }

  /** Ende des ausführlichen Protokolls (ms) oder `null`, wenn es aus ist. */
  verboseUntil(): number | null {
    if (this.until !== null && !this.valid(this.until)) this.end();
    return this.until;
  }

  /** Einschalten beginnt mit dem, was schon im Arbeitsspeicher steht; Ausschalten löscht es vom Gerät. */
  setVerbose(on: boolean): void {
    if (!on) return this.end();
    this.until = this.now() + VERBOSE_MS;
    this.pending = [...this.memory];
    this.write('verbose', JSON.stringify({ owner: this.owner ?? null, until: this.until, entries: [] }));
    this.log('verbose.on');
    this.flush();
  }

  /** Ausstehende Einträge schreiben. Mehrere Tabs teilen sich den Speicher, deshalb wird angehängt, nicht ersetzt. */
  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.until === null || !this.store) return;
    if (this.owner === undefined && this.foreign('verbose')) return; // erst `setOwner` entscheidet, ob es weitergeht
    const saved = this.stored();
    if (!saved) {
      // in einem anderen Tab ausgeschaltet oder der Speicher wurde geleert
      this.until = null;
      this.pending = [];
      return;
    }
    if (!this.pending.length) return;
    const entries = [...saved.entries, ...this.pending].sort((a, b) => a.t - b.t).slice(-VERBOSE_MAX);
    this.pending = [];
    this.write('verbose', JSON.stringify({ owner: this.owner ?? null, until: saved.until, entries }));
  }

  /** Absturz: genau ein Eintrag, der jüngste ersetzt den vorigen. */
  crash(kind: CrashKind, error: unknown): void {
    this.log('app.crash', { error: errorType(error) });
    const code = (typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : null) ?? null;
    const c: CrashEntry = {
      at: new Date(this.now()).toISOString(),
      kind,
      type: errorType(error),
      ...(typeof code === 'string' ? { code: ERROR_CODES.has(code) ? code : 'other' } : {}),
      stack: shortStack(error),
    };
    this.crashEntry = JSON.stringify(c);
    this.write('crash', JSON.stringify({ ...c, owner: this.owner ?? null }));
    this.flush();
  }

  lastCrash(): CrashEntry | null {
    const raw = (this.foreign('crash') ? null : this.read('crash')) ?? this.crashEntry;
    if (!raw) return null;
    const v = parse(raw);
    if (!v || !this.freshCrash(v) || typeof v.kind !== 'string' || !CRASH_KINDS.has(v.kind)) {
      this.clearCrash();
      return null;
    }
    const stack = Array.isArray(v.stack) ? v.stack.filter((s): s is string => typeof s === 'string') : [];
    return {
      at: new Date(v.at as string).toISOString(),
      kind: v.kind as CrashKind,
      type: value('error', v.type) as string,
      ...(typeof v.code === 'string' ? { code: value('code', v.code) as string } : {}),
      stack: stack.filter(isStackLine).slice(0, STACK_MAX).map(scrub),
    };
  }

  clearCrash(): void {
    this.crashEntry = null;
    this.write('crash', null);
  }

  /** Alles vergessen, im Speicher und auf dem Gerät. */
  reset(): void {
    this.end();
    this.memory = [];
    this.clearCrash();
  }

  private end(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.until = null;
    this.pending = [];
    this.write('verbose', null);
  }

  /** Eine verstellte Uhr verlängert das Protokoll nicht: Ein Ende später als in 7 Tagen gilt als abgelaufen. */
  private valid(until: number): boolean {
    return until > this.now() && until <= this.now() + VERBOSE_MS;
  }

  /** Beim Start: Ein laufendes ausführliches Protokoll sammelt weiter, geschrieben wird erst nach `setOwner`. */
  private resume(): void {
    const v = parse(this.read('verbose'));
    if (typeof v?.until === 'number' && this.valid(v.until)) {
      this.until = v.until;
      this.pending = [...this.memory];
    } else if (v) this.write('verbose', null);
  }

  /** Gehört der gespeicherte Teil einer anderen Person? Was ohne Sitzung entstand, gehört niemandem. */
  private foreign(key: 'verbose' | 'crash', owner = this.owner): boolean {
    const by = parse(this.read(key))?.owner ?? null;
    return by !== null && by !== owner;
  }

  private freshCrash(v: Record<string, unknown> | null): boolean {
    const age = this.now() - (typeof v?.at === 'string' ? Date.parse(v.at) : NaN);
    return age >= -60_000 && age < CRASH_MS;
  }

  private stored(): { until: number; entries: Entry[] } | null {
    const raw = this.read('verbose');
    if (raw === null || this.foreign('verbose')) return null;
    const v = parse(raw);
    if (!v || typeof v.until !== 'number' || !this.valid(v.until)) {
      this.write('verbose', null);
      return null;
    }
    const list = Array.isArray(v.entries) ? (v.entries as { t?: unknown; c?: unknown; f?: unknown }[]) : [];
    return { until: v.until, entries: list.map((x) => entry(x?.t, x?.c, x?.f)).filter((x) => x !== null).slice(-VERBOSE_MAX) };
  }

  private read(key: 'verbose' | 'crash'): string | null {
    try {
      return this.store?.read(key) ?? null;
    } catch {
      return null;
    }
  }

  private write(key: 'verbose' | 'crash', v: string | null): void {
    try {
      this.store?.write(key, v);
    } catch {
      /* Speicher voll oder gesperrt: am Protokoll darf nichts scheitern */
    }
  }
}

/** Das Protokoll dieser App-Instanz. */
export const diag = new DiagLog();
