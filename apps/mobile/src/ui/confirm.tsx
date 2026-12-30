/** Rückfrage, bevor etwas verloren geht: Bleiben ist der kräftige Knopf, Verwerfen der leise. */
import type { ReactNode } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { FS } from './fonts';
import { Button, Text } from './kit';
import { AppModal } from './modal';
import { CARD_RADIUS, FONT, useTheme } from './theme';

interface Answer {
  testID: string;
  label: string;
  onPress: () => void;
}

export function DiscardDialog({ testID, title, body, stay, discard, children }: { testID: string; title: string; body: string; stay: Answer; discard?: Answer; children?: ReactNode }) {
  const t = useTheme();
  return (
    <AppModal transparent animationType="fade" onRequestClose={stay.onPress} statusBarTranslucent>
      <View style={styles.backdrop}>
        <View testID={testID} accessibilityViewIsModal style={[styles.box, { backgroundColor: t.surface }]}>
          <ScrollView alwaysBounceVertical={false} contentContainerStyle={styles.content}>
            <Text accessibilityRole="header" style={[FONT.heading, { fontSize: FS.xl, color: t.text }]}>
              {title}
            </Text>
            <Text style={{ fontSize: FS.md, lineHeight: 22, color: t.text }}>{body}</Text>
            {children}
            <Button testID={stay.testID} label={stay.label} onPress={stay.onPress} />
            {discard ? <Button testID={discard.testID} kind="ghost" color={t.danger} label={discard.label} onPress={discard.onPress} /> : null}
          </ScrollView>
        </View>
      </View>
    </AppModal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 16, backgroundColor: 'rgba(0,0,0,0.45)' },
  box: { width: '100%', maxWidth: 420, maxHeight: '90%', borderRadius: CARD_RADIUS },
  content: { padding: 20, gap: 14 },
});
