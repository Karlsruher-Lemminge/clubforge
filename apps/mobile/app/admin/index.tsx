/**
 * Verwaltung (SPEC.md § 3.14, SPEC-plattform § 4.2/4.3): Übersicht für Vereins-Admins. Einstellungen des Vereins sind
 * Daten, keine Programmversion: Was hier steht, gilt sofort auf allen Geräten.
 */
import { dateLocale, fmtDay, fmtTime, type SourceState } from '@clubforge/core';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';

import { useAllTerms, useModule } from '../../src/club-config';
import { useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { AdminPage, SingleAdminWarning } from '../../src/ui/admin';
import { CalendarDays, Contact, FileText, Flag, History, MapPin, Plug, Search, Settings, Trash2, Users, Wrench } from '../../src/ui/icons';
import { Group, ListRow, Section } from '../../src/ui/kit';

function sourceSubtitle(s: SourceState, tr: ReturnType<typeof useI18n>['t'], locale: 'de' | 'en'): string {
  if (s.kind === 'none') return tr('admin.home.sourceNone');
  const parts = [s.kind === 'csv' ? tr('admin.home.sourceCsv') : tr(s.enabled ? 'admin.home.sourceEasyOn' : 'admin.home.sourceEasyOff')];
  const last = s.runs.find((r) => !r.dry_run && r.status !== 'queued' && r.status !== 'running');
  const at = last && (last.finished_at ?? last.created_at);
  if (!last || !at) {
    parts.push(tr('admin.home.sourceNoRun'));
  } else {
    const dl = dateLocale(locale);
    const day = fmtDay(at, dl);
    const time = fmtTime(at, dl);
    parts.push(last.status === 'ok' ? tr('admin.home.sourceWhen', { day, time }) : tr('admin.home.sourceWhenStatus', { day, time, status: tr(`admin.ms.runStatus.${last.status}`) }));
  }
  if (s.open_conflicts) parts.push(tr('admin.home.sourceConflicts', { count: s.open_conflicts }));
  return parts.join(' · ');
}

export default function AdminHome() {
  const { t: tr, locale } = useI18n();
  const terms = useAllTerms();
  const integrations = useModule('integrations');
  const gcal = useModule('gcal');
  const go = (path: string) => () => router.push(path as never);
  const { auth } = useSession();
  // Zahl der Vereins-Admins und Stand der Mitgliederquelle nur online; bei jedem Öffnen neu, damit Änderungen auf den
  // Unterseiten sofort wirken
  const [activeAdmins, setActiveAdmins] = useState<number | null>(null);
  const [source, setSource] = useState<SourceState | null>(null);
  const [openDeletions, setOpenDeletions] = useState<number | null>(null);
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
    }, [auth]),
  );
  return (
    <AdminPage testID="admin-home" title={tr('nav.admin')} subtitle={tr('admin.home.subtitle')}>
      <SingleAdminWarning activeAdmins={activeAdmins} />
      <Section title={tr('admin.home.setup')}>
        <Group>
          <ListRow testID="admin-verein" icon={Settings} title={tr('admin.home.brand')} subtitle={tr('admin.home.brandSub')} onPress={go('/admin/verein')} />
          <ListRow testID="admin-module" icon={Settings} title={tr('admin.home.modules')} subtitle={tr('admin.home.modulesSub')} onPress={go('/admin/module')} />
          <ListRow testID="admin-inhalte" icon={FileText} title={tr('admin.home.content')} subtitle={tr('admin.home.contentSub')} onPress={go('/admin/inhalte')} />
          <ListRow testID="admin-standards" icon={CalendarDays} title={tr('admin.home.defaults')} subtitle={tr('admin.home.defaultsSub', { events: terms.event.other })} onPress={go('/admin/standards')} />
          <ListRow testID="admin-profil" icon={Contact} title={tr('admin.home.profile')} subtitle={tr('admin.home.profileSub')} onPress={go('/admin/profil')} />
        </Group>
      </Section>
      <Section title={tr('admin.home.manage')}>
        <Group>
          <ListRow testID="admin-mitglieder" icon={Users} title={terms.member.other} subtitle={tr('admin.home.membersSub')} onPress={go('/admin/mitglieder')} />
          <ListRow testID="admin-struktur" icon={Users} title={tr('admin.home.structureTitle', { departments: terms.department.other, groups: terms.group.other })} subtitle={tr('admin.home.structureSub')} onPress={go('/admin/struktur')} />
          <ListRow testID="admin-orte" icon={MapPin} title={tr('admin.home.places')} subtitle={tr('admin.home.placesSub', { events: terms.event.other })} onPress={go('/admin/orte')} />
          <ListRow testID="admin-suche" icon={Search} title={tr('nav.search')} subtitle={tr('admin.home.searchSub')} onPress={go('/admin/suche')} />
          <ListRow testID="admin-wartung" icon={Wrench} title={tr('admin.home.maintenance')} subtitle={tr('admin.home.maintenanceSub')} onPress={go('/admin/wartung')} />
          <ListRow testID="admin-meldungen" icon={Flag} title={tr('admin.home.reports')} subtitle={tr('admin.home.reportsSub')} onPress={go('/admin/meldungen')} />
          <ListRow
            testID="admin-deletions"
            icon={Trash2}
            title={tr('admin.home.deletions')}
            subtitle={openDeletions ? tr('admin.home.deletionsOpen', { count: openDeletions }) : tr('admin.home.deletionsSub')}
            onPress={go('/admin/loeschanfragen')}
          />
          <ListRow testID="admin-audit" icon={History} title={tr('admin.home.audit')} subtitle={tr('admin.home.auditSub')} onPress={go('/admin/protokoll')} />
          {integrations ? (
            <ListRow testID="admin-integrations" icon={Plug} title={tr('admin.home.integrations')} subtitle={tr('admin.home.integrationsSub')} onPress={go('/admin/integrationen')} />
          ) : null}
          {gcal ? (
            <ListRow testID="admin-gcal" icon={CalendarDays} title={tr('admin.home.gcal')} subtitle={tr('admin.home.gcalSub', { events: terms.event.other })} onPress={go('/admin/google-kalender')} />
          ) : null}
        </Group>
      </Section>
      <Section title={tr('admin.home.source')}>
        <Group>
          <ListRow
            testID="admin-source"
            icon={Users}
            title={tr('admin.home.source')}
            subtitle={source ? sourceSubtitle(source, tr, locale) : tr('admin.home.sourceSub')}
            onPress={go('/admin/mitgliederquelle')}
          />
        </Group>
      </Section>
    </AdminPage>
  );
}
