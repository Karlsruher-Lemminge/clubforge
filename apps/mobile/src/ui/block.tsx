/**
 * Blockieren mit angebotener Meldung (Entwurf 2026-12-22 § 4.3): Die Blockade bleibt privat und gilt sofort. „Auch der
 * Moderation melden“ ist eine bewusste Wahl (Standard aus); dann folgt das normale Melde-Formular, weil eine Meldung einen
 * Grund braucht. Wer es dort abbricht, hat die Person trotzdem blockiert.
 */
import { blockMember } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { useState } from 'react';
import { Modal, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useI18n } from '../i18n';
import { useMe } from '../session';
import { FS } from './fonts';
import { X } from './icons';
import { Button, IconButton, SwitchRow, Text } from './kit';
import { ReportDialog, type ReportTarget } from './report';
import { CARD_RADIUS, FONT, RADIUS, useTheme } from './theme';

export interface BlockRequest {
  memberId: string;
  name: string | null;
  /** Was die Meldung nennt: die Nachricht, bei der jemand blockiert, sonst das Profil */
  target: Pick<ReportTarget, 'type' | 'id' | 'label'>;
}

export function BlockDialog({ request, onClose }: { request: BlockRequest; onClose: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const db = usePowerSync();
  const me = useMe();
  const insets = useSafeAreaInsets();
  const [report, setReport] = useState(false);
  const [reporting, setReporting] = useState(false);
  const name = request.name ?? tr('moderation.thePerson');

  // Ohne authorId bietet das Formular das Blockieren nicht noch einmal an
  if (reporting) return <ReportDialog target={{ ...request.target, authorId: null }} onClose={onClose} />;

  const submit = () => {
    void blockMember(db, me, request.memberId);
    if (report) setReporting(true);
    else onClose();
  };
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel={tr('common.close')} accessibilityRole="button" />
      <View testID="block-sheet" accessibilityViewIsModal style={[styles.sheet, { backgroundColor: t.bg, borderColor: t.border, paddingBottom: Math.max(insets.bottom, 16) }]}>
        <View style={styles.head}>
          <Text accessibilityRole="header" style={[FONT.title, { flex: 1, fontSize: FS.xxl - 4, color: t.text }]}>
            {tr('content.block.title', { name })}
          </Text>
          <IconButton testID="block-close" icon={X} label={tr('common.close')} onPress={onClose} />
        </View>
        <Text style={{ fontSize: FS.md, lineHeight: 22, color: t.text }}>{tr('content.block.help')}</Text>
        <View style={{ borderRadius: CARD_RADIUS, overflow: 'hidden', backgroundColor: t.surface }}>
          <SwitchRow testID="block-report" label={tr('content.block.report')} help={tr('content.block.reportHelp')} value={report} onChange={setReport} />
        </View>
        <Button testID="block-submit" kind="danger" label={report ? tr('content.block.submitReport') : tr('content.block.submit')} onPress={submit} style={{ minHeight: 52 }} />
        <Button kind="ghost" label={tr('common.cancel')} onPress={onClose} />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.6)' },
  sheet: { borderTopLeftRadius: RADIUS, borderTopRightRadius: RADIUS, borderTopWidth: 1, width: '100%', maxWidth: 560, alignSelf: 'center', marginTop: 'auto', paddingHorizontal: 16, paddingTop: 12, gap: 14 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8 },
});
