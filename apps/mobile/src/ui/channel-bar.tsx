/**
 * Schmale Zeilen zwischen Kopf und Nachrichten: Neuigkeit und nächster Termin über dem Kanal, die Gruppe über einem Thema.
 * Sie stehen in einem gemeinsamen Kasten auf dem Seitengrund, darunter eine Linie: Direkt an den Sprechblasen (gleiche
 * Farbe) sähen sie wie Nachrichten aus.
 */
import { dateLocale, fmtStart, placeLabel, seats } from '@clubforge/core';
import { router } from 'expo-router';
import type { ReactNode } from 'react';
import { Pressable, useWindowDimensions, View } from 'react-native';

import { useRudelNextEvent } from '../data';
import { useI18n } from '../i18n';
import { FS } from './fonts';
import { CalendarDays, ChevronRight } from './icons';
import { CONTROL_TEXT_MAX, Text } from './kit';
import { ChannelNewsRow, useChannelNews } from './news';
import { CARD_RADIUS, focusRing, useTheme } from './theme';

export function ChannelFrame({ children }: { children: ReactNode }) {
  const t = useTheme();
  return (
    <View testID="channel-head" style={{ backgroundColor: t.bg, borderBottomWidth: 1, borderBottomColor: t.divider, paddingHorizontal: 12, paddingVertical: 10 }}>
      <View style={{ width: '100%', maxWidth: 936, alignSelf: 'center', overflow: 'hidden', borderRadius: CARD_RADIUS, borderWidth: 1, borderColor: t.divider, backgroundColor: t.surface }}>{children}</View>
    </View>
  );
}

export function ChannelBar({ testID, leading, title, subtitle, onPress }: { testID: string; leading: ReactNode; title: string; subtitle?: string; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      onPress={onPress}
      style={(s) => [
        (s as { focused?: boolean }).focused && { ...focusRing(t), outlineOffset: -2 },
        s.pressed && { opacity: 0.8 },
      ]}
    >
      <View style={{ minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, paddingVertical: 6 }}>
        {leading}
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>
            {title}
          </Text>
          {subtitle ? (
            <Text numberOfLines={1} maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ fontSize: FS.sm, color: t.muted }}>
              {subtitle}
            </Text>
          ) : null}
        </View>
        <ChevronRight size={18} color={t.muted} strokeWidth={2.2} />
      </View>
    </Pressable>
  );
}

/**
 * Über dem Kanal: die Neuigkeit an die Gruppe und ihr nächster Termin, die Zahl der Zusagen wie in der Kalenderliste.
 * Ohne beides nichts.
 */
export function ChannelHead({ rudelId }: { rudelId: string }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const next = useRudelNextEvent(rudelId);
  const news = useChannelNews(rudelId);
  // Handy quer: Da bliebe zwischen Kopf, Reitern und Eingabe kaum eine Nachricht zu sehen
  const o = useWindowDimensions().height < 480 ? undefined : next;
  if (!o && !news) return null;
  return (
    <ChannelFrame>
      {news ? <ChannelNewsRow n={news.n} count={news.count} rudelId={rudelId} /> : null}
      {news && o ? <View style={{ height: 1, backgroundColor: t.divider }} /> : null}
      {o ? (
        <ChannelBar
          testID="channel-next"
          leading={<CalendarDays size={20} color={t.text} strokeWidth={2} />}
          title={`${fmtStart(o, dateLocale(locale))} ${o.title}`}
          subtitle={[placeLabel(o, tr('calendar.video.name')), seats(o, locale)?.text].filter(Boolean).join(', ')}
          onPress={() => router.push(`/events/${o.id}`)}
        />
      ) : null}
    </ChannelFrame>
  );
}
