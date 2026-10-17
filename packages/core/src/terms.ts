/**
 * Begriffe des Vereins im Satz („Gruppe“, „Rudel“ …). Das Manifest liefert Einzahl, Mehrzahl und das Geschlecht des
 * Wortes (`group.gender`: `f`, `m`, `n`); daraus bilden wir Artikel und Fälle, damit „Dieses Rudel ist
 * archiviert“ und „Diese Gruppe ist archiviert“ beide stimmen. Zusammensetzungen („Rudel-Admin“, „Gruppen-Admin“)
 * nutzen `group.compound`, sonst bei weiblichen Wörtern auf „n“ die Mehrzahl, sonst die Einzahl.
 */
import type { ClubManifest } from './clubs';

export type Gender = 'm' | 'f' | 'n';
export type GrammarCase = 'nom' | 'gen' | 'dat' | 'acc';
export type Determiner = Record<GrammarCase, string>;

const ARTICLES: Record<'the' | 'a' | 'this' | 'none', Record<Gender, [string, string, string, string]>> = {
  the: { m: ['der', 'des', 'dem', 'den'], f: ['die', 'der', 'der', 'die'], n: ['das', 'des', 'dem', 'das'] },
  a: { m: ['ein', 'eines', 'einem', 'einen'], f: ['eine', 'einer', 'einer', 'eine'], n: ['ein', 'eines', 'einem', 'ein'] },
  this: { m: ['dieser', 'dieses', 'diesem', 'diesen'], f: ['diese', 'dieser', 'dieser', 'diese'], n: ['dieses', 'dieses', 'diesem', 'dieses'] },
  none: { m: ['kein', 'keines', 'keinem', 'keinen'], f: ['keine', 'keiner', 'keiner', 'keine'], n: ['kein', 'keines', 'keinem', 'kein'] },
};

/** Genitiv Singular: weiblich unverändert, sonst -s bzw. -es (nach s, ß, x, z). */
function genitive(noun: string, gender: Gender): string {
  if (gender === 'f') return noun;
  return /[sßxz]$/i.test(noun) ? `${noun}es` : `${noun}s`;
}

export interface GroupTerms {
  /** „Rudel“ */
  one: string;
  /** Mehrzahl ohne Artikel: „Meine Rudel“, „Offene Rudel“. */
  other: string;
  gender: Gender;
  /** Vorderglied von Zusammensetzungen: „Rudel“ in „Rudel-Admin“. */
  compound: string;
  /** „das Rudel“, „des Rudels“, „dem Rudel“, „das Rudel“ */
  the: Determiner;
  /** „ein Rudel“, „eines Rudels“ … */
  a: Determiner;
  /** „dieses Rudel“, „dieses Rudels“ … */
  this: Determiner;
  /** „kein Rudel“, „keines Rudels“ … */
  none: Determiner;
  /** „im Rudel“, „in der Gruppe“ */
  in: string;
  /** „ins Rudel“, „in die Gruppe“ */
  into: string;
  /** „zum Rudel“, „zur Gruppe“ (Chat zum Termin) */
  to: string;
  /** „Neues Rudel“, „Neue Gruppe“, „Neuer Termin“ */
  new: string;
  /** „Für alle Abteilungen“ bzw. „For all departments“ */
  forAllLabel: string;
}

/** Neutraler Standard, solange der Verein keinen eigenen Begriff gesetzt hat. */
export const DEFAULT_GROUP: { one: string; other: string; gender: Gender; compound?: string } = { one: 'Gruppe', other: 'Gruppen', gender: 'f' };

/** Sprache der Artikel. Deutsch bleibt der Aufruf ohne Argument; Englisch kennt keine Fälle. */
export type TermLocale = 'de' | 'en';

