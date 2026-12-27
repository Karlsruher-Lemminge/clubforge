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
import { Pressable, View } from 'react-native';

import { useModule } from '../../src/club-config';
import { useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { AdminPage, AreaSearch, BigNumber, findAreas, Hint, OpenBadge, SingleAdminWarning, useAdminAreas, useAdminCounts } from '../../src/ui/admin';
import { FS } from '../../src/ui/fonts';
import { Repeat } from '../../src/ui/icons';
import { Button, Group, Section, Text } from '../../src/ui/kit';
import { ACTION_RADIUS, CARD_RADIUS, focusRing, RADIUS, useTheme } from '../../src/ui/theme';

/** Antwort von `/admin/setup`: was vor dem Start noch fehlt */
interface Setup {
  second_admin: boolean;
  logo: boolean;
  mail: boolean;
  legal: boolean;
}
/** Reihenfolge der Liste „Noch einzurichten“ und wohin sie führt; Mail richtet ein, wer den Server betreibt */
const SETUP: { key: keyof Setup; href?: string }[] = [
  { key: 'second_admin', href: '/admin/mitglieder' },
  { key: 'legal', href: '/admin/datenschutz' },
  { key: 'logo', href: '/admin/verein' },
  { key: 'mail' },
];

interface AuditEntry {
  id: string;
  at: string;
  actor_name: string | null;
  action: string;
}

export default function AdminHome() {
  const t = useTheme();
  const icon = t.text;
  const { t: tr, locale } = useI18n();
  const go = (path: string) => () => router.push(path as never);
  const { auth } = useSession();
  // Zahl der Vereins-Admins, Stand der Mitgliederquelle und offene Aufgaben nur online; bei jedem Öffnen neu, damit
  // Änderungen auf den Unterseiten sofort wirken. Was nicht lädt (offline, kein Recht), fehlt still.
  const open = useAdminCounts(true, true);
  const [activeAdmins, setActiveAdmins] = useState<number | null>(null);
  const [source, setSource] = useState<SourceState | null>(null);
  const { deletions: openDeletions, reports: openReports } = open;
  const [query, setQuery] = useState('');
  const integrations = useModule('integrations');
  const [incomplete, setIncomplete] = useState(0);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [log, setLog] = useState<AuditEntry[] | null>(null);
  const areas = useAdminAreas(open);
  useFocusEffect(
    useCallback(() => {
      void auth
        .apiGet<{ active_admins: number }>('/api/v1/admin/members?limit=1')
        .then((r) => setActiveAdmins(r.active_admins))
        .catch(() => undefined);
      void auth
        .apiGet<Setup>('/api/v1/admin/setup')
        .then(setSetup)
        .catch(() => undefined);
      void auth
        .apiGet<SourceState>('/api/v1/admin/member-source')
        .then(setSource)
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
    openReports === undefined ? null : { key: 'reports', n: openReports, label: tr('admin.home.stat.reports', { count: openReports }), href: '/admin/meldungen', signal: true },
    openDeletions === undefined ? null : { key: 'deletions', n: openDeletions, label: tr('admin.home.stat.deletions', { count: openDeletions }), href: '/admin/loeschanfragen', signal: true },
    source && source.kind !== 'none'
      ? { key: 'conflicts', n: source.open_conflicts, label: tr('admin.home.stat.conflicts', { count: source.open_conflicts }), href: '/admin/mitgliederquelle', signal: false }
      : null,
    // Nur, wenn etwas fehlt: Die meisten Vereine haben keine Plugins
    integrations && incomplete ? { key: 'plugins', n: incomplete, label: tr('admin.home.stat.plugins', { count: incomplete }), href: '/admin/plugins', signal: true } : null,
  ].filter((s) => s !== null);
  const todo = setup ? SETUP.filter((x) => !setup[x.key]) : [];
  const found = findAreas(areas, query);
  const dl = dateLocale(locale);

  return (
    <AdminPage testID="admin-home" title={tr('nav.admin')} subtitle={tr('admin.home.subtitle')}>
      <SingleAdminWarning activeAdmins={activeAdmins} />

      {stats.length ? (
        <Section title={tr('admin.home.waiting')} testID="admin-waiting">
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
            {stats.map((s) => (
              <Pressable
                key={s.key}
                testID={`admin-stat-${s.key}`}
                onPress={go(s.href)}
                accessibilityRole="button"
                accessibilityLabel={`${s.n} ${s.label}`}
                style={(st) => [
                  { flexGrow: 1, flexBasis: 180, gap: 4, padding: 16, borderRadius: CARD_RADIUS, backgroundColor: t.surface, borderWidth: 1, borderColor: t.divider },
                  { opacity: st.pressed ? 0.8 : 1 },
                  (st as { focused?: boolean }).focused ? focusRing(t) : null,
                ]}
              >
                <BigNumber value={s.n} color={s.n === 0 ? t.muted : s.signal ? t.signal : t.text} />
                <Text style={{ fontSize: FS.md + 1, fontWeight: '700', color: t.text }}>{s.label}</Text>
              </Pressable>
            ))}
          </View>
        </Section>
      ) : null}

      {todo.length ? (
        <Section title={tr('admin.home.setup.title')} testID="admin-setup">
          <Group>
            {todo.map((x) => (
              <View key={x.key} testID={`admin-setup-${x.key}`} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 14 }}>
                <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 200, minWidth: 0, gap: 2 }}>
                  <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{tr(`admin.home.setup.${x.key}`)}</Text>
                  <Text style={{ fontSize: FS.sm, color: t.muted, lineHeight: 20 }}>{tr(`admin.home.setup.${x.key}_help`)}</Text>
                </View>
                {x.href ? <Button kind="secondary" label={tr('admin.home.setup.open')} a11yLabel={`${tr('admin.home.setup.open')}: ${tr(`admin.home.setup.${x.key}`)}`} onPress={go(x.href)} /> : null}
              </View>
            ))}
          </Group>
        </Section>
      ) : null}

      <Pressable
        testID="admin-source"
        onPress={go('/admin/mitgliederquelle')}
        accessibilityRole="button"
        style={(st) => [
          { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 16, paddingVertical: 16, paddingHorizontal: 18, borderRadius: CARD_RADIUS, backgroundColor: t.surface, opacity: st.pressed ? 0.8 : 1 },
          (st as { focused?: boolean }).focused ? focusRing(t) : null,
        ]}
      >
        <View style={{ width: 44, height: 44, borderRadius: RADIUS, backgroundColor: t.chip, alignItems: 'center', justifyContent: 'center' }}>
          <Repeat size={22} color={icon} strokeWidth={2} />
        </View>
        {/* minWidth: Hat eine Zeile nur ein Kind mit grow und shrink, rechnet Yoga mit flexBasis 0 und bricht nie um */}
        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 260, minWidth: '60%', gap: 2 }}>
          <Text style={{ fontSize: FS.lg, fontWeight: '700', color: t.text }}>{tr('admin.home.source')}</Text>
          <Text style={{ fontSize: FS.md, color: t.muted }}>{source ? sourceStatus(source, locale) : tr('admin.home.sourceSub')}</Text>
        </View>
        <View style={{ minHeight: 44, paddingHorizontal: 16, borderRadius: ACTION_RADIUS, justifyContent: 'center', backgroundColor: source?.open_conflicts ? t.primary : 'transparent', borderWidth: 1, borderColor: source?.open_conflicts ? t.primary : t.border }}>
          <Text style={{ fontSize: FS.md, fontWeight: '700', color: source?.open_conflicts ? t.onPrimary : t.text }}>
            {source?.open_conflicts ? tr('admin.home.sourceConflictsOpen') : tr('admin.home.sourceOpen')}
          </Text>
        </View>
      </Pressable>

      <Section title={tr('admin.home.all')} testID="admin-areas">
        <View style={{ gap: 18 }}>
          <AreaSearch testID="admin-search" value={query} onChange={setQuery} onSubmit={() => found[0] && go(found[0].href)()} />
          {query.trim() && !found.length ? <Hint>{tr('admin.nav.none')}</Hint> : null}
          {(query.trim() ? [{ key: 'found', title: '', items: found }] : areas).map((g) => (
            <View key={g.key} style={{ gap: 10 }}>
              {g.title ? (
                <Text accessibilityRole="header" style={{ fontSize: FS.md - 1, fontWeight: '700', color: t.muted }}>
                  {g.title}
                </Text>
              ) : null}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                {g.items.map((i) => (
                  <Pressable
                    key={i.testID}
                    testID={i.testID}
                    onPress={go(i.href)}
                    accessibilityRole="button"
                    style={(st) => [
                      { flexGrow: 1, flexBasis: 260, minHeight: 72, flexDirection: 'row', gap: 12, alignItems: 'flex-start', paddingVertical: 14, paddingHorizontal: 16, borderRadius: CARD_RADIUS, borderWidth: 1, borderColor: t.divider },
                      { opacity: st.pressed ? 0.8 : 1 },
                      (st as { focused?: boolean }).focused ? focusRing(t) : null,
                    ]}
                  >
                    <i.icon size={20} color={icon} strokeWidth={2} />
                    <View style={{ flex: 1, gap: 3 }}>
                      <Text style={{ fontSize: FS.md + 1, fontWeight: '700', color: t.text }}>{i.label}</Text>
                      <Text style={{ fontSize: FS.sm, color: t.muted, lineHeight: 19 }}>{i.help}</Text>
                    </View>
                    {i.open ? <OpenBadge count={i.open} /> : null}
                  </Pressable>
                ))}
              </View>
            </View>
          ))}
        </View>
      </Section>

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

