/**
 * Baustein für jede Frage, die ein Plugin auslöst (Zustimmung, Link nach außen, Handeln im Namen der Person). Das Plugin
 * bestimmt, wann der Dialog erscheint, und kann ihn unter einen Doppelklick oder das zweite Enter legen. Deshalb:
 *
 * - Der Fokus beginnt auf der Überschrift, nie auf einem Knopf. Screenreader lesen sie vor, Tab führt weiter.
 * - Zustimmen geht erst nach `READY_MS`; Ablehnen geht sofort.
 * - Eine gehaltene Taste zählt nicht.
 *
 * Je Frage ein eigener `key`: Eine zweite Frage im selben Dialog wäre sonst sofort bereit.
 */
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Modal, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useI18n } from '../i18n';
import { FS } from '../ui/fonts';
import { Button, Text } from '../ui/kit';
import { FONT, RADIUS, useTheme } from '../ui/theme';

export const READY_MS = 1000;

export interface AskDialogProps {
  testID: string;
  title: string;
  /** Wer fragt; steht fest über der Überschrift, der Name allein könnte nach der App klingen */
  plugin: { name: string; publisher: string };
  confirm: { label: string; testID: string; onPress: () => void };
  /** Auch für Escape und die Zurück-Taste */
  cancel: { label: string; testID: string; onPress: () => void };
  /** Angaben und höchstens Schalter; was zustimmt oder handelt, ist allein `confirm` */
  children: ReactNode;
}

export function AskDialog(props: AskDialogProps) {
  return (
    // Ein Tippen daneben schließt nicht: Die Antwort soll eine Entscheidung sein
    <Modal visible transparent animationType="fade" onRequestClose={props.cancel.onPress} statusBarTranslucent>
      <Content {...props} />
    </Modal>
  );
}

/** Erst im Modal, damit Fokus und Wartezeit mit dem sichtbaren Dialog beginnen */
function Content({ testID, title, plugin, confirm, cancel, children }: AskDialogProps) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const insets = useSafeAreaInsets();
  const box = useRef<View>(null);
  const heading = useRef<View>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setReady(true), READY_MS);
    if (Platform.OS !== 'web') return () => clearTimeout(timer);
    const el = box.current as unknown as HTMLElement;
    (heading.current as unknown as HTMLElement).focus();
    const held = (e: KeyboardEvent) => {
      if (e.repeat && (e.key === 'Enter' || e.key === ' ')) (e.preventDefault(), e.stopPropagation());
    };
    el.addEventListener('keydown', held, true);
    return () => (clearTimeout(timer), el.removeEventListener('keydown', held, true));
  }, []);

  return (
    <View style={styles.backdrop}>
      <View ref={box} testID={testID} accessibilityViewIsModal style={[styles.box, { backgroundColor: t.surface, marginBottom: Math.max(insets.bottom, 16) }]}>
        <ScrollView contentContainerStyle={{ padding: 20, gap: 14 }}>
          <Text testID={`${testID}-from`} style={{ fontSize: FS.sm, color: t.muted }}>
            {tr('plugins.ask.from', plugin)}
          </Text>
          <View ref={heading} testID={`${testID}-title`} tabIndex={-1} style={styles.heading}>
            <Text accessibilityRole="header" style={[FONT.heading, { fontSize: FS.xl, color: t.text }]}>
              {title}
            </Text>
          </View>
          {children}
          <Button testID={confirm.testID} label={confirm.label} disabled={!ready} onPress={confirm.onPress} />
          <Button testID={cancel.testID} kind="secondary" label={cancel.label} onPress={cancel.onPress} />
        </ScrollView>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', padding: 16 },
  box: { borderRadius: RADIUS * 2, width: '100%', maxWidth: 520, maxHeight: '90%', alignSelf: 'center' },
  // Kein Bedienelement: Der Fokus dient nur dem Vorlesen und dem Weg mit Tab
  heading: { outlineWidth: 0 },
});
