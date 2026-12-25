/**
 * Beispiel-Termin wie im Kalender (SPEC-darstellung F-DAR-03 AK1, F-DAR-04): gewöhnlicher Ausschnitt der App mit
 * denselben Farben und Schriften, darum ändert er sich mit der Darstellung. In `DisplayPreview` zeigt er eine
 * Darstellung, ohne dass sie gewählt ist (Auswahl beim ersten Start).
 */
import { dateLocale, statusLabel } from '@clubforge/core';
import { Pressable, View } from 'react-native';

import { useCalm, useDisplay } from '../display';
import { useI18n } from '../i18n';
import { CalmDayHead, CalmLine, CalmMark } from './calm';
import { dayParts } from './dates';
import { FAMILY, FS } from './fonts';
import { Text } from './kit';
import { accentText, ACTION_RADIUS, CARD_RADIUS, focusRing, FONT, useTheme } from './theme';

export function DisplaySample({ testID }: { testID?: string }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const { readable } = useDisplay().prefs;
  const calm = useCalm();
  const going = statusLabel('going', locale);
  const declined = statusLabel('declined', locale);
  if (calm) {
    const { day, weekday } = dayParts(new Date().toISOString(), dateLocale(locale));
    return (
      <View testID={testID} style={{ gap: 10, padding: 14, borderRadius: CARD_RADIUS, borderWidth: 1, borderColor: t.divider, backgroundColor: t.bg }}>
        <CalmDayHead day={day} line1={tr('calendar.today')} line2={weekday} today />
        <View style={{ gap: 6 }}>
          {/* Zwei beliebige Gruppenfarben: Gruppen haben eigene Farben, unabhängig von der Marke */}
          <CalmLine
            color="#2a7fc1"
            time="06:30"
            title={tr('profile.display.previewTitle')}
            sub={tr('profile.display.previewMeta')}
            mark={(ink, fill) => <CalmMark status="going" ink={ink} fill={fill} />}
          />
          <CalmLine color="#3a9a5b" time="18:00" title={tr('profile.display.previewTitle2')} mark={(ink, fill) => <CalmMark status="maybe" ink={ink} fill={fill} />} />
        </View>
      </View>
    );
  }
  return (
    <View testID={testID} style={{ borderRadius: CARD_RADIUS, overflow: 'hidden', borderWidth: 1, borderColor: t.divider, backgroundColor: t.bg }}>
      <View style={{ paddingVertical: 8, paddingHorizontal: 14, borderTopWidth: 4, borderTopColor: accentText(t), borderBottomWidth: 1, borderBottomColor: t.divider }}>
        <Text style={[FONT.title, { fontSize: 20, lineHeight: 22, color: t.text }]}>{tr('nav.calendar')}</Text>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: readable ? 16 : 12, paddingHorizontal: 14 }}>
        <Text style={{ fontFamily: FAMILY.display, fontSize: 24, lineHeight: 26, color: t.text, minWidth: 54, fontVariant: ['tabular-nums'] }}>06:30</Text>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>
            {tr('profile.display.previewTitle')}
          </Text>
          <Text numberOfLines={1} style={{ fontSize: FS.sm, color: t.muted }}>
            {tr('profile.display.previewMeta')}
          </Text>
        </View>
        {readable ? null : (
          <View style={{ minHeight: 36, paddingHorizontal: 10, borderRadius: ACTION_RADIUS, backgroundColor: t.primary, justifyContent: 'center' }}>
            <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.onPrimary }}>{going}</Text>
          </View>
        )}
      </View>
      {readable ? (
        <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 14, paddingBottom: 16 }}>
          <View style={{ flex: 1, minHeight: 60, borderRadius: ACTION_RADIUS, backgroundColor: t.primary, alignItems: 'center', justifyContent: 'center' }}>
            <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.onPrimary }}>{going}</Text>
          </View>
          <View style={{ flex: 1, minHeight: 60, borderRadius: CARD_RADIUS, borderWidth: 1, borderColor: t.border, alignItems: 'center', justifyContent: 'center' }}>
            <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{declined}</Text>
          </View>
        </View>
      ) : null}
    </View>
  );
}

/** Wahl als Karte mit Radio-Kreis, Titel und Beschreibung (Entwurf: Voreinstellung). */
export function OptionCard({ label, desc, selected, onPress, testID }: { label: string; desc: string; selected: boolean; onPress: () => void; testID: string }) {
  const t = useTheme();
  // „Minimalistisch“: gewählt mit dunklem, kräftigerem Rahmen statt in der Vereinsfarbe
  const calm = useCalm();
  const ring = t.text;
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected, selected }}
      // react-native-web gibt accessibilityState nicht als aria-checked aus; Screenreader im Browser brauchen es
      aria-checked={selected}
      style={(s) => {
        const st = s as { pressed: boolean; focused?: boolean };
        return [
          {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 12,
            minHeight: 56,
            paddingVertical: 10,
            paddingHorizontal: 14,
            borderRadius: CARD_RADIUS,
            borderWidth: 1,
            backgroundColor: selected ? t.surface2 : t.surface,
            borderColor: selected ? ring : t.dark ? 'transparent' : t.divider,
          },
          calm && selected ? { borderWidth: 2, margin: -1 } : null,
          st.focused ? focusRing(t) : null,
          { opacity: st.pressed ? 0.8 : 1 },
        ];
      }}
    >
      <View style={{ width: 20, height: 20, borderRadius: 10, borderWidth: selected ? 6 : 2, borderColor: selected ? ring : t.faint, backgroundColor: t.bg }} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>{label}</Text>
        <Text style={{ fontSize: FS.sm, color: t.muted, lineHeight: 19 }}>{desc}</Text>
      </View>
    </Pressable>
  );
}
