/**
 * Melden (F-CHAT-08 AK2): Grund, optional ein Text und „Person außerdem blockieren“. Offline möglich; danach ist der
 * Inhalt für mich zugeklappt. Die gemeldete Person erfährt nicht, wer gemeldet hat (AK3).
 *
 * Online wartet der Dialog kurz auf das Ergebnis des Commands und zeigt „Danke“ oder den Grund der Ablehnung. Offline
 * (oder ohne Antwort) sagt er, dass gesendet wird, sobald eine Verbindung besteht; eine spätere Ablehnung zeigt dann
 * der Hinweis für abgelehnte Commands (shell.tsx, ResultToasts).
 */
import {
  legalOf,
  REPORT_COMMENT_MAX,
  REPORT_REASONS,
  reportContent,
  reportId,
  reportResult,
  reportStatusText,
  type ReportReason,
  type ReportResult,
  type ReportTargetType,
} from '@clubforge/core';
import { usePowerSync, useQuery, useStatus } from '@powersync/react';
import { router } from 'expo-router';
import { type ReactNode, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Modal, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useClubConfig } from '../club-config';
import { useRules } from '../data';
import { useI18n } from '../i18n';
import { useMe } from '../session';
import { FAMILY, FS } from './fonts';
import { Check, Flag, Shield, X } from './icons';
import { Button, IconButton, KeyboardRoom, SheetScroll, SwitchRow, Text, TextField } from './kit';
import { CARD_RADIUS, focusRing, FONT, RADIUS, statusFill, type Theme, useTheme } from './theme';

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

