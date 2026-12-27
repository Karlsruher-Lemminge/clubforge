/**
 * Baustein für jede Frage, die ein Plugin auslöst (Zustimmung, Link nach außen, Handeln im Namen der Person). Das Plugin
 * bestimmt, wann der Dialog erscheint, und kann ihn unter das zweite Enter oder unter laufende Klicks legen. Deshalb:
 *
 * - Der Fokus beginnt auf der Überschrift, nie auf einem Knopf. Screenreader lesen sie vor, Tab führt weiter.
 * - Zustimmen geht erst nach `READY_MS` Ruhe, Ablehnen sofort; gehaltene Tasten zählen nicht (`guardQuestion`).
 * - Holt das Plugin den Fokus immer wieder aus dem Dialog, meldet `onStolen` das: Nein und Plugin beenden.
 *
 * Je Frage ein eigener `key`: Eine zweite Frage im selben Dialog wäre sonst sofort bereit.
 */
import { guardQuestion, READY_MS } from '@clubforge/plugin-host';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Platform, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from '../ui/insets';

import { useI18n } from '../i18n';
import { FS } from '../ui/fonts';
import { Button, Text } from '../ui/kit';
import { AppModal } from '../ui/modal';
import { FONT, RADIUS, useTheme } from '../ui/theme';

export interface AskDialogProps {
  testID: string;
  title: string;
  /** Wer fragt; steht fest über der Überschrift, der Name allein könnte nach der App klingen */
  plugin: { name: string; publisher: string };
  confirm: { label: string; testID: string; onPress: () => void };
  /** Auch für Escape und die Zurück-Taste */
  cancel: { label: string; testID: string; onPress: () => void };
  /** Das Plugin stört den Dialog: als Nein werten und seinen Rahmen schließen */
  onStolen: () => void;
  /** Angaben und höchstens Schalter; was zustimmt oder handelt, ist allein `confirm` */
  children: ReactNode;
}

export function AskDialog(props: AskDialogProps) {
  return (
    // Ein Tippen daneben schließt nicht: Die Antwort soll eine Entscheidung sein
    <AppModal visible transparent animationType="fade" onRequestClose={props.cancel.onPress} statusBarTranslucent {...label(props.title)}>
      <Content {...props} />
    </AppModal>
  );
}

/** Name des Dialogs für Screenreader; react-native-web reicht ihn an `role=dialog` durch, der Typ von Modal kennt ihn nicht */
const label = (title: string) => (Platform.OS === 'web' ? { 'aria-label': title } : {});

/** Erst im Modal, damit Fokus und Wartezeit mit dem sichtbaren Dialog beginnen */
function Content({ testID, title, plugin, confirm, cancel, onStolen, children }: AskDialogProps) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const insets = useSafeAreaInsets();
  const box = useRef<View>(null);
  const heading = useRef<View>(null);
  const [ready, setReady] = useState(false);
  const stolen = useRef(onStolen);
  stolen.current = onStolen;

  useEffect(() => {
    if (Platform.OS !== 'web') {
      const timer = setTimeout(() => setReady(true), READY_MS);
      return () => clearTimeout(timer);
    }
    return guardQuestion({
      box: box.current as unknown as HTMLElement,
      heading: heading.current as unknown as HTMLElement,
      onReady: () => setReady(true),
      onStolen: () => stolen.current(),
    });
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
