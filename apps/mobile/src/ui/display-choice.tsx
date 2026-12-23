/**
 * Darstellung beim ersten Start wählen (SPEC-darstellung F-DAR-04 AK1): Auf einem Gerät ohne gespeicherte Darstellung
 * steht vor der App einmal die Wahl zwischen „Standard“, „Gut lesbar“, „Minimalistisch“ und „Minimalistisch und gut lesbar“, jede mit einem
 * Beispiel in ihrer Darstellung. „Standard“ ist vorgewählt; „Weiter“ speichert die Wahl auf dem Gerät (auch „Standard“), danach erscheint
 * die Seite nicht mehr. Ändern lässt es sich unter Profil › Darstellung.
 */
import { StatusBar } from 'expo-status-bar';
import { type ReactNode, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { type DisplayLook, DisplayPreview, LOOK_PREFS, LOOKS, useDisplay } from '../display';
import { useI18n } from '../i18n';
import { LogoTile } from './brand';
import { DisplaySample, OptionCard } from './display-sample';
import { FS } from './fonts';
import { Button, Text } from './kit';
import { useWidthClass } from './layout';
import { FONT, useTheme } from './theme';

export function DisplayChoiceGate({ children }: { children: ReactNode }) {
  const { loaded, chosen } = useDisplay();
  const t = useTheme();
  // Bis der gespeicherte Stand gelesen ist, nichts zeigen: sonst blitzte die Wahl bei jedem Start kurz auf
  if (!loaded) return <View style={{ flex: 1, backgroundColor: t.bg }} />;
  if (!chosen) return <DisplayChoice />;
  return <>{children}</>;
}

function DisplayChoice() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { set } = useDisplay();
  const insets = useSafeAreaInsets();
  const columns = useWidthClass() !== 'phone';
  const [look, setLook] = useState<DisplayLook>('standard');
  return (
    <ScrollView
      testID="display-choice"
      style={{ flex: 1, backgroundColor: t.bg }}
      contentContainerStyle={[styles.scroll, { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 }]}
    >
      <StatusBar style={t.dark ? 'light' : 'dark'} />
      <View style={[styles.inner, columns && { maxWidth: 960 }]}>
        <View style={{ gap: 8, maxWidth: 640 }}>
          <LogoTile size={48} />
          <Text accessibilityRole="header" style={[FONT.heading, { fontSize: FS.xxl, lineHeight: 34, color: t.text }]}>
            {tr('profile.display.choiceTitle')}
          </Text>
          <Text style={{ fontSize: FS.md, color: t.muted, lineHeight: 22 }}>{tr('profile.display.choiceBody')}</Text>
        </View>
        <View accessibilityRole="radiogroup" accessibilityLabel={tr('profile.display.choiceTitle')} style={[{ gap: 16 }, columns && { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'stretch' }]}>
          {LOOKS.map((l) => (
            // Ab Tablet zwei mal zwei: vier Spalten wären für Beschreibung und Beispiel zu schmal
            <View key={l} style={[{ gap: 8 }, columns && { flexBasis: '48%', flexGrow: 1, minWidth: 0 }]}>
              <OptionCard
                testID={`display-choice-${l}`}
                label={tr(`profile.display.${l}`)}
                desc={tr(`profile.display.${l}Desc`)}
                selected={look === l}
                onPress={() => setLook(l)}
              />
              {/* Beispiel in der jeweiligen Darstellung, unabhängig von der gerade gewählten; ein Tipp darauf wählt sie auch
                  (für Screenreader genügt die Karte darüber) */}
              <Pressable onPress={() => setLook(l)} accessible={false} focusable={false} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
                <DisplayPreview prefs={LOOK_PREFS[l]}>
                  <DisplaySample testID={`display-choice-sample-${l}`} />
                </DisplayPreview>
              </Pressable>
            </View>
          ))}
        </View>
        <View style={{ gap: 10, alignItems: columns ? 'flex-start' : 'stretch' }}>
          <Button testID="display-choice-confirm" label={tr('profile.display.choiceConfirm')} onPress={() => set(LOOK_PREFS[look])} />
          <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('profile.display.choiceLater')}</Text>
        </View>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { paddingHorizontal: 16, alignItems: 'center' },
  inner: { width: '100%', maxWidth: 640, gap: 24 },
});