export function ReportDialog({ target, onClose }: { target: ReportTarget; onClose: () => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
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
  const [already, setAlready] = useState<{ status: string; outcome: string | null; decidable: number | null } | null>(null);

  // Schon gemeldet (eigene Meldung liegt lokal vor): gleich sagen, statt das Formular zu zeigen
  const own = useQuery<{ status: string; outcome: string | null; decidable: number | null }>('SELECT status, outcome, decidable FROM report WHERE id = ?', [reportId(target.type, target.id, me)]);
  useEffect(() => {
    if (phase === 'form' && !commandId && own.data[0]) setAlready(own.data[0]);
  }, [own.data, phase, commandId]);

  const result = useQuery<ResultRow>('SELECT ok, code, detail, result FROM command_result WHERE id = ?', [commandId ?? '']);
  useEffect(() => {
    const row = result.data[0];
    if (!commandId || !row || phase === 'done') return;
    setOutcome(reportResult(row, locale));
    setPhase('done');
    void db.execute('UPDATE command_result SET seen = 1 WHERE id = ?', [commandId]);
  }, [result.data, commandId, phase, db, locale]);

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

  const reasonText = reason ? tr(`moderation.reason.${reason}`) : '';
  const blockable = !!target.authorId && target.authorId !== me;
  const footer = !already && phase === 'form';

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardRoom sheet backdrop={<Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel={tr('common.close')} accessibilityRole="button" />}>
        <View testID="report-sheet" accessibilityViewIsModal style={[styles.sheet, { backgroundColor: t.bg, borderColor: t.border, paddingBottom: footer ? 0 : insets.bottom }]}>
          <View style={styles.handleWrap}>
            <View style={[styles.handle, { backgroundColor: t.border }]} />
          </View>
          <View style={styles.head}>
            <Text accessibilityRole="header" style={[FONT.title, { flex: 1, fontSize: FS.xxl - 4, color: t.text }]}>
              {tr('moderation.report')}
            </Text>
            <IconButton testID="report-close" icon={X} label={tr('common.close')} onPress={onClose} />
          </View>
          <SheetScroll contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 16, gap: 16 }}>
            {already ? (
              <Finish onClose={onClose}>
                <Text testID="report-duplicate" style={styles.lead(t)}>
                  {tr('moderation.alreadyStatus', { status: reportStatusText(already.status, already.outcome, locale, already.decidable) })}
                </Text>
              </Finish>
            ) : phase === 'sending' ? (
              <>
                <View testID="report-sending" style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8 }}>
                  <ActivityIndicator color={t.text} />
                  <Text style={{ fontSize: FS.md, color: t.text }}>{tr('moderation.sending')}</Text>
                </View>
                <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
                  <Button kind="ghost" label={tr('common.close')} onPress={onClose} />
                </View>
              </>
            ) : phase === 'queued' ? (
              <Finish onClose={onClose}>
                <Text testID="report-queued" style={styles.lead(t)}>
                  {tr('moderation.queued')}
                </Text>
              </Finish>
            ) : phase === 'done' && outcome ? (
              outcome.kind === 'rejected' ? (
                <Finish onClose={onClose}>
                  <Text testID="report-rejected" style={[styles.lead(t), { color: t.danger }]}>
                    {tr('moderation.rejected', { text: outcome.text })}
                    {blocked ? ` ${tr('moderation.stillBlocked', { name: target.authorName ?? tr('moderation.thePerson') })}` : ''}
                  </Text>
                </Finish>
              ) : outcome.kind === 'duplicate' ? (
                <Finish onClose={onClose}>
                  <Text testID="report-duplicate" style={styles.lead(t)}>
                    {tr('moderation.already')}
                  </Text>
                </Finish>
              ) : outcome.kind === 'noReviewer' ? (
                <Finish onClose={onClose}>
                  <View testID="report-no-reviewer" style={{ gap: 14 }}>
                    <Text accessibilityRole="header" style={[styles.lead(t), { fontWeight: '700' }]}>
                      {tr('moderation.noReviewer.title')}
                    </Text>
                    <NoReviewerHint />
                    {blocked ? <Text style={styles.lead(t)}>{tr('moderation.stillBlocked', { name: target.authorName ?? tr('moderation.thePerson') })}</Text> : null}
                  </View>
                </Finish>
              ) : (
                <Finish onClose={onClose} success>
                  <View testID="report-thanks" style={{ gap: 14 }}>
                    <Text accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: FS.xxxl - 4, lineHeight: 36, color: t.text }}>
                      {tr('moderation.thanksTitle')}
                    </Text>
                    <Text style={[styles.lead(t), { color: t.muted }]}>
                      {reasonText ? `${tr('moderation.reasonLine', { reason: reasonText })} ` : ''}
                      {tr('moderation.thanksHint')}
                    </Text>
                    {blocked ? <Text style={styles.lead(t)}>{tr('moderation.stillBlocked', { name: target.authorName ?? tr('moderation.thePerson') })}</Text> : null}
                  </View>
                </Finish>
              )
            ) : (
              <>
                <View style={[styles.target, { backgroundColor: t.surface }]}>
                  <Flag size={18} color={t.text} strokeWidth={2} />
                  <Text style={{ flex: 1, fontSize: FS.md, color: t.text }}>{target.label}</Text>
                </View>
                <Text style={styles.lead(t)}>{tr('moderation.why')}</Text>
                <View accessibilityRole="radiogroup" style={{ gap: 4 }}>
                  {REPORT_REASONS.map((r) => {
                    const on = reason === r;
                    return (
                      <Pressable
                        key={r}
                        testID={`report-reason-${r}`}
                        accessibilityRole="radio"
                        accessibilityState={{ checked: on }}
                        onPress={() => setReason(r)}
                        style={(st) => [
                          styles.reason,
                          on ? { backgroundColor: t.surface2, borderColor: t.text } : { borderColor: 'transparent' },
                          (st as { focused?: boolean }).focused && focusRing(t),
                        ]}
                      >
                        <View style={[styles.radio, on ? { borderWidth: 6, borderColor: t.text } : { borderWidth: 2, borderColor: t.faint }]} />
                        <Text style={{ flex: 1, fontSize: FS.lg - 1, color: t.text }}>{tr(`moderation.reason.${r}`)}</Text>
                      </Pressable>
                    );
                  })}
                </View>
                <TextField
                  testID="report-comment"
                  label={tr('moderation.comment')}
                  placeholder={tr('moderation.commentPlaceholder')}
                  help={`${comment.length}/${REPORT_COMMENT_MAX}`}
                  value={comment}
                  onChangeText={setComment}
                  maxLength={REPORT_COMMENT_MAX}
                  multiline
                />
                {blockable ? (
                  <View style={[styles.blockCard, { backgroundColor: t.surface }]}>
                    <SwitchRow
                      testID="report-block"
                      label={tr('moderation.blockAlso', { name: target.authorName ?? tr('moderation.person') })}
                      help={tr('moderation.blockHelp')}
                      value={block}
                      onChange={setBlock}
                    />
                  </View>
                ) : null}
              </>
            )}
          </SheetScroll>
          {footer ? (
            <View style={[styles.footer, { borderTopColor: t.divider, backgroundColor: t.surface, paddingBottom: insets.bottom + 12 }]}>
              <Button testID="report-submit" label={block && blockable ? tr('moderation.reportAndBlock') : tr('moderation.report')} disabled={!reason} onPress={submit} style={{ minHeight: 52 }} />
              <Button kind="ghost" label={tr('common.cancel')} onPress={onClose} />
            </View>
          ) : null}
        </View>
      </KeyboardRoom>
    </Modal>
  );
}

