/** Meldung prüfen und entscheiden (F-CHAT-08 AK5/AK6). Braucht eine Verbindung; die Rechte prüft der Server (`can`). */
import { dateLocale, fmtDay, fmtTime, fmtWhen, type Locale, msg, MsgError, MUTE_DAYS } from '@clubforge/core';
import { router, useLocalSearchParams } from 'expo-router';
import { Children, type ReactNode, useCallback, useEffect, useState } from 'react';
import { Image, Linking, Platform, StyleSheet, View, type ViewStyle } from 'react-native';

import { useTerms } from '../../src/clubs/branding';
import { useIsClubAdmin } from '../../src/data';
import { saveFile } from '../../src/files';
import { useErrorText, useI18n } from '../../src/i18n';
import { runOnline } from '../../src/online';
import { useSession } from '../../src/session';
import { FS } from '../../src/ui/fonts';
import { FAMILY } from '../../src/ui/fonts';
import { Flag } from '../../src/ui/icons';
import { Button, DetailScreen, EmptyState, Loading, Muted, Segmented, SwitchRow, Tag, Text, TextField } from '../../src/ui/kit';
import { CARD_RADIUS, useTheme } from '../../src/ui/theme';
import { VideoPlayer } from '../../src/ui/video';

interface ContextMsg {
  id: string;
  author_id: string | null;
  author_name: string | null;
  body: string | null;
  created_at: string;
  deleted: boolean;
}
interface ReviewAttachment {
  id: string;
  name: string;
  kind: string;
  url: string | null;
  /** Nur Videos: erst nach dem Umwandeln (`ok`) gibt es eine Adresse */
  status?: string;
}
interface Detail {
  id: string;
  target_type: 'message' | 'member_profile' | 'news_post' | 'attachment';
  target_id: string;
  target_author_id: string | null;
  target_author_name: string | null;
  conversation_id: string | null;
  scope: 'rudel' | 'club';
  rudel_id: string | null;
  rudel_name: string | null;
  status: 'escalated' | 'open' | 'actioned' | 'dismissed';
  outcome: string | null;
  snapshot: { title?: string; body?: string; about?: string; name?: string; kind?: string; author_name?: string; created_at?: string; edited_at?: string; conversation_kind?: string; poll?: boolean; expired_at?: string; attachments?: { id: string; kind: string; name: string }[] };
  current: null | { name?: string; kind?: string; url?: string | null; status?: string; title?: string; body?: string; published?: boolean; edited_at?: string | null; deleted_at?: string | null; moderation_state?: string | null; about?: string; attachments?: ReviewAttachment[]; edits?: { body: string; at: string }[] };
  context: ContextMsg[];
  reports: { id: string; reporter_id: string; reporter_name: string | null; reason: string; comment: string | null; status: string; created_at: string; reporter_dismissed?: number }[];
  prior_actioned: number;
  sanctions: { id: string; kind: 'warning' | 'mute' | 'block'; rudel_id: string | null; until: string | null; reason: string }[];
  can: { decide: boolean; block: boolean; mute_club: boolean };
}
interface DecideResult {
  status: string;
  outcome: string | null;
  reports: number;
  removed: boolean;
  sanctions: string[];
}

const REASON_MAX = 300;

/** Abschnitt des Entwurfs „Meldung prüfen“: Überschrift in der Titel-Schrift (`quiet`: kleine gedämpfte Überschrift). */
function Block({ title, quiet, children, testID }: { title: string; quiet?: boolean; children: ReactNode; testID?: string }) {
  const t = useTheme();
  return (
    <View testID={testID} style={{ gap: 8 }}>
      <Text
        accessibilityRole="header"
        style={quiet ? { fontSize: FS.md - 1, fontWeight: '500', color: t.muted } : { fontFamily: FAMILY.display, fontSize: FS.xl, color: t.text }}
      >
        {title}
      </Text>
      {children}
    </View>
  );
}

/** Fläche mit gemeinsamer Rundung; `outline` nur mit Rahmen. */
function Box({ children, style, testID, outline }: { children: ReactNode; style?: ViewStyle; testID?: string; outline?: boolean }) {
  const t = useTheme();
  return (
    <View testID={testID} style={[styles.box, outline ? { borderWidth: 1, borderColor: t.border } : { backgroundColor: t.surface }, style]}>
      {children}
    </View>
  );
}
type Tr = ReturnType<typeof useI18n>['t'];

