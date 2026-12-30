/**
 * Installierbare Web-App (Issue #8): Service Worker für den Offline-Start anmelden (public/sw.js), neue Fassungen
 * erkennen und anbieten (ui/app-update.tsx) oder still übernehmen, die Installation anbieten und den Zähler am App-Symbol setzen.
 * Web Push nutzt denselben Service Worker (push.web.ts).
 */
import { AWAY_MS, maySwitchSilently } from '@clubforge/core';
import { useCallback, useSyncExternalStore } from 'react';

import type { InstallOffer } from './pwa-types';
import { hasDrafts } from './ui/back';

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

// ---------------------------------------------------------------- Stiller Wechsel (Regeln: core app-update.ts)

const SWITCHED = 'cf-update-switched';
const ASK_MS = 1500; // verdeckte Fenster antworten gedrosselt, höchstens einmal je Sekunde
const holds = new Set<string>();
let openedAt = Date.now();
let touchedAt: number | null = null;
let hiddenAt: number | null = null;
let checking = false;

/** Solange gesetzt, wechselt die App nicht von selbst (Ungesendetes, laufendes Hochladen). */
export function holdUpdate(why: string, on: boolean): void {
  if (on) holds.add(why);
  else holds.delete(why);
}

/** Etwas ginge beim Neuladen verloren: Entwurf, offenes Blatt oder Plugin, Text im Chat, laufendes Video */
function busy(): boolean {
  if (holds.size || hasDrafts() || document.querySelector('[aria-modal="true"], iframe')) return true;
  if (Array.from(document.querySelectorAll('textarea')).some((x) => x.value.trim() !== '')) return true;
  const field = document.activeElement;
  if (field instanceof HTMLInputElement && field.value !== '') return true;
  return Array.from(document.querySelectorAll<HTMLMediaElement>('video, audio')).some((m) => !m.paused && !m.ended);
}

function switchedAt(): number | null {
  try {
    return Number(window.sessionStorage.getItem(SWITCHED)) || null;
  } catch {
    return Date.now(); // ohne Speicher kein Schutz vor einer Schleife: dann nur auf Tippen
  }
}

const allowed = () => maySwitchSilently({ now: Date.now(), openedAt, touched: touchedAt !== null, hiddenAt, switchedAt: switchedAt() }) && !busy();

/** Der Wechsel lädt alle Fenster neu: eines, in dem gerade jemand arbeitet, hält ihn auf. */
const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('cf-update');
channel?.addEventListener('message', (e) => {
  if (e.data === 'ask' && (busy() || document.visibilityState === 'visible')) channel.postMessage('busy');
});

async function othersBusy(): Promise<boolean> {
  if (!channel) return false;
  return new Promise((resolve) => {
    const done = (v: boolean) => {
      channel.removeEventListener('message', hear);
      clearTimeout(timer);
      resolve(v);
    };
    const hear = (e: MessageEvent) => e.data === 'busy' && done(true);
    const timer = setTimeout(() => done(false), ASK_MS);
    channel.addEventListener('message', hear);
    channel.postMessage('ask');
  });
}

async function maybeSwitch() {
  if (!waiting || reloadAsked || checking || !allowed()) return;
  checking = true;
  const held = await othersBusy();
  checking = false;
  if (held || !waiting || reloadAsked || !allowed()) return;
  try {
    window.sessionStorage.setItem(SWITCHED, String(Date.now()));
  } catch {
    return;
  }
  switchNow();
}

function switchNow() {
  reloadAsked = true;
  if (!waiting) return window.location.reload();
  waiting.postMessage({ type: 'cf-skip-waiting' });
  // falls der Wechsel ausbleibt (Worker schon ersetzt), trotzdem neu laden
  setTimeout(() => window.location.reload(), 3000);
}

function watchUse() {
  const touch = () => {
    touchedAt = Date.now();
  };
  for (const e of ['pointerdown', 'keydown', 'wheel', 'touchstart']) window.addEventListener(e, touch, { capture: true, passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      hiddenAt = Date.now();
      setTimeout(() => void maybeSwitch(), AWAY_MS + 1000);
      return;
    }
    // Das iPhone hält Zeitgeber im Hintergrund an: Die Pause zählt deshalb auch beim Zurückkehren
    if (hiddenAt !== null && Date.now() - hiddenAt >= AWAY_MS) {
      openedAt = Date.now();
      touchedAt = null;
    }
    hiddenAt = null;
    void maybeSwitch();
  });
}

/**
 * Neue Fassung wartet. Lief diese Seite noch nicht aus einer Hülle (erste Anmeldung oder der frühere Worker nur für
 * Push), kam sie schon frisch vom Server: dann ohne Nachfrage übernehmen. Sonst anbieten.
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
  void maybeSwitch();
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
  watchUse();
  // Hat ein Fenster gewechselt, folgen die anderen; wer dort gerade etwas eingibt, behält die Karte und lädt selbst neu
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloadAsked || (waiting && !busy())) window.location.reload();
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
  return { ready, reload: switchNow };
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
