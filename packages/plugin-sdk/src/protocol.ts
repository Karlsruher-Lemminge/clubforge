/**
 * Brücken-Protokoll Version 1 (Entwurf Plugin-System § 7.2, ADR 0004): die einzige Quelle für Methoden, Nachrichten und
 * Fehlercodes. Host-Teil (`@clubforge/plugin-host`) und Client verwenden dieselben Tabellen.
 *
 * Ablauf: Der Rahmen meldet sich mit `Hello` bei seinem Elternfenster (kein Inhalt, deshalb Ziel `*`; ein Rahmen ohne
 * Ursprung kennt den des Hosts nicht). Der Host prüft `event.source` und antwortet mit `Welcome` samt `MessagePort`.
 * Alles Weitere läuft nur über diesen Port. Je Rahmen gibt es genau ein Dokument: Ein zweites beendet die Brücke, sonst
 * bekäme eine Seite, zu der das Plugin selbst weiterleitet, dessen Zugang.
 *
 * Das Protokoll kann sich mit einer neuen Version von clubforge ändern. Übergehe Ereignisse und Felder, die du nicht kennst.
 */
import { s, type Infer, type Schema } from './schema.ts';

export const BRIDGE_VERSIONS = [1] as const;
export type BridgeVersion = (typeof BRIDGE_VERSIONS)[number];

// ---------------------------------------------------------------- Fehlercodes

/** Code → was er bedeutet (Texte für Entwickelnde; die App zeigt sie nicht an) */
export const ERROR_CODES = {
  version_unsupported: 'Host und Plugin haben keine gemeinsame Version der Brücke',
  invalid_message: 'Nachricht hat nicht die Form einer Anfrage oder ist zu groß',
  invalid_params: 'Parameter passen nicht zum Schema der Methode',
  unknown_method: 'Diese Methode kennt der Host nicht (älteres clubforge)',
  missing_scope: 'Dem Plugin fehlt das nötige Recht',
  identity_none: 'Das Plugin ist ohne Identität installiert; diese Methode gibt es dann nicht',
  consent_required: 'Dafür fehlt die Zustimmung der Person, und sie wurde noch nicht gefragt; `identity.token` fragt sie',
  consent_denied: 'Die Person hat der Weitergabe oder dem Handeln in ihrem Namen nicht zugestimmt; bis zum Neuladen fragt die App nicht wieder',
  cancelled: 'Die Person hat den Dialog abgebrochen; für Links gilt das bis zum Neuladen',
  forbidden: 'Die Person darf das nicht',
  not_found: 'Nicht vorhanden oder für Plugin oder Person nicht sichtbar',
  conflict: 'Der Datensatz wurde inzwischen geändert',
  rejected: 'Der Server hat die Eingabe fachlich abgelehnt; `details.problem` nennt dessen Code',
  quota_exceeded: 'Speichergrenze des Plugins erreicht',
  rate_limited: 'Zu viele Anfragen; später erneut versuchen',
  busy: 'Es ist schon ein Dialog der App offen',
  offline: 'Keine Verbindung zum Server',
  unavailable: 'Funktion oder Modul ist hier nicht eingeschaltet',
  timeout: 'Keine Antwort in der vorgesehenen Zeit',
  closed: 'Die Brücke ist geschlossen',
  internal: 'Unerwarteter Fehler',
} as const;
export type ErrorCode = keyof typeof ERROR_CODES;

export class BridgeError extends Error {
  readonly code: ErrorCode;
  readonly details: Record<string, unknown> | undefined;
  constructor(code: ErrorCode, message?: string, details?: Record<string, unknown>) {
    super(message ?? ERROR_CODES[code]);
    this.name = 'BridgeError';
    this.code = code;
    this.details = details;
  }
}

// ---------------------------------------------------------------- Bausteine

