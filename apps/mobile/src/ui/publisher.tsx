/**
 * Herausgeber der App (Entwurf Store § 4.2, 4.3): Links zu Datenschutz, Hilfe und Nutzungsbedingungen sowie die
 * Zustimmung vor der ersten Anmeldung. Adressen aus den Build-Variablen (`PUBLISHER`); ohne sie bleibt alles leer.
 */
import { termsAccepted, termsRecord } from '@clubforge/core';
import { useCallback, useEffect, useState } from 'react';
import { Linking, Pressable, StyleSheet, View } from 'react-native';

import { PUBLISHER, TERMS_TO_ACCEPT } from '../config';
import { useI18n } from '../i18n';
import { loadTerms, saveTerms } from '../terms-store';
import { FS } from './fonts';
import { Check } from './icons';
import { Text } from './kit';
import { focusRing, useTheme } from './theme';

export const hasPublisherLinks = Object.values(PUBLISHER).some(Boolean);

export function PublisherLinks() {
  const t = useTheme();
  const { t: tr } = useI18n();
  if (!hasPublisherLinks) return null;
  const link = (id: string, label: string, url: string | null) =>
    url ? (
      <Text testID={`publisher-${id}`} accessibilityRole="link" style={[styles.link, { color: t.text }]} onPress={() => void Linking.openURL(url)}>
        {label}
      </Text>
    ) : null;
  return (
    <View testID="publisher-links" style={styles.links}>
      {link('privacy', tr('auth.store.privacy'), PUBLISHER.privacy)}
      {link('support', tr('auth.store.support'), PUBLISHER.support)}
      {link('terms', tr('auth.store.terms'), PUBLISHER.terms)}
    </View>
  );
}

export interface TermsState {
  /** `null`: Dieser Build fragt nicht. */
  url: string | null;
  accepted: boolean;
  setAccepted: (v: boolean) => void;
}

/** Gespeichert wird beim Ankreuzen, nicht erst nach der Anmeldung: Der Link aus der Mail kann die App neu starten. */
export function useTermsConsent(): TermsState {
  const url = TERMS_TO_ACCEPT;
  const [accepted, setState] = useState(() => termsAccepted(null, url));
  useEffect(() => {
    if (!url) return;
    let off = false;
    void loadTerms().then((raw) => {
      if (!off && termsAccepted(raw, url)) setState(true);
    });
    return () => {
      off = true;
    };
  }, [url]);
  const setAccepted = useCallback(
    (v: boolean) => {
      if (!url) return;
      setState(v);
      // Ohne Speicher gilt die Zustimmung für diesen Start
      void saveTerms(v ? termsRecord(url, new Date().toISOString()) : null).catch(() => undefined);
    },
    [url],
  );
  return { url, accepted, setAccepted };
}

/** Kästchen (nicht vorausgewählt) mit eigenem Link daneben, damit das Lesen nichts ankreuzt. */
export function TermsConsent({ terms, fg, muted }: { terms: TermsState; fg: string; muted: string }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { url, accepted, setAccepted } = terms;
  if (!url) return null;
  return (
    <View testID="terms-consent">
      <Pressable
        testID="terms-accept"
        accessibilityRole="checkbox"
        accessibilityState={{ checked: accepted }}
        accessibilityLabel={tr('auth.store.consent')}
        onPress={() => setAccepted(!accepted)}
        style={(s) => [styles.row, (s as { focused?: boolean }).focused && focusRing(t)]}
      >
        <View style={[styles.box, { borderColor: fg }]}>{accepted ? <Check size={18} color={fg} strokeWidth={3} /> : null}</View>
        <Text style={{ flex: 1, fontSize: FS.md - 1, lineHeight: 21, color: fg }}>{tr('auth.store.consent')}</Text>
      </Pressable>
      <Text testID="terms-read" accessibilityRole="link" style={[styles.link, { color: muted }]} onPress={() => void Linking.openURL(url)}>
        {tr('auth.store.read')}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  links: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 20 },
  // Tippfläche 44 px hoch (NF-A11Y-01)
  link: { fontSize: FS.sm, lineHeight: 20, textDecorationLine: 'underline', paddingVertical: 12 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 },
  box: { width: 24, height: 24, borderWidth: 2, borderRadius: 4, alignItems: 'center', justifyContent: 'center' },
});
