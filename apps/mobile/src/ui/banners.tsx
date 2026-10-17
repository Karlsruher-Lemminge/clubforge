/**
 * Hinweise für alle (F-ADM-10): Wartungsfenster und Systemhinweise als Banner unter der Kopfleiste. Was gilt, entscheidet
 * das Gerät ohne Server (maintenanceState): vorher wegklickbar, während der Wartung deutlich und ohne Fehlermeldungen,
 * danach weg, sobald der Server wieder antwortet. Weggeklickt wird nur lokal (dismissed_banner).
 */
import { activeNotices, dateLocale, fmtDay, fmtTime, localDate, type MaintenanceState, type MaintenanceWindow, maintenanceState } from '@clubforge/core';
import { usePowerSync, useStatus } from '@powersync/react';
import { StyleSheet, View } from 'react-native';

import { useDismissed, useMaintenanceWindows, useNowIso, useSystemNotices } from '../data';
import { useI18n } from '../i18n';
import { FS } from './fonts';
import { Info, TriangleAlert, Wrench, X } from './icons';
import { IconButton, Text } from './kit';
import { useTheme } from './theme';

/** Wartungszustand jetzt; alle 15 s neu bewertet, damit Beginn und Ende ohne Sync-Änderung greifen. */
export function useMaintenance(): MaintenanceState & { now: number } {
  const { data } = useMaintenanceWindows();
  const status = useStatus();
  const now = Date.parse(useNowIso(15_000));
  return { ...maintenanceState(data, now, status.connected), now };
}

/** Ende als Uhrzeit, an einem anderen Tag mit Datum. Gleiche Regel wie `maintenanceText` in core. */
function endLabel(w: MaintenanceWindow, fromIso: string, locale: 'de' | 'en'): string {
  const dl = dateLocale(locale);
  if (localDate(w.ends_at) === localDate(fromIso)) return fmtTime(w.ends_at, dl);
  return `${fmtDay(w.ends_at, dl)}, ${fmtTime(w.ends_at, dl)}`;
}

export function NoticeBanners() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const db = usePowerSync();
  const m = useMaintenance();
  const { data: notices } = useSystemNotices();
  const dismissed = useDismissed();
  const dismiss = (id: string) =>
    void db.execute('INSERT OR REPLACE INTO dismissed_banner (id, dismissed_at) VALUES (?, ?)', [id, new Date().toISOString()]);
  const text = bannerText(m, tr, locale);
  // Vorher wegklickbar; während und nach dem Fenster nicht
  const showMaintenance = text && m.window && !(m.kind === 'upcoming' && dismissed.has(m.window.id));
  const strong = m.kind === 'active' || m.kind === 'overdue';
  const visible = activeNotices(notices, m.now).filter((n) => !dismissed.has(n.id));
  if (!showMaintenance && visible.length === 0) return null;
  return (
    <View>
      {showMaintenance && m.window ? (
        <View
          testID="maintenance-banner"
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          style={[styles.banner, { backgroundColor: strong ? t.navy : t.surface2 }]}
        >
          <Wrench size={18} color={strong ? t.onNavy : t.primary} strokeWidth={1.8} />
          <View style={{ flex: 1, gap: 2 }}>
            <Text testID="maintenance-title" style={{ color: strong ? t.onNavy : t.text, fontSize: FS.sm, fontWeight: '700' }}>
              {text.title}
            </Text>
            {text.detail ? <Text style={{ color: strong ? t.mutedOnNavy : t.muted, fontSize: FS.sm }}>{text.detail}</Text> : null}
          </View>
          {m.kind === 'upcoming' ? (
            <IconButton testID="maintenance-dismiss" icon={X} size={18} label={tr('maintenance.hide')} onPress={() => dismiss(m.window!.id)} />
          ) : null}
        </View>
      ) : null}
      {visible.map((n) => (
        <View key={n.id} testID={`notice-${n.id}`} accessibilityRole="alert" style={[styles.banner, { backgroundColor: t.surface2 }]}>
          {n.level === 'warning' ? <TriangleAlert size={18} color={t.danger} strokeWidth={1.8} /> : <Info size={18} color={t.primary} strokeWidth={1.8} />}
          <Text style={{ color: t.text, fontSize: FS.sm, flex: 1 }}>{n.message}</Text>
          <IconButton testID={`notice-dismiss-${n.id}`} icon={X} size={18} label={tr('maintenance.hide')} onPress={() => dismiss(n.id)} />
        </View>
      ))}
    </View>
  );
}

function bannerText(
  m: MaintenanceState & { now: number },
  tr: ReturnType<typeof useI18n>['t'],
  locale: 'de' | 'en',
): { title: string; detail: string | null } | null {
  const w = m.window;
  if (!w || m.kind === 'none') return null;
  if (m.kind === 'upcoming') {
    const dl = dateLocale(locale);
    return {
      title: tr('maintenance.upcoming', { day: fmtDay(w.starts_at, dl), start: fmtTime(w.starts_at, dl), end: endLabel(w, w.starts_at, locale) }),
      detail: w.message,
    };
  }
  if (m.kind === 'active') {
    return {
      title: tr('maintenance.active', { end: endLabel(w, new Date(m.now).toISOString(), locale) }),
      detail: w.message ?? tr('maintenance.queued'),
    };
  }
  return { title: tr('maintenance.overdue'), detail: tr('maintenance.queued') };
}

const styles = StyleSheet.create({
  banner: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, paddingHorizontal: 16 },
});
