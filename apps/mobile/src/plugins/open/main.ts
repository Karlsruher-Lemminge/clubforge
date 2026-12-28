/**
 * Host-Seite `/plugins/open` im System-Browser (Entwurf Plugin-System § 7.3): Handy- und Desktop-App öffnen sie, weil sie
 * fremden Code nicht einbetten. Gebaut von `scripts/build-plugin-open.mjs`, ausgeliefert von `plugins/handoff.py`.
 *
 * - Keine Anmeldung an clubforge: Alle Anfragen gehen ohne Cookie. Code, Sitzung und Zugang stehen nur im Speicher; nach
 *   dem Neuladen führt der Weg wieder über die App.
 * - Den Link kann auch jemand anders geschickt haben, mit seinem eigenen Code. Deshalb steht vor dem Start der Name da,
 *   und er bleibt sichtbar.
 * - Texte des Plugins kommen nur über `textContent` auf die Seite.
 */
import { accessExpiry, anonymousPluginUrl, parsePluginHandoff, parsePluginPagePath, type PluginHandoff, pluginAppUrl } from '@clubforge/core/src/plugin-handoff';
import { DEFAULT_COLORS, MANIFEST_PATH, parseManifest, resolveDark, type ClubManifest } from '@clubforge/core/src/clubs';
import { allTermsOf } from '@clubforge/core/src/club-config';
import { pickLocale, translate, type TranslateVars } from '@clubforge/core/src/i18n';
import { consentText } from '@clubforge/core/src/plugins';
import { manifestText, type ManifestText } from '@clubforge/core/src/plugins-admin';
import { buildTheme, type Theme } from '@clubforge/core/src/theme';
import { type ConsentAsk, guardQuestion, type HostUi, openPlugin, packageUrl, pageContext, type PluginApi, pluginHandlers, type PluginHost } from '@clubforge/plugin-host';
import { BridgeError } from '@clubforge/plugin-sdk';

interface Page {
  id: string;
  title: ManifestText;
  path: string;
}
interface Opened {
  slug: string;
  version: string;
  name: ManifestText;
  publisher: string;
  scopes: string[];
  settings: Record<string, unknown>;
  group?: { id: string; name: string; admin: boolean } | null;
  pages: Page[];
  /** `null`: ohne Identität */
  person: string | null;
  /** Name in der Mitgliederliste, wenn die Person sich selbst anders nennt */
  listed_as?: string | null;
}
type Session = Omit<Opened, 'person'> & { token: string; display_name: string; page: string; target?: string };
type Public = Omit<Opened, 'person' | 'pages'> & { page: Omit<Page, 'id'>; access?: { token: string } };

const TOAST_MS = 6000;
const app = document.getElementById('app') as HTMLElement;
const locale = pickLocale(navigator.language);
const t = (key: string, vars?: TranslateVars) => translate(locale, key, vars);
document.documentElement.lang = locale;

let club: ClubManifest | null = null;
let theme: Theme;
let host: PluginHost | null = null;
/** Sitzung der Person oder Zugang ohne Person */
let token: string | null = null;
let handoff: PluginHandoff | null = null;

// ---------------------------------------------------------------- Bausteine

type Child = Node | string | null;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, string> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) e.setAttribute(k, v);
  e.append(...children.filter((c) => c !== null));
  return e;
}
function button(id: string, label: string, onClick: () => void, second = false): HTMLButtonElement {
  const b = el('button', { type: 'button', 'data-testid': id, class: second ? 'button second' : 'button' }, label);
  b.addEventListener('click', onClick);
  return b;
}
/** Ein öffentlicher Link kommt nicht aus der App, dort führt nichts zurück */
const fromApp = () => handoff !== null && (handoff.kind === 'code' || handoff.access !== null);
const back = (small = false) =>
  handoff && fromApp() ? el('a', { href: pluginAppUrl(handoff.slug, handoff.page), 'data-testid': 'open-back', class: small ? 'button second small' : 'button second' }, t('plugins.open.back')) : null;

function card(id: string, title: string, ...children: Child[]) {
  const heading = el('h1', { tabindex: '-1' }, title);
  app.replaceChildren(el('main', {}, el('div', { class: 'card', 'data-testid': id }, heading, ...children)));
  heading.focus();
}

