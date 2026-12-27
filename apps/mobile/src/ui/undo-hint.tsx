/**
 * Hinweis mit „Rückgängig“ unten in der Chat-Liste, nach Stummschalten, Archivieren und Zurückholen. Eigener Speicher statt
 * Zustand der Liste: Wer in den Details archiviert, sieht ihn erst danach in der Liste, und sie zeichnet dafür nicht neu.
 */
import { undoMillis } from '@clubforge/core';
import { useEffect, useSyncExternalStore } from 'react';
import { AccessibilityInfo, Platform, Pressable, StyleSheet, View } from 'react-native';

import { useI18n } from '../i18n';
import { FS } from './fonts';
import { Text } from './kit';
import { CARD_RADIUS, focusRing, useTheme } from './theme';

interface Hint {
  text: string;
  undo: () => void;
}

let hint: Hint | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let reader = false;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
const put = (next: Hint | null) => {
  clearTimeout(timer);
  hint = next;
  if (next) timer = setTimeout(() => put(null), undoMillis(reader));
  listeners.forEach((l) => l());
};

export function showUndo(text: string, undo: () => void) {
  put({ text, undo });
  // Android und Browser lesen die Live-Region selbst vor
  if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(text);
}

export function UndoHint() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const shown = useSyncExternalStore(subscribe, () => hint, () => null);
  useEffect(() => {
    if (Platform.OS === 'web') return; // der Browser verrät nicht, ob ein Screenreader läuft
    void AccessibilityInfo.isScreenReaderEnabled().then((on) => (reader = on));
    const sub = AccessibilityInfo.addEventListener('screenReaderChanged', (on) => (reader = on));
    return () => sub.remove();
  }, []);
  if (!shown) return null;
  return (
    <View style={[styles.wrap, { pointerEvents: 'box-none' }]}>
      {/* Kein testID mit „chat-“: die Zeilen werden über `chat-<id>` gefunden */}
      <View testID="chats-undo-hint" accessibilityLiveRegion="polite" style={[styles.hint, { backgroundColor: t.text }]}>
        <Text numberOfLines={3} style={{ flex: 1, color: t.bg, fontSize: FS.md }}>
          {shown.text}
        </Text>
        <Pressable
          testID="chats-undo"
          accessibilityRole="button"
          onPress={() => {
            put(null);
            shown.undo();
          }}
          style={({ pressed, ...st }) => [styles.undo, (st as { focused?: boolean }).focused && focusRing(t), pressed && { opacity: 0.7 }]}
        >
          <Text style={{ color: t.bg, fontSize: FS.md, fontWeight: '700', textDecorationLine: 'underline' }}>{tr('chat.swipe.undo')}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: 'absolute', left: 12, right: 12, bottom: 12, alignItems: 'center' },
  hint: { width: '100%', maxWidth: 520, minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 16, paddingRight: 4, paddingVertical: 4, borderRadius: CARD_RADIUS },
  undo: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, borderRadius: CARD_RADIUS },
});
