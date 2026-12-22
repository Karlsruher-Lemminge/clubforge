/**
 * Dialoge der App zu einem Plugin: Zustimmung und Link nach außen. Sie liegen über dem Rahmen, und das Plugin beeinflusst
 * darin nur seinen Namen (vom Admin geprüft) und das Ziel des Links, das vollständig dasteht.
 */
import { consentText } from '@clubforge/core';
import type { ConsentAsk } from '@clubforge/plugin-host';
import { type ReactNode, useState } from 'react';
import { Linking, Modal, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useI18n } from '../i18n';
import { FS } from '../ui/fonts';
import { Button, SwitchRow, Text } from '../ui/kit';
import { FONT, RADIUS, useTheme } from '../ui/theme';
import { useConsentTerms } from './data';

function Dialog({ testID, title, onClose, children }: { testID: string; title: string; onClose: () => void; children: ReactNode }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  return (
    // Ein Tippen daneben schließt nicht: Die Antwort soll eine Entscheidung sein
    <Modal visible transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <View style={styles.backdrop}>
        <View testID={testID} accessibilityViewIsModal style={[styles.box, { backgroundColor: t.surface, marginBottom: Math.max(insets.bottom, 16) }]}>
          <ScrollView contentContainerStyle={{ padding: 20, gap: 14 }}>
            <Text accessibilityRole="header" style={[FONT.heading, { fontSize: FS.xl, color: t.text }]}>
              {title}
            </Text>
            {children}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

export function ConsentDialog({ name, ask, onAnswer }: { name: string; ask: ConsentAsk; onAnswer: (extra: string[] | null) => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const terms = useConsentTerms();
  const [extra, setExtra] = useState<string[]>([]);
  const body = { fontSize: FS.md, lineHeight: 22, color: t.text };
  return (
    <Dialog testID="plugin-consent" title={tr('plugins.consent.title', { name })} onClose={() => onAnswer(null)}>
      <Text style={body}>{tr('plugins.consent.intro')}</Text>
      <View style={{ gap: 6 }}>
        {ask.required.map((s) => (
          <Text key={s} testID={`plugin-consent-${s}`} style={body}>
            • {consentText(s, locale, terms)}
          </Text>
        ))}
      </View>
      {ask.optional.length ? (
        <View style={{ gap: 4, borderTopWidth: 1, borderTopColor: t.divider, paddingTop: 12 }}>
          <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('plugins.consent.optional')}</Text>
          {ask.optional.map((s) => (
            <SwitchRow
              key={s}
              testID={`plugin-consent-${s}`}
              label={consentText(s, locale, terms)}
              help={tr('plugins.background')}
              value={extra.includes(s)}
              onChange={(on) => setExtra((now) => (on ? [...now, s] : now.filter((x) => x !== s)))}
            />
          ))}
        </View>
      ) : null}
      <Text style={{ fontSize: FS.sm, lineHeight: 19, color: t.muted }}>{tr('plugins.consent.revocable')}</Text>
      <Button testID="plugin-consent-allow" label={tr('plugins.consent.allow')} onPress={() => onAnswer(extra)} />
      <Button testID="plugin-consent-deny" kind="secondary" label={tr('plugins.consent.deny')} onPress={() => onAnswer(null)} />
    </Dialog>
  );
}

export function ExternalDialog({ name, url, onAnswer }: { name: string; url: string; onAnswer: (opened: boolean) => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  return (
    <Dialog testID="plugin-external" title={tr('plugins.external.title')} onClose={() => onAnswer(false)}>
      <Text style={{ fontSize: FS.md, lineHeight: 22, color: t.text }}>{tr('plugins.external.intro', { name })}</Text>
      <Text testID="plugin-external-url" selectable style={{ fontSize: FS.md, lineHeight: 22, fontWeight: '700', color: t.text }}>
        {url}
      </Text>
      <Text style={{ fontSize: FS.sm, lineHeight: 19, color: t.muted }}>{tr('plugins.external.warn')}</Text>
      {/* Öffnen im Tippen selbst, sonst hält der Browser es für ein Pop-up */}
      <Button testID="plugin-external-open" label={tr('plugins.external.open')} onPress={() => (void Linking.openURL(url), onAnswer(true))} />
      <Button testID="plugin-external-cancel" kind="secondary" label={tr('common.cancel')} onPress={() => onAnswer(false)} />
    </Dialog>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', padding: 16 },
  box: { borderRadius: RADIUS * 2, width: '100%', maxWidth: 520, maxHeight: '90%', alignSelf: 'center' },
});
