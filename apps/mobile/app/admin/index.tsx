/**
 * Verwaltung (SPEC.md § 3.14, SPEC-plattform § 4.2/4.3): Übersicht für Vereins-Admins. Einstellungen des Vereins sind
 * Daten, keine Programmversion: Was hier steht, gilt sofort auf allen Geräten.
 *
 * Oben „Zu erledigen“: Meldungen, Konflikte, Löschanfragen und was noch einzurichten ist, in einer Liste. Darunter die
 * Suche, alle Bereiche und die letzten Einträge im Protokoll.
 */
import { dateLocale, fmtWhen, needsSettings, type PluginOverview, type SourceState, sourceStatus } from '@clubforge/core';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { useWindowDimensions, View } from 'react-native';

import { useModule } from '../../src/club-config';
import { useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { type AdminArea, AdminPage, AreaSearch, findAreas, Hint, NAV_MIN_WIDTH, OpenBadge, useAdminAreas, useAdminCounts } from '../../src/ui/admin';
import { FS } from '../../src/ui/fonts';
import { Flag, Folder, History, type IconType, ImageIcon, Mail, Plug, RefreshCw, Shield, Users, UserX } from '../../src/ui/icons';
import { Button, Group, ListRow, SearchToTop, Section, Skeleton, Text, useTextScale } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

/** Antwort von `/admin/setup`: was vor dem Start noch fehlt */
interface Setup {
  second_admin: boolean;
  logo: boolean;
  mail: boolean;
  legal: boolean;
  /** Fehlt auf älteren Servern */
  drive?: boolean;
  config_backup?: boolean;
}
/** Reihenfolge in „Zu erledigen“ und wohin es führt; Mail richtet ein, wer den Server betreibt */
const SETUP: { key: keyof Setup; icon: IconType; href?: string }[] = [
  { key: 'second_admin', icon: Users, href: '/admin/roles/club-admin' },
  { key: 'legal', icon: Shield, href: '/admin/privacy' },
  { key: 'logo', icon: ImageIcon, href: '/admin/club' },
  { key: 'mail', icon: Mail },
  { key: 'drive', icon: Folder, href: '/admin/drive' },
  { key: 'config_backup', icon: History, href: '/admin/config-history' },
];

interface AuditEntry {
  id: string;
  at: string;
  actor_name: string | null;
  action: string;
}

export default function AdminHome() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const dl = dateLocale(locale);
  const go = (path: string) => () => router.push(path as never);
  const { auth } = useSession();
  // Stand der Mitgliederquelle und offene Aufgaben nur online; bei jedem Öffnen neu, damit Änderungen auf den
  // Unterseiten sofort wirken. Was nicht lädt (offline, kein Recht), fehlt still.
  const open = useAdminCounts(true, true);
  const [source, setSource] = useState<SourceState | null>(null);
  const [query, setQuery] = useState('');
  const integrations = useModule('integrations');
  const [incomplete, setIncomplete] = useState(0);
  // `undefined`: noch unterwegs, `null`: nicht zu bekommen
  const [setup, setSetup] = useState<Setup | null | undefined>(undefined);
  const [log, setLog] = useState<AuditEntry[] | null>(null);
  const areas = useAdminAreas(open);
  const single = useTextScale() >= 1.5;
  const wide = useWindowDimensions().width >= NAV_MIN_WIDTH;
  useFocusEffect(
    useCallback(() => {
      void auth
        .apiGet<Setup>('/api/v1/admin/setup')
        .then(setSetup)
        .catch(() => setSetup((s) => s ?? null));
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

  const waiting = [
    { key: 'reports', icon: Flag, n: open.reports, href: '/admin/reports' },
    { key: 'images', icon: ImageIcon, n: open.images, href: '/admin/reports' },
    { key: 'conflicts', icon: RefreshCw, n: open.conflicts, href: '/admin/member-source' },
    { key: 'deletions', icon: UserX, n: open.deletions, href: '/admin/deletion-requests' },
    { key: 'plugins', icon: Plug, n: integrations ? incomplete : 0, href: '/admin/plugins' },
  ].flatMap((s) => (s.n ? [{ ...s, n: s.n }] : []));
  const missing = setup ? SETUP.filter((x) => setup[x.key] === false) : [];
  const loading = !('reports' in open) || setup === undefined;
  // „Nichts zu tun“ nur, wenn wirklich alles geantwortet hat
  const known = !!setup && [open.reports, open.conflicts, open.deletions].every((n) => n !== undefined);
  const found = findAreas(areas, query);

  /** Steht der letzte Abgleich, sagt die Zeile nur, wann; sonst, was mit der Quelle ist. */
  const sourceLine = (s: SourceState) => {
    const last = s.runs.find((r) => !r.dry_run && r.status !== 'queued' && r.status !== 'running');
    return last?.status === 'ok' && s.kind !== 'none' ? tr('admin.home.sourceSynced', { when: fmtWhen(last.finished_at ?? last.created_at, dl) }) : sourceStatus({ ...s, open_conflicts: 0 }, locale);
  };
  const area = (i: AdminArea) => (
    <ListRow
      key={i.testID}
      testID={i.testID}
      icon={i.icon}
      title={i.label}
      subtitle={i.testID === 'admin-quelle' && source ? sourceLine(source) : i.help}
      trailing={i.open ? <OpenBadge count={i.open} /> : undefined}
      onPress={go(i.href)}
    />
  );

  return (
    <AdminPage testID="admin-home" title={tr('nav.admin')} subtitle={tr('admin.home.subtitle')}>
      {loading ? (
        <Skeleton rows={2} />
      ) : waiting.length || missing.length ? (
        <Section title={tr('admin.home.waiting')} testID="admin-waiting">
          <Group>
            {waiting.map((s) => (
              <ListRow
                key={s.key}
                testID={`admin-stat-${s.key}`}
                icon={s.icon}
                title={tr(`admin.home.stat.${s.key}`, { count: s.n })}
                accessibilityLabel={`${s.n} ${tr(`admin.home.stat.${s.key}`, { count: s.n })}`}
                trailing={<OpenBadge count={s.n} />}
                onPress={go(s.href)}
              />
            ))}
            {missing.map((x) => (
              <ListRow key={x.key} testID={`admin-setup-${x.key}`} icon={x.icon} title={tr(`admin.home.setup.${x.key}`)} subtitle={tr(`admin.home.setup.${x.key}_help`)} onPress={x.href ? go(x.href) : undefined} />
            ))}
          </Group>
        </Section>
      ) : known ? (
        <Text testID="admin-nothing" style={{ fontSize: FS.md, color: t.muted }}>{tr('admin.home.nothing')}</Text>
      ) : null}

      <View testID="admin-areas" style={{ gap: 18 }}>
        {/* Breit steht dieselbe Suche schon über dem Menü links */}
        {wide ? null : (
          <SearchToTop hits={query.trim() ? found.map((i) => i.testID).join() : 'all'}>
            {(field) => <AreaSearch testID="admin-search" value={query} onChange={setQuery} onSubmit={() => found[0] && go(found[0].href)()} {...field} />}
          </SearchToTop>
        )}
        {query.trim() ? (
          found.length ? <Group>{found.map(area)}</Group> : <Hint>{tr('admin.nav.none')}</Hint>
        ) : (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', gap: 22 }}>
            {areas.map((g) => (
              <View key={g.key} style={{ flexGrow: 1, flexShrink: 1, flexBasis: single ? '100%' : 310, minWidth: 0 }}>
                <Section title={g.title}>
                  <Group>{g.items.map(area)}</Group>
                </Section>
              </View>
            ))}
          </View>
        )}
      </View>

      {log?.length ? (
        <Section
          title={tr('admin.home.recent')}
          testID="admin-recent"
          action={<Button kind="ghost" label={tr('admin.home.recentAll')} onPress={go('/admin/audit-log')} />}
        >
          <Group>
            {log.map((e) => (
              <ListRow
                key={e.id}
                title={tr(`admin.audit.action.${e.action.replaceAll('.', '_')}`, undefined, e.action)}
                titleStyle={{ fontSize: FS.md, fontWeight: '400' }}
                subtitle={`${e.actor_name ?? tr('admin.system')} · ${fmtWhen(e.at, dl)}`}
              />
            ))}
          </Group>
        </Section>
      ) : null}
    </AdminPage>
  );
}
