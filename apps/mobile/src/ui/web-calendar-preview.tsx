/**
 * Vorschau des Kalenders für die Website: Aufbau und Farben wie `templates/web_calendar.html` auf dem Server, Inhalt aus
 * dem Gerät. Zeigt nur die ersten Einträge.
 */
import { dateLocale, fmtDayLong, fmtTime, localDate, meetingAndPlace } from '@clubforge/core';
import { View } from 'react-native';

import { useAllTerms } from '../club-config';
import { jsonIds } from '../event-templates';
import { useI18n } from '../i18n';
import { FS } from './fonts';
import { Text } from './kit';
import { useMissingInPreview, usePublicEvents } from './public-events';
import { CARD_RADIUS, markInk, useTheme } from './theme';

export type WebTheme = 'auto' | 'light' | 'dark';

const LIGHT = { bg: '#ffffff', text: '#17202b', muted: '#4f5d6e', line: '#d5dde6', off: '#b3261e' };
const DARK = { bg: '#0d1620', text: '#eef3f9', muted: '#b3bfcd', line: '#33404f', off: '#ffb4a8' };
// wie `public_place` auf dem Server: Links gehen nicht mit
const LINK = /:\/\/|\bwww\./i;

export function WebCalendarPreview({ form, groups }: { form: { name: string; rudel_ids: string[]; groups_only: boolean; days: number; show_location: boolean; theme: WebTheme }; groups: { id: string; name: string }[] }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const dl = dateLocale(locale);
  const terms = useAllTerms();
  const events = terms.event.other;
  const missing = useMissingInPreview(form.rudel_ids);
  const rows = usePublicEvents(form);
  const ink = (form.theme === 'auto' ? t.dark : form.theme === 'dark') ? DARK : LIGHT;
  const text = { fontSize: FS.md, color: ink.text } as const;
  const small = { fontSize: FS.sm, color: ink.muted } as const;
  const where = (location: string | null) => {
    const place = form.show_location ? meetingAndPlace({ location }).place : null;
    return place && !LINK.test(place) ? place : null;
  };
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{tr('admin.screens.preview')}</Text>
      <View testID="webcal-preview" style={{ backgroundColor: ink.bg, borderRadius: CARD_RADIUS, borderWidth: 1, borderColor: ink.line, padding: 16, gap: 12 }}>
        <Text style={{ fontSize: FS.xl, fontWeight: '700', color: ink.text }}>{form.name.trim() || tr('admin.webcal.namePh')}</Text>
        {rows.length ? null : <Text style={text}>{tr('admin.screens.previewEmpty', { events })}</Text>}
        {rows.map((r, i) => {
          const place = where(r.location);
          const ids = r.visibility === 'club' ? [] : jsonIds(r.rudel_ids);
          const names = groups.filter((g) => ids.includes(g.id) && form.rudel_ids.includes(g.id)).map((g) => g.name);
          return (
            <View key={r.id} style={{ gap: 8 }}>
              {i && localDate(rows[i - 1].start_at) === localDate(r.start_at) ? null : (
                <Text style={{ ...text, fontWeight: '700', paddingBottom: 4, borderBottomWidth: 3, borderBottomColor: markInk(t) }}>{fmtDayLong(r.start_at, dl)}</Text>
              )}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 12 }}>
                <Text style={{ ...text, minWidth: 72, fontWeight: '700', fontVariant: ['tabular-nums'] }}>{r.all_day ? tr('admin.screens.allDay') : fmtTime(r.start_at, dl)}</Text>
                <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 160, minWidth: 0 }}>
                  <Text style={{ ...text, fontWeight: '700', textDecorationLine: r.cancelled_at ? 'line-through' : 'none' }}>{r.title}</Text>
                  {r.cancelled_at ? <Text style={{ fontSize: FS.sm, color: ink.off }}>{tr('admin.screens.cancelled')}</Text> : null}
                  {place ? <Text style={small}>{place}</Text> : null}
                  {names.length ? <Text style={small}>{names.join(', ')}</Text> : null}
                </View>
              </View>
            </View>
          );
        })}
      </View>
      {missing ? <Text testID="preview-missing" style={{ fontSize: FS.sm, color: t.muted }}>{tr('admin.screens.previewMissing', { events, groups: terms.group.other })}</Text> : null}
    </View>
  );
}