export function groupTerms(one: string, other: string, gender: Gender = 'n', compound?: string, locale: TermLocale = 'de'): GroupTerms {
  if (locale === 'en') {
    const article = /^[aeiou]/i.test(one) ? 'an' : 'a';
    const det = (phrase: string): Determiner => ({ nom: phrase, gen: phrase, dat: phrase, acc: phrase });
    const the = `the ${one}`;
    return {
      one,
      other,
      gender,
      compound: compound ?? one,
      the: det(the),
      a: det(`${article} ${one}`),
      this: det(`this ${one}`),
      none: det(`no ${one}`),
      in: `in the ${one}`,
      into: `into the ${one}`,
      to: `to the ${one}`,
      new: `New ${one}`,
      forAllLabel: `For all ${other}`,
    };
  }
  const det = (kind: keyof typeof ARTICLES): Determiner => {
    const [nom, gen, dat, acc] = ARTICLES[kind][gender];
    return { nom: `${nom} ${one}`, gen: `${gen} ${genitive(one, gender)}`, dat: `${dat} ${one}`, acc: `${acc} ${one}` };
  };
  return {
    one,
    other,
    gender,
    compound: compound ?? (gender === 'f' && other !== one && /n$/.test(other) ? other : one),
    the: det('the'),
    a: det('a'),
    this: det('this'),
    none: det('none'),
    in: gender === 'f' ? `in der ${one}` : `im ${one}`,
    into: gender === 'n' ? `ins ${one}` : `in ${ARTICLES.the[gender][3]} ${one}`,
    to: gender === 'f' ? `zur ${one}` : `zum ${one}`,
    new: `${{ m: 'Neuer', f: 'Neue', n: 'Neues' }[gender]} ${one}`,
    forAllLabel: `Für alle ${other}`,
  };
}

/**
 * Gruppe ohne eigene Abteilung: „Für alle Abteilungen“ statt „abteilungsübergreifend“. Ohne Dativ und ohne
 * Zusammensetzung, damit es mit jedem Begriff stimmt („Für alle Bereiche“, „Für alle Sparten“).
 */
export const forAll = (t: GroupTerms) => t.forAllLabel;

/** Erster Buchstabe groß, für den Satzanfang („das Rudel“ → „Das Rudel“). */
export const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

const asGender = (v: string | undefined): Gender | undefined => (v === 'm' || v === 'f' || v === 'n' ? v : undefined);

/**
 * Begriffe aus dem Manifest; was fehlt, kommt aus `fallback` (Build-Werte bzw. „Gruppe“).
 * Englisch übernimmt keine deutschen Manifest-Nomen: nur `terms.en`, sonst „group“, außer der Build-Fallback ist
 * ein eigenes Wort (nicht Gruppe/Gruppen). Vom Verein gesetzte Nomen kommen über die Konfiguration (`allTermsOf`).
 */
export function groupTermsOf(m: ClubManifest | null, fallback = DEFAULT_GROUP, locale: TermLocale = 'de'): GroupTerms {
  if (locale === 'en') {
    const t = m?.terms.en ?? {};
    if (t['group.one']) {
      const one = t['group.one'];
      return groupTerms(one, t['group.other'] ?? one, 'n', t['group.compound'], 'en');
    }
    const generic = fallback.one === DEFAULT_GROUP.one && fallback.other === DEFAULT_GROUP.other;
    const one = generic ? 'group' : fallback.one;
    const other = generic ? 'groups' : fallback.other;
    return groupTerms(one, other, 'n', generic ? undefined : fallback.compound, 'en');
  }
  const t = m?.terms.de ?? {};
  const one = t['group.one'] ?? fallback.one;
  const other = t['group.other'] ?? (t['group.one'] ? one : fallback.other);
  // Ein eigener Begriff ohne gültiges Geschlecht gilt als sächlich (wie config.Club.env_group auf dem Server)
  const gender = asGender(t['group.gender']) ?? (t['group.one'] ? 'n' : fallback.gender);
  return groupTerms(one, other, gender, t['group.compound'] ?? fallback.compound);
}

/**
 * Setzt Begriffe in einen Text mit Platzhaltern ein: `{one}`, `{other}`, `{compound}`, `{the.dat}`, `{this.gen}` …;
 * ein vorangestelltes `^` macht den ersten Buchstaben groß (`{^this.nom}`). Die übrigen Begriffe stehen mit ihrem
 * Schlüssel davor (`{event.new}`, `{^event.the.nom}`, `{member.one}`) und kommen aus `all`. Unbekannte Platzhalter
 * bleiben stehen. Für feste Texte in `core` (Benachrichtigungsmatrix, Profilfelder); die Bildschirme formulieren mit
 * `GroupTerms` direkt.
 */
export function fmtTerms(template: string, g: GroupTerms, all: Partial<Record<string, GroupTerms>> = {}): string {
  return template.replace(/\{(\^?)([a-z]+(?:\.[a-z]+){0,2})\}/g, (whole, up: string, path: string) => {
    const parts = path.split('.');
    const terms = parts.length > 1 && all[parts[0]] ? all[parts.shift()!]! : g;
    const [a, b, extra] = parts;
    if (extra !== undefined) return whole;
    const v = (b ? (terms as unknown as Record<string, Record<string, unknown>>)[a]?.[b] : (terms as unknown as Record<string, unknown>)[a]) as unknown;
    return typeof v === 'string' ? (up ? cap(v) : v) : whole;
  });
}