const uuid = s.string(36, { min: 36, pattern: '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' });
const slug = s.string(40, { min: 1, pattern: '^[a-z][a-z0-9_-]*$' });
const iso = s.string(35, { min: 20, pattern: '^\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d(\\.\\d{1,6})?(Z|[+-]\\d\\d:\\d\\d)$' });
const cursor = s.string(500, { min: 1 });
/** Steuer- und Richtungszeichen, Umbrüche und Unsichtbares, für eine Zeichenklasse: Was die App anzeigt, sähe sonst aus
 * wie von ihr selbst. Gleich `_HIDDEN` in server/clubforge/plugins/manifest.py; am Ende die Tag-Zeichen als Ersatzpaare. */
export const HIDDEN =
  '\\u0000-\\u001F\\u007F-\\u009F\\u00AD\\u034F\\u061C\\u115F\\u1160\\u17B4\\u17B5\\u180B-\\u180E\\u200B-\\u200F' +
  '\\u2028-\\u202E\\u2060-\\u206F\\u2800\\u3164\\uFEFF\\uFFA0\\uFFF9-\\uFFFB' +
  '\\uDB40-\\uDB43';
const color = s.string(9, { min: 4, pattern: '^#[0-9a-fA-F]{3,8}$' });
const ownerType = s.oneOf(['club', 'rudel', 'event', 'occurrence', 'member']);

/** Woran ein Datensatz hängt; `id` fehlt genau bei `club`. Bei `member` steht dort die Kennung je Plugin. */
const owner = s.object({ type: ownerType }, { id: uuid });
/** Eine Kennung bekommt ein Plugin nur von Personen mit gültiger Zustimmung `identity`; für alle anderen steht `null` da,
 * auch nach einem Widerruf: in `owner.id` (bei `member`), in `author`, in den Personenfeldern von `data` und in `person`. */
const recordOwner = s.object({ type: ownerType }, { id: s.nullable(uuid) });
/** Datei an einem Datensatz. Bilder kommen neu kodiert als WebP zurück, ohne Aufnahmeort */
const file = s.object({
  id: uuid,
  name: s.string(200),
  kind: s.oneOf(['image', 'file']),
  mime: s.string(100),
  size: s.integer(0, 1_000_000_000),
  width: s.nullable(s.integer(0, 100_000)),
  height: s.nullable(s.integer(0, 100_000)),
});
const record = s.object({
  id: uuid,
  collection: slug,
  owner: recordOwner,
  /** `null`: der Dienst des Plugins oder eine Person, die nicht genannt wird */
  author: s.nullable(uuid),
  /** `null`, solange die Person selbst nicht zugestimmt hat: Sonst wäre sie am Datensatz wiederzuerkennen */
  mine: s.nullable(s.boolean()),
  data: s.data(),
  version: s.integer(1, 2_147_483_647),
  created_at: iso,
  updated_at: iso,
}, {
  /** Dateien aus den Feldern mit `format: file`; fehlt bei Sammlungen ohne solche Felder */
  files: s.array(file, 20),
  /** Nur in Sammlungen mit `link`: wer eingetragen ist, und der Termin zur Veranstaltung, sobald ihr Tag feststeht */
  name: s.string(200),
  event: s.object({ path: s.string(200), cancelled: s.boolean() }),
});
const someone = s.object({ person: s.nullable(uuid), display_name: s.string(200) });
const occurrence = s.object({
  id: uuid,
  event_id: uuid,
  title: s.string(200),
  start_at: iso,
  end_at: iso,
  all_day: s.boolean(),
  location: s.nullable(s.string(200)),
  cancelled_at: s.nullable(iso),
  cancel_reason: s.nullable(s.string(1000)),
  rudel_ids: s.array(uuid, 100),
  capacity: s.nullable(s.integer(0, 1_000_000)),
  going: s.integer(0, 1_000_000),
  maybe: s.integer(0, 1_000_000),
  waitlist: s.integer(0, 1_000_000),
}, {
  responsibles: s.array(someone, 200),
});
/**
 * Statistik ohne Personen. Ein Wert aus weniger als fünf Personen ist `null` und fehlt auch in jeder größeren Zahl
 * (Quartal, Jahr, `totals`), sonst ließe er sich als Differenz ausrechnen. Quoten in Zehnerstufen; `null`, wenn Zähler
 * oder Rest aus weniger als fünf Personen bestehen.
 */
