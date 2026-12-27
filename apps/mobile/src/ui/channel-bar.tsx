/** Schmale Zeilen zwischen Kopf und Nachrichten: der nächste Termin über dem Kanal, die Gruppe über einem Thema. */
import { dateLocale, fmtStart, placeLabel, seats } from '@clubforge/core';
import { router } from 'expo-router';
import type { ReactNode } from 'react';
import { Pressable, useWindowDimensions, View } from 'react-native';

import { useRudelNextEvent } from '../data';
import { useI18n } from '../i18n';
import { FS } from './fonts';
import { CalendarDays, ChevronRight } from './icons';
import { CONTROL_TEXT_MAX, Text } from './kit';
import { focusRing, useTheme } from './theme';

export function ChannelBar({ testID, leading, title, subtitle, onPress }: { testID: string; leading: ReactNode; title: string; subtitle?: string; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      onPress={onPress}
      style={(s) => [
        { backgroundColor: t.surface, borderBottomWidth: 1, borderBottomColor: t.divider },
        (s as { focused?: boolean }).focused && { ...focusRing(t), outlineOffset: -2 },
        s.pressed && { opacity: 0.8 },
      ]}
    >
      <View style={{ width: '100%', maxWidth: 960, alignSelf: 'center', minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 6 }}>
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

/** Nächster Termin der Gruppe; die Zahl der Zusagen wie in der Kalenderliste. Ohne anstehenden Termin nichts. */
export function NextEventBar({ rudelId }: { rudelId: string }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const o = useRudelNextEvent(rudelId);
  // Handy quer: Da bliebe zwischen Kopf, Reitern und Eingabe kaum eine Nachricht zu sehen
  const low = useWindowDimensions().height < 480;
  if (!o || low) return null;
  return (
    <ChannelBar
      testID="channel-next"
      leading={<CalendarDays size={20} color={t.text} strokeWidth={2} />}
      title={`${fmtStart(o, dateLocale(locale))} ${o.title}`}
      subtitle={[placeLabel(o, tr('calendar.video.name')), seats(o, locale)?.text].filter(Boolean).join(', ')}
      onPress={() => router.push(`/termin/${o.id}`)}
    />
  );
}
