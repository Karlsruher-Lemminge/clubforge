/**
 * Neuigkeiten in Listen (F-NEWS-02): Karte, Abschnitt der Startseite (angeheftete und die neuesten drei, F-HOME AK4),
 * Neuigkeiten eines Rudels und die Reaktionsleiste.
 */
import { dateLocale, fmtDay, fmtTime, type Locale, markdownToPlain, setNewsReaction, translate } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';
import { useMemo } from 'react';
import { View } from 'react-native';

import { useNewsThumb } from '../attachment-context';
import { useI18n } from '../i18n';
import { activeLocale } from '../locale-active';
import { type NewsRow, useNewsFeed, useNewsHome, useNewsTargets } from '../news';
import { useMe } from '../session';
import { Photo } from './attachments';
import { FAMILY, FS } from './fonts';
import { MessageCircle } from './icons';
import { Button, Card, Chip, EmptyState, Section, StatusPill, Text } from './kit';
import { useTheme } from './theme';

export const NEWS_REACTIONS = ['👍', '❤️', '🎉', '👏'];

/** „Ada Admin · 12.10. · Schwimmen“; Entwürfe und geplante mit ihrem Stand. */
export function newsMeta(n: NewsRow, locale: Locale = activeLocale()): string {
  const loc = dateLocale(locale);
  let when = translate(locale, 'news.draft');
  if (n.published_at) when = fmtDay(n.published_at, loc);
  else if (n.publish_at) {
    when = translate(locale, 'news.metaScheduled', { day: fmtDay(n.publish_at, loc), time: fmtTime(n.publish_at, loc) });
  }
  const where = n.audience === 'club' ? translate(locale, 'news.club') : n.rudel_names;
  return [n.author_name, when, where].filter(Boolean).join(' · ');
}

export function NewsCard({ n, testID }: { n: NewsRow; testID?: string }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const preview = useMemo(() => markdownToPlain(n.body), [n.body]);
  const thumb = useNewsThumb(n.id);
  return (
    <Card testID={testID ?? `news-${n.id}`} onPress={() => router.push(`/neuigkeiten/${n.id}`)} style={{ gap: 6 }}>
      <View style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-start' }}>
        <View style={{ flex: 1, gap: 6 }}>
          {n.pinned || n.important ? (
            <View style={{ flexDirection: 'row', gap: 6 }}>
              {n.pinned ? <StatusPill testID="news-pinned" label={tr('news.pinned')} color={t.primary} /> : null}
              {n.important ? <StatusPill testID="news-important" label={tr('news.important')} color={t.signal} /> : null}
            </View>
          ) : null}
          <Text style={{ fontFamily: FAMILY.display, fontSize: FS.lg, color: t.text }}>{n.title}</Text>
          <Text style={{ fontSize: FS.sm, color: t.muted }}>{newsMeta(n, locale)}</Text>
          {preview ? (
            <Text numberOfLines={3} style={{ fontSize: FS.md, lineHeight: 21, color: t.text }}>
              {preview}
            </Text>
          ) : null}
        </View>
        {thumb ? <Photo att={{ id: thumb, name: '' }} variant="preview" style={{ width: 72, height: 72, borderRadius: 8 }} /> : null}
      </View>
      {n.reaction_count || n.comment_count ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          {n.reaction_count ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('news.reactions', { count: n.reaction_count })}</Text> : null}
          {n.comment_count ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
              <MessageCircle size={14} color={t.muted} strokeWidth={1.8} />
              <Text style={{ fontSize: FS.sm, color: t.muted }}>{n.comment_count}</Text>
            </View>
          ) : null}
        </View>
      ) : null}
    </Card>
  );
}

/** Startseite: angeheftete und die neuesten drei meiner Zielgruppen, darunter „Alle Neuigkeiten“. */
export function NewsSection() {
  const { t: tr } = useI18n();
  const { data } = useNewsHome();
  const targets = useNewsTargets();
  const canWrite = targets.club || targets.rudel.length > 0;
  return (
    <Section
      title={tr('news.title')}
      testID="news-home"
      action={<Button testID="news-all" kind="ghost" label={tr('news.all')} onPress={() => router.push('/neuigkeiten')} />}
    >
      {data.length ? (
        <View style={{ gap: 10, maxWidth: 720 }}>
          {data.map((n) => (
            <NewsCard key={n.id} n={n} />
          ))}
        </View>
      ) : (
        <EmptyState
          testID="news-home-empty"
          action={canWrite ? { label: tr('news.write'), onPress: () => router.push('/neuigkeiten/neu'), testID: 'news-home-write' } : undefined}
        >
          {tr('news.homeEmpty')}
        </EmptyState>
      )}
    </Section>
  );
}

/** Rudel-Seite: Neuigkeiten an dieses Rudel und „Neuigkeit schreiben“ für Berechtigte. */
export function RudelNews({ rudelId }: { rudelId: string }) {
  const { t: tr } = useI18n();
  const { data } = useNewsFeed(rudelId);
  const targets = useNewsTargets();
  const canWrite = targets.rudel.some((r) => r.id === rudelId);
  if (!data.length && !canWrite) return null;
  return (
    <Section
      title={tr('news.title')}
      testID="rudel-news"
      action={canWrite ? <Button testID="rudel-news-write" kind="secondary" label={tr('news.write')} onPress={() => router.push(`/neuigkeiten/neu?rudel=${rudelId}`)} /> : undefined}
    >
      {data.slice(0, 3).map((n) => (
        <NewsCard key={n.id} n={n} />
      ))}
      {data.length > 3 ? <Button kind="ghost" label={tr('news.all')} onPress={() => router.push(`/neuigkeiten?rudel=${rudelId}`)} /> : null}
    </Section>
  );
}

/** Reaktionen (F-NEWS-02 AK2): je Emoji Zahl und eigene Auswahl; offline über die Command-Queue. */
export function NewsReactions({ newsId, raw, disabled }: { newsId: string; raw: string; disabled?: boolean }) {
  const db = usePowerSync();
  const me = useMe();
  const list = useMemo(() => {
    try {
      return (JSON.parse(raw || '[]') as { emoji: string; member_id: string }[]).filter((r) => r.emoji);
    } catch {
      return [];
    }
  }, [raw]);
  const emojis = [...new Set([...NEWS_REACTIONS, ...list.map((r) => r.emoji)])];
  return (
    <View testID="news-reactions" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {emojis.map((e) => {
        const n = list.filter((r) => r.emoji === e).length;
        const mine = list.some((r) => r.emoji === e && r.member_id === me);
        return (
          <Chip
            key={e}
            testID={`news-react-${e}`}
            label={n ? `${e} ${n}` : e}
            selected={mine}
            onPress={() => (disabled ? undefined : void setNewsReaction(db, me, newsId, e, !mine))}
          />
        );
      })}
    </View>
  );
}
