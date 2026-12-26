/**
 * „Verein“ (Entwurf Startseite § 3): am Handy und Tablet der Weg zu Gruppen, Mitgliedern, Neuigkeiten, Apps, Vereinsseiten
 * und Verwaltung. Die eigenen Gruppen stehen vorn. Am Desktop listet die
 * Seitenleiste dieselben Ziele; die Seite bleibt dort über ihre Adresse erreichbar.
 */
import { CLUB_BLOCKS, type ClubBlock, fmtTerms, layoutBlocks } from '@clubforge/core';
import { router } from 'expo-router';
import { Fragment, type ReactNode } from 'react';
import { View } from 'react-native';

import { useGroupTone } from '../group-tones';
import { useAllTerms, useModules } from '../club-config';
import { useTerms } from '../clubs/branding';
import { useIsClubAdmin, useMyRudel } from '../data';
import { useI18n } from '../i18n';
import { ClubLinks } from './club-links';
import { ExtCards, ExtMenu, HomeBlocks, useHasApps } from './extensions';
import { Contact, Newspaper, Settings, Users } from './icons';
import { Avatar, Button, Group, ListRow, Screen, ScreenHeader, Section } from './kit';
import { useWidthClass } from './layout';

/** Bereiche, die nur aus einer Zeile bestehen. */
const ROWS: ClubBlock[] = ['members', 'news', 'admin'];

export function ClubPage() {
  const { t: tr } = useI18n();
  const g = useTerms();
  const terms = useAllTerms();
  const modules = useModules();
  const admin = useIsClubAdmin();
  const apps = useHasApps();
  // Erst mit den Gruppen zeigen: Sie stehen vorn und schöben die Zeilen darunter sonst unter dem Finger weg
  const loading = useMyRudel().isLoading;
  // Am Desktop trägt die Seitenleiste die Kennungen `nav-*`
  const side = useWidthClass() === 'desktop';
  const nav = (id: string) => (side ? undefined : id);
  const blocks: Record<ClubBlock, ReactNode> = {
    groups: <MyGroups navId={nav('nav-rudel')} />,
    members: modules.directory ? (
      <ListRow testID={nav('nav-verzeichnis')} icon={Contact} title={terms.member.other} subtitle={tr('home.club.members', { members: terms.member.other })} onPress={() => router.navigate('/verzeichnis')} />
    ) : null,
    news: modules.news ? (
      <ListRow testID="club-news" icon={Newspaper} title={tr('home.club.news')} subtitle={tr('home.club.newsHint')} onPress={() => router.navigate('/neuigkeiten')} />
    ) : null,
    apps:
      modules.integrations && apps ? (
        <Section testID="club-apps" title={tr('home.apps.title')}>
          <ExtMenu />
          <ExtCards />
          <HomeBlocks />
        </Section>
      ) : null,
    pages: <ClubLinks variant="profile" />,
    admin: admin ? (
      <ListRow testID="club-admin" icon={Settings} title={tr('nav.admin')} subtitle={fmtTerms(tr('profile.adminHint'), g, terms)} onPress={() => router.navigate('/admin' as never)} />
    ) : null,
  };
  // Benachbarte einzelne Zeilen teilen sich eine Fläche
  const sections: ClubBlock[][] = [];
  for (const id of layoutBlocks(CLUB_BLOCKS).filter((x) => blocks[x])) {
    const last = sections[sections.length - 1];
    if (last && ROWS.includes(id) && ROWS.includes(last[0])) last.push(id);
    else sections.push([id]);
  }
  return (
    <Screen testID="club-page" remember="verein">
      <ScreenHeader title={tr('nav.club')} />
      <View style={{ gap: 20, maxWidth: 720, width: '100%' }}>
        {loading ? null : sections.map((ids) => (
          <Fragment key={ids[0]}>
            {ROWS.includes(ids[0]) ? <Group>{ids.map((id) => <Fragment key={id}>{blocks[id]}</Fragment>)}</Group> : blocks[ids[0]]}
          </Fragment>
        ))}
      </View>
    </Screen>
  );
}

/** Eigene Gruppen ohne ausgeblendete und archivierte, darunter der Weg zu allen. */
function MyGroups({ navId }: { navId: string | undefined }) {
  const tone = useGroupTone();
  const { t: tr } = useI18n();
  const g = useTerms();
  const M = useAllTerms().member;
  const mine = useMyRudel();
  const rows = mine.data.filter((r) => !r.hidden && !r.archived_at);
  return (
    <Section
      testID="club-groups"
      title={tr('home.club.mine', { groups: g.other })}
      action={<Button testID={navId} kind="ghost" label={tr('home.club.allGroups', { groups: g.other })} onPress={() => router.navigate('/rudel')} />}
    >
      <Group>
        {rows.map((r) => (
          <ListRow
            key={r.id}
            testID={`club-rudel-${r.id}`}
            leading={<Avatar name={r.name} color={tone(r.id, r.color)} size={36} />}
            title={r.name}
            subtitle={`${r.member_count} ${r.member_count === 1 ? M.one : M.other}`}
            onPress={() => router.push(`/rudel/${r.id}`)}
          />
        ))}
        {!mine.isLoading && !rows.length ? <ListRow icon={Users} title={tr('home.club.none', { noneDat: g.none.dat })} onPress={() => router.navigate('/rudel')} /> : null}
      </Group>
    </Section>
  );
}
