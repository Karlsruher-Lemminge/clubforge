/** `context.get` aus dem, was die App über Seite und Person weiß. Alles hier geht an fremden Code. */
import type { Context } from '@clubforge/plugin-sdk';

/** Wie das Muster von `context.target`: Der Wert kommt aus der Adresse, also von irgendwem */
const TARGET = /^[A-Za-z0-9_-]{1,100}$/;
const HEX = /^#[0-9a-fA-F]{3,8}$/;

export interface PageContext {
  plugin: { slug: string; version: string };
  page: string;
  locale: 'de' | 'en';
  dark: boolean;
  colors: Record<keyof Context['theme']['colors'], string>;
  /** Rohwert von `?target=`; unbrauchbares fällt weg */
  target?: unknown;
  /** Nur, was der Server mit `page: true` herausgibt */
  settings: Record<string, unknown>;
  /** Nur bei `private_group`; ein älterer Server nennt sie nicht */
  group?: Context['group'] | null;
}

export function pageContext(c: PageContext): Context {
  const colors = Object.fromEntries(Object.entries(c.colors).map(([k, v]) => [k, HEX.test(v) ? v : '#808080'])) as Context['theme']['colors'];
  const out: Context = {
    plugin: { id: c.plugin.slug, version: c.plugin.version },
    page: c.page,
    locale: c.locale,
    theme: { dark: c.dark, colors },
    settings: c.settings as Context['settings'],
  };
  if (c.group) out.group = c.group;
  if (typeof c.target === 'string' && TARGET.test(c.target)) out.target = c.target;
  return out;
}

/** Adresse einer Paketseite; der Pfad stammt aus dem geprüften Manifest, wird aber nie ungeprüft in eine Adresse gesetzt */
export function packageUrl(slug: string, version: string, path: string): string {
  if (!/^[a-z][a-z0-9-]*$/.test(slug) || !/^[0-9.]+$/.test(version) || !/^[A-Za-z0-9._/-]+$/.test(path) || /(^|\/)(\.|\/|$)/.test(path)) throw new Error('Unzulässige Adresse eines Pakets');
  return `/plugins/${slug}/${version}/${path}`;
}
