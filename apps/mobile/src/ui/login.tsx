import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { CLUB } from '../config';
import { useSession } from '../session';
import { Button } from './kit';
import { FONT } from './theme';

export function LoginScreen({ reason }: { reason?: string }) {
  const { login } = useSession();
  const [error, setError] = useState<string | null>(null);
  return (
    <View style={[styles.fill, { backgroundColor: CLUB.dark }]}>
      <View style={styles.box}>
        <Text style={[styles.brand, FONT.heading]}>{CLUB.name}</Text>
        <Text style={styles.sub}>Termine, Zusagen und Rudel – auch offline.</Text>
        {reason ? <Text style={styles.reason}>{reason}</Text> : null}
        {error ? <Text style={styles.reason}>{error}</Text> : null}
        <Button testID="login" label="Anmelden" color={CLUB.accent} onPress={() => login().catch((e) => setError(String(e?.message ?? e)))} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  box: { width: '100%', maxWidth: 380, gap: 16 },
  brand: { color: '#fff', fontSize: 40, textAlign: 'center' },
  sub: { color: '#c9dcee', fontSize: 16, textAlign: 'center' },
  reason: { color: '#ffd6d6', textAlign: 'center' },
});
