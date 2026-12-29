/**
 * Reihenfolge der Suchergebnisse: Wer „to“ tippt, meint Tom und nicht „Protokoll“. Was mit den Suchwörtern beginnt, steht vor
 * Synonymen und Tippfehlern, danach kommt, was sie nur mitten im Wort enthält, zuletzt, was der Server nur nach Bedeutung
 * gefunden hat. Innerhalb davon gilt für Gerät und Server dieselbe Regel (`compareHits`). Dazu ähnliche Wörter für den leeren
 * Fall, aus Titeln und Namen auf dem Gerät.
 */
import { highlightParts } from './search';

/** Jedes Suchwort steht am Anfang eines Wortes; ohne Suchwörter (nur Filter) immer wahr. */
export const startsWords = (text: string, words: string[]): boolean => words.every((w) => highlightParts(text, [w]).some((p) => p.mark));

/** Wie ein Treffer die Suchwörter enthält; kleiner ist besser. */
export const MATCH_RANK = { word: 0, other: 1, inside: 2, meaning: 3 } as const;

/** Je Suchwort das Wort selbst und seine Synonyme (F-ADM-08), wie `search.alternatives` auf dem Server. */
export const wordGroups = (words: string[], synonyms: string[][]): string[][] =>
  words.map((w) => [...new Set([w, ...synonyms.filter((g) => g.includes(w)).flat()])]);

/**
 * Wie ein Text alle Suchwörter enthält: am Wortanfang, über ein Synonym (nur am Wortanfang, wie auf dem Server) oder nur mitten
 * im Wort. Es zählt das schwächste Wort; `null`, wenn eines fehlt.
 */
export function matchOf(text: string, groups: string[][]): 'word' | 'synonym' | 'inside' | null {
  const low = text.toLowerCase();
  let out: 'word' | 'synonym' | 'inside' = 'word';
  for (const [w, ...synonyms] of groups) {
    if (startsWords(text, [w])) continue;
    if (synonyms.some((s) => startsWords(text, [s]))) out = out === 'inside' ? out : 'synonym';
    else if (low.includes(w)) out = 'inside';
    else return null;
  }
  return out;
}

export interface Rankable {
  /** aus `MATCH_RANK` */
  rank: number;
  /** alle Suchwörter stehen schon im Titel */
  title: boolean;
  at?: string | null;
}

/**
 * „Beste zuerst“: Güte des Worttreffers, Titel vor Text, dann das zeitlich Nächste (Kommendes vor Vergangenem, Neues vor Altem).
 * Hängt nicht davon ab, ob der Treffer vom Gerät oder vom Server kommt. Treffer nach Bedeutung behalten die Reihenfolge des
 * Servers.
 */
export function compareHits(a: Rankable, b: Rankable, nowIso: string): number {
  if (a.rank !== b.rank) return a.rank - b.rank;
  if (a.rank === MATCH_RANK.meaning) return 0;
  if (a.title !== b.title) return a.title ? -1 : 1;
  const when = (x: Rankable) => (!x.at ? 2 : x.at >= nowIso ? 0 : 1);
  if (when(a) !== when(b)) return when(a) - when(b);
  if (!a.at || !b.at || a.at === b.at) return 0;
  return (a.at < b.at ? -1 : 1) * (when(a) === 0 ? 1 : -1);
}

/** Arten in ihrer Grundreihenfolge; auch die Schnellsuche ordnet so. */
export const RESULT_ORDER = ['person', 'event', 'group', 'message', 'news', 'ride', 'file'] as const;

/** Stabil nach Rang (0 = Wortanfang), gleiche Ränge behalten ihre Reihenfolge. */
export const byRank = <T>(list: T[], rank: (x: T) => number): T[] =>
  list
    .map((x, i) => ({ x, i, r: rank(x) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((e) => e.x);

/** Abstand in Tippfehlern (einfügen, löschen, ersetzen, zwei vertauschen); über `max` bricht er ab. */
export function typoDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let before: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1] ? 0 : 1;
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + same);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], before[j - 2] + 1);
    }
    if (Math.min(...row) > max) return max + 1;
    before = prev;
    prev = row;
  }
  return prev[b.length];
}

/** Wie viele Tippfehler ein Wort dieser Länge verträgt; kürzere als drei Buchstaben passen auf alles. */
const tolerance = (n: number) => (n < 3 ? 0 : n <= 5 ? 1 : n <= 8 ? 2 : 3);

/**
 * „Meintest du …“: die Eingabe mit dem ersten unbekannten Wort ersetzt durch ähnliche aus `texts`, die nächsten zuerst, dann die
 * häufigeren. Leer, wenn alle Wörter vorkommen (dann liegt es nicht am Tippen) oder nichts ähnlich ist.
 */
export function similarQueries(q: string, texts: string[], max = 3): string[] {
  const known = new Map<string, { word: string; count: number }>();
  for (const text of texts)
    for (const word of text.match(/[\p{L}\p{N}]+/gu) ?? []) {
      const e = known.get(word.toLowerCase());
      if (e) e.count++;
      else known.set(word.toLowerCase(), { word, count: 1 });
    }
  const typed = q.match(/[\p{L}\p{N}]+/gu) ?? [];
  const wrong = typed.find((w) => w.length >= 3 && ![...known.keys()].some((k) => k.startsWith(w.toLowerCase())));
  if (!wrong) return [];
  const low = wrong.toLowerCase();
  const limit = tolerance(low.length);
  return [...known]
    .map(([k, e]) => ({ ...e, d: k.length < 3 ? limit + 1 : typoDistance(low, k, limit) }))
    .filter((e) => e.d <= limit)
    .sort((a, b) => a.d - b.d || b.count - a.count)
    .slice(0, max)
    .map((e) => q.trim().replace(wrong, e.word));
}