/** Niemand außer der gemeldeten Person könnte entscheiden: ehrlich sagen und den hinterlegten Kontakt nennen (Regeln, sonst Impressum). */
export function NoReviewerHint() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { rules } = useRules();
  const contact = rules?.contact?.trim() || legalOf(useClubConfig()).contact.trim();
  return (
    <>
      <Text style={styles.lead(t)}>{tr('moderation.noReviewer.body')}</Text>
      <Text testID="report-contact" selectable style={styles.lead(t)}>
        {contact ? tr('moderation.noReviewer.contact', { contact }) : tr('moderation.noReviewer.noContact')}
      </Text>
    </>
  );
}

function Finish({ children, onClose, success }: { children: ReactNode; onClose: () => void; success?: boolean }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  return (
    <View style={{ gap: 16, paddingTop: success ? 16 : 0 }}>
      {success ? (
        <View style={[styles.okBox, { backgroundColor: statusFill(t).bg }]}>
          <Check size={34} color={statusFill(t).fg} strokeWidth={2.5} />
        </View>
      ) : null}
      {children}
      {success ? (
        <Button
          testID="report-my-reports"
          kind="secondary"
          label={tr('moderation.myReports')}
          style={{ minHeight: 52 }}
          onPress={() => {
            onClose();
            router.push('/profil/meldungen' as never);
          }}
        />
      ) : null}
      <Button testID="report-done" label={tr('common.done')} onPress={onClose} style={{ minHeight: 52 }} />
    </View>
  );
}

/** Startseite (AK10): beim ersten Login und nach jeder neuen Fassung die Verhaltensregeln bestätigen. */
export function RulesPrompt() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { needsAcceptance } = useRules();
  if (!needsAcceptance) return null;
  return (
    <View testID="rules-prompt" style={[styles.prompt, { backgroundColor: t.surface, borderColor: t.signal }]}>
      <View style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
        <Shield size={20} color={t.signal} strokeWidth={2} />
        <View style={{ flex: 1, gap: 4 }}>
          <Text style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>{tr('moderation.rulesTitle')}</Text>
          <Text style={{ fontSize: FS.md - 1, color: t.muted }}>{tr('moderation.rulesBody')}</Text>
        </View>
      </View>
      <View style={{ alignSelf: 'flex-start' }}>
        <Button testID="rules-prompt-open" label={tr('moderation.rulesOpen')} onPress={() => router.push('/profil/regeln' as never)} />
      </View>
    </View>
  );
}

const styles = {
  ...StyleSheet.create({
    backdrop: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.6)' },
    sheet: { borderTopLeftRadius: RADIUS, borderTopRightRadius: RADIUS, borderTopWidth: 1, width: '100%', maxWidth: 560, alignSelf: 'center', marginTop: 'auto', maxHeight: '92%' },
    handleWrap: { alignItems: 'center', paddingTop: 8 },
    handle: { width: 40, height: 4, borderRadius: 2 },
    head: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 16, paddingRight: 8, paddingVertical: 4 },
    target: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, paddingHorizontal: 12, borderRadius: CARD_RADIUS },
    reason: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48, paddingHorizontal: 12, borderRadius: CARD_RADIUS, borderWidth: 1 },
    radio: { width: 20, height: 20, borderRadius: 10 },
    blockCard: { borderRadius: CARD_RADIUS, overflow: 'hidden' },
    footer: { gap: 4, borderTopWidth: 1, paddingHorizontal: 16, paddingTop: 12 },
    okBox: { width: 64, height: 64, borderRadius: RADIUS, alignItems: 'center', justifyContent: 'center' },
    prompt: { gap: 12, maxWidth: 720, padding: 14, borderRadius: CARD_RADIUS, borderWidth: 1 },
  }),
  lead: (t: Theme) => ({ fontSize: FS.md, lineHeight: 22, color: t.text }),
};
