import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { CLUB } from '../config';
import { useSession } from '../session';
import { Logo } from './brand';
import { FAMILY, FS } from './fonts';
import { Button, Text } from './kit';

/** Anmeldung auf Navy: Logo oder Wortmarke und ein klarer Knopf. */
export function LoginScreen({ reason }: { reason?: string }) {
  const { login } = useSession();
  const [error, setError] = useState<string | null>(null);
  return (
    <View style={[styles.fill, { backgroundColor: CLUB.dark }]}>
      <View style={styles.box}>
        <Logo size={120} />
        <Text accessibilityRole="header" style={styles.brand}>
          {CLUB.name}
        </Text>
        <Text style={styles.sub}>Termine, Zusagen und Rudel – auch offline.</Text>
        {reason ? (
          <Text accessibilityRole="alert" style={styles.reason}>
            {reason}
          </Text>
        ) : null}
        {error ? (
          <Text accessibilityRole="alert" style={styles.reason}>
            {error}
          </Text>
        ) : null}
        <View style={{ alignSelf: 'stretch', marginTop: 8 }}>
          <Button
            testID="login"
            label="Anmelden"
            color={CLUB.accent}
            style={{ minHeight: 52 }}
            onPress={() => login().catch((e) => setError(String(e?.message ?? e)))}
          />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  box: { width: '100%', maxWidth: 380, gap: 12, alignItems: 'center' },
  brand: { fontFamily: FAMILY.display, color: '#ffffff', fontSize: FS.xxxl, textAlign: 'center' },
  sub: { color: '#c9dceb', fontSize: FS.md, textAlign: 'center', lineHeight: 22 },
  reason: { color: '#ffd6d6', fontSize: FS.md, textAlign: 'center' },
});