/** Datum und Uhrzeit in der Vereinszeit; Deutsch bleibt `de-DE`. */
function whenText(iso: string, locale: Locale): string {
  const dl = dateLocale(locale);
  return fmtWhen(iso, dl);
}

/** Im Satz („bis So., 17. Januar, 18:00“) */
function whenIn(iso: string, locale: Locale): string {
  const dl = dateLocale(locale);
  return `${fmtDay(iso, dl)}, ${fmtTime(iso, dl)}`;
}

function reasonLabel(tr: Tr, key: string): string {
  switch (key) {
    case 'insult':
    case 'hate':
    case 'threat':
    case 'sexual':
    case 'personal_data':
    case 'spam':
    case 'other':
      return tr(`moderation.reason.${key}`);
    default:
      return key;
  }
}

function outcomeLabel(tr: Tr, outcome: string | null): string {
  switch (outcome) {
    case 'removed':
    case 'violation':
    case 'no_violation':
      return tr(`moderation.outcome.${outcome}`);
    default:
      return tr('moderation.decided');
  }
}

function contentSection(tr: Tr, type: Detail['target_type']): string {
  switch (type) {
    case 'message':
      return tr('moderation.section.message');
    case 'news_post':
      return tr('moderation.section.news');
    case 'attachment':
      return tr('moderation.section.attachment');
    default:
      return tr('moderation.section.profile');
  }
}

function sanctionLabel(tr: Tr, kind: Detail['sanctions'][number]['kind']): string {
  switch (kind) {
    case 'warning':
      return tr('moderation.sanction.warning');
    case 'mute':
      return tr('moderation.sanction.mute');
    case 'block':
      return tr('moderation.sanction.block');
  }
}

function sanctionHeading(tr: Tr, s: Detail['sanctions'][number], locale: Locale): string {
  const until = s.until ? tr('moderation.untilSuffix', { when: whenIn(s.until, locale) }) : '';
  const club = !s.rudel_id && s.kind === 'mute' ? tr('moderation.clubWideParen') : '';
  return `${sanctionLabel(tr, s.kind)}${until}${club}`;
}

function decidedSentence(tr: Tr, result: DecideResult): string {
  const closed = tr('moderation.reportsClosed', { count: result.reports });
  const sanctions = result.sanctions.length > 0 ? tr('moderation.sanctionsAgainst', { count: result.sanctions.length }) : '';
  return `${outcomeLabel(tr, result.outcome)}. ${closed}${sanctions}.`;
}

function ReviewVideo({ a }: { a: { status?: string; url?: string | null } }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  if (a.url)
    return (
      <View style={{ width: '100%', maxWidth: 480, aspectRatio: 16 / 9 }}>
        <VideoPlayer url={a.url} name={tr('attachments.video.name')} testID="review-video" />
      </View>
    );
  return (
    <Text testID="review-video-state" style={{ fontSize: FS.sm, color: t.muted }}>
      🎬 {tr('attachments.video.name')} · {a.status === 'pending' ? tr('attachments.video.converting') : tr('attachments.video.failed')}
    </Text>
  );
}

