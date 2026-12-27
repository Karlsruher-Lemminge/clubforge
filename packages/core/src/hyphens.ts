/**
 * Weiche Trennstellen für lange Wörter in schmalen Spalten (Wochenansicht am iPad): iOS und Android brechen ein zu langes
 * Wort sonst irgendwo und ohne Strich („Loipentraini ng“). Deutsche Grundregel: Von den Konsonanten zwischen zwei Vokalen
 * kommt der letzte auf die neue Zeile; was am Wortanfang zusammen stehen kann (`sch`, `tr`, `fl` …), bleibt zusammen. Kein
 * Wörterbuch: An Wortfugen kann das danebenliegen, bleibt aber lesbar. Zu sehen ist ein Strich nur am Zeilenende.
 */
const SHY = '\u00ad';
/** Kürzere Wörter passen in jede Spalte; sehr schmale geben `long` mit */
const LONG = 10;
/** So viele Buchstaben bleiben mindestens vor und nach dem Strich */
const EDGE = 3;
const BETWEEN = /(?<=[aeiouyäöü])[^aeiouyäöü]+(?=[aeiouyäöü])/giu;
const ONSET = /(?:sch[lmnrw]?|ch|ck|ph|th|[bdfgkpt]r|[bfgkp]l|.)$/iu;

export function softHyphens(text: string, long = LONG): string {
  return text.replace(/\p{L}+/gu, (word) =>
    word.length < long
      ? word
      : word.replace(BETWEEN, (group, at: number) => {
          const cut = group.search(ONSET);
          const left = at + cut;
          return left < EDGE || word.length - left < EDGE ? group : group.slice(0, cut) + SHY + group.slice(cut);
        }),
  );
}
