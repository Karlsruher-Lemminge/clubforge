/** „Alle Neuigkeiten“ (F-NEWS-02 AK1): Feed mit Filter nach Rudel, eigene Entwürfe und geplante oben. */
import { fmtTerms } from '@clubforge/core';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import { useTerms } from '../../src/clubs/branding';
import { useI18n } from '../../src/i18n';
import { useNewsDrafts, useNewsFeed, useNewsFilterRudel, useNewsTargets } from '../../src/news';
import { FS } from '../../src/ui/fonts';
import { Newspaper } from '../../src/ui/icons';
import { DetailScreen, EmptyState, PrimaryAction, Segmented, Text } from '../../src/ui/kit';
import { NewsCard, NewsColorsProvider, NewsDraftRow } from '../../src/ui/news';
import { useTheme } from '../../src/ui/theme';

export default function NewsFeed() {
  const { rudel } = useLocalSearchParams<{ rudel?: string }>();
  const t = useTheme();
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
      actions={canWrite ? (
          // Der Kopf rückt Symbolknöpfe an den Rand; ein gefüllter Knopf endet mit dem Inhalt
          <View style={{ marginRight: 12 }}>
            <PrimaryAction testID="news-new-btn" label={tr('news.writeShort')} onPress={() => router.push(writeHref)} />
          </View>
        ) : undefined}
    >
      <NewsColorsProvider>
      <View style={{ gap: 10, maxWidth: 720 }}>
        {filters.data.length ? (
          <Segmented
            value={filter}
            onChange={setFilter}
            options={[
              { key: '', label: tr('news.allShort'), testID: 'news-filter-all' },
              ...filters.data.map((r) => ({ key: r.id, label: r.name, testID: `news-filter-${r.id}` })),
            ]}
          />
        ) : null}
        {drafts.data.length > 0 && !filter ? (
          <View testID="news-drafts" style={{ gap: 6, marginBottom: 6 }}>
            <Text accessibilityRole="header" style={{ fontSize: FS.md - 1, fontWeight: '500', color: t.muted }}>
              {tr('news.drafts')}
            </Text>
            {drafts.data.map((n) => (
              <NewsDraftRow key={n.id} n={n} />
            ))}
          </View>
        ) : null}
        {!isLoading && !data.length ? (
          <EmptyState testID="news-feed-empty" icon={Newspaper} title={filter ? fmtTerms(tr('news.emptyFor'), g) : tr('news.empty')}>
            {canWrite ? tr('news.emptyWrite') : tr('news.emptyRead')}
          </EmptyState>
        ) : (
          <View style={{ gap: 10 }}>
            {data.map((n) => (
              <NewsCard key={n.id} n={n} />
            ))}
          </View>
        )}
      </View>
      </NewsColorsProvider>
    </DetailScreen>
  );
}