export default function ReviewPage() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const errorText = useErrorText();
  const g = useTerms();
  const { auth } = useSession();
  const isClubAdmin = useIsClubAdmin();
  const [d, setD] = useState<Detail | null>(null);
  const [problem, setProblem] = useState<unknown>(null);
  const error = problem ? errorText(problem) : null;
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<DecideResult | null>(null);

  // Entscheidung
  const [mode, setMode] = useState<'dismiss' | 'measures'>('dismiss');
  const [remove, setRemove] = useState(false);
  const [removeReason, setRemoveReason] = useState('');
  const [warn, setWarn] = useState(false);
  const [warnReason, setWarnReason] = useState('');
  const [mute, setMute] = useState(false);
  const [muteReason, setMuteReason] = useState('');
  const [muteDays, setMuteDays] = useState<1 | 7 | 30>(7);
  const [muteClub, setMuteClub] = useState(false);
  const [block, setBlock] = useState(false);
  const [blockReason, setBlockReason] = useState('');
  const [note, setNote] = useState('');

  const load = useCallback(async () => {
    try {
      setD(await auth.apiGet<Detail>(`/api/v1/reports/${encodeURIComponent(id)}`));
      setProblem(null);
    } catch (e) {
      setProblem(e);
    }
  }, [auth, id]);
  useEffect(() => {
    void load();
  }, [load]);

  // Im Web und unter Android öffnet der Browser die Datei
  const openFile = (url: string, name: string) => {
    if (Platform.OS !== 'ios') return void Linking.openURL(url);
    setProblem(null);
    saveFile(url, name).catch(() => setProblem(new MsgError(msg('attachments.downloadFailed'))));
  };

  const leave = () => (isClubAdmin ? router.replace('/admin/meldungen' as never) : router.canGoBack() ? router.back() : router.replace('/'));

  const ok = (on: boolean, reason: string) => !on || (reason.trim().length > 0 && reason.length <= REASON_MAX);
  const measures = remove || warn || mute || block;
  const valid = mode === 'dismiss' || (measures && ok(remove, removeReason) && ok(warn, warnReason) && ok(mute, muteReason) && ok(block, blockReason));

  const submit = async () => {
    if (!d) return;
    setBusy(true);
    try {
      const payload: Record<string, unknown> = { report_id: d.id };
      if (mode === 'dismiss') payload.dismiss = true;
      else {
        if (remove) payload.remove = { reason: removeReason.trim() };
        if (warn) payload.warn = { reason: warnReason.trim() };
        if (mute) payload.mute = { reason: muteReason.trim(), days: muteDays, ...(d.can.mute_club && muteClub ? { club: true } : {}) };
        if (block) payload.block = { reason: blockReason.trim() };
      }
      if (note.trim()) payload.note = note.trim();
      setResult(await runOnline<DecideResult>(auth, 'report.decide', payload));
      setProblem(null);
    } catch (e) {
      setProblem(e);
    } finally {
      setBusy(false);
    }
  };

  const lift = async (sanctionId: string) => {
    setBusy(true);
    try {
      await runOnline(auth, 'sanction.lift', { sanction_id: sanctionId });
      await load();
    } catch (e) {
      setProblem(e);
    } finally {
      setBusy(false);
    }
  };

  const small = { fontSize: FS.sm, color: t.muted } as const;
  const body = { fontSize: FS.md, color: t.text, lineHeight: 22 } as const;

  if (!d)
    return (
      <DetailScreen testID="review" title={tr('moderation.title')} back="/">
        {error ? (
          <EmptyState testID="review-error" icon={Flag} title={error} action={{ label: tr('moderation.retry'), onPress: () => void load() }} />
        ) : (
          <Loading label={tr('moderation.loading')} />
        )}
      </DetailScreen>
    );

  const isMessage = d.target_type === 'message';
  const isNews = d.target_type === 'news_post';
  const isAttachment = d.target_type === 'attachment';
  const open = d.status === 'open' || d.status === 'escalated';
  const removed = !!d.current && (!!d.current.deleted_at || d.current.moderation_state === 'removed' || (isNews && !d.current.published));
  const gone = (isMessage || isNews) && d.current === null;
  const shownBody =
    isMessage || isNews ? (d.current && !removed ? (d.current.body ?? '') : (d.snapshot.body ?? '')) : (d.current?.about ?? d.snapshot.about ?? '');
  const editedAt = isMessage || isNews ? (d.current?.edited_at ?? d.snapshot.edited_at) : null;
  const reportedAt = d.snapshot.created_at;
  const before = d.context.filter((m) => !reportedAt || m.created_at < reportedAt);
  const after = d.context.filter((m) => !!reportedAt && m.created_at >= reportedAt);
  const ctx = (m: ContextMsg) => (
    <View key={m.id} style={{ opacity: 0.6, gap: 4 }}>
      <Text style={small}>
        {m.author_name ?? tr('moderation.unknown')} · {whenText(m.created_at, locale)}
      </Text>
      <View style={[styles.bubble, { backgroundColor: t.surface }]}>
        <Text style={body}>{m.deleted ? tr('moderation.deletedMessage') : (m.body ?? '')}</Text>
      </View>
    </View>
  );

  return (
    <DetailScreen
      testID="review"
      title={tr('moderation.title')}
      subtitle={d.scope === 'club' ? tr('moderation.clubWide') : (d.rudel_name ?? undefined)}
      back="/"
      headerChildren={
        <View style={{ flexDirection: 'row' }}>
          <Tag testID="review-status" label={d.status === 'open' ? tr('moderation.status.open') : d.status === 'escalated' ? tr('moderation.status.escalated') : d.status === 'dismissed' ? tr('moderation.status.dismissed') : tr('moderation.status.done')} tone={open ? 'signal' : d.status === 'dismissed' ? 'muted' : 'chip'} />
        </View>
      }
    >
      <View style={{ maxWidth: 720, gap: 20 }}>
        <Block quiet title={contentSection(tr, d.target_type)}>
          {before.map(ctx)}
          {isAttachment ? (
            <Box testID="review-content" style={{ gap: 8, borderWidth: 2, borderColor: t.text, backgroundColor: t.surface2 }}>
              <Text style={small}>
                {d.target_author_name ?? d.snapshot.author_name ?? tr('moderation.unknown')}
                {reportedAt ? ` · ${whenText(reportedAt, locale)}` : ''}
              </Text>
              <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{(d.current?.kind ?? d.snapshot.kind) === 'video' ? tr('attachments.video.name') : (d.current?.name ?? d.snapshot.name)}</Text>
              {!d.current ? (
                <Text style={{ fontSize: FS.sm, color: t.danger }}>{tr('moderation.attachmentGone')}</Text>
              ) : d.current.url && d.current.kind === 'image' ? (
                <Image testID="review-image" source={{ uri: d.current.url }} style={{ width: '100%', maxWidth: 480, aspectRatio: 4 / 3, backgroundColor: t.surface2 }} resizeMode="contain" accessibilityLabel={d.current.name ?? tr('moderation.image')} />
              ) : d.current.kind === 'video' ? (
                <ReviewVideo a={{ status: d.current.status, url: d.current.url }} />
              ) : d.current.url ? (
                <Button testID="review-download" kind="secondary" label={tr('moderation.openFile')} onPress={() => openFile(d.current?.url ?? '', d.current?.name ?? d.snapshot.name ?? '')} />
              ) : (
                <Muted>{tr('moderation.fileUnavailable')}</Muted>
              )}
            </Box>
          ) : (
          <Box testID="review-content" style={{ gap: 6, borderWidth: 2, borderColor: t.text, backgroundColor: t.surface2 }}>
            <Text style={small}>
              {d.target_author_name ?? d.snapshot.author_name ?? tr('moderation.unknown')}
              {reportedAt ? ` · ${whenText(reportedAt, locale)}` : ''}
              {editedAt ? tr('moderation.editedSuffix', { when: whenIn(editedAt, locale) }) : ''}
            </Text>
            {d.snapshot.poll ? <Tag label={tr('moderation.poll')} tone="chip" /> : null}
            {removed ? (
              <Text style={{ fontSize: FS.sm, color: t.danger }}>{isNews ? tr('moderation.removedCopy.news') : tr('moderation.removedCopy.message')}</Text>
            ) : null}
            {gone ? <Text style={{ fontSize: FS.sm, color: t.danger }}>{isNews ? tr('moderation.goneCopy.news') : tr('moderation.goneCopy.message')}</Text> : null}
            {isNews ? <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{(d.current && !removed ? d.current.title : null) ?? d.snapshot.title}</Text> : null}
            <Text style={body}>{shownBody || (isMessage || isNews ? tr('moderation.noText') : tr('moderation.noProfile'))}</Text>
            {/* Anhänge: aktuell mit kurzlebiger URL (auch ohne Leserecht), sonst die Namen aus der Kopie */}
            {((d.current?.attachments ?? d.snapshot.attachments ?? []) as { id: string; name: string; kind: string; url?: string | null; status?: string }[]).map((a) => {
              const url = a.url ?? null;
              return a.kind === 'video' && 'status' in a ? (
                <ReviewVideo key={a.id} a={a} />
              ) : url && a.kind === 'image' ? (
                <Image key={a.id} testID={`review-attachment-${a.id}`} source={{ uri: url }} style={{ width: '100%', maxWidth: 320, aspectRatio: 4 / 3, backgroundColor: t.surface2 }} resizeMode="contain" accessibilityLabel={a.name} />
              ) : url ? (
                <Button key={a.id} testID={`review-attachment-${a.id}`} kind="secondary" label={tr('moderation.openNamed', { name: a.name })} onPress={() => openFile(url, a.name)} />
              ) : (
                <Text key={a.id} testID={`review-attachment-${a.id}`} style={small}>
                  📎 {a.kind === 'video' ? tr('attachments.video.name') : a.name}
                </Text>
              );
            })}
            {/* Bearbeitungsverlauf (F-CHAT-03 AK5): jede frühere Fassung mit dem Zeitpunkt, bis zu dem sie galt */}
            {d.current?.edits?.length ? (
              <View testID="review-history" style={{ gap: 6, marginTop: 6, paddingTop: 8, borderTopWidth: 1, borderTopColor: t.divider }}>
                <Text style={[small, { fontWeight: '700' }]}>{tr('moderation.history')}</Text>
                {d.current.edits.map((e, i) => (
                  <View key={`${e.at}-${i}`} testID={`review-history-${i}`} style={{ gap: 2 }}>
                    <Text style={small}>{tr('moderation.historyItem', { when: whenIn(e.at, locale) })}</Text>
                    <Text style={[body, { color: t.muted }]}>{e.body || tr('moderation.noText')}</Text>
                  </View>
                ))}
              </View>
            ) : null}
          </Box>
          )}
          {after.map(ctx)}
        </Block>

        <Block title={tr('moderation.section.reports')}>
          {d.reports.map((r) => (
            <Box key={r.id} testID={`review-report-${r.id}`} style={{ gap: 4 }}>
              <View style={{ flexDirection: 'row', gap: 8, alignItems: 'baseline' }}>
                <Text style={{ flex: 1, fontSize: FS.md, fontWeight: '700', color: t.text }}>{reasonLabel(tr, r.reason)}</Text>
                <Text style={[small, { fontVariant: ['tabular-nums'] }]}>{whenText(r.created_at, locale)}</Text>
              </View>
              <Text style={small}>{r.reporter_name ?? tr('moderation.unknown')}</Text>
              {r.comment ? <Text style={body}>{r.comment}</Text> : null}
              {isClubAdmin && (r.reporter_dismissed ?? 0) > 0 ? (
                <Text style={{ fontSize: FS.sm, color: t.signal }}>{tr('moderation.unfounded', { count: r.reporter_dismissed ?? 0 })}</Text>
              ) : null}
            </Box>
          ))}
        </Block>

        {d.prior_actioned > 0 || d.sanctions.length ? (
          <Block title={d.target_author_name ? tr('moderation.aboutPersonNamed', { name: d.target_author_name }) : tr('moderation.aboutPerson')}>
            {d.prior_actioned > 0 ? (
              <Text testID="review-prior" style={body}>
                {tr('moderation.prior', { count: d.prior_actioned })}
              </Text>
            ) : null}
            {d.sanctions.map((s) => (
              <Box key={s.id} outline testID={`review-sanction-${s.id}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{sanctionHeading(tr, s, locale)}</Text>
                  <Text style={small}>{s.reason}</Text>
                </View>
                {d.can.decide && s.kind !== 'warning' ? (
                  <Button testID={`review-lift-${s.id}`} kind="secondary" label={tr('moderation.lift')} disabled={busy} onPress={() => void lift(s.id)} />
                ) : null}
              </Box>
            ))}
          </Block>
        ) : null}

        {result ? (
          <Box style={{ gap: 10, padding: 16 }}>
            <Text accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: FS.xxl - 4, color: t.text }}>
              {tr('moderation.decided')}
            </Text>
            <Text testID="review-result" style={body}>
              {decidedSentence(tr, result)}
            </Text>
            <Button testID="review-back" label={tr('moderation.backToList')} onPress={leave} style={{ minHeight: 52 }} />
          </Box>
        ) : open && d.can.decide ? (
          <Block title={tr('moderation.decision')}>
            <Segmented
              value={mode}
              onChange={setMode}
              options={[
                { key: 'dismiss', label: tr('moderation.dismissOption'), testID: 'review-dismiss' },
                { key: 'measures', label: tr('moderation.measures'), testID: 'review-measures' },
              ]}
            />
            {mode === 'measures' ? (
              <View style={{ gap: 8 }}>
                <Measure on={remove}>
                    <SwitchRow testID="review-remove" label={isNews ? tr('moderation.withdrawNews') : tr('moderation.removeContent')} value={remove} onChange={setRemove} />
                    {remove ? <TextField testID="review-remove-reason" label={tr('moderation.reasonRequired')} value={removeReason} onChangeText={setRemoveReason} maxLength={REASON_MAX} /> : null}
                </Measure>
                <Measure on={warn}>
                  <SwitchRow testID="review-warn" label={tr('moderation.warn')} value={warn} onChange={setWarn} />
                  {warn ? <TextField testID="review-warn-reason" label={tr('moderation.reasonRequired')} value={warnReason} onChangeText={setWarnReason} maxLength={REASON_MAX} /> : null}
                </Measure>
                <Measure on={mute}>
                <SwitchRow
                  testID="review-mute"
                  label={tr('moderation.sanction.mute')}
                  help={d.scope === 'rudel' && !muteClub ? tr('moderation.appliesIn', { in: g.in }) : tr('moderation.appliesClubWide')}
                  value={mute}
                  onChange={setMute}
                />
                {mute ? (
                  <>
                    <Segmented
                      value={String(muteDays) as '1' | '7' | '30'}
                      onChange={(k) => setMuteDays(Number(k) as 1 | 7 | 30)}
                      options={MUTE_DAYS.map((n) => ({ key: String(n) as '1' | '7' | '30', label: tr('moderation.days', { count: n }), testID: `review-mute-days-${n}` }))}
                    />
                    {d.can.mute_club && d.scope === 'rudel' ? (
                      // SwitchRow bringt eigenen Innenabstand mit, die Karte auch: sonst stünde der Schalter doppelt eingerückt
                      <View style={{ marginHorizontal: -14 }}>
                        <SwitchRow testID="review-mute-club" label={tr('moderation.clubWide')} value={muteClub} onChange={setMuteClub} />
                      </View>
                    ) : null}
                    <TextField testID="review-mute-reason" label={tr('moderation.reasonRequired')} value={muteReason} onChangeText={setMuteReason} maxLength={REASON_MAX} />
                  </>
                ) : null}
                </Measure>
                {d.can.block ? (
                  <Measure on={block} danger>
                    <SwitchRow testID="review-block" label={tr('moderation.blockApp')} value={block} onChange={setBlock} />
                    {block ? <TextField testID="review-block-reason" label={tr('moderation.reasonRequired')} value={blockReason} onChangeText={setBlockReason} maxLength={REASON_MAX} /> : null}
                  </Measure>
                ) : null}
              </View>
            ) : null}
            <TextField testID="review-note" label={tr('moderation.internalNote')} value={note} onChangeText={setNote} multiline maxLength={1000} />
            {error ? (
              <Text testID="review-error" style={{ fontSize: FS.sm, color: t.danger }}>
                {error}
              </Text>
            ) : null}
            <Button testID="review-submit" label={mode === 'dismiss' ? tr('moderation.dismissReport') : tr('moderation.decide')} disabled={!valid || busy} onPress={() => void submit()} style={{ minHeight: 52 }} />
          </Block>
        ) : !open ? (
          <Block title={tr('moderation.decided')}>
            <Text testID="review-outcome" style={body}>
              {outcomeLabel(tr, d.outcome)}
            </Text>
          </Block>
        ) : (
          <Muted>{tr('moderation.viewOnly')}</Muted>
        )}

        {error && !(open && d.can.decide && !result) ? (
          <Text testID="review-error" style={{ fontSize: FS.sm, color: t.danger }}>
            {error}
          </Text>
        ) : null}
      </View>
    </DetailScreen>
  );
}

/** Eine Maßnahme als eigene Fläche; eingeschaltet abgehoben, die App-Sperre im Signalton (Entwurf „Meldung prüfen“). */
function Measure({ on, danger, children }: { on: boolean; danger?: boolean; children: ReactNode }) {
  const t = useTheme();
  return (
    <View
      style={[
        styles.measure,
        on ? { backgroundColor: t.surface2, borderColor: danger ? t.signal : t.border } : { backgroundColor: t.surface, borderColor: 'transparent' },
      ]}
    >
      {Children.toArray(children).map((c, i) => (i === 0 ? c : <View key={i} style={{ paddingHorizontal: 14, paddingBottom: 8, gap: 8 }}>{c}</View>))}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderRadius: CARD_RADIUS, padding: 12 },
  bubble: { borderRadius: CARD_RADIUS, paddingVertical: 8, paddingHorizontal: 12, alignSelf: 'flex-start', maxWidth: '100%' },
  measure: { borderRadius: CARD_RADIUS, borderWidth: 1, paddingBottom: 4, gap: 4, overflow: 'hidden' },
});
