/**
 * Installierbare Web-App (Issue #8): Service Worker für den Offline-Start anmelden (public/sw.js), neue Fassungen
 * erkennen und „Neu laden“ anbieten, die Installation anbieten und den Zähler am App-Symbol setzen.
 * Web Push nutzt denselben Service Worker (push.web.ts).
 */
import { useCallback, useSyncExternalStore } from 'react';

import type { InstallOffer } from './pwa-types';

export type { InstallOffer };

const SW_URL = '/sw.js';
const SHELL_PREFIX = 'cf-shell-';
// Erst nach dem Start anmelden: Das Vorladen der Hülle soll nicht mit dem ersten Sync um die Leitung konkurrieren
const START_DELAY_MS = 3000;

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

let started = false;
let waiting: ServiceWorker | null = null;
let reloadAsked = false;
let deferred: BeforeInstallPromptEvent | null = null;

// Chrome meldet die Installierbarkeit einmal kurz nach dem Laden: früh mithören, die Leiste des Browsers unterdrücken
// und den Knopf unter Profil › Geräte anbieten
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e as BeforeInstallPromptEvent;
    notify();
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    notify();
  });
}

/**
 * Neue Fassung wartet. Lief diese Seite noch nicht aus einer Hülle (erste Anmeldung oder der frühere Worker nur für
 * Push), kam sie schon frisch vom Server: dann ohne Nachfrage übernehmen. Sonst „Neu laden“ anbieten.
 */
async function offer(worker: ServiceWorker) {
  if (!navigator.serviceWorker.controller) return; // erste Installation: übernimmt ohnehin
  const shells = (await caches.keys().catch(() => [] as string[])).filter((k) => k.startsWith(SHELL_PREFIX));
  if (shells.length <= 1) {
    worker.postMessage({ type: 'cf-skip-waiting' });
    return;
  }
  waiting = worker;
  notify();
}

function watch(reg: ServiceWorkerRegistration) {
  const track = (w: ServiceWorker | null) =>
    w?.addEventListener('statechange', () => {
      if (w.state === 'installed') void offer(w);
    });
  if (reg.waiting) void offer(reg.waiting);
  // Der Browser prüft beim Laden der Seite selbst auf eine neue Fassung; sie kann schon vor der Anmeldung laufen
  track(reg.installing);
  reg.addEventListener('updatefound', () => track(reg.installing));
  // Lange offene Fenster (Desktop) prüfen beim Zurückkehren, ob es eine neue Fassung gibt
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void reg.update().catch(() => undefined);
  });
}

/** Einmal beim Start der Web-App; im Entwicklungsserver nicht (dort gibt es keine Hülle, und der Cache stört). */
export function startShell(): void {
  if (started || __DEV__ || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  started = true;
  // Gewechselt wird nur nach „Neu laden“, dann auch in den anderen Fenstern, die die neue Fassung gemeldet haben
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloadAsked || waiting) window.location.reload();
  });
  const run = () =>
    setTimeout(() => {
      navigator.serviceWorker.register(SW_URL).then(watch, () => undefined); // z. B. gesperrter Speicher: ohne Offline-Start
    }, START_DELAY_MS);
  if (document.readyState === 'complete') run();
  else window.addEventListener('load', run, { once: true });
}

/** Neue Fassung bereit: `reload` übernimmt sie und lädt neu. */
export function useShellUpdate(): { ready: boolean; reload: () => void } {
  const ready = useSyncExternalStore(subscribe, () => waiting !== null, () => false);
  const reload = useCallback(() => {
    reloadAsked = true;
    if (!waiting) return window.location.reload();
    waiting.postMessage({ type: 'cf-skip-waiting' });
    // falls der Wechsel ausbleibt (Worker schon ersetzt), trotzdem neu laden
    setTimeout(() => window.location.reload(), 3000);
  }, []);
  return { ready, reload };
}

function standalone(): boolean {
  const mq = (q: string) => typeof window.matchMedia === 'function' && window.matchMedia(q).matches;
  return mq('(display-mode: standalone)') || mq('(display-mode: window-controls-overlay)') || (navigator as { standalone?: boolean }).standalone === true;
}

/** Safari am Mac (nicht iPad, das sich ebenfalls als Macintosh meldet, aber Touch hat). */
function safariMac(): boolean {
  const ua = navigator.userAgent ?? '';
  return /Macintosh/.test(ua) && /Safari\//.test(ua) && !/Chrome|Chromium|CriOS|Edg|Firefox|FxiOS|OPR/.test(ua) && (navigator.maxTouchPoints ?? 0) < 2;
}

function currentOffer(): InstallOffer {
  if (typeof window === 'undefined' || standalone()) return 'none';
  if (deferred) return 'prompt';
  return safariMac() ? 'safari-mac' : 'none';
}

/** Installation anbieten (Profil › Geräte). `install` zeigt den Dialog des Browsers. */
export function useInstallOffer(): { offer: InstallOffer; install: () => Promise<void> } {
  const offer = useSyncExternalStore(subscribe, currentOffer, () => 'none' as const);
  const install = useCallback(async () => {
    const e = deferred;
    if (!e) return;
    await e.prompt();
    await e.userChoice.catch(() => undefined);
    // Das Ereignis gilt nur einmal; lehnt die Person ab, meldet Chrome es später erneut
    deferred = null;
    notify();
  }, []);
  return { offer, install };
}

type BadgeNavigator = Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };

/** Zähler am Symbol der installierten App (Badging API), wo der Browser sie kennt; 0 entfernt ihn. */
export function setAppBadge(count: number): void {
  if (typeof navigator === 'undefined') return;
  const nav = navigator as BadgeNavigator;
  try {
    const done = count > 0 ? nav.setAppBadge?.(count) : nav.clearAppBadge?.();
    void done?.catch(() => undefined);
  } catch {
    // ohne Erlaubnis oder nicht installiert: ohne Zähler
  }
}