const count = s.nullable(s.integer(0, 100_000_000));
const rate = s.nullable(s.integer(0, 100));
const days = s.nullable(s.integer(0, 3650));
const period = s.string(7, { min: 4, pattern: '^\\d{4}(-(0[1-9]|1[0-2])|-Q[1-4])?$' });
const measures = {
  period,
  occurrences: s.integer(0, 1_000_000),
  cancelled: s.integer(0, 1_000_000),
  going: count,
  /** Verschiedene Personen, auf Fünfer abgerundet: Sie lassen sich nicht addieren, genaue Werte verrieten Einzelne als Differenz */
  people: count,
  declined_late: count,
  attended: count,
  /** Zusagen im Verhältnis zu den Plätzen, nur über Termine mit Platzgrenze */
  occupancy: rate,
  decline_rate: rate,
  attendance_rate: rate,
  /** Median der ganzen Tage zwischen Zu- bzw. Absage und Beginn */
  lead_going: days,
  lead_declined: days,
};
const seriesRow = s.object({
  event_id: uuid,
  title: s.string(200),
  rudel_ids: s.array(uuid, 100),
  ...measures,
});
/** Alle Serien eines Zeitraums; `omitted` zählt Termine, deren Zahlen wegen der Fünf-Personen-Grenze fehlen */
const totalRow = s.object({ ...measures, omitted: s.integer(0, 1_000_000) });
const commitmentRow = s.object(
  {
    /** Eigene Kennung nur für die Statistik, nie die aus dem Token */
    person: uuid,
    occurrence_id: uuid,
    event_id: uuid,
    status: s.oneOf(['going', 'maybe', 'declined', 'waitlist', 'removed']),
    previous: s.nullable(s.string(20)),
    at: iso,
  },
  // Vorgesehen für ein eigenes Recht, das es noch nicht gibt; bis dahin fehlt das Feld immer
  { name: s.string(200) },
);

/** Ohne Identität liefert der Host nur `plugin`, `locale`, `theme` und `settings`; die sind für alle gleich. */
const context = s.object(
  {
    plugin: s.object({ id: slug, version: s.string(40) }),
    locale: s.oneOf(['de', 'en']),
    theme: s.object({
      dark: s.boolean(),
      colors: s.object({ bg: color, surface: color, text: color, muted: color, border: color, primary: color, onPrimary: color, danger: color }),
    }),
  },
  {
    page: slug,
    slot: s.string(40),
    viewport: s.object({ width: s.integer(0, 100_000), height: s.integer(0, 100_000) }),
    /** Objekt, an dem die Stelle hängt (Termin, Gruppe) */
    subject: owner,
    /** Die Gruppe eines Plugins mit `private_group`; `admin`: Die Person verwaltet sie */
    group: s.object({ id: uuid, name: s.string(200), admin: s.boolean() }),
    /** Was die Seite zeigen soll, aus `?target=` ihrer Adresse in der App (etwa der Beleg hinter einer Benachrichtigung).
     * Kommt aus einem Link, also prüfen wie jede Eingabe. */
    target: s.string(100, { min: 1, pattern: '^[A-Za-z0-9_-]+$' }),
    /** Einstellungen, die das Manifest mit `page: true` für das Web-Paket freigibt */
    settings: s.data(),
  },
);

// ---------------------------------------------------------------- Methoden

