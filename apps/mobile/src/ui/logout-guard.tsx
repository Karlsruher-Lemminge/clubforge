/** Rückfrage beim Abmelden, wenn Änderungen noch nicht beim Server sind (`logout` in session.tsx): nie still verwerfen. */
import { Modal, StyleSheet, View } from 'react-native';

import { useI18n } from '../i18n';
import { useSession } from '../session';
import { FS } from './fonts';
import { Button, Text } from './kit';
import { CARD_RADIUS, FONT, useTheme } from './theme';

export function LogoutGuard() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { unsent, stay, logout } = useSession();
  if (!unsent) return null;
  return (
    <Modal visible transparent animationType="fade" onRequestClose={stay} statusBarTranslucent>
      <View style={styles.backdrop}>
        <View testID="logout-unsent" style={[styles.box, { backgroundColor: t.surface }]}>
          <Text accessibilityRole="header" style={[FONT.heading, { fontSize: FS.xl, color: t.text }]}>
            {tr('nav.unsent.title')}
          </Text>
          <Text style={{ fontSize: FS.md, lineHeight: 22, color: t.text }}>{tr('nav.unsent.body')}</Text>
          <Button testID="logout-stay" label={tr('nav.unsent.stay')} onPress={stay} />
          <Button testID="logout-discard" kind="ghost" color={t.danger} label={tr('nav.unsent.discard')} onPress={() => void logout(true)} />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 16, backgroundColor: 'rgba(0,0,0,0.45)' },
  box: { width: '100%', maxWidth: 420, padding: 20, gap: 14, borderRadius: CARD_RADIUS },
});
