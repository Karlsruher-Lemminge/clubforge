/** „Aus dem Verein“: neue Termine, Gespräche an Terminen, Umfragen und Neuigkeiten der letzten 30 Tage, ohne Netz lesbar. */
import { dateLocale, feedSince, fmtStart } from '@clubforge/core';
import { router } from 'expo-router';
import { useMemo } from 'react';

import { useAllTerms, useModules } from '../src/club-config';
import { useTerms } from '../src/clubs/branding';
import { eventGroups, useNowIso } from '../src/data';
import { useI18n } from '../src/i18n';
import { useNewsFeed } from '../src/news';
import { usePreviews } from '../src/ui/event-preview';
import { FeedRow, useClubFeed, useFeedOtherGroups } from '../src/ui/home/feed';
import { Newspaper } from '../src/ui/icons';
import { Button, DetailScreen, EmptyState, Group, ListRow, Loading, Section, SwitchRow } from '../src/ui/kit';

const PREVIEW_ROWS = 10;

export default function Activity() {
  const { t: tr } = useI18n();
  const g = useTerms();
  const E = useAllTerms().event;
  const modules = useModules();
  const now = useNowIso(60_000);
  const since = feedSince(now);
  const { data } = useNewsFeed('');
  const news = useMemo(() => data.filter((n) => (n.published_at ?? '') > since), [data, since]);
  const { items, isLoading } = useClubFeed(news);
  const [others, setOthers] = useFeedOtherGroups();
  return (
    <DetailScreen testID="activity" title={tr('home.feed.title')} subtitle={tr('home.feed.period')} back="/">
      {isLoading ? (
        <Loading />
      ) : items.length ? (
        <Group testID="activity-list">
          {items.map((i) => (
            <FeedRow key={i.id} item={i} />
          ))}
        </Group>
      ) : (
        <EmptyState testID="activity-empty" icon={Newspaper} title={tr('home.feed.empty')}>
          {tr('home.feed.emptyHelp')}
        </EmptyState>
      )}
      {modules.news ? <Button testID="news-all" kind="secondary" label={tr('home.news.allA11y')} onPress={() => router.push('/news')} /> : null}
      <SwitchRow testID="activity-others" label={tr('calendar.showOtherEvents', { events: E.other, groups: g.other })} help={tr('home.feed.othersHelp')} value={others} onChange={setOthers} />
      {others ? <OtherGroups now={now} /> : null}
    </DetailScreen>
  );
}

/** Nächste Termine fremder Gruppen mit eingeschalteter Terminvorschau; das Gerät kennt davon nur Titel und Zeit. */
function OtherGroups({ now }: { now: string }) {
  const { t: tr, locale } = useI18n();
  const g = useTerms();
  const to = useMemo(() => new Date(Date.parse(now) + 90 * 86_400_000).toISOString(), [now]);
  const { data, isLoading } = usePreviews(now, to);
  const rows = data.filter((p) => !p.cancelled_at).slice(0, PREVIEW_ROWS);
  if (isLoading) return null;
  return (
    <Section testID="activity-other-groups" title={tr('home.feed.others', { groups: g.other })}>
      <Group>
        {rows.length ? (
          rows.map((p) => (
            <ListRow
              key={p.id}
              testID={`activity-preview-${p.id}`}
              title={p.title}
              subtitle={[eventGroups(p).map((x) => x.name).join(', '), fmtStart(p, dateLocale(locale))].filter(Boolean).join(', ')}
              onPress={() => router.push(`/preview/${p.id}`)}
            />
          ))
        ) : (
          <ListRow title={tr('home.feed.othersEmpty')} />
        )}
      </Group>
    </Section>
  );
}