/** Positivliste für „im Namen von“ (§ 6.2); gleich `clubforge.plugins.scopes.ACT_COMMANDS` */
export const ACT_COMMANDS = [
  'commitment.set',
  'event.create',
  'event.update',
  'occurrence.update',
  'occurrence.cancel',
  'occurrence.set_responsibles',
  'news.create',
  'news.publish',
] as const;

export interface Method<P, R> {
  params: Schema<P>;
  result: Schema<R>;
  /** Recht, das die Methode verlangt; durchgesetzt wird es auf dem Server, der Host lehnt nur früher ab */
  scope: string | ((params: P) => string) | null;
  /** Auch für Plugins ohne Identität */
  anonymous: boolean;
  /** Öffnet einen Dialog der App: höchstens einer zugleich, der Client wartet ohne Frist */
  interactive: boolean;
  /** Überträgt Dateien: Der Client wartet `SLOW_MS` statt der üblichen Frist */
  slow: boolean;
}
/** Größte Datei; Bilder nimmt der Server nur bis 10 MB */
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const SLOW_MS = 300_000;
const method = <P, R>(params: Schema<P>, result: Schema<R>, opts: Partial<Pick<Method<P, R>, 'scope' | 'anonymous' | 'interactive' | 'slow'>> = {}): Method<P, R> => ({
  params,
  result,
  scope: null,
  anonymous: false,
  interactive: false,
  slow: false,
  ...opts,
});

const none = s.object({});
const documentRef = { kind: slug, key: s.string(60, { min: 1, pattern: '^[A-Za-z0-9_-]+$' }) };
const documentState = s.object({
  state: s.oneOf(['off', 'none', 'waiting', 'stored', 'failed']),
  changed_at: s.nullable(iso),
  stored_at: s.nullable(iso),
  url: s.nullable(s.string(500)),
  folder: s.nullable(s.string(300)),
  access: s.nullable(s.object({ anyone: s.boolean(), domains: s.array(s.string(300), 500), groups: s.array(s.string(300), 500), people: s.integer(0, 1000) })),
});

/** Pfad in der App: kein leerer Teil (`//host`), keiner mit Punkt am Anfang (`/.//host`), nichts unter `/plugins`,
 * `/api` und `/join` (verbindet mit einem anderen Verein), auch nicht groß geschrieben. Dieselbe Regel gilt für `url` bei `POST /notify`. */
export const APP_PATH =
  '^/(?![Pp][Ll][Uu][Gg][Ii][Nn][Ss](?:[/?]|$)|[Aa][Pp][Ii](?:[/?]|$)|[Jj][Oo][Ii][Nn](?:[/?]|$))(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*/?)?(?:\\?[A-Za-z0-9_=&.-]*)?$';

