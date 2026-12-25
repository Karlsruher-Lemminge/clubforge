/**
 * Verwaltung (SPEC.md § 3.14, SPEC-plattform § 4.2/4.3): Übersicht für Vereins-Admins. Einstellungen des Vereins sind
 * Daten, keine Programmversion: Was hier steht, gilt sofort auf allen Geräten.
 *
 * Aufbau nach dem Entwurf „Startblock“: oben, was wartet (Meldungen, Löschanfragen, Konflikte der Quelle), darunter der
 * Stand der Mitgliederquelle, alle Bereiche als Kacheln und die letzten Einträge im Protokoll.
 */
import { dateLocale, fmtDay, fmtTime, needsSettings, type PluginOverview, sourceStatus, type SourceState } from '@clubforge/core';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';

import { useModule } from '../../src/club-config';
import { useCalm } from '../../src/display';
import { useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { AdminPage, BigNumber, NAV_MIN_WIDTH, SingleAdminWarning, useAdminAreas } from '../../src/ui/admin';
import { FAMILY, FS } from '../../src/ui/fonts';
import { ChevronRight, Repeat } from '../../src/ui/icons';
import { Button, Section, Text } from '../../src/ui/kit';
import { ACTION_RADIUS, CARD_RADIUS, focusRing, RADIUS, useTheme } from '../../src/ui/theme';

interface AuditEntry {
  id: string;
  at: string;
  actor_name: string | null;
  action: string;
}

export default function AdminHome() {
  const t = useTheme();
  // „Minimalistisch“: Zahlen und Symbole in Textfarbe, die Vereinsfarbe bleibt der Hauptaktion
  const calm = useCalm();
  const icon = calm ? t.muted : t.text;
  const wide = useWindowDimensions().width >= NAV_MIN_WIDTH;
  const { t: tr, locale } = useI18n();
  const go = (path: string) => () => router.push(path as never);
  const { auth } = useSession();
  // Zahl der Vereins-Admins, Stand der Mitgliederquelle und offene Aufgaben nur online; bei jedem Öffnen neu, damit
  // Änderungen auf den Unterseiten sofort wirken. Was nicht lädt (offline, kein Recht), fehlt still.
  const [activeAdmins, setActiveAdmins] = useState<number | null>(null);
  const [source, setSource] = useState<SourceState | null>(null);
  const [openDeletions, setOpenDeletions] = useState<number | null>(null);
  const [openReports, setOpenReports] = useState<number | null>(null);
  const integrations = useModule('integrations');
  const [incomplete, setIncomplete] = useState(0);
  const [log, setLog] = useState<AuditEntry[] | null>(null);
  const areas = useAdminAreas(openDeletions);
  useFocusEffect(
    useCallback(() => {
      void auth
        .apiGet<{ active_admins: number }>('/api/v1/admin/members?limit=1')
        .then((r) => setActiveAdmins(r.active_admins))
        .catch(() => undefined);
      void auth
        .apiGet<SourceState>('/api/v1/admin/member-source')
        .then(setSource)
        .catch(() => undefined);
      void auth
        .apiGet<{ requests: unknown[] }>('/api/v1/admin/deletion-requests?status=open')
        .then((r) => setOpenDeletions(r.requests.length))
        .catch(() => undefined);
      void auth
        .apiGet<{ reports: unknown[] }>('/api/v1/reports?status=pending')
        .then((r) => setOpenReports(r.reports.length))
        .catch(() => undefined);
      if (integrations)
        void auth
          .apiGet<PluginOverview>('/api/v1/admin/plugins')
          .then((r) => setIncomplete(r.plugins.filter(needsSettings).length))
          .catch(() => undefined);
      void auth
        .apiGet<{ entries: AuditEntry[] }>('/api/v1/admin/audit?limit=4')
        .then((r) => setLog(r.entries))
        .catch(() => undefined);
    }, [auth, integrations]),
  );

  const stats = [
    openReports === null ? null : { key: 'reports', n: openReports, label: tr('admin.home.stat.reports', { count: openReports }), href: '/admin/meldungen', signal: true },
    openDeletions === null ? null : { key: 'deletions', n: openDeletions, label: tr('admin.home.stat.deletions', { count: openDeletions }), href: '/admin/loeschanfragen', signal: true },
    source && source.kind !== 'none'
      ? { key: 'conflicts', n: source.open_conflicts, label: tr('admin.home.stat.conflicts', { count: source.open_conflicts }), href: '/admin/mitgliederquelle', signal: false }
      : null,
    // Nur, wenn etwas fehlt: Die meisten Vereine haben keine Plugins
    integrations && incomplete ? { key: 'plugins', n: incomplete, label: tr('admin.home.stat.plugins', { count: incomplete }), href: '/admin/plugins', signal: true } : null,
  ].filter((s) => s !== null);
  const dl = dateLocale(locale);

  return (
    <AdminPage testID="admin-home" title={tr('nav.admin')} subtitle={tr('admin.home.subtitle')}>
      <SingleAdminWarning activeAdmins={activeAdmins} />

      {stats.length ? (
        <Section title={tr('admin.home.waiting')} testID="admin-waiting">
          <View style={calm ? { borderTopWidth: 1, borderTopColor: t.divider } : { flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
            {stats.map((s) => (
              <Pressable
                key={s.key}
                testID={`admin-stat-${s.key}`}
                onPress={go(s.href)}
                accessibilityRole="button"
                accessibilityLabel={`${s.n} ${s.label}`}
                style={(st) => [
                  calm
                    ? styles.calmRow
                    : { flexGrow: 1, flexBasis: 180, gap: 4, padding: 16, borderRadius: CARD_RADIUS, backgroundColor: t.surface, borderWidth: 1, borderColor: t.divider },
                  calm && { borderBottomColor: t.divider },
                  { opacity: st.pressed ? 0.8 : 1 },
                  (st as { focused?: boolean }).focused ? focusRing(t) : null,
                ]}
              >
                {calm ? (
                  // „Minimalistisch“: Zahl und Text in einer Zeile wie im Profil-Menü
                  <>
                    <Text style={{ minWidth: 44, fontFamily: FAMILY.display, fontSize: FS.xxl, lineHeight: 34, color: s.n === 0 ? t.muted : t.text, fontVariant: ['tabular-nums'] }}>{s.n}</Text>
                    <Text style={{ flex: 1, fontSize: FS.md + 1, fontWeight: '700', color: t.text }}>{s.label}</Text>
                    <ChevronRight size={18} color={t.muted} strokeWidth={2.2} />
                  </>
                ) : (
                  <>
                    <BigNumber value={s.n} color={s.n === 0 ? t.muted : s.signal ? t.signal : t.text} />
                    <Text style={{ fontSize: FS.md + 1, fontWeight: '700', color: t.text }}>{s.label}</Text>
                  </>
                )}
              </Pressable>
            ))}
          </View>
        </Section>
      ) : null}

      <Pressable
        testID="admin-source"
        onPress={go('/admin/mitgliederquelle')}
        accessibilityRole="button"
        style={(st) => [
          { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 16, paddingVertical: 16, paddingHorizontal: 18, borderRadius: CARD_RADIUS, backgroundColor: t.surface, opacity: st.pressed ? 0.8 : 1 },
          calm && { backgroundColor: 'transparent', paddingHorizontal: 0, borderRadius: 0, borderTopWidth: 1, borderBottomWidth: 1, borderColor: t.divider },
          (st as { focused?: boolean }).focused ? focusRing(t) : null,
        ]}
      >
        <View style={{ width: calm ? 24 : 44, height: 44, borderRadius: RADIUS, backgroundColor: calm ? 'transparent' : t.chip, alignItems: 'center', justifyContent: 'center' }}>
          <Repeat size={22} color={icon} strokeWidth={2} />
        </View>
        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 260, gap: 2 }}>
          <Text style={{ fontSize: FS.lg, fontWeight: '700', color: t.text }}>{tr('admin.home.source')}</Text>
          <Text style={{ fontSize: FS.md, color: t.muted }}>{source ? sourceStatus(source, locale) : tr('admin.home.sourceSub')}</Text>
        </View>
        <View style={{ minHeight: 44, paddingHorizontal: 16, borderRadius: ACTION_RADIUS, justifyContent: 'center', backgroundColor: source?.open_conflicts && !calm ? t.primary : 'transparent', borderWidth: 1, borderColor: source?.open_conflicts && !calm ? t.primary : t.border }}>
          <Text style={{ fontSize: FS.md, fontWeight: '700', color: source?.open_conflicts && !calm ? t.onPrimary : t.text }}>
            {source?.open_conflicts ? tr('admin.home.sourceConflictsOpen') : tr('admin.home.sourceOpen')}
          </Text>
        </View>
      </Pressable>

      {/* „Minimalistisch“ mit Seitenleiste: die Bereiche stehen dort schon, hier nur, was wartet */}
      {calm && wide ? null : (
      <Section title={tr('admin.home.all')} testID="admin-areas">
        <View style={{ gap: 18 }}>
          {areas.map((g) => (
            <View key={g.title} style={{ gap: 10 }}>
              <Text accessibilityRole="header" style={{ fontSize: FS.md - 1, fontWeight: '700', color: t.muted }}>
                {g.title}
              </Text>
              <View style={calm ? { borderTopWidth: 1, borderTopColor: t.divider } : { flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                {g.items.map((i) => (
                  <Pressable
                    key={i.testID}
                    testID={i.testID}
                    onPress={go(i.href)}
                    accessibilityRole="button"
                    style={(st) => [
                      calm
                        ? [styles.calmRow, { alignItems: 'flex-start', borderBottomColor: t.divider }]
                        : { flexGrow: 1, flexBasis: 260, minHeight: 72, flexDirection: 'row', gap: 12, alignItems: 'flex-start', paddingVertical: 14, paddingHorizontal: 16, borderRadius: CARD_RADIUS, borderWidth: 1, borderColor: t.divider },
                      { opacity: st.pressed ? 0.8 : 1 },
                      (st as { focused?: boolean }).focused ? focusRing(t) : null,
                    ]}
                  >
                    <i.icon size={20} color={icon} strokeWidth={2} />
                    <View style={{ flex: 1, gap: 3 }}>
                      <Text style={{ fontSize: FS.md + 1, fontWeight: '700', color: t.text }}>{i.label}</Text>
                      <Text style={{ fontSize: FS.sm, color: t.muted, lineHeight: 19 }}>{i.help}</Text>
                    </View>
                    {calm ? (
                      <View style={{ alignSelf: 'center' }}>
                        <ChevronRight size={18} color={t.muted} strokeWidth={2.2} />
                      </View>
                    ) : null}
                  </Pressable>
                ))}
              </View>
            </View>
          ))}
        </View>
      </Section>
      )}

      {log?.length ? (
        <Section
          title={tr('admin.home.recent')}
          testID="admin-recent"
          action={<Button kind="ghost" label={tr('admin.home.recentAll')} onPress={go('/admin/protokoll')} />}
        >
          <View style={{ borderTopWidth: 1, borderTopColor: t.divider }}>
            {log.map((e) => (
              <View key={e.id} style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 16, rowGap: 4, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: t.divider }}>
                <Text style={{ width: 130, fontSize: FS.md, color: t.muted, fontVariant: ['tabular-nums'] }}>
                  {tr('admin.when', { day: fmtDay(e.at, dl), time: fmtTime(e.at, dl) })}
                </Text>
                <Text style={{ width: 130, fontSize: FS.md, fontWeight: '700', color: t.text }} numberOfLines={1}>
                  {e.actor_name ?? tr('admin.system')}
                </Text>
                <Text style={{ flexGrow: 1, flexBasis: 220, fontSize: FS.md, color: t.text }}>{tr(`admin.audit.action.${e.action.replaceAll('.', '_')}`, undefined, e.action)}</Text>
              </View>
            ))}
          </View>
        </Section>
      ) : null}
    </AdminPage>
  );
}

const styles = StyleSheet.create({
  calmRow: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingVertical: 12, borderBottomWidth: 1 },
});
