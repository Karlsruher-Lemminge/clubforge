/**
 * Übergabe einer Plugin-Seite an den System-Browser (Entwurf Plugin-System § 7.3): Adressen, die App und Host-Seite
 * `/plugins/open` gemeinsam verstehen. Alles im Fragment kann auch jemand anders geschrieben haben; was nicht genau passt,
 * gilt nicht.
 */
const SLUG = '[a-z][a-z0-9-]{1,39}';
const PAGE = '[a-z][a-z0-9_-]{0,39}';
const TARGET = '[A-Za-z0-9_-]{1,100}';

const CODE = new RegExp(`^(${SLUG})\\.(${PAGE})\\.[A-Za-z0-9_-]{20,100}(?:\\.${TARGET})?$`);
const ANONYMOUS = new RegExp(`^anonym/(${SLUG})/(${PAGE})(?:/([A-Za-z0-9_.-]{20,2000}))?$`);
const OWN_PAGE = new RegExp(`^/erweiterung/(${SLUG})/(${PAGE})(?:\\?ziel=(${TARGET}))?$`);

export type PluginHandoff =
  | { kind: 'code'; slug: string; page: string; code: string }
  /** Ohne `access` nur, wenn der Verein das Plugin öffentlich geschaltet hat */
  | { kind: 'anonymous'; slug: string; page: string; access: string | null };

/** `location.hash` der Host-Seite; `null` bei allem, was keine Übergabe ist */
export function parsePluginHandoff(hash: string): PluginHandoff | null {
  const raw = hash.replace(/^#/, '');
  const c = CODE.exec(raw);
  if (c) return { kind: 'code', slug: c[1], page: c[2], code: raw };
  const a = ANONYMOUS.exec(raw);
  return a ? { kind: 'anonymous', slug: a[1], page: a[2], access: a[3] ?? null } : null;
}

/** Link zu einer Seite ohne Identität. Ohne `ziel`: Schon die ID eines Termins grenzte ein, wer da schreibt. */
export const anonymousPluginUrl = (origin: string, slug: string, page: string, access?: string): string =>
  `${origin.replace(/\/+$/, '')}/plugins/open#anonym/${slug}/${page}${access ? `/${access}` : ''}`;

/** Seite in der App; Eingang ist, was ein Plugin mit `ui.navigate` verlangt oder ein Menüeintrag öffnet */
export const pluginPagePath = (slug: string, page: string, target?: string): string =>
  `/erweiterung/${slug}/${page}${target ? `?ziel=${encodeURIComponent(target)}` : ''}`;

export function parsePluginPagePath(path: string): { slug: string; page: string; target?: string } | null {
  const m = OWN_PAGE.exec(path);
  return m ? { slug: m[1], page: m[2], ...(m[3] ? { target: m[3] } : {}) } : null;
}

/** Zurück in die App, auf dieselbe Seite. Sie öffnet dort nichts von selbst. */
export const pluginAppUrl = (slug: string, page: string): string => `org.clubforge.app://${pluginPagePath(slug, page)}`;

/** Ablauf des Zugangs ohne Person in Millisekunden; 0, wenn er sich nicht lesen lässt */
export function accessExpiry(token: string): number {
  try {
    const body = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const exp = (JSON.parse(atob(body)) as { exp?: unknown }).exp;
    return typeof exp === 'number' ? exp * 1000 : 0;
  } catch {
    return 0;
  }
}
