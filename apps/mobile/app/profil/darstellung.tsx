/**
 * Profil › Darstellung (SPEC-darstellung § 6, F-DAR-02): „Standard“ oder „Gut lesbar“ und, wenn die Marke es nicht
 * festlegt, hell oder dunkel. Gilt nur auf diesem Gerät (`useDisplay`), der Server erfährt nichts. Die Vorschau oben ist
 * ein gewöhnlicher Ausschnitt der App: Sie nutzt dieselben Farben und Schriften und ändert sich deshalb sofort mit.
 * Die früheren Varianten (Voreinstellungen, Kopf, Dichte, Textgröße einzeln, Startansicht) gibt es bewusst nicht.
 */
import { FONT_SETS, statusLabel } from '@clubforge/core';
import * as L from 'lucide-react-native';
import { Pressable, View } from 'react-native';

import { useBranding } from '../../src/clubs/branding';
import { type SchemePref, schemeChoices, useDisplay, useIsDark } from '../../src/display';
import { useI18n } from '../../src/i18n';
import { LogoImage } from '../../src/ui/brand';
import { FAMILY, FS } from '../../src/ui/fonts';
import type { IconType } from '../../src/ui/icons';
import { DetailScreen, Text } from '../../src/ui/kit';
import { ChoiceGrid, Panel } from '../../src/ui/profile-kit';
import { accentText, focusRing, FONT, RADIUS, useTheme } from '../../src/ui/theme';

const Lock = L.Lock as unknown as IconType;

/** Ein Beispiel-Termin wie im Kalender; bei „Gut lesbar“ mit den deutlichen Zusage-Knöpfen. */
function Preview() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const { readable } = useDisplay().prefs;
  const going = statusLabel('going', locale);
  const declined = statusLabel('declined', locale);
  return (
    <View accessibilityLabel={tr('profile.display.preview')} style={{ gap: 6 }}>
      <View testID="display-preview" style={{ borderRadius: RADIUS, overflow: 'hidden', borderWidth: 1, borderColor: t.divider, backgroundColor: t.bg }}>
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
            <View style={{ minHeight: 36, paddingHorizontal: 10, borderRadius: RADIUS, backgroundColor: t.primary, justifyContent: 'center' }}>
              <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.onPrimary }}>{going}</Text>
            </View>
          )}
        </View>
        {readable ? (
          <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 14, paddingBottom: 16 }}>
            <View style={{ flex: 1, minHeight: 60, borderRadius: RADIUS, backgroundColor: t.primary, alignItems: 'center', justifyContent: 'center' }}>
              <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.onPrimary }}>{going}</Text>
            </View>
            <View style={{ flex: 1, minHeight: 60, borderRadius: RADIUS, borderWidth: 1, borderColor: t.border, alignItems: 'center', justifyContent: 'center' }}>
              <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{declined}</Text>
            </View>
          </View>
        ) : null}
      </View>
      <Text style={{ fontSize: FS.sm - 1, color: t.muted }}>{tr('profile.display.previewCaption')}</Text>
    </View>
  );
}

/** Wahl als Karte mit Radio-Kreis, Titel und Beschreibung (Entwurf: Voreinstellung). */
function OptionCard({ label, desc, selected, onPress, testID }: { label: string; desc: string; selected: boolean; onPress: () => void; testID: string }) {
  const t = useTheme();
  const ring = accentText(t);
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected, selected }}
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
            borderRadius: RADIUS,
            borderWidth: 1,
            backgroundColor: selected ? t.surface2 : t.surface,
            borderColor: selected ? ring : t.dark ? 'transparent' : t.divider,
          },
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

