/**
 * Bausteine des Admin-Bereichs (SPEC.md § 3.14): Seitenrahmen nur für Vereins-Admins, Aktionen online mit Rückmeldung,
 * Speichern eines Konfigurationsschlüssels und Hochladen von Logos. Der Server prüft das Recht selbst.
 */
import { type ConfigKey, singleAdminWarning } from '@clubforge/core';
import { type ReactNode, useCallback, useState } from 'react';
import { View } from 'react-native';

import { fetchJson } from '../auth/types';
import { useMarkConfigSent } from '../club-config';
import { useIsClubAdmin } from '../data';
import { useErrorText, useI18n } from '../i18n';
import { runOnline } from '../online';
import { useSession } from '../session';
import { FS } from './fonts';
import { TriangleAlert } from './icons';
import { DetailScreen, EmptyState, Text } from './kit';
import { useTheme } from './theme';

export interface AdminAction {
  busy: boolean;
  error: string | null;
  done: string | null;
  /** Command ausführen; `ok` erscheint als Rückmeldung. Liefert das Ergebnis oder null bei Fehler. */
  run: <T = Record<string, unknown>>(name: string, payload: unknown, ok?: string) => Promise<T | null>;
  /** Beliebiger Aufruf mit derselben Rückmeldung (REST, Upload). */
  wrap: <T>(p: () => Promise<T>, ok?: string) => Promise<T | null>;
  /** Einen Schlüssel der Vereinskonfiguration ersetzen (`config.set`). */
  save: (key: ConfigKey, value: object, ok?: string) => Promise<boolean>;
}

export function useAdminAction(): AdminAction {
  const { auth } = useSession();
  const markSent = useMarkConfigSent();
  const errorText = useErrorText();
  const { t: tr } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const wrap = useCallback(async <T,>(p: () => Promise<T>, ok?: string): Promise<T | null> => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const r = await p();
      if (ok) setDone(ok);
      return r;
    } catch (e) {
      setError(errorText(e));
      return null;
    } finally {
      setBusy(false);
    }
  }, [errorText]);
  const run = useCallback(
    async <T,>(name: string, payload: unknown, ok?: string) => {
      const r = await wrap(() => runOnline<T>(auth, name, payload), ok);
      // Vereinskonfiguration wirkt sofort, nicht erst mit dem Sync: sonst sendet ein zweites schnelles Tippen den alten Stand
      if (r !== null && (name === 'config.set' || name === 'config.unset')) {
        const p = payload as { key: ConfigKey; value?: object };
        // gespeichert wird der vom Server geprüfte Wert; `updated_at` sagt, wann der Sync ihn erreicht hat
        const res = r as { value?: object; updated_at?: string };
        if (name === 'config.set') markSent(p.key, res.value ?? p.value, res.updated_at);
        else markSent(p.key, undefined);
      }
      return r;
    },
    [auth, wrap, markSent],
  );
  const save = useCallback(
    async (key: ConfigKey, value: object, ok?: string) => (await run('config.set', { key, value }, ok ?? tr('admin.saved'))) !== null,
    [run, tr],
  );
  return { busy, error, done, run, wrap, save };
}

/** Rohdaten hochladen (Logo, Favicon); Antwort wie die REST-API. */
export function useUpload() {
  const { auth } = useSession();
  return useCallback(
    async (path: string, body: Blob, type: string) =>
      fetchJson<{ sha256: string; url: string; content_type: string }>(`${auth.apiBase}${path}`, {
        method: 'POST',
        credentials: 'include',
        headers: { ...(await auth.headers()), 'Content-Type': type || 'application/octet-stream' },
        body,
      }),
    [auth],
  );
}

/** Seite im Admin-Bereich: Kopf, Rückmeldung der letzten Aktion und der Inhalt nur für Vereins-Admins. */
export function AdminPage({
  testID,
  title,
  subtitle,
  action,
  children,
}: {
  testID: string;
  title: string;
  subtitle?: string;
  action?: Pick<AdminAction, 'error' | 'done'>;
  children: ReactNode;
}) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const admin = useIsClubAdmin();
  return (
    <DetailScreen testID={testID} title={title} subtitle={subtitle} back="/admin">
      {!admin ? (
        <EmptyState>{tr('admin.adminsOnly')}</EmptyState>
      ) : (
        <View style={{ maxWidth: 820, gap: 20 }}>
          {action?.error ? <Text testID="admin-error" style={{ fontSize: FS.sm, color: t.danger }}>{action.error}</Text> : null}
          {action?.done ? <Text testID="admin-done" style={{ fontSize: FS.sm, color: t.text }}>{action.done}</Text> : null}
          {children}
        </View>
      )}
    </DetailScreen>
  );
}

/** Kleiner Hinweistext unter einem Abschnitt. */
export function Hint({ children, testID }: { children: ReactNode; testID?: string }) {
  const t = useTheme();
  return (
    <Text testID={testID} style={{ fontSize: FS.sm, color: t.muted, lineHeight: 20 }}>
      {children}
    </Text>
  );
}

/** Warnung, wenn nur eine aktive, nicht gesperrte Person den Verein verwaltet (`active_admins` vom Server). */
export function SingleAdminWarning({ activeAdmins }: { activeAdmins: number | null | undefined }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  if (!singleAdminWarning(activeAdmins)) return null;
  return (
    <View
      testID="single-admin-warning"
      accessibilityRole="alert"
      style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10, padding: 12, borderRadius: 12, backgroundColor: t.surface2 }}
    >
      <TriangleAlert size={18} color={t.danger} strokeWidth={1.8} />
      <Text style={{ flex: 1, fontSize: FS.sm, color: t.text, lineHeight: 20 }}>{tr('admin.singleAdmin')}</Text>
    </View>
  );
}
