/** Rückfrage, bevor etwas verloren geht: Bleiben ist der kräftige Knopf, Verwerfen der leise. */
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

export function DiscardDialog({ testID, title, body, stay, discard }: { testID: string; title: string; body: string; stay: Answer; discard: Answer }) {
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
            <Button testID={stay.testID} label={stay.label} onPress={stay.onPress} />
            <Button testID={discard.testID} kind="ghost" color={t.danger} label={discard.label} onPress={discard.onPress} />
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
