/**
 * Die Apps laufen mit Hermes, und dem fehlen Teile von Intl, die jeder Browser hat: Ein `new Intl.RelativeTimeFormat`
 * riss auf dem iPhone „Heute“ ab, während alle Browsertests grün waren. Reine Web-Dateien dürfen sie benutzen.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const MISSING = /\bIntl\.(RelativeTimeFormat|ListFormat|Segmenter|PluralRules|DisplayNames|DurationFormat|Locale)\b/;

const files = (dir: string): string[] =>
  readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.tsx?$/.test(f) && !/\.(test|web|desktop)\.tsx?$/.test(f))
    .map((f) => join(dir, f));

describe('Laufzeit der Apps', () => {
  it('benutzt nur Intl, das auch Hermes kennt', () => {
    const sources = ['packages/core/src', 'apps/mobile/app', 'apps/mobile/src'].flatMap(files);
    expect(sources.length).toBeGreaterThan(200);
    expect(sources.filter((f) => MISSING.test(readFileSync(join(ROOT, f), 'utf8')))).toEqual([]);
  });
});
