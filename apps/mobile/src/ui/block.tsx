/**
 * Blockieren mit angebotener Meldung (Entwurf 2026-12-22 § 4.3): Die Blockade bleibt privat und gilt sofort. „Auch der
 * Moderation melden“ ist eine bewusste Wahl (Standard aus); dann folgt das normale Melde-Formular, weil eine Meldung einen
 * Grund braucht. Wer es dort abbricht, hat die Person trotzdem blockiert.
 */
import { blockMember } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { useState } from 'react';

import { useI18n } from '../i18n';
import { useMe } from '../session';
import { FS } from './fonts';
import { Button, Group, SwitchRow, Text } from './kit';
import { ReportDialog, type ReportTarget } from './report';
import { Sheet } from './sheet';
import { useTheme } from './theme';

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
    <Sheet testID="block-sheet" onClose={onClose} title={tr('content.block.title', { name })} background={t.bg} footer={<Button testID="block-submit" kind="danger" label={report ? tr('content.block.submitReport') : tr('content.block.submit')} onPress={submit} />}>
      <Text style={{ fontSize: FS.md, lineHeight: 22, color: t.text }}>{tr('content.block.help')}</Text>
      <Group>
        <SwitchRow testID="block-report" label={tr('content.block.report')} help={tr('content.block.reportHelp')} value={report} onChange={setReport} />
      </Group>
    </Sheet>
  );
}