type Ended = 'expired' | 'over' | 'missing' | 'invalid' | 'left' | 'outdated' | 'stolen';
const ENDED: Record<Ended, string> = {
  expired: 'plugins.open.expired',
  over: 'plugins.open.over',
  invalid: 'plugins.open.invalid',
  missing: 'plugins.page.missing',
  left: 'plugins.page.left',
  outdated: 'plugins.page.outdated',
  stolen: 'plugins.page.stolen',
};
function end(why: Ended) {
  const h = host;
  host = null;
  h?.close();
  closeDialog?.();
  token = null;
  card('open-ended', t('plugins.open.endedTitle'), el('p', {}, t(ENDED[why])), back());
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
function toast(text: string, kind: 'info' | 'success' | 'error') {
  document.getElementById('toast')?.remove();
  clearTimeout(toastTimer);
  const box = el('div', { id: 'toast', role: 'alert', class: kind, 'data-testid': 'plugin-toast' }, text);
  app.append(box);
  toastTimer = setTimeout(() => box.remove(), TOAST_MS);
}

/** Frage, die das Plugin auslöst; Regeln wie in `ask-dialog.tsx`: Überschrift im Fokus, Ja erst nach einer ruhigen Sekunde */
let closeDialog: (() => void) | null = null;
function ask(id: string, title: string, p: Opened, body: Child[], yes: string, no: string, onAnswer: (ok: boolean) => void): () => void {
  closeDialog?.();
  const heading = el('h2', { tabindex: '-1', id: 'ask-title' }, title);
  const confirm = button(`${id}-yes`, yes, () => answer(true));
  confirm.disabled = true;
  const box = el(
    'div',
    { class: 'card', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'ask-title', 'data-testid': id },
    el('p', { class: 'muted' }, t('plugins.ask.from', { name: manifestText(p.name, locale), publisher: p.publisher })),
    heading,
    ...body,
    confirm,
    button(`${id}-no`, no, () => answer(false), true),
  );
  const backdrop = el('div', { class: 'backdrop' }, box);
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') answer(false);
    if (e.key !== 'Tab') return;
    const all = Array.from(box.querySelectorAll<HTMLElement>('button:not(:disabled), input'));
    const edge = e.shiftKey ? all[0] : all[all.length - 1];
    if (document.activeElement !== edge && !(e.shiftKey && document.activeElement === heading)) return;
    e.preventDefault();
    (e.shiftKey ? all[all.length - 1] : all[0]).focus();
  });
  app.append(backdrop);
  const stop = guardQuestion({ box, heading, onReady: () => (confirm.disabled = false), onStolen: () => (answer(false), end('stolen')) });
  let done = false;
  const answer = (ok: boolean) => {
    if (done) return;
    done = true;
    stop();
    backdrop.remove();
    closeDialog = null;
    onAnswer(ok);
  };
  closeDialog = () => answer(false);
  return closeDialog;
}

function askConsent(p: Opened, q: ConsentAsk, signal: AbortSignal): Promise<string[] | null> {
  const terms = allTermsOf(club, {}, undefined, locale);
  const words = { groups: terms.group.other, event: terms.event.one, events: terms.event.other };
  const boxes = q.optional.map((s) => ({ s, input: el('input', { type: 'checkbox', 'data-testid': `plugin-consent-${s}` }) }));
  return new Promise((resolve) => {
    const close = ask(
      'plugin-consent',
      t('plugins.consent.title', { name: manifestText(p.name, locale) }),
      p,
      [
        el('p', {}, t('plugins.consent.intro')),
        el('ul', {}, ...q.required.map((s) => el('li', {}, consentText(s, locale, words)))),
        boxes.length ? el('p', { class: 'muted' }, t('plugins.consent.optional')) : null,
        ...boxes.map(({ s, input }) => el('label', {}, input, el('span', {}, consentText(s, locale, words), el('br'), el('span', { class: 'muted' }, t('plugins.background'))))),
        el('p', { class: 'muted' }, t('plugins.open.revocable')),
      ],
      t('plugins.consent.allow'),
      t('plugins.consent.deny'),
      (ok) => resolve(ok ? boxes.filter((b) => b.input.checked).map((b) => b.s) : null),
    );
    signal.addEventListener('abort', close, { once: true });
  });
}

function askExternal(p: Opened, url: string): Promise<boolean> {
  return new Promise((resolve) =>
    ask(
      'plugin-external',
      t('plugins.external.title'),
      p,
      [el('p', {}, t('plugins.external.intro', { name: manifestText(p.name, locale) })), el('p', {}, el('strong', {}, url)), el('p', { class: 'muted' }, t('plugins.external.warn'))],
      t('plugins.external.open'),
      t('common.cancel'),
      (ok) => {
        // Noch im Tippen, sonst hält der Browser es für ein Pop-up
        if (ok) window.open(url, '_blank', 'noopener,noreferrer');
        resolve(ok);
      },
    ),
  );
}

// ---------------------------------------------------------------- API

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code?: string,
  ) {
    super(`HTTP ${status}`);
  }
}