export const METHODS = {
  'context.get': method(none, context, { anonymous: true }),
  // Vor der ersten Weitergabe fragt die App die Person, daher interaktiv. Gleichzeitige Abrufe teilt der Host
  'identity.token': method(none, s.object({ token: s.string(4000), expires_at: iso }), { interactive: true }),
  // Nur für Plugins ohne Identität: Nachweis für den eigenen Dienst, dass die Einsendung aus dem Verein kommt. Er nennt nur
  // Plugin und Ablauf und ist für alle im selben Zeitfenster gleich. `unavailable`, wenn er sich hier nicht erneuern lässt
  'access.token': method(none, s.object({ token: s.string(4000), expires_at: iso }), { anonymous: true }),
  // Ohne Zustimmung der fragenden Person `consent_required`: bei `mine`, und in Sammlungen, die sie nur als Autor:in oder
  // Besitzer:in liest (auch `records.get`), und beim Anlegen „an mir selbst“ (`{type: 'member'}`). Dann `identity.token` aufrufen und wiederholen
  'records.list': method(
    s.object({ collection: slug }, { owner, mine: s.boolean(), cursor, limit: s.integer(1, 200) }),
    s.object({ records: s.array(record, 200), next_cursor: s.nullable(cursor) }),
  ),
  'records.get': method(s.object({ collection: slug, id: uuid }), record),
  // „An mir selbst“ anlegen (`{type: 'member'}` ohne `id`) braucht vorher `identity.token`, sonst `consent_required`.
  // `version` beim Ändern mitgeben: weicht sie ab, antwortet der Host mit `conflict`. Beim Ändern (mit `id`) darf der
  // Besitzer so zurückkommen, wie er kam, auch mit `id: null`; beim Anlegen nicht. `rejected` mit `record_id_taken` beim
  // Anlegen heißt: Er ist angelegt, nur die Antwort ging verloren, und ohne Zustimmung zeigt der Server ihn nicht.
  // `key`, nur beim Anlegen: Dieselbe Person bekommt damit denselben Datensatz statt eines zweiten, auch wenn die Seite nach
  // `offline` oder `timeout` wiederholt; ohne ihre Zustimmung nur, solange die Seite offen bleibt. `rejected` mit
  // `record_key_used`: mit anderem Inhalt schon benutzt. Ältere clubforge kennen `key` nicht und melden `invalid_params`
  // `limited_to_groups`: Das Plugin ist nur für Gruppen freigegeben, am Verein schreibt dann niemand; ältere melden `forbidden`
  // `rejected` mit `limit_reached`: Eine Grenze der Sammlung (`limits`) ist erreicht, `details.limit` nennt ihre `id`
  'records.put': method(s.object({ collection: slug, owner: recordOwner, data: s.data() }, { id: uuid, key: s.string(64, { min: 1, pattern: '^[A-Za-z0-9_-]+$' }), version: s.integer(1, 2_147_483_647) }), record),
  // `rejected` mit `decline_closed`: Die Frist einer Eintragung ist vorbei, `details.days` nennt ihre Tage
  'records.delete': method(s.object({ collection: slug, id: uuid }, { version: s.integer(1, 2_147_483_647) }), none),
  // Datei hochladen, nur mit Zustimmung (`consent_required`: vorher `identity.token`). Danach die `id` in ein Feld mit
  // `format: file` schreiben und den Datensatz binnen 24 Stunden speichern, sonst ist sie weg. Sie hängt an genau einem
  // Datensatz, und nur wer sie hochgeladen hat, hängt sie an. `rejected` nennt in `details.problem` etwa `too_large`,
  // `unsupported_type` oder `upload_quota`; `unavailable`: Der Verein hat keinen Dateispeicher
  'files.upload': method(
    s.object({ collection: slug, name: s.string(200, { min: 1, pattern: `^[^${HIDDEN}]*$` }), data: s.binary(MAX_FILE_BYTES) }),
    file,
    { slow: true },
  ),
  // Wer den Datensatz lesen darf, darf auch seine Dateien. `preview`: kleine Fassung eines Bildes, sonst `not_found`
  'files.read': method(
    s.object({ collection: slug, record: uuid, id: uuid }, { variant: s.oneOf(['full', 'preview']) }),
    s.object({ data: s.binary(MAX_FILE_BYTES), mime: s.string(100) }),
    { slow: true },
  ),
  // Mit `responsibles: true` auch die Verantwortlichen, dann wie `members.search`: Recht `members:read` und Zustimmung der
  // fragenden Person
  // Mit `club: true` auch Termine nicht privater Gruppen, in denen die Person nicht ist: Recht `events:read:club`; `rejected`
  // mit `open_to_everyone`, wenn das Plugin für alle freigegeben ist. Ältere clubforge melden `invalid_params`
  'events.list': method(s.object({ from: iso, to: iso }, { cursor, responsibles: s.boolean(), club: s.boolean() }), s.object({ occurrences: s.array(occurrence, 1000), next_cursor: s.nullable(cursor) }), {
    scope: 'events:read',
  }),
  // Nur, wenn die fragende Person selbst zugestimmt hat, sonst `consent_required`: vorher `identity.token` aufrufen. Der Name
  // steht immer da, denn `members:read` erteilt der Admin; `person` ist `null` ohne Zustimmung der gefundenen Person
  'members.search': method(
    s.object({ query: s.string(100, { min: 2 }) }, { limit: s.integer(1, 50) }),
    s.object({ members: s.array(someone, 50) }),
    { scope: 'members:read' },
  ),
  // Bedingungen aus `checks` im Manifest, für das laufende oder das nächste Jahr. In keiner Liste: unbekannt, weil die Angabe
  // oder die Zustimmung fehlt. Ältere clubforge melden `unknown_method`
  'members.check': method(
    s.object({ people: s.array(uuid, 200), year: s.integer(2000, 2200) }),
    s.object({ people: s.array(s.object({ person: uuid, fits: s.array(slug, 5), fails: s.array(slug, 5) }), 200) }),
    { scope: 'members:checks' },
  ),
  // Verschickt eine Vorlage aus `notices` im Manifest, nie eigenen Text; `target` landet in `?target=` ihrer Seite. Braucht
  // `notify:member` (Vorlage an `self`) oder `notify:roles`. Wer etwas bekommt, erfährt die Seite nicht. Dieselbe Vorlage mit
  // demselben Ziel geht binnen einer Stunde nur einmal hinaus; `rejected` mit `empty_role`: Die Rolle hat gerade niemand
  'notify.send': method(s.object({ notice: slug }, { target: s.string(100, { min: 1, pattern: '^[A-Za-z0-9_-]+$' }) }), none),
  // Plan oder Liste übergeben, nie HTML: clubforge baut das PDF und legt es in den Ordner, den ein Vereins-Admin je Art aus
  // `documents` wählt. Gleicher `key`, gleiche Datei; unverändert geschieht nichts, eine Seite darf also bei jedem Öffnen alles
  // schicken. `final` legt sofort ab und dazu eine Fassung mit Datum, die sich nicht mehr ändert. `state: 'off'`: Der Verein
  // legt diese Art nicht ab, das PDF gibt es trotzdem mit `documents.read`
  'documents.put': method(s.object({ ...documentRef, title: s.string(120, { min: 1, pattern: `^[^${HIDDEN}]*$` }), content: s.data() }, { year: s.integer(2000, 2200), final: s.boolean() }), documentState, {
    scope: 'documents:write',
  }),
  'documents.status': method(s.object(documentRef), documentState, { scope: 'documents:write' }),
  'documents.read': method(s.object(documentRef), s.object({ data: s.binary(MAX_FILE_BYTES), mime: s.string(100) }), { scope: 'documents:write', slow: true }),
  'groups.list': method(none, s.object({ groups: s.array(s.object({ id: uuid, name: s.string(200) }), 1000) }), { scope: 'groups:read' }),
  // Fehlt im Entwurf § 7.2, ohne sie kommt ein Plugin ohne Dienst nicht an die Statistik (ADR 0004)
  'stats.series': method(
    // Ganze, abgeschlossene Zeiträume von `from` bis einschließlich `to` (2026-10, 2026-Q4, 2026): Aus frei gewählten
    // Tagen ließen sich einzelne Personen als Differenz ablesen
    s.object({ period: s.oneOf(['month', 'quarter', 'year']), from: period, to: period }, { rudel_id: uuid }),
    s.object({ members: count, attendance: s.boolean(), rows: s.array(seriesRow, 5000), totals: s.array(totalRow, 500) }),
    { scope: 'stats:read' },
  ),
  'stats.commitments': method(s.object({ from: iso, to: iso }, { cursor }), s.object({
    rows: s.array(commitmentRow, 5000),
    next_cursor: s.nullable(cursor),
    /** Termine im Zeitraum, die fehlen, weil nur Verantwortliche ihre Teilnehmerliste sehen */
    restricted: s.integer(0, 1_000_000),
  }), {
    scope: 'stats:pseudonymous',
  }),
  // `key` (UUIDv7) macht eine Wiederholung nach `offline` oder `timeout` folgenlos
  'act.run': method(s.object({ command: s.oneOf(ACT_COMMANDS), payload: s.data() }, { key: uuid }), s.object({ result: s.data() }), {
    scope: (p) => `act:${p.command}`,
    interactive: true,
  }),
  'ui.toast': method(s.object({ text: s.string(200, { min: 1, pattern: `^[^${HIDDEN}]*$` }) }, { kind: s.oneOf(['info', 'success', 'error']) }), none, { anonymous: true }),
  // Die App fragt, in welchen Chat; Text und Link auf die Seite landen dort als Entwurf, gesendet wird nie von selbst.
  // `target` landet in `?target=` des Links. `cancelled`: Dialog geschlossen, die Person kann es wieder versuchen.
  // `unavailable`: Die Seite läuft im Browser außerhalb der App. Ältere clubforge melden `unknown_method`
  'ui.share': method(
    s.object({}, { text: s.string(500, { min: 1, pattern: `^[^${HIDDEN}]*$` }), target: s.string(100, { min: 1, pattern: '^[A-Za-z0-9_-]+$' }) }),
    none,
    { anonymous: true, interactive: true },
  ),
  'ui.resize': method(s.object({ height: s.integer(0, 20_000) }), none, { anonymous: true }),
  'ui.navigate': method(s.object({ path: s.string(200, { min: 1, pattern: APP_PATH }) }), none, { anonymous: true }),
  // Die App zeigt das vollständige Ziel und fragt nach: die Adresse könnte Daten tragen. Nie die eigene Adresse des
  // Vereins (`invalid_params`); Seiten der App öffnet `ui.navigate`
  'ui.openExternal': method(s.object({ url: s.string(500, { min: 10, pattern: `^https://[A-Za-z0-9.-]+(:\\d+)?([/?#][^\\s${HIDDEN}]*)?$` }) }), none, {
    anonymous: true,
    interactive: true,
  }),
};
export type MethodName = keyof typeof METHODS;
export type Params<M extends MethodName> = Infer<(typeof METHODS)[M]['params']>;
export type Result<M extends MethodName> = Infer<(typeof METHODS)[M]['result']>;
export type Context = Infer<typeof context>;
export type PluginRecord = Infer<typeof record>;
export type PluginFile = Infer<typeof file>;

