/**
 * Anbindung des Protokolls an die App (Entwurf Diagnose § 3.2): Fehler, die niemand abfängt, Vorder- und Hintergrund,
 * Zustand des Syncs; dazu das Sammeln der Angaben für „Fehler melden“. Was ins Protokoll darf, entscheidet core.
 */
import { browserName, buildReport, type ClubManifest, diag, errorType, logOwner, orNull, type ProblemReport, uuid7 } from '@clubforge/core';
import type { AbstractPowerSyncDatabase } from '@powersync/common';
import { AppState, Platform } from 'react-native';

import { osVersion } from './auth/client-info';
import { APP_BUILD, APP_VERSION, DESKTOP } from './config';
import { diagStore } from './diag-store';
import { activeLocale } from './locale-active';

/** Wie die Anmeldung die Plattform nennt; am Desktop das System. */
export function platformName(): string {
  if (!DESKTOP) return Platform.OS;
  return /Windows/.test(navigator.userAgent) ? 'windows' : /Mac/.test(navigator.userAgent) ? 'macos' : 'linux';
}

function osName(): string | null {
  if (Platform.OS === 'web') return DESKTOP ? null : browserName(navigator.userAgent);
  const major = osVersion();
  return major ? `${Platform.OS === 'ios' ? 'iOS' : 'Android'} ${major}` : null;
}

interface NativeGlobals {
  ErrorUtils?: { getGlobalHandler(): (e: unknown, fatal?: boolean) => void; setGlobalHandler(h: (e: unknown, fatal?: boolean) => void): void };
  HermesInternal?: { enablePromiseRejectionTracker?(o: { allRejections: boolean; onUnhandled(id: number, e: unknown): void }): void };
}

let started = false;

export function startDiagnostics(): void {
  if (started) return;
  if (Platform.OS === 'web' && typeof window === 'undefined') return; // statischer Export
  started = true;
  diag.attach(diagStore);
  diag.log('app.start', { platform: platformName() });
  if (Platform.OS === 'web') {
    // Ohne Fehlerobjekt (fremdes Skript, ResizeObserver) gibt es nichts, was bei der Suche hilft
    window.addEventListener('error', (e) => e.error && diag.crash('uncaught', e.error));
    window.addEventListener('unhandledrejection', (e) => diag.log('app.unhandled', { error: errorType(e.reason) }));
    document.addEventListener('securitypolicyviolation', (e) => diag.log('app.csp', { directive: e.effectiveDirective }));
    window.addEventListener('pagehide', () => diag.flush());
  } else {
    const g = globalThis as NativeGlobals;
    const previous = g.ErrorUtils?.getGlobalHandler();
    g.ErrorUtils?.setGlobalHandler((e, fatal) => {
      diag.crash(fatal ? 'fatal' : 'uncaught', e);
      previous?.(e, fatal);
    });
    // Im Entwicklungsbuild verfolgt React Native Ablehnungen selbst und zeigt sie an
    if (!__DEV__) g.HermesInternal?.enablePromiseRejectionTracker?.({ allRejections: true, onUnhandled: (_id, e) => diag.log('app.unhandled', { error: errorType(e) }) });
  }
  AppState.addEventListener('change', (s) => {
    if (s === 'active') diag.log('app.foreground');
    else if (s === 'background') {
      diag.log('app.background');
      diag.flush();
    }
  });
}

/** Wechsel des Sync-Zustands; Fehler nur beim Auftreten, nicht bei jeder Statusmeldung. */
export function watchSync(db: AbstractPowerSyncDatabase): void {
  let last = { connected: false, first: !!db.currentStatus.hasSynced, down: null as string | null, up: null as string | null };
  db.registerListener({
    statusChanged(s) {
      const next = {
        connected: s.connected,
        first: last.first || !!s.hasSynced,
        down: s.downloadError ? errorType(s.downloadError) : null,
        up: s.uploadError ? errorType(s.uploadError) : null,
      };
      if (next.connected !== last.connected) diag.log(next.connected ? 'sync.connected' : 'sync.disconnected');
      if (next.first && !last.first) diag.log('sync.first_done');
      if (next.down && next.down !== last.down) diag.log('sync.download_error', { error: next.down });
      if (next.up && next.up !== last.up) diag.log('sync.upload_error', { error: next.up });
      last = next;
    },
  });
}

/** Stand der App für einen Bericht. Ohne Sitzung (Verein verbinden, Absturz beim Start) fehlen Server und Sync. */
export async function collectReport(session: { db: AbstractPowerSyncDatabase | null; host: string; me: string; manifest: ClubManifest | null } | null): Promise<ProblemReport> {
  const db = session?.db;
  const status = db?.currentStatus;
  const all = <T,>(sql: string): Promise<T[] | null> => (db ? orNull(() => db.getAll<T>(sql), 3000) : Promise.resolve(null));
  const [pending, failed] = await Promise.all([
    all<{ name: string; created_at: string }>('SELECT name, created_at FROM pending_command WHERE settled IS NULL ORDER BY created_at, id'),
    all<{ name: string; code: string | null; created_at: string }>('SELECT name, code, created_at FROM command_result WHERE ok = 0 ORDER BY created_at DESC LIMIT 10'),
  ]);
  const m = session?.manifest;
  // Während eines Wechsels gehört das Protokoll schon der nächsten Person
  const mine = !session || diag.ownedBy(logOwner(session.host, session.me));
  return buildReport({
    id: uuid7(),
    member_id: session?.me,
    app: { version: APP_VERSION, build: APP_BUILD, platform: platformName(), os: osName(), locale: activeLocale() },
    server: m ? { version: m.server_version, modules: m.modules } : null,
    sync: status
      ? {
          connected: status.connected,
          first_sync_done: !!status.hasSynced,
          last_synced_at: status.lastSyncedAt,
          download_error: status.downloadError ? errorType(status.downloadError) : null,
          upload_error: status.uploadError ? errorType(status.uploadError) : null,
          pending,
          failed,
        }
      : null,
    crash: mine ? diag.lastCrash() : null,
    log: mine ? diag.lines() : [],
    now: Date.now(),
  });
}