/** `body`: rohe Bytes oder ein Wert, der als JSON hinausgeht */
async function fetched(method: string, path: string, body?: unknown, bearer: string | null = token): Promise<Response> {
  const raw = body instanceof ArrayBuffer;
  try {
    return await fetch(path, {
      method,
      credentials: 'omit',
      cache: 'no-store',
      headers: { 'Accept-Language': locale, ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}), ...(body === undefined ? {} : { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' }) },
      body: body === undefined || raw ? body : JSON.stringify(body),
    });
  } catch {
    throw new HttpError(0);
  }
}

async function request<T>(method: string, path: string, body?: unknown, bearer: string | null = token): Promise<T> {
  const r = await fetched(method, path, body, bearer);
  const answer = (await r.json().catch(() => null)) as T | { code?: string } | null;
  if (r.ok) return answer as T;
  throw new HttpError(r.status, (answer as { code?: string } | null)?.code);
}

/** 401 heißt hier immer: Die Sitzung ist zu Ende (60 Minuten, Abmelden in der App, Plugin abgeschaltet) */
async function live<T>(answer: Promise<T>): Promise<T> {
  try {
    return await answer;
  } catch (e) {
    if (e instanceof HttpError && e.status === 401) end('over');
    throw e;
  }
}
const call = (method: string, path: string, body?: unknown): Promise<unknown> => live(request(method, path, body));

async function download(path: string): Promise<{ data: ArrayBuffer; mime: string }> {
  const r = await fetched('GET', path);
  if (!r.ok) throw new HttpError(r.status, ((await r.json().catch(() => null)) as { code?: string } | null)?.code);
  return { data: await r.arrayBuffer(), mime: r.headers.get('content-type') ?? 'application/octet-stream' };
}

/** Den Zugang ohne Person kann nur die App erneuern, bei einem öffentlichen Plugin auch diese Seite */
async function access(p: Opened, page: string): Promise<unknown> {
  if (token && accessExpiry(token) <= Date.now() + 5000 && !fromApp()) token = (await request<Public>('GET', publicPath(p.slug, page), undefined, null)).access?.token ?? null;
  const until = token ? accessExpiry(token) : 0;
  if (until <= Date.now() + 5000) {
    toast(t('plugins.open.over'), 'error');
    throw new BridgeError('unavailable');
  }
  return { token, expires_at: new Date(until).toISOString() };
}

const publicPath = (slug: string, page: string) => `/api/v1/plugins/${slug}/public?page=${encodeURIComponent(page)}`;

// ---------------------------------------------------------------- Ablauf

/** Rahmen starten. Das Plugin wechselt damit auch zwischen seinen eigenen Seiten. */
function run(p: Opened, page: Page, target?: string) {
  const name = manifestText(p.name, locale);
  const title = manifestText(page.title, locale);
  document.title = `${title} – ${name}`;
  host?.close();
  const box = el('div', { id: 'frame', 'data-testid': 'plugin-frame' });
  app.replaceChildren(
    el('header', {}, el('p', {}, el('strong', {}, name), el('span', { 'data-testid': 'open-person' }, p.person === null ? t('plugins.open.anonymousAs') : t('plugins.open.as', { name: p.person }))), back(true)),
    el('main', {}, box),
  );
  const ui: HostUi = {
    person: p.person === null ? 'anonym' : 'person', // eine Seite, eine Person: Ein Nein gilt bis zum Neuladen
    page: page.id,
    consent: (q, signal) => askConsent(p, q, signal),
    openExternal: (url) => askExternal(p, url),
    toast: (text, kind) => toast(t('plugins.page.toast', { name, text }), kind),
    resize: () => {},
    navigate: (path) => void navigate(p, path),
    ownHosts: [location.hostname],
    gone: () => end('missing'),
  };
  const api: PluginApi = {
    get: (path) => (p.person === null && path.endsWith('/access') ? access(p, page.id) : call('GET', path)),
    send: call,
    upload: (path, data) => call('POST', path, data),
    download: (path) => live(download(path)),
  };
  const h: PluginHost = openPlugin({
    container: box,
    src: packageUrl(p.slug, p.version, page.path),
    title: `${name}: ${title}`,
    plugin: { id: p.slug, version: p.version, identity: p.person === null ? 'none' : 'required', scopes: p.scopes },
    context: pageContext({
      plugin: p,
      page: page.id,
      locale,
      dark: theme.dark,
      colors: { bg: theme.bg, surface: theme.surface, text: theme.text, muted: theme.muted, border: theme.border, primary: theme.primary, onPrimary: theme.onPrimary, danger: theme.danger },
      target,
      settings: p.settings,
      group: p.group,
    }),
    handlers: pluginHandlers(p.slug, p.person === null ? 'none' : 'required', api, ui),
    onClose: (reason) => {
      if (host !== h || reason === 'closed') return;
      end(reason === 'second_document' ? 'left' : 'outdated');
    },
    onError: (method, e) => console.error(`Plugin ${p.slug}: ${method}`, e),
  });
  Object.assign(h.frame.style, { border: '0', width: '100%', height: '100%', display: 'block' });
  host = h;
}

/** Eigene Seiten wechseln hier, alles andere gibt es nur in der App: Dieser Browser ist dort nicht angemeldet. */
async function navigate(p: Opened, path: string) {
  const to = parsePluginPagePath(path);
  if (to?.slug !== p.slug) return toast(t('plugins.open.appOnly'), 'info');
  const known = p.pages.find((x) => x.id === to.page);
  if (known) return run(p, known, to.target);
  if (p.person !== null) return toast(t('plugins.page.missing'), 'info');
  try {
    const next = await request<Public>('GET', publicPath(p.slug, to.page));
    const page = { ...next.page, id: to.page };
    run({ ...p, pages: [...p.pages, page] }, page);
  } catch {
    toast(t('plugins.page.missing'), 'info');
  }
}

function confirm(p: Opened, page: Page, target?: string) {
  const name = manifestText(p.name, locale);
  card(
    'open-confirm',
    p.person === null ? t('plugins.open.anonymousTitle', { name }) : t('plugins.open.confirmTitle', { name: p.person }),
    el('p', {}, p.person === null ? t('plugins.open.anonymousText') : t('plugins.open.confirmText', { name })),
    p.person !== null && p.listed_as ? el('p', { 'data-testid': 'open-listed' }, t('plugins.open.confirmListed', { name: p.listed_as })) : null,
    p.person === null ? null : el('p', { class: 'muted' }, t('plugins.open.confirmWarn')),
    button('open-continue', p.person === null ? t('plugins.open.anonymousGo') : t('plugins.open.confirmGo', { name: p.person }), () => run(p, page, target)),
    back(),
  );
}

async function start() {
  const h = handoff;
  if (!h) return end('invalid');
  card('open-loading', t('plugins.open.loading'));
  try {
    if (h.kind === 'code') {
      const s = await request<Session>('POST', `/api/v1/plugins/${h.slug}/session`, { code: h.code }, null);
      token = s.token;
      const page = s.pages.find((x) => x.id === s.page);
      if (!page) return end('missing');
      return confirm({ ...s, person: s.display_name }, page, s.target);
    }
    const s = await request<Public>('GET', publicPath(h.slug, h.page), undefined, h.access);
    token = s.access?.token ?? h.access;
    const page = { ...s.page, id: h.page };
    confirm({ ...s, person: null, pages: [page] }, page);
  } catch (e) {
    const status = e instanceof HttpError ? e.status : -1;
    if (status === 410) return end('expired');
    if (status === 401) return end(h.kind === 'anonymous' && h.access === null ? 'missing' : 'expired');
    if (status === 403 || status === 404) return end('missing');
    // Der Code ist dann noch nicht verbraucht
    card('open-failed', t('plugins.open.failedTitle'), el('p', {}, t('plugins.open.failed')), button('open-retry', t('plugins.open.retry'), () => void start()), back());
  }
}

/** Farben und Begriffe des Vereins; ohne Antwort gelten die Vorgaben. */
async function dress() {
  try {
    club = parseManifest(await request('GET', MANIFEST_PATH, undefined, null), '9999.0.0');
  } catch {
    club = null;
  }
  const os = matchMedia('(prefers-color-scheme: dark)').matches;
  theme = buildTheme(club?.theme ?? DEFAULT_COLORS, club ? resolveDark(club.theme, 'club', os) : os);
  const vars = { bg: theme.bg, surface: theme.surface, text: theme.text, muted: theme.muted, border: theme.border, primary: theme.primary, 'on-primary': theme.onPrimary, danger: theme.danger };
  for (const [k, v] of Object.entries(vars)) document.documentElement.style.setProperty(`--${k}`, v);
  document.documentElement.style.colorScheme = theme.dark ? 'dark' : 'light';
}

handoff = parsePluginHandoff(location.hash);
// Vor jeder Anfrage: Der Code soll weder in der Adresszeile noch im Verlauf stehen. Ein öffentlicher Link darf bleiben,
// er lässt sich neu laden und weitergeben.
if (handoff && !fromApp()) history.replaceState(null, '', anonymousPluginUrl(location.origin, handoff.slug, handoff.page));
else history.replaceState(null, '', location.pathname);
// Öffnet die App ein zweites Plugin im selben Tab, ändert sich nur das Fragment
addEventListener('hashchange', () => location.reload());
void dress().then(start);
