/**
 * Melden (F-CHAT-08 AK2): Grund, optional ein Text und „Person außerdem blockieren“. Offline möglich; danach ist der
 * Inhalt für mich zugeklappt. Die gemeldete Person erfährt nicht, wer gemeldet hat (AK3).
 *
 * Online wartet der Dialog kurz auf das Ergebnis des Commands und zeigt „Danke“ oder den Grund der Ablehnung. Offline
 * (oder ohne Antwort) sagt er, dass gesendet wird, sobald eine Verbindung besteht; eine spätere Ablehnung zeigt dann
 * der Hinweis für abgelehnte Commands (shell.tsx, ResultToasts).
 */
import {
  REPORT_COMMENT_MAX,
  REPORT_REASONS,
  reportContent,
  reportId,
  reportResult,
  type ReportReason,
  type ReportResult,
  type ReportTargetType,
} from '@clubforge/core';
import { usePowerSync, useQuery, useStatus } from '@powersync/react';
import { router } from 'expo-router';
import { type ReactNode, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useRules } from '../data';
import { useI18n } from '../i18n';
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

/** So lange wartet der Dialog online auf das Ergebnis, danach „wird gesendet, sobald …“ */
const RESULT_WAIT_MS = 8000;

// Ergebnisse, die ein offener Melde-Dialog selbst zeigt: Der allgemeine Hinweis lässt sie aus, bis der Dialog zu ist.
const claimed = new Set<string>();
const listeners = new Set<() => void>();
let claimVersion = 0;
function setClaim(id: string, on: boolean) {
  if (on) claimed.add(id);
  else claimed.delete(id);
  claimVersion += 1;
  listeners.forEach((l) => l());
}
/** Für ResultToasts: Command-IDs, deren Ergebnis gerade ein Melde-Dialog zeigt. */
export function useClaimedResults(): ReadonlySet<string> {
  const version = useSyncExternalStore(subscribeClaims, () => claimVersion);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- neue Menge je Version, damit abhängige Memos neu rechnen
  return useMemo(() => new Set(claimed), [version]);
}
function subscribeClaims(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

interface ResultRow {
  ok: number;
  code: string | null;
  detail: string | null;
  result: string | null;
}

type Phase = 'form' | 'sending' | 'queued' | 'done';
type Tr = ReturnType<typeof useI18n>['t'];

/** Stand einer eigenen Meldung, gleiche Fälle wie `reportStatusText` in core, in der Sprache der Oberfläche. */
function ownStatus(tr: Tr, status: string, outcome: string | null): string {
  switch (outcome) {
    case 'removed':
    case 'violation':
    case 'no_violation':
      return tr(`moderation.outcome.${outcome}`);
    default:
      break;
  }
  if (status === 'dismissed' || status === 'actioned') return tr('moderation.decided');
  return tr('moderation.reviewing');
}

/** Ablehnungstext wie `reportResult`, aber aus dem Katalog. Unbekannte Server-Details bleiben unverändert. */
function rejectionDetail(tr: Tr, row: ResultRow | undefined): string {
  const code = row?.code ?? '';
  if (code === 'report_limit') return tr('moderation.reject.limit');
  if (code === 'not_found') return tr('moderation.reject.notFound');
  if (code === 'forbidden') return tr('moderation.reject.forbidden');
  if (/^\d+$/.test(code)) return tr('moderation.reject.failed');
  // Leerer Detail-Text bleibt leer, wie `??` in `reportResult` (nicht der allgemeine Fehlersatz).
  if (row?.detail != null) return row.detail;
  return tr('moderation.reject.failed');
}

export function ReportDialog({ target, onClose }: { target: ReportTarget; onClose: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const db = usePowerSync();
  const me = useMe();
  const status = useStatus();
  const insets = useSafeAreaInsets();
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [comment, setComment] = useState('');
  const [block, setBlock] = useState(false);
  const [phase, setPhase] = useState<Phase>('form');
  const [commandId, setCommandId] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<ReportResult | null>(null);
  const [already, setAlready] = useState<{ status: string; outcome: string | null } | null>(null);

  // Schon gemeldet (eigene Meldung liegt lokal vor): gleich sagen, statt das Formular zu zeigen
  const own = useQuery<{ status: string; outcome: string | null }>('SELECT status, outcome FROM report WHERE id = ?', [reportId(target.type, target.id, me)]);
  useEffect(() => {
    if (phase === 'form' && !commandId && own.data[0]) setAlready(own.data[0]);
  }, [own.data, phase, commandId]);

  const result = useQuery<ResultRow>('SELECT ok, code, detail, result FROM command_result WHERE id = ?', [commandId ?? '']);
  useEffect(() => {
    const row = result.data[0];
    if (!commandId || !row || phase === 'done') return;
    setOutcome(reportResult(row));
    setPhase('done');
    void db.execute('UPDATE command_result SET seen = 1 WHERE id = ?', [commandId]);
  }, [result.data, commandId, phase, db]);

  // Online keine Antwort in kurzer Zeit: wie offline weiter, der Hinweis kommt dann später
  useEffect(() => {
    if (phase !== 'sending') return;
    const id = setTimeout(() => setPhase((p) => (p === 'sending' ? 'queued' : p)), RESULT_WAIT_MS);
    return () => clearTimeout(id);
  }, [phase]);

  // Geht der Dialog zu, bevor das Ergebnis da ist, übernimmt der allgemeine Hinweis
  useEffect(() => {
    if (!commandId) return;
    setClaim(commandId, true);
    return () => setClaim(commandId, false);
  }, [commandId]);

  const submit = () => {
    if (!reason || phase !== 'form') return;
    const online = status.connected;
    setPhase(online ? 'sending' : 'queued');
    void reportContent(db, me, { targetType: target.type, targetId: target.id, reason, comment, block, authorId: target.authorId }).then(setCommandId);
  };
  const blocked = block && !!target.authorId && target.authorId !== me;

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel={tr('common.close')} accessibilityRole="button" />
      <View testID="report-sheet" style={[styles.sheet, { backgroundColor: t.surface, paddingBottom: Math.max(insets.bottom, 16) }]}>
        <ScrollView contentContainerStyle={{ padding: 20, gap: 14 }} keyboardShouldPersistTaps="handled">
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Flag size={22} color={t.primary} strokeWidth={1.8} />
            <View style={{ flex: 1 }}>
              <Text accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: FS.xl, color: t.text }}>
                {tr('moderation.report')}
              </Text>
              <Text style={{ fontSize: FS.sm, color: t.muted }}>{target.label}</Text>
            </View>
          </View>
          {already ? (
            <Finish onClose={onClose}>
              <Text testID="report-duplicate" style={{ fontSize: FS.md, color: t.text }}>
                {tr('moderation.alreadyStatus', { status: ownStatus(tr, already.status, already.outcome) })}
              </Text>
            </Finish>
          ) : phase === 'sending' ? (
            <>
              <View testID="report-sending" style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8 }}>
                <ActivityIndicator color={t.primary} />
                <Text style={{ fontSize: FS.md, color: t.text }}>{tr('moderation.sending')}</Text>
              </View>
              <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
                <Button kind="ghost" label={tr('common.close')} onPress={onClose} />
              </View>
            </>
          ) : phase === 'queued' ? (
            <Finish onClose={onClose}>
              <Text testID="report-queued" style={{ fontSize: FS.md, color: t.text }}>
                {tr('moderation.queued')}
              </Text>
            </Finish>
          ) : phase === 'done' && outcome ? (
            <Finish onClose={onClose}>
              {outcome.kind === 'rejected' ? (
                <Text testID="report-rejected" style={{ fontSize: FS.md, color: t.danger }}>
                  {tr('moderation.rejected', { text: rejectionDetail(tr, result.data[0]) })}
                  {blocked ? ` ${tr('moderation.stillBlocked', { name: target.authorName ?? tr('moderation.thePerson') })}` : ''}
                </Text>
              ) : outcome.kind === 'duplicate' ? (
                <Text testID="report-duplicate" style={{ fontSize: FS.md, color: t.text }}>
                  {tr('moderation.already')}
                </Text>
              ) : (
                <Text testID="report-thanks" style={{ fontSize: FS.md, color: t.text }}>
                  {tr('moderation.thanks')}
                </Text>
              )}
            </Finish>
          ) : (
            <>
              <Text style={{ fontSize: FS.md, color: t.text }}>{tr('moderation.why')}</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {REPORT_REASONS.map((r) => (
                  <Chip key={r.key} testID={`report-reason-${r.key}`} label={tr(`moderation.reason.${r.key}`)} selected={reason === r.key} onPress={() => setReason(r.key)} />
                ))}
              </View>
              <TextField
                testID="report-comment"
                label={tr('moderation.comment')}
                help={`${comment.length}/${REPORT_COMMENT_MAX}`}
                value={comment}
                onChangeText={setComment}
                maxLength={REPORT_COMMENT_MAX}
                multiline
              />
              {target.authorId && target.authorId !== me ? (
                <SwitchRow
                  testID="report-block"
                  label={tr('moderation.blockAlso', { name: target.authorName ?? tr('moderation.person') })}
                  help={tr('moderation.blockHelp')}
                  value={block}
                  onChange={setBlock}
                />
              ) : null}
              <View style={{ flexDirection: 'row', gap: 8, justifyContent: 'flex-end' }}>
                <Button kind="ghost" label={tr('common.cancel')} onPress={onClose} />
                <Button testID="report-submit" kind="danger" label={tr('moderation.report')} disabled={!reason} onPress={submit} />
              </View>
            </>
          )}
        </ScrollView>
      </View>
    </Modal>
  );
}

function Finish({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  const { t: tr } = useI18n();
  return (
    <>
      {children}
      <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
        <Button testID="report-done" label={tr('common.done')} onPress={onClose} />
      </View>
    </>
  );
}

/** Startseite (AK10): beim ersten Login und nach jeder neuen Fassung die Verhaltensregeln bestätigen. */
export function RulesPrompt() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { needsAcceptance } = useRules();
  if (!needsAcceptance) return null;
  return (
    <Card testID="rules-prompt" style={{ gap: 8, maxWidth: 720 }}>
      <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{tr('moderation.rulesTitle')}</Text>
      <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('moderation.rulesBody')}</Text>
      <Button testID="rules-prompt-open" label={tr('moderation.rulesOpen')} onPress={() => router.push('/profil/regeln' as never)} />
    </Card>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: { borderTopLeftRadius: 20, borderTopRightRadius: 20, width: '100%', maxWidth: 560, alignSelf: 'center', maxHeight: '90%' },
});
