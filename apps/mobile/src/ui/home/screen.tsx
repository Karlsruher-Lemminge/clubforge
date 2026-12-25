/**
 * „Heute“: die eigenen Tage der Reihe nach mit den fehlenden Antworten, dann Neues und Apps. Die
 * Reihenfolge kommt aus dem Register in core (`HOME_BLOCKS`), leere Abschnitte erscheinen nicht. Alles stammt aus der lokalen
 * Datenbank und steht ohne Netz sofort.
 */
import { commitAnswers, dateLocale, dayList, fmtDayLong, HOME_BLOCKS, type HomeBlock, layoutBlocks, localDate, SERIES_WEEKS } from '@clubforge/core';
import { usePowerSync, useQuery } from '@powersync/react';
import { router } from 'expo-router';
import { Fragment, type ReactNode, useEffect, useMemo, useState } from 'react';
import { useWindowDimensions, View } from 'react-native';

import { useHeldAnswers } from '../../answers';
import { useModules } from '../../club-config';
import { useTerms } from '../../clubs/branding';
import { useAcceptedSeries, useDismissed, useMyRudel, useNowIso, useOpenPolls, useUpcoming } from '../../data';
import { useI18n } from '../../i18n';
import { useMe } from '../../session';
import { DAY } from '../calendar/parts';
import { JoinGroupsSheet, useGroupCounts } from '../calendar-groups';
import { ExtCards } from '../extensions';
import { FS } from '../fonts';
import { Button, Screen, ScreenHeader, Text } from '../kit';
import { useWidthClass } from '../layout';
import { OnboardingGate } from '../onboarding';
import { OpenPolls } from '../poll';
import { useTheme } from '../theme';
import { dayStartIso } from '../week-nav';
import { HomeDays, useAnswered } from './days';
import { HomeHints } from './hints';
import { HomeNews, useHomeNews } from './news';

/** So viele Karten von Apps; alle stehen unter „Verein“ › Apps. */
const APP_CARDS = 3;
/** Zwei Spalten ab dieser Fensterbreite: Schmaler bleibt neben der Seitenleiste kein Platz für Titel und Knöpfe einer Zeile. */
const COLUMNS_MIN = 1200;
/** Linke Spalte am Rechner. */
const MINE: HomeBlock[] = ['days', 'polls'];

export function HomeScreen() {
  const { t: tr, locale } = useI18n();
  const today = localDate(useNowIso(60_000));
  const desktop = useWidthClass() === 'desktop';
  const name = useQuery<{ display_name: string }>('SELECT display_name FROM member WHERE id = ?', [useMe()]).data[0]?.display_name;
  return (
    <Screen testID="home" remember="home">
      <ScreenHeader title={desktop && name ? tr('home.hello', { name }) : tr('nav.today')} subtitle={fmtDayLong(`${today}T12:00:00.000Z`, dateLocale(locale), 'other')} />
      <OnboardingGate>
        <Blocks today={today} />
      </OnboardingGate>
    </Screen>
  );
}

function Blocks({ today }: { today: string }) {
  const db = usePowerSync();
  const me = useMe();
  const modules = useModules();
  const { t: tr } = useI18n();
  const columns = useWindowDimensions().width >= COLUMNS_MIN;
  const now = useNowIso(60_000);
  // Fenster je Kalendertag: Bleibt die App über Nacht offen, gilt am Morgen der neue Tag
  const range = useMemo(() => {
    const from = dayStartIso(today);
    const at = (days: number) => new Date(Date.parse(from) + days * DAY).toISOString();
    return { from, to: at(90), series: at(-SERIES_WEEKS * 7 - 1) };
  }, [today]);
  const upcoming = useUpcoming(range.from, range.to);
  const series = useAcceptedSeries(range.series);
  const rudel = useMyRudel();
  const polls = useOpenPolls();
  const dismissed = useDismissed();
  const news = useHomeNews(now, dismissed);
  // Beim Verlassen gilt die Antwort sofort: Die Terminseite soll sie schon zeigen
  useEffect(() => () => void commitAnswers(db, me), [db, me]);

  const held = useHeldAnswers();
  const answered = useAnswered(upcoming.data, held);
  const list = useMemo(() => {
    const myGroups = new Set(rudel.data.filter((r) => !r.hidden && !r.archived_at).map((r) => r.id));
    return dayList(answered.rows, { me, now, myGroups, series: series.map, held });
  }, [answered.rows, rudel.data, series.map, me, now, held]);

  const loading = upcoming.isLoading || series.isLoading || rudel.isLoading || polls.isLoading;
  const nothing = !loading && !list.sections.length && !(modules.polls && polls.data.length);
  const blocks: Record<HomeBlock, ReactNode> = {
    hints: <HomeHints lead={modules.news ? news.lead : undefined} />,
    days: loading ? null : nothing ? <Nothing /> : <HomeDays list={list} held={held} nowIso={now} onUndo={answered.release} />,
    polls: !loading && modules.polls ? <OpenPolls /> : null,
    news: modules.news ? <HomeNews rows={news.rows} /> : null,
    apps: modules.integrations ? <ExtCards now limit={APP_CARDS} title={tr('home.apps.title')} /> : null,
  };
  const show = (ids: HomeBlock[]) => ids.map((id) => <Fragment key={id}>{blocks[id]}</Fragment>);
  const order = layoutBlocks(HOME_BLOCKS);
  if (!columns) return <View style={{ gap: 20, maxWidth: 720, width: '100%' }}>{show(order)}</View>;
  // Am Rechner zwei Spalten unter den Hinweisen: links, was mich betrifft, rechts Neues und Apps
  return (
    <View style={{ gap: 20 }}>
      {show(order.filter((id) => id === 'hints'))}
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 28 }}>
        <View style={{ flex: 3, minWidth: 0, gap: 20 }}>{show(order.filter((id) => MINE.includes(id)))}</View>
        <View style={{ flex: 2, minWidth: 0, gap: 20 }}>{show(order.filter((id) => id !== 'hints' && !MINE.includes(id)))}</View>
      </View>
    </View>
  );
}

/** Nichts steht an: der Weg in den Kalender, ohne eigene Gruppe der zu den Gruppen. */
function Nothing() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const g = useTerms();
  const counts = useGroupCounts();
  const [join, setJoin] = useState(false);
  const discover = !counts.loading && counts.myGroups === 0 && counts.joinable > 0;
  return (
    <View testID="home-empty" style={{ gap: 12 }}>
      <Text style={{ fontSize: FS.lg, color: t.text }}>{tr('home.empty.text')}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {discover ? <Button testID="home-discover" label={tr('calendar.discover', { groups: g.other })} onPress={() => setJoin(true)} /> : null}
        <Button testID="home-calendar" kind="secondary" label={tr('home.empty.calendar')} onPress={() => router.navigate('/kalender')} />
      </View>
      {join ? <JoinGroupsSheet onClose={() => setJoin(false)} /> : null}
    </View>
  );
}
