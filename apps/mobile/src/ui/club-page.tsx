/**
 * „Verein“ (Entwurf Startseite § 3): am Handy und Tablet der Weg zu Gruppen, Mitgliedern, Neuigkeiten, Apps, Vereinsseiten
 * und Verwaltung. Oben Mitglieder und Neuigkeiten als Kacheln, dann
 * die eigenen Gruppen mit ihrem nächsten Termin. Am Desktop listet die
 * Seitenleiste dieselben Ziele; die Seite bleibt dort über ihre Adresse erreichbar.
 */
import { cap, CLUB_BLOCKS, type ClubBlock, dateLocale, fmtNear, fmtStart, fmtTerms, layoutBlocks } from '@clubforge/core';
import { router } from 'expo-router';
import { Fragment, type ReactNode } from 'react';
import { Pressable, View } from 'react-native';

import { useGroupTone } from '../group-tones';
import { useAllTerms, useModules } from '../club-config';
import { useTerms } from '../clubs/branding';
import { useManagesPlugins } from '../plugins-off';
import { useClubCounts, useIsClubAdmin, useMyRudel, useRudelNext } from '../data';
import { useI18n } from '../i18n';
import { ClubLinks } from './club-links';
import { ExtCards, ExtMenu, HomeBlocks, useHasApps } from './extensions';
import { FS } from './fonts';
import { Contact, type IconType, Newspaper, Plug, Settings, Users } from './icons';
import { GroupAvatar } from './group-icon';
import { Groups, listGroups, SortButton } from './group-list';
import { Group, ListRow, Screen, ScreenHeader, Section, Text, useTextScale } from './kit';
import { useWidthClass } from './layout';
import { CARD_RADIUS, focusRing, useTheme } from './theme';

/** Bereiche, die nur aus einer Zeile bestehen; benachbarte teilen sich eine Fläche. */
const ROWS: ClubBlock[] = ['members', 'news', 'admin'];
/** Davon Kacheln nebeneinander */
const TILES: ClubBlock[] = ['members', 'news'];

/** So viele eigene Gruppen stehen hier, der Rest hinter „Alle …“ */
const SHOWN_GROUPS = 6;

export function ClubPage() {
  const { t: tr, locale } = useI18n();
  const counts = useClubCounts();
  const g = useTerms();
  const terms = useAllTerms();
  const modules = useModules();
  const admin = useIsClubAdmin();
  const manages = useManagesPlugins();
  const apps = useHasApps();
  // Erst mit den Gruppen zeigen: Sie stehen vorn und schöben die Zeilen darunter sonst unter dem Finger weg
  const loading = useMyRudel().isLoading;
  // Am Desktop trägt die Seitenleiste die Kennungen `nav-*`
  const side = useWidthClass() === 'desktop';
  const nav = (id: string) => (side ? undefined : id);
  const news = counts?.unread_news
    ? tr('home.club.unread', { count: counts.unread_news })
    : counts?.last_news
      ? tr('home.club.lastNews', { day: fmtNear(counts.last_news, dateLocale(locale)) })
      : tr('home.club.noNews');
  const blocks: Record<ClubBlock, ReactNode> = {
    groups: <MyGroups navId={nav('nav-rudel')} />,
    members: modules.directory ? (
      <Tile testID={nav('nav-verzeichnis')} icon={Contact} title={cap(terms.member.other)} subtitle={counts ? tr('home.club.people', { count: counts.members }) : ' '} onPress={() => router.navigate('/members')} />
    ) : null,
    news: modules.news ? (
      <Tile testID="club-news" icon={Newspaper} title={tr('home.club.news')} subtitle={counts ? news : ' '} onPress={() => router.navigate('/news')} />
    ) : null,
    apps:
      apps ? (
        <Section testID="club-apps" title={tr('home.apps.title')}>
          <ExtMenu />
          {modules.integrations ? (
            <>
              <ExtCards />
              <HomeBlocks />
            </>
          ) : null}
        </Section>
      ) : null,
    pages: <ClubLinks variant="profile" />,
    admin: admin ? (
      <ListRow testID="club-admin" icon={Settings} title={tr('nav.admin')} subtitle={fmtTerms(tr('profile.adminHint'), g, terms)} onPress={() => router.navigate('/admin' as never)} />
    ) : manages ? (
      <ListRow testID="club-plugins" icon={Plug} title={tr('admin.plugins.manage')} subtitle={tr('admin.plugins.manageHint')} onPress={() => router.navigate('/admin/plugins' as never)} />
    ) : null,
  };
  const tile = (id: ClubBlock) => TILES.includes(id);
  const sections: ClubBlock[][] = [];
  for (const id of layoutBlocks(CLUB_BLOCKS).filter((x) => blocks[x])) {
    const last = sections[sections.length - 1];
    if (last && ROWS.includes(id) && ROWS.includes(last[0]) && tile(id) === tile(last[0])) last.push(id);
    else sections.push([id]);
  }
  const groups = sections.filter((ids) => ids[0] === 'groups');
  const rest = sections.filter((ids) => ids[0] !== 'groups');
  const show = (ids: ClubBlock[]) => (

      <Fragment key={ids[0]}>
        {tile(ids[0]) ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>{ids.map((id) => <Fragment key={id}>{blocks[id]}</Fragment>)}</View>
        ) : ROWS.includes(ids[0]) ? <Group>{ids.map((id) => <Fragment key={id}>{blocks[id]}</Fragment>)}</Group> : blocks[ids[0]]}
      </Fragment>
  );
  return (
    <Screen testID="club-page" remember="verein">
      <ScreenHeader title={tr('nav.club')} />
      {loading ? null : side && groups.length && rest.length ? (
        // Am Rechner die Gruppen links, alles Übrige daneben
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 24, maxWidth: 1080, width: '100%' }}>
          <View style={{ flex: 3, minWidth: 0 }}>{groups.map(show)}</View>
          <View style={{ flex: 2, minWidth: 0, gap: 20 }}>{rest.map(show)}</View>
        </View>
      ) : (
        <View style={{ gap: 20 }}>{sections.map(show)}</View>
      )}
    </Screen>
  );
}

