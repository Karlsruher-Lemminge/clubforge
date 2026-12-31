/**
 * Anordnung der Glocke: oben, was auf eine Entscheidung wartet, darunter die Tage; Gleiches gebündelt. Nur Anzeige: Jeder
 * Eintrag steht in genau einem Bündel, und jedes Bündel lässt sich öffnen.
 */
import { localDate } from './format';
import { type Msg, msg } from './i18n';

export interface BellItem {
  id: string;
  type: string;
  title: string;
  body: string | null;
  target_url: string | null;
  read_at: string | null;
  created_at: string;
}

/**
 * Regeln, deren Einträge eine Entscheidung brauchen. Ob sie gefallen ist, weiß das Gerät nicht: Es wartet, was noch
 * ungelesen ist; danach steht der Eintrag an seinem Tag. Für Meldungen und Bilder sagt es der Server (`OpenReviews`).
 * `hours`: Frist, nach der nichts mehr zu entscheiden ist.
 */
export const BELL_DECISIONS: Record<string, { hours?: number }> = {
  report_new: {},
  report_escalated: {},
  image_pending: {},
  rudel_join_request: {},
  deletion_request: {},
  sync_conflict: {},
  plugin_token_expiring: {},
  plugin_review: {},
  config_backup_failing: {},
  plugin_submission: {},
  news_not_published: {},
  // kommt 24 Stunden vor dem Termin
  min_participants: { hours: 24 },
};

/**
 * Was gebündelt werden darf, Überschrift `notify.bundle.<Regel>`: `type` alle Einträge der Art, `target` nur die zum selben
 * Ziel (Termin, Unterhaltung). Was hier fehlt, bleibt einzeln: Absagen, Nachrücken, abgelehnte Zusagen, Erwähnungen,
 * Moderation und Hinweise zur Anmeldung, dazu jede Art, die diese App noch nicht kennt.
 */
export const BELL_BUNDLES: Record<string, 'type' | 'target'> = {
  event_created: 'type',
  series_new_occurrence: 'type',
  commitment_set_for_me: 'type',
  occurrence_changed: 'target',
  commitment_removed: 'target',
  track_changed: 'target',
  chat_message: 'target',
  direct_message: 'target',
  reaction: 'target',
  carpool_new: 'target',
  carpool_joined: 'target',
  carpool_changed: 'target',
  problem_report: 'type',
  report_new: 'type',
  report_escalated: 'type',
  image_pending: 'type',
  rudel_join_request: 'target',
  deletion_request: 'type',
  sync_conflict: 'type',
  plugin_token_expiring: 'type',
  plugin_review: 'type',
};

/** Gemeinsame Übersicht für Einträge mit je eigenem Ziel; nur Vereins-Admins dürfen sie öffnen. */
const ADMIN_OVERVIEW: Record<string, string> = {
  report_new: '/admin/reports',
  report_escalated: '/admin/reports',
  image_pending: '/admin/reports',
};

export interface BellBundle<T extends BellItem = BellItem> {
  /** Bleibt gleich, wenn Einträge dazukommen: ein geöffnetes Bündel bleibt offen. */
  key: string;
  type: string;
  /** neueste zuerst, nie leer */
  items: T[];
  latest: T;
  unread: number;
  /** Wie viele Dinge es sind: eine Meldung zählt einmal, auch wenn sie neu war und nach 24 Stunden noch einmal kam. */
  count: number;
  /** Davon Meldungen, die seit über 24 Stunden offen sind (nur bei Wartendem) */
  overdue: number;
  /** Überschrift ab zwei Einträgen, sonst null (dann gilt der Titel des Eintrags) */
  title: Msg | null;
  /** Ziel beim Antippen; null = Bündel öffnen */
  target: string | null;
}

/** Was der Server noch als offen nennt, je gemeldetem Inhalt bzw. Bild ein Eintrag. Ohne Verbindung fehlt es. */
export interface OpenReviews {
  reports: { id: string; escalated: boolean }[];
  images: { rudel_id: string | null }[];
}

export interface BellView<T extends BellItem = BellItem> {
  waiting: BellBundle<T>[];
  days: { day: string; bundles: BellBundle<T>[] }[];
}

/** Wartet der Eintrag auf eine Entscheidung? */
export function awaitsDecision(n: BellItem, now: number): boolean {
  if (n.read_at || !Object.hasOwn(BELL_DECISIONS, n.type)) return false;
  const { hours } = BELL_DECISIONS[n.type]!;
  return hours === undefined || now - Date.parse(n.created_at) < hours * 3_600_000;
}

