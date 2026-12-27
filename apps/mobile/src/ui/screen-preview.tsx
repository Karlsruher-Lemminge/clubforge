/**
 * Vorschau eines Bildschirms in der Verwaltung: Aufbau und Farben wie `templates/screen_page.html` auf dem Server, Inhalt
 * aus dem Gerät. Zeigt nur die ersten Einträge; was die Seite selbst zeigt, entscheidet `cf_screen`.
 */
import { dateLocale, fmtDayLong, fmtTime, localDate } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { View } from 'react-native';

import { useAllTerms } from '../club-config';
import { useBranding } from '../clubs/branding';
import { useNowIso } from '../data';
import { useI18n } from '../i18n';
import { FS } from './fonts';
import { Text } from './kit';
import { useMissingInPreview, usePublicEvents } from './public-events';
import { CARD_RADIUS, useTheme } from './theme';

const Q_NEWS = `SELECT id, title FROM news_post WHERE published = 1 AND audience = 'club' AND published_at > ? ORDER BY published_at DESC LIMIT 3`;

// feste Farben der Seite, unabhängig von hell und dunkel in der App
const INK = { bg: '#04162b', text: '#f4f7fb', muted: '#b4c3d6', off: '#ffb4a8' };

export function ScreenPreview({ form }: { form: { name: string; rudel_ids: string[]; days: number; show_location: boolean; show_news: boolean } }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const dl = dateLocale(locale);
  const club = useBranding().name;
  const terms = useAllTerms();
  const events = terms.event.other;
  const missing = useMissingInPreview(form.rudel_ids);
  const now = useNowIso(60_000);
  const rows = usePublicEvents(form);
  const { data: news } = useQuery<{ id: string; title: string }>(Q_NEWS, [new Date(Date.parse(now) - 14 * 86_400_000).toISOString()]);
  const text = { fontSize: FS.md, color: INK.text } as const;
  const small = { fontSize: FS.sm, color: INK.muted } as const;
  const head = (label: string) => (
    <Text style={{ ...text, fontWeight: '700', paddingBottom: 4, borderBottomWidth: 2, borderBottomColor: t.primary }}>{label}</Text>
  );
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{tr('admin.screens.preview')}</Text>
      <View testID="screen-preview" style={{ backgroundColor: INK.bg, borderRadius: CARD_RADIUS, padding: 18, gap: 12 }}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: 10 }}>
          <Text style={{ fontSize: FS.xl, fontWeight: '700', color: INK.text }}>{form.name.trim() || tr('admin.screens.namePh')}</Text>
          <Text style={small}>{club}</Text>
        </View>
        {rows.length ? null : <Text style={text}>{tr('admin.screens.previewEmpty', { events })}</Text>}
        {rows.map((r, i) => (
          <View key={r.id} style={{ gap: 8 }}>
            {i && localDate(rows[i - 1].start_at) === localDate(r.start_at) ? null : head(fmtDayLong(r.start_at, dl))}
            <View style={{ flexDirection: 'row', gap: 12 }}>
              <Text style={{ ...text, minWidth: 56, fontWeight: '700', fontVariant: ['tabular-nums'] }}>{r.all_day ? tr('admin.screens.allDay') : fmtTime(r.start_at, dl)}</Text>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ ...text, fontWeight: '700', textDecorationLine: r.cancelled_at ? 'line-through' : 'none' }}>{r.title}</Text>
                {r.cancelled_at ? <Text style={{ fontSize: FS.sm, color: INK.off }}>{tr('admin.screens.cancelled')}</Text> : null}
                {form.show_location && r.location ? <Text style={small}>{r.location}</Text> : null}
              </View>
            </View>
          </View>
        ))}
        {form.show_news && news.length ? (
          <View style={{ gap: 8 }}>
            {head(tr('admin.screens.previewNews'))}
            {news.map((n) => (
              <Text key={n.id} style={text}>{n.title}</Text>
            ))}
          </View>
        ) : null}
      </View>
      {missing ? <Text testID="preview-missing" style={{ fontSize: FS.sm, color: t.muted }}>{tr('admin.screens.previewMissing', { events, groups: terms.group.other })}</Text> : null}
    </View>
  );
}