/** Kachel mit Symbol, Titel und Zahl; zwei stehen nebeneinander, mit großer Schrift untereinander. */
function Tile({ icon: Icon, title, subtitle, onPress, testID }: { icon: IconType; title: string; subtitle: string; onPress: () => void; testID?: string }) {
  const t = useTheme();
  // Wächst mit der Schrift: Sonst bliebe die Kachel schmal und bräche „Neuigkeiten“ mitten im Wort
  const basis = 150 * Math.max(1, useTextScale());
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      onPress={onPress}
      style={(s) => [
        { flexGrow: 1, flexShrink: 1, flexBasis: basis, maxWidth: '100%', minWidth: 0, padding: 14, gap: 10, borderRadius: CARD_RADIUS, backgroundColor: t.surface, borderWidth: t.dark ? 0 : 1, borderColor: t.divider },
        (s as { focused?: boolean }).focused && focusRing(t),
        s.pressed && { opacity: 0.8 },
      ]}
    >
      <Icon size={22} color={t.text} strokeWidth={1.8} />
      <View style={{ gap: 2 }}>
        <Text style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>{title}</Text>
        <Text style={{ fontSize: FS.sm, color: t.muted }}>{subtitle}</Text>
      </View>
    </Pressable>
  );
}

/** Eigene Gruppen ohne ausgeblendete und archivierte, in derselben Reihenfolge wie auf der Gruppenseite; daneben der Weg zu allen. */
function MyGroups({ navId }: { navId: string | undefined }) {
  const tone = useGroupTone();
  const { t: tr, locale } = useI18n();
  const loc = dateLocale(locale);
  const g = useTerms();
  const next = useRudelNext();
  const M = useAllTerms().member;
  const mine = useMyRudel();
  const rows = listGroups(mine.data.filter((r) => !r.hidden && !r.archived_at), next);
  const more = rows.length - SHOWN_GROUPS;
  const all = <ListRow testID={navId} icon={Users} title={tr('home.club.allGroups', { groups: g.other })} subtitle={more > 0 ? tr('home.club.moreMine', { count: more }) : undefined} onPress={() => router.navigate('/groups')} />;
  return (
    <Section
      testID="club-groups"
      title={tr('home.club.mine', { groups: g.other })}
      action={<SortButton testID="club-sort" rows={rows} compact />}
    >
      <Groups
        rows={rows}
        limit={SHOWN_GROUPS}
        footer={all}
        render={(r) => (
          <ListRow
            key={r.id}
            testID={`club-rudel-${r.id}`}
            leading={<GroupAvatar id={r.id} name={r.name} color={tone(r.id, r.color)} size={36} />}
            title={r.name}
            subtitle={r.next ? tr('home.club.next', { when: fmtStart(r.next, loc) }) : `${r.member_count} ${r.member_count === 1 ? M.one : M.other}`}
            onPress={() => router.push(`/groups/${r.id}`)}
          />
        )}
      />
      {!mine.isLoading && !rows.length ? (
        <Group>
          <ListRow icon={Users} title={tr('home.club.none', { noneDat: g.none.dat })} onPress={() => router.navigate('/groups')} />
        </Group>
      ) : null}
    </Section>
  );
}
