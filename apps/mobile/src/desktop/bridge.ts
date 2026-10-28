/**
 * Brücke zur Tauri-Hülle der Desktop-App (apps/desktop, SPEC-desktop § 2.2). Nur die `.desktop.ts`-Module importieren
 * diese Datei; im Web- und App-Build kommt sie nicht vor.
 */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrent, onOpenUrl } from '@tauri-apps/plugin-deep-link';

/** Schlüsselbund des Systems (macOS Keychain, Windows Anmeldeinformationsverwaltung). */
export const secrets = {
  get: (key: string) => invoke<string | null>('secret_get', { key }),
  set: (key: string, value: string) => invoke<void>('secret_set', { key, value }),
  delete: (key: string) => invoke<void>('secret_delete', { key }).catch(() => undefined),
};

export interface PushRegistration {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/** Push über das Gateway: Die Hülle hält die Verbindung, entschlüsselt und zeigt die Mitteilung (auch bei verstecktem Fenster). */
export const pushBridge = {
  register: (host: string, clubName: string, gateway: string, vapidKey: string) =>
    invoke<PushRegistration>('push_register', { host, clubName, gateway, vapidKey }),
  unregister: (host: string) => invoke<string | null>('push_unregister', { host }),
  endpoint: (host: string) => invoke<string | null>('push_endpoint', { host }),
};

export const setBadge = (count: number) => invoke<void>('set_badge', { count }).catch(() => undefined);

/** Klick auf eine Mitteilung: Verein und Ziel-Pfad. */
export interface OpenRequest {
  host: string;
  url: string;
}

export function onNotificationOpen(fn: (req: OpenRequest) => void): () => void {
  let stop: (() => void) | null = null;
  let cancelled = false;
  void listen<OpenRequest>('cf-open', (e) => fn(e.payload)).then((un) => {
    if (cancelled) un();
    else stop = un;
  });
  return () => {
    cancelled = true;
    stop?.();
  };
}

/** Das Gateway kennt das Gerät nicht mehr (Hülle hat Gerät und Endpunkte vergessen): diese Vereine neu anmelden. */
export function onPushLost(fn: (hosts: string[]) => void): () => void {
  let stop: (() => void) | null = null;
  let cancelled = false;
  void listen<{ hosts: string[] }>('cf-push-lost', (e) => fn(e.payload.hosts)).then((un) => {
    if (cancelled) un();
    else stop = un;
  });
  return () => {
    cancelled = true;
    stop?.();
  };
}

// Deep Links (`org.clubforge.app:…`): einmal vom Plugin abholen und an alle Interessenten verteilen. Kommt einer, bevor
// jemand zuhört (Start über einen Link), wartet er, bis sich der erste meldet.
const linkListeners = new Set<(url: string) => void>();
const early: string[] = [];
let linksStarted = false;

function dispatch(url: string) {
  if (!linkListeners.size) early.push(url);
  else linkListeners.forEach((l) => l(url));
}

export function onDeepLink(fn: (url: string) => void): () => void {
  if (!linksStarted) {
    linksStarted = true;
    void getCurrent()
      .then((urls) => urls?.forEach(dispatch))
      .catch(() => undefined);
    void onOpenUrl((urls) => urls.forEach(dispatch)).catch(() => undefined);
  }
  linkListeners.add(fn);
  early.splice(0).forEach(fn);
  return () => void linkListeners.delete(fn);
}

// Log der Hülle (tauri-plugin-log, Datei im Log-Ordner der App): Fehler der Oberfläche landen dort, damit sich Probleme
// am Desktop ohne Entwicklerwerkzeuge nachvollziehen lassen. Stufen wie im Plugin: 3 Info, 4 Warnung, 5 Fehler.
export function log(level: 3 | 4 | 5, message: string): void {
  void invoke('plugin:log|log', { level, message: message.slice(0, 2000) }).catch(() => undefined);
}

let consoleForwarded = false;

export function forwardErrorsToLog(): void {
  if (consoleForwarded || typeof window === 'undefined') return;
  consoleForwarded = true;
  const text = (args: unknown[]) => args.map((a) => (a instanceof Error ? `${a.message}\n${a.stack ?? ''}` : typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
  for (const [name, level] of [['warn', 4], ['error', 5]] as const) {
    const orig = console[name].bind(console);
    console[name] = (...args: unknown[]) => {
      orig(...args);
      try {
        log(level, text(args));
      } catch {
        /* nie am Loggen scheitern */
      }
    };
  }
  window.addEventListener('error', (e) => log(5, `${e.message} (${e.filename}:${e.lineno})`));
  window.addEventListener('unhandledrejection', (e) => log(5, `unhandledrejection: ${text([e.reason])}`));
  document.addEventListener('securitypolicyviolation', (e) => log(5, `CSP: ${e.violatedDirective} ${e.blockedURI}`));
}

