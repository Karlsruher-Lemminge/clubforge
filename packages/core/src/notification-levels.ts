/**
 * Stufen der Benachrichtigungen über der Regel-Matrix: „Das Wichtigste“, „Alles“, „Nur Glocke“. Eine Stufe ist nie
 * gespeichert, sie ergibt sich aus den Abweichungen vom Standard. „Das Wichtigste“ ist der Standard selbst (mit den
 * Standardkanälen des Vereins), damit neue Mitglieder ohne Abweichung eine benannte Stufe sehen.
 */
import { effectiveChannel, type MatrixRow, NOTIFICATION_MATRIX, type NotificationChannel, type PrefRow } from './notification-matrix';

/** Beschriftung `notify.level.<Stufe>.title` und `.body` im Katalog. */
export const NOTIFICATION_LEVELS = ['default', 'all', 'bell'] as const;
export type NotificationLevel = (typeof NOTIFICATION_LEVELS)[number];

const CHANNELS: NotificationChannel[] = ['push', 'mail', 'bell'];
type Channels = Record<NotificationChannel, boolean>;
export type ChannelPref = Record<NotificationChannel, boolean | null>;

/** Nachrichten zählen schon am Reiter „Chats“; ein Eintrag je Nachricht in der Glocke wäre doppelt. */
const COUNTED_IN_CHATS = new Set(['chat_message', 'direct_message']);

/** Kanäle einer Regel in einer Stufe. `row` trägt den Standard des Vereins (`matrixWithDefaults`). */
export function levelChannels(row: MatrixRow, level: NotificationLevel): Channels {
  const { push, mail, bell } = row;
  if (level === 'all') return { push: true, mail, bell: bell || !push };
  // Was sonst nur als Push käme (Erinnerung), steht dann in der Glocke statt ganz zu entfallen
  if (level === 'bell') return { push: false, mail: false, bell: bell || (!COUNTED_IN_CHATS.has(row.key) && (push || mail)) };
  return { push, mail, bell };
}

const choosable = (row: MatrixRow) => CHANNELS.filter((c) => row.forced !== c);

/** Stufen, die sich beim Standard dieses Vereins unterscheiden; bei Gleichstand bleibt die erste („Das Wichtigste“). */
export function availableLevels(matrix: MatrixRow[]): NotificationLevel[] {
  const same = (a: NotificationLevel, b: NotificationLevel) =>
    matrix.every((r) => choosable(r).every((c) => levelChannels(r, a)[c] === levelChannels(r, b)[c]));
  return NOTIFICATION_LEVELS.filter((l, i) => !NOTIFICATION_LEVELS.slice(0, i).some((before) => same(before, l)));
}

/** Stufe zu den wirksamen Kanälen; null = „Eigene Auswahl“. */
export function detectLevel(matrix: MatrixRow[], prefs: readonly PrefRow[]): NotificationLevel | null {
  const own = new Map(prefs.map((p) => [p.event_type, p]));
  return (
    NOTIFICATION_LEVELS.find((level) =>
      matrix.every((r) => {
        const want = levelChannels(r, level);
        return choosable(r).every((c) => effectiveChannel(r, own.get(r.key), c) === want[c]);
      }),
    ) ?? null
  );
}

/**
 * Was ein Wechsel schreibt: je Regel, deren gespeicherte Abweichung sich ändert, die neue (alles null = zurück auf
 * Standard). Gespeichert wird nur, was vom Standard abweicht; Pflichtkanäle nie.
 */
export function levelChanges(matrix: MatrixRow[], prefs: readonly PrefRow[], level: NotificationLevel): { key: string; pref: ChannelPref }[] {
  const own = new Map(prefs.map((p) => [p.event_type, p]));
  return matrix.flatMap((r) => {
    const want = levelChannels(r, level);
    const pref: ChannelPref = { push: null, mail: null, bell: null };
    for (const c of choosable(r)) if (want[c] !== r[c]) pref[c] = want[c];
    const before = own.get(r.key);
    const changed = CHANNELS.some((c) => (before?.[c] ?? null) !== (pref[c] === null ? null : pref[c] ? 1 : 0));
    return changed ? [{ key: r.key, pref }] : [];
  });
}

/** Hat der Verein eigene Standardkanäle? Dann beschreibt „Das Wichtigste“ die Voreinstellung des Vereins. */
export function hasClubDefaults(matrix: MatrixRow[]): boolean {
  const base = new Map(NOTIFICATION_MATRIX.map((r) => [r.key, r]));
  return matrix.some((r) => CHANNELS.some((c) => base.get(r.key)?.[c] !== r[c]));
}
