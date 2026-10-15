/**
 * Melden (F-CHAT-08 AK2): Grund, optional ein Text und „Person außerdem blockieren“. Offline möglich; danach ist der
 * Inhalt für mich zugeklappt. Die gemeldete Person erfährt nicht, wer gemeldet hat (AK3).
 */
import { REPORT_COMMENT_MAX, REPORT_REASONS, reportContent, type ReportReason, type ReportTargetType } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';
import { useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useRules } from '../data';
import { useMe } from '../session';
import { FAMILY, FS } from './fonts';
import { Flag } from './icons';
import { Button, Card, Chip, SwitchRow, Text, TextField } from './kit';
import { useTheme } from './theme';

export interface ReportTarget {
  type: ReportTargetType;
  id: string;
  /** Person hinter dem Inhalt (für „außerdem blockieren“) */
  authorId: string | null;
  authorName?: string | null;
  /** Kurz, was gemeldet wird („Nachricht von …“, „Profil von …“) */
  label: string;
}

export function ReportDialog({ target, onClose }: { target: ReportTarget; onClose: () => void }) {
  const t = useTheme();
  const db = usePowerSync();
  const me = useMe();
  const insets = useSafeAreaInsets();
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [comment, setComment] = useState('');
  const [block, setBlock] = useState(false);
  const [sent, setSent] = useState(false);

  const submit = () => {
    if (!reason) return;
    void reportContent(db, me, { targetType: target.type, targetId: target.id, reason, comment, block, authorId: target.authorId }).then(() => setSent(true));
  };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Schließen" accessibilityRole="button" />
      <View testID="report-sheet" style={[styles.sheet, { backgroundColor: t.surface, paddingBottom: Math.max(insets.bottom, 16) }]}>
        <ScrollView contentContainerStyle={{ padding: 20, gap: 14 }} keyboardShouldPersistTaps="handled">
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Flag size={22} color={t.primary} strokeWidth={1.8} />
            <View style={{ flex: 1 }}>
              <Text accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: FS.xl, color: t.text }}>
                Melden
              </Text>
              <Text style={{ fontSize: FS.sm, color: t.muted }}>{target.label}</Text>
            </View>
          </View>
          {sent ? (
            <>
              <Text testID="report-thanks" style={{ fontSize: FS.md, color: t.text }}>
                Danke, die Meldung wird geprüft. Den Stand siehst du im Profil unter „Meine Meldungen“.
              </Text>
              <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
                <Button testID="report-done" label="Fertig" onPress={onClose} />
              </View>
            </>
          ) : (
            <>
              <Text style={{ fontSize: FS.md, color: t.text }}>Warum meldest du das? Die Person erfährt nicht, wer gemeldet hat.</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {REPORT_REASONS.map((r) => (
                  <Chip key={r.key} testID={`report-reason-${r.key}`} label={r.label} selected={reason === r.key} onPress={() => setReason(r.key)} />
                ))}
              </View>
              <TextField
                testID="report-comment"
                label="Was ist passiert? (optional)"
                help={`${comment.length}/${REPORT_COMMENT_MAX}`}
                value={comment}
                onChangeText={setComment}
                maxLength={REPORT_COMMENT_MAX}
                multiline
              />
              {target.authorId && target.authorId !== me ? (
                <SwitchRow
                  testID="report-block"
                  label={`${target.authorName ?? 'Person'} außerdem blockieren`}
                  help="Keine Direktnachrichten mehr, ihre Nachrichten werden für dich zugeklappt"
                  value={block}
                  onChange={setBlock}
                />
              ) : null}
              <View style={{ flexDirection: 'row', gap: 8, justifyContent: 'flex-end' }}>
                <Button kind="ghost" label="Abbrechen" onPress={onClose} />
                <Button testID="report-submit" kind="danger" label="Melden" disabled={!reason} onPress={submit} />
              </View>
            </>
          )}
        </ScrollView>
      </View>
    </Modal>
  );
}

/** Startseite (AK10): beim ersten Login und nach jeder neuen Fassung die Verhaltensregeln bestätigen. */
export function RulesPrompt() {
  const t = useTheme();
  const { needsAcceptance } = useRules();
  if (!needsAcceptance) return null;
  return (
    <Card testID="rules-prompt" style={{ gap: 8, maxWidth: 720 }}>
      <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>Bitte bestätige die Verhaltensregeln des Vereins</Text>
      <Text style={{ fontSize: FS.sm, color: t.muted }}>Bis dahin kannst du alles lesen, aber nichts schreiben.</Text>
      <Button testID="rules-prompt-open" label="Lesen und bestätigen" onPress={() => router.push('/profil/regeln' as never)} />
    </Card>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: { borderTopLeftRadius: 20, borderTopRightRadius: 20, width: '100%', maxWidth: 560, alignSelf: 'center', maxHeight: '90%' },
});
