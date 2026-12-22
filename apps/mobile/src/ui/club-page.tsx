/**
 * „Verein“ (Entwurf Startseite § 3): am Handy und Tablet der Weg zu Gruppen, Mitgliedern, Neuigkeiten, Apps, Vereinsseiten
 * und Verwaltung. Die eigenen Gruppen stehen vorn, damit sie einen Tipp entfernt bleiben. Am Desktop listet die
 * Seitenleiste dieselben Ziele; die Seite bleibt dort über ihre Adresse erreichbar.
 */
import { CLUB_BLOCKS, type ClubBlock, fmtTerms, layoutBlocks } from '@clubforge/core';
import { router } from 'expo-router';
import { Fragment, type ReactNode } from 'react';
import { View } from 'react-native';

import { useAllTerms, useModules } from '../club-config';
import { useTerms } from '../clubs/branding';
import { useIsClubAdmin, useMyRudel } from '../data';
import { useCalm } from '../display';
import { useI18n } from '../i18n';
import { ClubLinks } from './club-links';
import { ExtCards, ExtMenu, useHasApps } from './extensions';
import { CalendarDays, Contact, Flag, Newspaper, Plug, Settings, Trash2, Users, Wrench } from './icons';
import { Avatar, Group, ListRow, Screen, ScreenHeader, Section } from './kit';
import { useWidthClass } from './layout';
import { MenuRow, MenuSection } from './profile-kit';

export function ClubPage() {
  const { t: tr } = useI18n();
  const g = useTerms();
  const terms = useAllTerms();
  const modules = useModules();
  const admin = useIsClubAdmin();
  const apps = useHasApps();
  // Am Desktop trägt die Seitenleiste die Kennungen `nav-*`
  const side = useWidthClass() === 'desktop';
  const nav = (id: string) => (side ? undefined : id);
  const blocks: Record<ClubBlock, ReactNode> = {
    groups: <MyGroups navId={nav('nav-rudel')} />,
    members: modules.directory ? (
      <Group>
        <ListRow testID={nav('nav-verzeichnis')} icon={Contact} title={terms.member.other} subtitle={tr('home.club.members', { members: terms.member.other })} onPress={() => router.navigate('/verzeichnis')} />
      </Group>
    ) : null,
    news: modules.news ? (
      <Group>
        <ListRow testID="club-news" icon={Newspaper} title={tr('home.club.news')} subtitle={fmtTerms(tr('home.club.newsHint'), g)} onPress={() => router.navigate('/neuigkeiten')} />
      </Group>
    ) : null,
    apps:
      modules.integrations && apps ? (
        <Section testID="club-apps" title={tr('home.apps.title')}>
          <ExtMenu />
          <ExtCards />
        </Section>
      ) : null,
    pages: <ClubLinks variant="profile" />,
    admin: admin ? <AdminEntries /> : null,
  };
  return (
    <Screen testID="club-page" remember="verein">
      <ScreenHeader title={tr('nav.club')} />
      <View style={{ gap: 20, maxWidth: 720, width: '100%' }}>
        {layoutBlocks(CLUB_BLOCKS).map((id) => (
          <Fragment key={id}>{blocks[id]}</Fragment>
        ))}
      </View>
    </Screen>
  );
}

/** Eigene Gruppen ohne ausgeblendete und archivierte, darunter der Weg zu allen. */
function MyGroups({ navId }: { navId: string | undefined }) {
  const { t: tr } = useI18n();
  const g = useTerms();
  const M = useAllTerms().member;
  const mine = useMyRudel();
  const rows = mine.data.filter((r) => !r.hidden && !r.archived_at);
  return (
    <Section testID="club-groups" title={tr('home.club.mine', { groups: g.other })}>
      <Group>
        {rows.map((r) => (
          <ListRow
            key={r.id}
            testID={`club-rudel-${r.id}`}
            leading={<Avatar name={r.name} color={r.color} size={36} />}
            title={r.name}
            subtitle={`${r.member_count} ${r.member_count === 1 ? M.one : M.other}`}
            onPress={() => router.push(`/rudel/${r.id}`)}
          />
        ))}
        <ListRow
          testID={navId}
          icon={Users}
          title={tr('home.club.allGroups', { groups: g.other })}
          subtitle={!mine.isLoading && !rows.length ? tr('home.club.none', { noneDat: g.none.dat }) : tr('home.club.allGroupsHint')}
          onPress={() => router.navigate('/rudel')}
        />
      </Group>
    </Section>
  );
}

/** Verwaltung (nur Vereins-Admins): Übersicht und die häufigsten Bereiche; bis 0.7 im Profil, die Kennungen blieben. */
function AdminEntries() {
  const { t: tr } = useI18n();
  const calm = useCalm();
  const terms = useAllTerms();
  const modules = useModules();
  return (
    <MenuSection title={tr('profile.adminSection')} note={calm ? undefined : tr('profile.adminNote')} testID="profile-admin">
      <MenuRow
        testID="profile-admin-open"
        icon={Settings}
        title={tr('nav.admin')}
        hint={fmtTerms(tr('profile.adminHint'), terms.group, terms)}
        onPress={() => router.push('/admin' as never)}
      />
      <MenuRow
        testID="profile-admin-reports-open"
        icon={Flag}
        title={tr('profile.reviewReports')}
        hint={tr('profile.reviewReportsHint')}
        onPress={() => router.push('/admin/meldungen' as never)}
      />
      <MenuRow
        testID="profile-admin-maintenance"
        icon={Wrench}
        title={tr('profile.maintenance')}
        hint={tr('profile.maintenanceHint')}
        onPress={() => router.push('/admin/wartung')}
      />
      <MenuRow
        testID="profile-admin-member-source"
        icon={Users}
        title={tr('profile.memberSource')}
        hint={tr('profile.memberSourceHint')}
        onPress={() => router.push('/admin/mitgliederquelle')}
      />
      {modules.integrations ? (
        <MenuRow
          testID="profile-admin-integrations"
          icon={Plug}
          title={tr('profile.integrations')}
          hint={tr('profile.integrationsHint')}
          onPress={() => router.push('/admin/integrationen' as never)}
        />
      ) : null}
      <MenuRow
        testID="profile-admin-deletion-requests"
        icon={Trash2}
        title={tr('profile.deletionRequests')}
        hint={fmtTerms(tr('profile.deletionRequestsHint'), terms.group, terms)}
        onPress={() => router.push('/admin/loeschanfragen')}
      />
      {modules.gcal ? (
        <MenuRow
          testID="profile-admin-gcal"
          icon={CalendarDays}
          title={tr('profile.gcal')}
          hint={fmtTerms(tr('profile.gcalHint'), terms.group, terms)}
          onPress={() => router.push('/admin/google-kalender' as never)}
        />
      ) : null}
    </MenuSection>
  );
}