/** Ereignisse vom Host, ohne Antwort */
export const EVENTS = { 'context.changed': context };
export type EventName = keyof typeof EVENTS;

export const isMethod = (v: unknown): v is MethodName => typeof v === 'string' && Object.hasOwn(METHODS, v);

// ---------------------------------------------------------------- Nachrichten

/** Rahmen → Fenster des Hosts. `nonce` unterscheidet eine Wiederholung vom zweiten Dokument. */
export interface Hello {
  clubforge: 'plugin';
  type: 'hello';
  versions: number[];
  nonce: string;
}
/** Host → Rahmen, mit dem Port als einzigem übertragenen Objekt */
export interface Welcome {
  clubforge: 'host';
  type: 'welcome';
  version: BridgeVersion;
  /** Für wen die Brücke ist; `connect()` nimmt sie nur im Paket dieses Plugins an. Ohne SDK selbst vergleichen: Leitet
   * ein Plugin sofort weiter, steht im Rahmen schon die Seite eines anderen. */
  plugin?: { id: string; version: string };
}
export interface Refused {
  clubforge: 'host';
  type: 'refused';
  code: ErrorCode;
  versions: number[];
}
export interface Request {
  v: 1;
  id: number;
  method: string;
  params: unknown;
}
export type Response = { v: 1; id: number; ok: true; result: unknown } | { v: 1; id: number; ok: false; error: { code: ErrorCode; message: string; details?: Record<string, unknown> } };
export interface HostEvent {
  v: 1;
  event: string;
  data: unknown;
}
