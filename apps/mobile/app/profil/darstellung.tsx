/**
 * Profil › Darstellung (SPEC-darstellung § 3, F-DAR-03/04): „Standard“, „Gut lesbar“ oder „Minimalistisch“ und, wenn die Marke es
 * nicht festlegt, hell oder dunkel. Gilt nur auf diesem Gerät (`useDisplay`), der Server erfährt nichts. Die Vorschau oben ist
 * ein gewöhnlicher Ausschnitt der App: Sie nutzt dieselben Farben und Schriften und ändert sich deshalb sofort mit.
 * Die früheren Varianten (Voreinstellungen, Kopf, Dichte, Textgröße einzeln, Startansicht) gibt es bewusst nicht; die
 * Ansicht „Minimalistisch“ ist die eine Alternative zum Aufbau „Startblock“.
 */
import { fontNames } from '@clubforge/core';
import * as L from 'lucide-react-native';
import { View } from 'react-native';

import { useBranding } from '../../src/clubs/branding';
import { LOOK_PREFS, lookOf, LOOKS, type SchemePref, schemeChoices, useDisplay, useIsDark } from '../../src/display';
import { useI18n } from '../../src/i18n';
import { LogoImage } from '../../src/ui/brand';
import { FAMILY, FS } from '../../src/ui/fonts';
import type { IconType } from '../../src/ui/icons';
import { DetailScreen, Text } from '../../src/ui/kit';
import { DisplaySample, OptionCard } from '../../src/ui/display-sample';
import { ChoiceGrid, Panel } from '../../src/ui/profile-kit';
import { RADIUS, useTheme } from '../../src/ui/theme';

const Lock = L.Lock as unknown as IconType;

/** Beispiel-Termin wie im Kalender; bei „Gut lesbar“ mit den deutlichen Zusage-Knöpfen, bei „Minimalistisch“ als farbige Zeile. */
function Preview() {
  const t = useTheme();
  const { t: tr } = useI18n();
  return (
    <View accessibilityLabel={tr('profile.display.preview')} style={{ gap: 6 }}>
      <DisplaySample testID="display-preview" />
      <Text style={{ fontSize: FS.sm - 1, color: t.muted }}>{tr('profile.display.previewCaption')}</Text>
    </View>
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
  const fonts = fontNames(brand.font, brand.customFont);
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
      <Text style={{ fontSize: FS.md - 1, color: t.text }}>{fonts.heading === fonts.body ? tr('profile.display.fontOne', { name: fonts.heading }) : tr('profile.display.font', { heading: fonts.heading, body: fonts.body })}</Text>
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
            {LOOKS.map((look) => (
              <OptionCard
                key={look}
                testID={`display-${look}`}
                label={tr(`profile.display.${look}`)}
                desc={tr(`profile.display.${look}Desc`)}
                selected={lookOf(prefs) === look}
                onPress={() => set(LOOK_PREFS[look])}
              />
            ))}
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
