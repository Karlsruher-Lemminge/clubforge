/** „Aus dem Verein“: höchstens drei Karten auf „Heute“, alles der letzten 30 Tage unter „Alle“ (`/activity`). */
import { clubFeed, dateLocale, type FeedComment, type FeedEventRow, type FeedItem, type FeedPollRow, feedSince, type FeedTalkRow, FEED_OTHER_GROUPS, dismissBanner, fmtNear, fmtStart, markdownToPlain, Q_FEED_EVENTS, Q_FEED_POLLS, Q_FEED_TALKS, uuid7From } from '@clubforge/core';
import { usePowerSync, useQuery } from '@powersync/react';
import { router } from 'expo-router';
import { useMemo } from 'react';
import { View } from 'react-native';

import { useAllTerms, useModules } from '../../club-config';
import { useDismissed, useNowIso } from '../../data';
import { useI18n } from '../../i18n';
import { type NewsRow, useNewsTargets } from '../../news';
import { useMe } from '../../session';
import { FS } from '../fonts';
import { Newspaper } from '../icons';
import { Button, Group, ListRow, Section, StatusPill, Tag, Text } from '../kit';
import { useTheme } from '../theme';

export const FEED_HOME_ROWS = 3;

/** Der Verlauf aus der lokalen Datenbank; `news` bringt der Aufrufer mit. */
export function useClubFeed(news: NewsRow[]): { items: FeedItem<NewsRow>[]; isLoading: boolean } {
  const me = useMe();
  const modules = useModules();
  const now = useNowIso(60_000);
  const since = feedSince(now);
  const events = useQuery<FeedEventRow>(Q_FEED_EVENTS, [me, uuid7From(Date.parse(since)), now]);
  const talks = useQuery<FeedTalkRow>(Q_FEED_TALKS, [me, since, now]);
  const polls = useQuery<FeedPollRow>(Q_FEED_POLLS, [me, since, now]);
  const items = useMemo(
    () => clubFeed({ events: events.data, talks: talks.data, polls: modules.polls ? polls.data : [], news: modules.news ? news : [] }),
    [events.data, talks.data, polls.data, news, modules.polls, modules.news],
  );
  return { items, isLoading: events.isLoading || talks.isLoading || polls.isLoading };
}

/** Termine anderer Gruppen auf der Seite „Aus dem Verein“, je Gerät gemerkt (Standard aus). */
export function useFeedOtherGroups(): [boolean, (show: boolean) => void] {
  const db = usePowerSync();
  return [useDismissed().has(FEED_OTHER_GROUPS), (show) => void dismissBanner(db, FEED_OTHER_GROUPS, show)];
}

function Comments({ rows }: { rows: FeedComment[] }) {
  const t = useTheme();
  if (!rows.length) return null;
  return (
    <View style={{ gap: 4, marginTop: 4, paddingLeft: 10, borderLeftWidth: 2, borderLeftColor: t.divider }}>
      {rows.map((c) => (
        <Text key={c.id} numberOfLines={2} style={{ fontSize: FS.md, color: t.text }}>
          {c.author ? <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{`${c.author}: `}</Text> : null}
          {markdownToPlain(c.body)}
        </Text>
      ))}
    </View>
  );
}

export function FeedRow({ item }: { item: FeedItem<NewsRow> }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const E = useAllTerms().event;
  const loc = dateLocale(locale);
  const when = fmtNear(item.at, loc);
  const line = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(', ');
  const sub = (text: string, comments: FeedComment[] = []) => (
    <>
      <Text style={{ fontSize: FS.sm, color: t.muted }}>{text}</Text>
      <Comments rows={comments} />
    </>
  );
  if (item.kind === 'news') {
    const n = item.news;
    return (
      <ListRow
        testID={`news-${n.id}`}
        // Von einer blockierten Person: zugeklappt wie im Feed, auch dort erst auf Tippen sichtbar
        title={n.blocked ? tr('content.news.blocked') : n.title}
        subtitle={n.blocked ? undefined : line(n.author_name, when)}
        trailing={
          n.blocked ? undefined : n.important_now ? <StatusPill testID="news-important" label={tr('news.important')} color={t.signal} /> : n.pinned ? <Tag testID="news-pinned" tone="muted" label={tr('news.pinned')} /> : undefined
        }
        onPress={() => router.push(`/news/${n.id}`)}
      />
    );
  }
  if (item.kind === 'poll') {
    return <ListRow testID={`feed-${item.id}`} title={item.poll.question} subtitle={line(tr('home.feed.poll'), item.poll.place, item.poll.author, when)} onPress={() => router.push(`/chats/${item.poll.conversation_id}`)} />;
  }
  if (item.kind === 'events') {
    return <ListRow testID={`feed-${item.id}`} title={tr('home.feed.events', { count: item.count, events: E.other })} subtitle={line(item.groups, item.author, when)} onPress={() => router.navigate('/calendar')} />;
  }
  const o = item.kind === 'event' ? item.event : item.talk;
  const start = fmtStart(o, loc);
  return (
    <ListRow
      testID={`feed-${item.id}`}
      title={o.title}
      subtitle={sub(item.kind === 'event' ? line(tr(item.event.series ? 'home.feed.newSeries' : 'home.feed.newEvent'), o.groups, start) : line(o.groups, start), item.comments)}
      onPress={() => router.push(`/events/${o.occurrence_id}`)}
    />
  );
}

/** Angeheftete und wichtige Neuigkeiten zuerst, dann das Neueste. Offene Umfragen stehen auf „Heute“ schon darüber. */
export function HomeFeed({ rows }: { rows: NewsRow[] }) {
  const { t: tr } = useI18n();
  const news = useModules().news;
  const targets = useNewsTargets();
  const { items } = useClubFeed(rows);
  const canWrite = news && (targets.club || targets.rudel.length > 0);
  const shown = useMemo(() => {
    const own = items.filter((i) => i.kind !== 'poll');
    const top = own.filter((i) => i.kind === 'news' && (i.news.pinned || i.news.important_now));
    return [...top, ...own.filter((i) => !top.includes(i))].slice(0, FEED_HOME_ROWS);
  }, [items]);
  // Leer nur für alle, die schreiben dürfen: am Desktop ist das sonst der einzige Weg zu den Neuigkeiten
  if (!shown.length && !canWrite) return null;
  return (
    <Section
      testID="news-home"
      title={tr('home.feed.title')}
      action={<Button testID="feed-all" kind="ghost" label={tr('home.news.all')} a11yLabel={tr('home.feed.allA11y')} onPress={() => router.push('/activity')} />}
    >
      <Group>
        {shown.map((i) => (
          <FeedRow key={i.id} item={i} />
        ))}
        {shown.length ? null : <ListRow testID="news-home-write" icon={Newspaper} title={tr('news.write')} onPress={() => router.push('/news/new')} />}
      </Group>
    </Section>
  );
}
