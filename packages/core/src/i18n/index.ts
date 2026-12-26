/**
 * Texte der App auf Deutsch und Englisch (NF-I18N-01). Kein i18next: ein kleiner Katalog reicht, und neue
 * Abhängigkeiten warten wegen `minimumReleaseAge` eine Woche. Standard ist Deutsch.
 *
 * Schlüssel sind `namensraum.pfad`. Platzhalter sind `{name}` ohne Punkt, damit `{the.dat}` für `fmtTerms` stehen
 * bleibt. Mehrzahl: `{ "one": "…", "other": "…" }`, gewählt über `vars.count` (1 → one, sonst other).
 */
import { cap } from '../terms';
import { catalogs } from './catalog';

export type Locale = 'de' | 'en';

export type CatalogNode = string | { one: string; other: string } | { [k: string]: CatalogNode };

export { catalogs };

export type TranslateVars = Record<string, string | number>;

/** `{name}`; `{^name}` am Satzanfang macht den ersten Buchstaben groß („group“ → „Group“), wie `fmtTerms` und der Server. */
const VAR = /\{(\^?)([A-Za-z_][A-Za-z0-9_]*)\}/g;

/** Gerät oder Accept-Language-Anfang: `en…` → en, `de…` → de, sonst der Vereins-Standard (de). */
export function pickLocale(tag: string | null | undefined, clubDefault: Locale = 'de'): Locale {
  if (!tag) return clubDefault;
  const t = tag.trim().toLowerCase();
  if (!t || t === '*') return clubDefault;
  if (t.startsWith('en')) return 'en';
  if (t.startsWith('de')) return 'de';
  return clubDefault;
}

function isPlural(node: CatalogNode): node is { one: string; other: string } {
  if (typeof node !== 'object' || node === null) return false;
  const keys = Object.keys(node);
  return keys.length === 2 && keys.includes('one') && keys.includes('other') && typeof node.one === 'string' && typeof node.other === 'string';
}

function dig(root: Record<string, CatalogNode> | undefined, parts: string[]): CatalogNode | undefined {
  let cur: CatalogNode | undefined = root as unknown as CatalogNode;
  for (const part of parts) {
    if (cur == null || typeof cur !== 'object' || isPlural(cur)) return undefined;
    cur = (cur as { [k: string]: CatalogNode })[part];
  }
  return cur;
}

function fill(text: string, vars?: TranslateVars): string {
  if (!vars) return text;
  return text.replace(VAR, (whole, up: string, name: string) => (name in vars ? (up ? cap(String(vars[name])) : String(vars[name])) : whole));
}

function render(node: CatalogNode, vars: TranslateVars | undefined, key: string): string {
  if (typeof node === 'string') return fill(node, vars);
  if (isPlural(node)) {
    const count = vars && typeof vars.count === 'number' ? vars.count : null;
    return fill(count === 1 ? node.one : node.other, vars);
  }
  return key;
}

/**
 * Text zum Schlüssel. Fehlt er in der Sprache und ist `fallback` gesetzt, gilt der. Sonst die andere Sprache,
 * sonst der Schlüssel selbst.
 */
export function translate(locale: Locale, key: string, vars?: TranslateVars, fallback?: string): string {
  const parts = key.split('.');
  const found = dig(catalogs[locale], parts);
  if (found == null) {
    if (fallback !== undefined) return fill(fallback, vars);
    const other: Locale = locale === 'de' ? 'en' : 'de';
    const alt = dig(catalogs[other], parts);
    if (alt == null) return key;
    return render(alt, vars, key);
  }
  return render(found, vars, key);
}

/**
 * Text, der erst beim Anzeigen übersetzt wird: Schlüssel und Werte. Hinweise und Prüfergebnisse außerhalb von React
 * (Upload, Profilfelder, Push, Sitzung) liefern das statt eines deutschen Satzes, den die Oberfläche zurückdeuten müsste.
 */
export interface Msg {
  key: string;
  vars?: TranslateVars;
}

export const msg = (key: string, vars?: TranslateVars): Msg => (vars ? { key, vars } : { key });

export const translateMsg = (locale: Locale, m: Msg): string => translate(locale, m.key, m.vars);

/** Fehler mit übersetzbarer Meldung; `message` ist der Schlüssel (für Logs), angezeigt wird `msg`. */
export class MsgError extends Error {
  readonly msg: Msg;
  constructor(m: Msg) {
    super(m.key);
    this.name = 'MsgError';
    this.msg = m;
  }
}

/** Flache Blätter (`a.b`, bei Mehrzahl `a.b.one` und `a.b.other`) für den Gleichheits-Test der beiden Sprachen. */
export function catalogLeaves(locale: Locale): string[] {
  const out: string[] = [];
  const walk = (node: CatalogNode, prefix: string) => {
    if (typeof node === 'string') {
      if (prefix) out.push(prefix);
      return;
    }
    if (isPlural(node)) {
      out.push(`${prefix}.one`, `${prefix}.other`);
      return;
    }
    for (const [k, child] of Object.entries(node)) walk(child, prefix ? `${prefix}.${k}` : k);
  };
  walk(catalogs[locale] as unknown as CatalogNode, '');
  return out.sort();
}
