/**
 * „Heute“ (Entwurf Startseite § 4): was als Nächstes ansteht und wo die eigene Antwort fehlt, dann Neues und Apps. Die
 * Reihenfolge kommt aus dem Register in core (`HOME_BLOCKS`), leere Abschnitte erscheinen nicht. Alles stammt aus der lokalen
 * Datenbank und steht ohne Netz sofort.
 */
import { commitAnswers, dateLocale, fmtDayLong, HOME_BLOCKS, type HomeBlock, layoutBlocks, localDate, openAnswers, SERIES_WEEKS } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';
import { Fragment, type ReactNode, useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';

import { useModules } from '../../club-config';
import { useTerms } from '../../clubs/branding';
import { type UpcomingRow, useAcceptedSeries, useDismissed, useMyRudel, useNowIso, useOpenPolls, useUpcoming } from '../../data';
import { useCalm } from '../../display';
import { useI18n } from '../../i18n';
import { useMe } from '../../session';
import { CalmOccurrence } from '../calendar/calm-list';
import { OccurrenceRow } from '../calendar/list';
import { DAY } from '../calendar/parts';
import { JoinGroupsSheet, useGroupCounts } from '../calendar-groups';
import { ExtCards } from '../extensions';
import { FS } from '../fonts';
import { Button, Screen, ScreenHeader, Text } from '../kit';
import { OnboardingGate } from '../onboarding';
import { OpenPolls } from '../poll';
import { useTheme } from '../theme';
import { dayStartIso } from '../week-nav';
import { HomeAnswers } from './answers';
import { HomeHints } from './hints';
import { HomeNews, useHomeNews } from './news';
import { NextStart } from './next-start';

/** So viele Karten von Apps; alle stehen unter „Verein“ › Apps. */
const APP_CARDS = 3;
/** Absagen zugesagter Termine stehen so lange vorher oben. */
const CANCELLED_MS = 2 * DAY;

export function HomeScreen() {
  const { t: tr, locale } = useI18n();
  const today = localDate(useNowIso(60_000));
  return (
    <Screen testID="home" remember="home">
      <ScreenHeader title={tr('nav.today')} subtitle={fmtDayLong(`${today}T12:00:00.000Z`, dateLocale(locale), 'other')} />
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

  const answers = useMemo(() => {
    const myGroups = new Set(rudel.data.filter((r) => !r.hidden && !r.archived_at).map((r) => r.id));
    return openAnswers(upcoming.data, { me, now, myGroups, series: series.map });
  }, [upcoming.data, rudel.data, series.map, me, now]);
  const live = upcoming.data.filter((o) => o.end_at > now);
  const going = live.filter((o) => o.my_status === 'going' && !o.cancelled_at);
  const next = going[0];
  const sameDay = next ? going.slice(1).filter((o) => localDate(o.start_at) === localDate(next.start_at)) : [];
  const until = new Date(Date.parse(now) + CANCELLED_MS).toISOString();
  const cancelled = live.filter((o) => !!o.cancelled_at && o.start_at <= until && !!o.my_status && o.my_status !== 'declined');

  const loading = upcoming.isLoading || series.isLoading || rudel.isLoading || polls.isLoading;
  const nothing = !loading && !next && !answers.length && !(modules.polls && polls.data.length);
  const blocks: Record<HomeBlock, ReactNode> = {
    hints: <HomeHints cancelled={cancelled} lead={modules.news ? news.lead : undefined} />,
    next: next ? <Next o={next} sameDay={sameDay} nowIso={now} /> : nothing ? <Nothing /> : null,
    answers: loading ? null : (
      <>
        <HomeAnswers rows={answers} nowIso={now} />
        {modules.polls ? <OpenPolls /> : null}
      </>
    ),
    news: modules.news ? <HomeNews rows={news.rows} /> : null,
    apps: modules.integrations ? <ExtCards limit={APP_CARDS} title={tr('home.apps.title')} /> : null,
  };
  return (
    <View style={{ gap: 20, maxWidth: 720, width: '100%' }}>
      {layoutBlocks(HOME_BLOCKS).map((id) => (
        <Fragment key={id}>{blocks[id]}</Fragment>
      ))}
    </View>
  );
}

function Next({ o, sameDay, nowIso }: { o: UpcomingRow; sameDay: UpcomingRow[]; nowIso: string }) {
  const t = useTheme();
  const calm = useCalm();
  const { t: tr } = useI18n();
  return (
    <View testID="home-next" style={{ gap: 6 }}>
      <NextStart o={o} nowIso={nowIso} />
      {sameDay.length ? (
        <View style={{ gap: calm ? 6 : 0 }}>
          <Text accessibilityRole="header" style={{ fontSize: FS.md - 1, fontWeight: '700', color: t.muted, marginTop: 6 }}>
            {tr('home.sameDay')}
          </Text>
          {sameDay.map((x) => (calm ? <CalmOccurrence key={x.id} o={x} nowIso={nowIso} prefix="home-occ" /> : <OccurrenceRow key={x.id} o={x} prefix="home-occ" />))}
        </View>
      ) : null}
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
