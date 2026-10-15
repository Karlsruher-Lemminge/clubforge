/** „Alle Neuigkeiten“ (F-NEWS-02 AK1): Feed mit Filter nach Rudel, eigene Entwürfe und geplante oben. */
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import { useTerms } from '../../src/clubs/branding';
import { useNewsDrafts, useNewsFeed, useNewsFilterRudel, useNewsTargets } from '../../src/news';
import { Button, Chip, DetailScreen, EmptyState, HScroll, Section } from '../../src/ui/kit';
import { NewsCard } from '../../src/ui/news';

export default function NewsFeed() {
  const { rudel } = useLocalSearchParams<{ rudel?: string }>();
  const g = useTerms();
  const [filter, setFilter] = useState(rudel ?? '');
  const { data, isLoading } = useNewsFeed(filter);
  const drafts = useNewsDrafts();
  const filters = useNewsFilterRudel();
  const targets = useNewsTargets();
  const canWrite = targets.club || targets.rudel.length > 0;
  return (
    <DetailScreen
      testID="news-feed"
      title="Neuigkeiten"
      back="/"
      actions={canWrite ? <Button testID="news-new-btn" onNavy kind="toggle" active label="Schreiben" onPress={() => router.push(filter ? `/neuigkeiten/neu?rudel=${filter}` : '/neuigkeiten/neu')} /> : undefined}
    >
      <View style={{ gap: 16, maxWidth: 720 }}>
        {filters.data.length ? (
          <HScroll>
            <Chip testID="news-filter-all" label="Alle" selected={filter === ''} onPress={() => setFilter('')} />
            {filters.data.map((r) => (
              <Chip key={r.id} testID={`news-filter-${r.id}`} label={r.name} selected={filter === r.id} onPress={() => setFilter(filter === r.id ? '' : r.id)} />
            ))}
          </HScroll>
        ) : null}
        {drafts.data.length && !filter ? (
          <Section title="Entwürfe und geplante" testID="news-drafts">
            {drafts.data.map((n) => (
              <NewsCard key={n.id} n={n} />
            ))}
          </Section>
        ) : null}
        {!isLoading && !data.length ? (
          <EmptyState testID="news-feed-empty">{filter ? `Keine Neuigkeiten an ${g.this.acc}.` : 'Noch keine Neuigkeiten.'}</EmptyState>
        ) : (
          data.map((n) => <NewsCard key={n.id} n={n} />)
        )}
      </View>
    </DetailScreen>
  );
}