/** Was der Verein festlegt: Logo, Farben und Schriftpaar. Nur zur Ansicht. */
function FromClub() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const brand = useBranding();
  const dark = useIsDark();
  const c = dark ? brand.colors.dark : brand.colors.light;
  const swatches: { key: string; color: string }[] = [
    ...(dark && c.background ? [{ key: 'background', color: c.background }] : []),
    { key: 'navy', color: c.navy },
    { key: 'primary', color: c.primary },
    { key: 'accent', color: c.accent },
    { key: 'signal', color: c.signal },
  ];
  const fonts = FONT_SETS[brand.font];
  return (
    <Panel dashed testID="display-club" style={{ padding: 14, gap: 10 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Lock size={15} color={t.text} strokeWidth={2.2} />
        <Text accessibilityRole="header" style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>
          {tr('profile.display.clubTitle')}
        </Text>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <View
          accessibilityLabel={tr('profile.display.logo', { name: brand.name })}
          style={{ width: 40, height: 40, borderRadius: RADIUS, backgroundColor: t.navy, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}
        >
          {brand.logo ? (
            <LogoImage uri={brand.logo} size={34} />
          ) : (
            <Text style={{ fontFamily: FAMILY.display, fontSize: FS.lg, color: t.onNavy }}>{brand.name.slice(0, 1)}</Text>
          )}
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {swatches.map((s) => (
            <View
              key={s.key}
              testID={`display-color-${s.key}`}
              accessibilityLabel={tr(`profile.display.color.${s.key}`)}
              style={{ width: 28, height: 28, borderRadius: RADIUS, backgroundColor: s.color, borderWidth: 1, borderColor: t.border }}
            />
          ))}
        </View>
      </View>
      <Text style={{ fontSize: FS.md - 1, color: t.text }}>{tr('profile.display.font', { heading: fonts.heading, body: fonts.body })}</Text>
      <Text style={{ fontSize: FS.sm, color: t.muted, lineHeight: 19 }}>{tr('profile.display.clubBody')}</Text>
    </Panel>
  );
}

export default function Display() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { prefs, set } = useDisplay();
  const brand = useBranding();
  const choices = schemeChoices(brand.schemeDefault, prefs.scheme);
  const start = tr(`profile.display.scheme.${brand.schemeDefault}`);
  return (
    <DetailScreen testID="display-page" title={tr('profile.display.title')} back="/profil">
      <View style={{ maxWidth: 720, width: '100%', gap: 20 }}>
        <Preview />

        <View style={{ gap: 8 }}>
          <Text accessibilityRole="header" style={{ fontSize: FS.lg, fontWeight: '700', color: t.text }}>
            {tr('profile.display.modeTitle')}
          </Text>
          <View accessibilityRole="radiogroup" accessibilityLabel={tr('profile.display.modeTitle')} style={{ gap: 6 }}>
            <OptionCard
              testID="display-standard"
              label={tr('profile.display.standard')}
              desc={tr('profile.display.standardDesc')}
              selected={!prefs.readable}
              onPress={() => set({ readable: false })}
            />
            <OptionCard
              testID="display-readable"
              label={tr('profile.display.readable')}
              desc={tr('profile.display.readableDesc')}
              selected={prefs.readable}
              onPress={() => set({ readable: true })}
            />
          </View>
        </View>

        <View style={{ gap: 8 }} testID="display-scheme">
          <Text accessibilityRole="header" style={{ fontSize: FS.lg, fontWeight: '700', color: t.text }}>
            {tr('profile.display.schemeTitle')}
          </Text>
          {brand.scheme === 'choice' ? (
            <ChoiceGrid<SchemePref>
              label={tr('profile.display.schemeTitle')}
              value={choices.value}
              onChange={(scheme) => set({ scheme })}
              options={choices.options.map((s) => ({
                key: s,
                label: s === 'club' ? tr('profile.display.scheme.club', { start }) : tr(`profile.display.scheme.${s}`),
                testID: `display-scheme-${s}`,
              }))}
            />
          ) : (
            <Text testID="display-scheme-fixed" style={{ fontSize: FS.md - 1, color: t.muted }}>
              {tr(`profile.display.fixed.${brand.scheme}`)}
            </Text>
          )}
        </View>

        <FromClub />

        <Text testID="display-device-only" style={{ fontSize: FS.sm, color: t.muted }}>
          {tr('profile.display.deviceOnly')}
        </Text>
      </View>
    </DetailScreen>
  );
}
