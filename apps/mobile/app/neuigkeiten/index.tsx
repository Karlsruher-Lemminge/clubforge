/** „Alle Neuigkeiten“ (F-NEWS-02 AK1): Feed mit Filter nach Rudel, eigene Entwürfe und geplante oben. */
import { fmtTerms } from '@clubforge/core';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import { useTerms } from '../../src/clubs/branding';
import { useI18n } from '../../src/i18n';
import { useNewsDrafts, useNewsFeed, useNewsFilterRudel, useNewsTargets } from '../../src/news';
import { Button, Chip, DetailScreen, EmptyState, HScroll, Section } from '../../src/ui/kit';
import { NewsCard } from '../../src/ui/news';

export default function NewsFeed() {
  const { rudel } = useLocalSearchParams<{ rudel?: string }>();
  const { t: tr } = useI18n();
  const g = useTerms();
  const [filter, setFilter] = useState(rudel ?? '');
  const { data, isLoading } = useNewsFeed(filter);
  const drafts = useNewsDrafts();
  const filters = useNewsFilterRudel();
  const targets = useNewsTargets();
  const canWrite = targets.club || targets.rudel.length > 0;
  const writeHref = filter ? `/neuigkeiten/neu?rudel=${filter}` : '/neuigkeiten/neu';
  return (
    <DetailScreen
      testID="news-feed"
      title={tr('news.title')}
      back="/"
      actions={canWrite ? <Button testID="news-new-btn" onNavy kind="toggle" active label={tr('news.writeShort')} onPress={() => router.push(writeHref)} /> : undefined}
    >
      <View style={{ gap: 16, maxWidth: 720 }}>
        {filters.data.length ? (
          <HScroll>
            <Chip testID="news-filter-all" label={tr('news.allShort')} selected={filter === ''} onPress={() => setFilter('')} />
            {filters.data.map((r) => (
              <Chip key={r.id} testID={`news-filter-${r.id}`} label={r.name} selected={filter === r.id} onPress={() => setFilter(filter === r.id ? '' : r.id)} />
            ))}
          </HScroll>
        ) : null}
        {drafts.data.length && !filter ? (
          <Section title={tr('news.drafts')} testID="news-drafts">
            {drafts.data.map((n) => (
              <NewsCard key={n.id} n={n} />
            ))}
          </Section>
        ) : null}
        {!isLoading && !data.length ? (
          <EmptyState testID="news-feed-empty">{filter ? fmtTerms(tr('news.emptyFor'), g) : tr('news.empty')}</EmptyState>
        ) : (
          data.map((n) => <NewsCard key={n.id} n={n} />)
        )}
      </View>
    </DetailScreen>
  );
}