/** Wartet hier etwas, dessen Stand nur der Server kennt? */
export const needsReview = (n: BellItem): boolean => !n.read_at && ['report_new', 'report_escalated', 'image_pending'].includes(n.type);

/** Offene Bilder hinter einem Eintrag: Er führt zur Gruppe oder, für den ganzen Verein, in die Verwaltung. */
const imagesAt = (url: string | null, images: OpenReviews['images']) => images.filter((i) => !url?.startsWith('/groups/') || url === `/groups/${i.rudel_id}`).length;

/** Schon entschieden: Der Eintrag gehört an seinen Tag, auch ungelesen. */
function decided(n: BellItem, open: Partial<OpenReviews>): boolean {
  if (n.type === 'image_pending') return !!open.images && !imagesAt(n.target_url, open.images);
  return needsReview(n) && n.type !== 'image_pending' && !!open.reports && !open.reports.some((r) => n.target_url === `/reports/${r.id}`);
}

const WAITING = 'wait';
/** Wartend ist „noch offen“ dieselbe Aufgabe wie „neu“: eine Zeile für beide. */
const taskOf = (type: string) => (type === 'report_escalated' ? 'report_new' : type);
const distinct = (items: BellItem[]) => new Set(items.map((n) => n.target_url ?? n.id)).size;

function bundleKey(n: BellItem, scope: string): string {
  if (scope === WAITING && taskOf(n.type) !== n.type) return `${scope}/${taskOf(n.type)}`;
  const by = Object.hasOwn(BELL_BUNDLES, n.type) ? BELL_BUNDLES[n.type] : undefined;
  if (by === 'type') return `${scope}/${n.type}`;
  if (by === 'target' && n.target_url) return `${scope}/${n.type}/${n.target_url}`;
  return `${scope}/${n.id}`;
}

function targetOf(items: BellItem[], clubAdmin: boolean): string | null {
  const first = items[0]!;
  if (items.every((n) => n.target_url === first.target_url)) return first.target_url;
  return clubAdmin ? (ADMIN_OVERVIEW[first.type] ?? null) : null;
}

function bundle<T extends BellItem>(items: T[], scope: string, clubAdmin: boolean, open: Partial<OpenReviews> = {}): BellBundle<T>[] {
  const by = new Map<string, T[]>();
  for (const n of items) {
    const key = bundleKey(n, scope);
    const list = by.get(key);
    if (list) list.push(n);
    else by.set(key, [n]);
  }
  const waits = scope === WAITING;
  return [...by].map(([key, list]) => {
    const type = waits ? taskOf(list[0]!.type) : list[0]!.type;
    const reports = waits && type === 'report_new';
    // Vereins-Admins landen in der Übersicht: Dort und in der Verwaltung muss dieselbe Zahl stehen wie hier
    const all = waits && clubAdmin ? (reports ? open.reports : type === 'image_pending' ? open.images : undefined) : undefined;
    const images = waits && type === 'image_pending' && open.images;
    const count = all ? all.length : reports ? distinct(list) : images ? Math.min(list.length, images.length) : list.length;
    return {
      key,
      type,
      items: list,
      latest: list[0]!,
      unread: list.filter((n) => !n.read_at).length,
      count,
      overdue: all && reports ? open.reports!.filter((r) => r.escalated).length : reports ? distinct(list.filter((n) => n.type === 'report_escalated')) : 0,
      title: list.length > 1 || count > 1 ? msg(`notify.${waits ? 'task' : 'bundle'}.${type}`, { count: list.length }) : null,
      target: all && count > 1 ? ADMIN_OVERVIEW[type]! : targetOf(list, clubAdmin),
    };
  });
}

/** Einträge der Glocke anordnen. Gebündelt wird über alle wartenden Einträge, sonst nur innerhalb eines Tages (Vereinszeit). */
export function arrangeBell<T extends BellItem>(items: readonly T[], opts: { clubAdmin: boolean; now?: number; open?: Partial<OpenReviews> }): BellView<T> {
  const now = opts.now ?? Date.now();
  const sorted = [...items].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const waiting: T[] = [];
  const days = new Map<string, T[]>();
  for (const n of sorted) {
    if (awaitsDecision(n, now) && !decided(n, opts.open ?? {})) {
      waiting.push(n);
      continue;
    }
    const day = localDate(n.created_at);
    const list = days.get(day);
    if (list) list.push(n);
    else days.set(day, [n]);
  }
  return {
    waiting: bundle(waiting, WAITING, opts.clubAdmin, opts.open),
    days: [...days].map(([day, list]) => ({ day, bundles: bundle(list, day, opts.clubAdmin) })),
  };
}
