/** Meldung prüfen und entscheiden (F-CHAT-08 AK5/AK6). Braucht eine Verbindung; die Rechte prüft der Server (`can`). */
import { fmtDay, fmtTime, MUTE_DAYS, REPORT_OUTCOME_TEXT, REPORT_REASON_LABEL, type ReportOutcome } from '@clubforge/core';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Image, Linking, View } from 'react-native';

import { useTerms } from '../../src/clubs/branding';
import { useIsClubAdmin } from '../../src/data';
import { errorText, runOnline } from '../../src/online';
import { useSession } from '../../src/session';
import { FS } from '../../src/ui/fonts';
import { Button, Card, DetailScreen, Muted, Section, Segmented, StatusPill, SwitchRow, Text, TextField } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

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
  current: null | { name?: string; kind?: string; url?: string | null; title?: string; body?: string; published?: boolean; edited_at?: string | null; deleted_at?: string | null; moderation_state?: string | null; about?: string; attachments?: ReviewAttachment[] };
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

const when = (iso: string) => `${fmtDay(iso)} ${fmtTime(iso)}`;
const SANCTION_LABEL = { warning: 'Verwarnung', mute: 'Schreibsperre', block: 'App-Zugang gesperrt' } as const;
const REASON_MAX = 300;

export default function ReviewPage() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const t = useTheme();
  const g = useTerms();
  const { auth } = useSession();
  const isClubAdmin = useIsClubAdmin();
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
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
      setD(await auth.apiGet<Detail>(`/api/v1/reports/${id}`));
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }, [auth, id]);
  useEffect(() => {
    void load();
  }, [load]);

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
      setError(null);
    } catch (e) {
      setError(errorText(e));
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
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const small = { fontSize: FS.sm, color: t.muted } as const;
  const body = { fontSize: FS.md, color: t.text, lineHeight: 22 } as const;

  if (!d)
    return (
      <DetailScreen testID="review" title="Meldung prüfen" back="/">
        {error ? (
          <Text testID="review-error" style={{ fontSize: FS.sm, color: t.danger }}>
            {error}
          </Text>
        ) : (
          <Muted>Lade …</Muted>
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
  const what = isNews ? 'Neuigkeit' : 'Nachricht';
  const reportedAt = d.snapshot.created_at;
  const before = d.context.filter((m) => !reportedAt || m.created_at < reportedAt);
  const after = d.context.filter((m) => !!reportedAt && m.created_at >= reportedAt);
  const ctx = (m: ContextMsg) => (
    <View key={m.id} style={{ opacity: 0.6, gap: 2 }}>
      <Text style={small}>
        {m.author_name ?? 'Unbekannt'} · {when(m.created_at)}
      </Text>
      <Text style={body}>{m.deleted ? 'Nachricht gelöscht' : (m.body ?? '')}</Text>
    </View>
  );

  return (
    <DetailScreen testID="review" title="Meldung prüfen" subtitle={d.scope === 'club' ? 'vereinsweit' : (d.rudel_name ?? undefined)} back="/">
      <View style={{ maxWidth: 720, gap: 20 }}>
        <Section title={isMessage ? 'Gemeldete Nachricht' : isNews ? 'Gemeldete Neuigkeit' : isAttachment ? 'Gemeldeter Anhang' : 'Gemeldetes Profil'}>
          {before.map(ctx)}
          {isAttachment ? (
            <Card testID="review-content" style={{ gap: 8, borderWidth: 2, borderColor: t.accent }}>
              <Text style={small}>
                {d.target_author_name ?? d.snapshot.author_name ?? 'Unbekannt'}
                {reportedAt ? ` · ${when(reportedAt)}` : ''}
              </Text>
              <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{d.current?.name ?? d.snapshot.name}</Text>
              {!d.current ? (
                <Text style={{ fontSize: FS.sm, color: t.danger }}>Der Anhang ist nicht mehr vorhanden.</Text>
              ) : d.current.url && d.current.kind === 'image' ? (
                <Image testID="review-image" source={{ uri: d.current.url }} style={{ width: '100%', maxWidth: 480, aspectRatio: 4 / 3, backgroundColor: t.surface2 }} resizeMode="contain" accessibilityLabel={d.current.name ?? 'Bild'} />
              ) : d.current.url ? (
                <Button testID="review-download" kind="secondary" label="Datei öffnen" onPress={() => void Linking.openURL(d.current?.url ?? '')} />
              ) : (
                <Muted>Datei gerade nicht abrufbar.</Muted>
              )}
            </Card>
          ) : (
          <Card testID="review-content" style={{ gap: 6, borderWidth: 2, borderColor: t.accent }}>
            <Text style={small}>
              {d.target_author_name ?? d.snapshot.author_name ?? 'Unbekannt'}
              {reportedAt ? ` · ${when(reportedAt)}` : ''}
              {editedAt ? ` · bearbeitet ${when(editedAt)}` : ''}
            </Text>
            {d.snapshot.poll ? <StatusPill label="Umfrage" color={t.primary} /> : null}
            {removed ? <Text style={{ fontSize: FS.sm, color: t.danger }}>Die {what} wurde entfernt oder zurückgezogen. Angezeigt wird die Kopie aus der Meldung.</Text> : null}
            {gone ? <Text style={{ fontSize: FS.sm, color: t.danger }}>{what} ist nicht mehr vorhanden, Kopie aus der Meldung.</Text> : null}
            {isNews ? <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{(d.current && !removed ? d.current.title : null) ?? d.snapshot.title}</Text> : null}
            <Text style={body}>{shownBody || (isMessage || isNews ? '(ohne Text)' : '(kein Profiltext)')}</Text>
            {/* Anhänge: aktuell mit kurzlebiger URL (auch ohne Leserecht), sonst die Namen aus der Kopie */}
            {((d.current?.attachments ?? d.snapshot.attachments ?? []) as { id: string; name: string; kind: string; url?: string | null }[]).map((a) => {
              const url = a.url ?? null;
              return url && a.kind === 'image' ? (
                <Image key={a.id} testID={`review-attachment-${a.id}`} source={{ uri: url }} style={{ width: '100%', maxWidth: 320, aspectRatio: 4 / 3, backgroundColor: t.surface2 }} resizeMode="contain" accessibilityLabel={a.name} />
              ) : url ? (
                <Button key={a.id} testID={`review-attachment-${a.id}`} kind="secondary" label={`${a.name} öffnen`} onPress={() => void Linking.openURL(url)} />
              ) : (
                <Text key={a.id} testID={`review-attachment-${a.id}`} style={small}>
                  📎 {a.name}
                </Text>
              );
            })}
          </Card>
          )}
          {after.map(ctx)}
        </Section>

        <Section title="Meldungen">
          {d.reports.map((r) => (
            <Card key={r.id} testID={`review-report-${r.id}`} style={{ gap: 4 }}>
              <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{REPORT_REASON_LABEL[r.reason] ?? r.reason}</Text>
              {r.comment ? <Text style={body}>{r.comment}</Text> : null}
              <Text style={small}>
                {r.reporter_name ?? 'Unbekannt'} · {when(r.created_at)}
              </Text>
              {isClubAdmin && (r.reporter_dismissed ?? 0) > 0 ? <Text style={{ fontSize: FS.sm, color: t.waitlist }}>{r.reporter_dismissed} unbegründete Meldungen in 90 Tagen</Text> : null}
            </Card>
          ))}
        </Section>

        {d.prior_actioned > 0 || d.sanctions.length ? (
          <Section title={`Zur Person${d.target_author_name ? `: ${d.target_author_name}` : ''}`}>
            {d.prior_actioned > 0 ? (
              <Text testID="review-prior" style={body}>
                {d.prior_actioned === 1 ? '1 frühere bestätigte Meldung gegen diese Person' : `${d.prior_actioned} frühere bestätigte Meldungen gegen diese Person`}
              </Text>
            ) : null}
            {d.sanctions.map((s) => (
              <Card key={s.id} testID={`review-sanction-${s.id}`} style={{ gap: 4 }}>
                <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>
                  {SANCTION_LABEL[s.kind]}
                  {s.until ? ` bis ${when(s.until)}` : ''}
                  {s.rudel_id ? '' : s.kind === 'mute' ? ' (vereinsweit)' : ''}
                </Text>
                <Text style={small}>{s.reason}</Text>
                {d.can.decide && s.kind !== 'warning' ? (
                  <View style={{ alignSelf: 'flex-start' }}>
                    <Button testID={`review-lift-${s.id}`} kind="secondary" label="Aufheben" disabled={busy} onPress={() => void lift(s.id)} />
                  </View>
                ) : null}
              </Card>
            ))}
          </Section>
        ) : null}

        {result ? (
          <Section title="Entschieden">
            <Text testID="review-result" style={body}>
              {result.outcome && result.outcome in REPORT_OUTCOME_TEXT ? REPORT_OUTCOME_TEXT[result.outcome as ReportOutcome] : 'Entschieden'}.{' '}
              {result.reports === 1 ? '1 Meldung wurde' : `${result.reports} Meldungen wurden`} abgeschlossen
              {result.sanctions.length > 0 ? `, ${result.sanctions.length === 1 ? '1 Maßnahme' : `${result.sanctions.length} Maßnahmen`} gegen die Person` : ''}.
            </Text>
            <View style={{ alignSelf: 'flex-start' }}>
              <Button testID="review-back" label="Zurück zur Liste" onPress={leave} />
            </View>
          </Section>
        ) : open && d.can.decide ? (
          <Section title="Entscheidung">
            <Segmented
              value={mode}
              onChange={setMode}
              options={[
                { key: 'dismiss', label: 'Kein Verstoß (verwerfen)', testID: 'review-dismiss' },
                { key: 'measures', label: 'Maßnahmen', testID: 'review-measures' },
              ]}
            />
            {mode === 'measures' ? (
              <Card style={{ gap: 12 }}>
                {isMessage ? (
                  <>
                    <SwitchRow testID="review-remove" label={isNews ? 'Neuigkeit zurückziehen und leeren' : 'Inhalt entfernen'} value={remove} onChange={setRemove} />
                    {remove ? <TextField testID="review-remove-reason" label="Begründung (Pflicht)" value={removeReason} onChangeText={setRemoveReason} maxLength={REASON_MAX} /> : null}
                  </>
                ) : null}
                <SwitchRow testID="review-warn" label="Verwarnen" value={warn} onChange={setWarn} />
                {warn ? <TextField testID="review-warn-reason" label="Begründung (Pflicht)" value={warnReason} onChangeText={setWarnReason} maxLength={REASON_MAX} /> : null}
                <SwitchRow testID="review-mute" label="Schreibsperre" help={d.scope === 'rudel' && !muteClub ? `Gilt ${g.in}.` : 'Gilt vereinsweit.'} value={mute} onChange={setMute} />
                {mute ? (
                  <>
                    <Segmented value={String(muteDays) as '1' | '7' | '30'} onChange={(k) => setMuteDays(Number(k) as 1 | 7 | 30)} options={MUTE_DAYS.map((n) => ({ key: String(n) as '1' | '7' | '30', label: n === 1 ? '1 Tag' : `${n} Tage`, testID: `review-mute-days-${n}` }))} />
                    {d.can.mute_club && d.scope === 'rudel' ? <SwitchRow testID="review-mute-club" label="vereinsweit" value={muteClub} onChange={setMuteClub} /> : null}
                    <TextField testID="review-mute-reason" label="Begründung (Pflicht)" value={muteReason} onChangeText={setMuteReason} maxLength={REASON_MAX} />
                  </>
                ) : null}
                {d.can.block ? (
                  <>
                    <SwitchRow testID="review-block" label="App-Zugang sperren" value={block} onChange={setBlock} />
                    {block ? <TextField testID="review-block-reason" label="Begründung (Pflicht)" value={blockReason} onChangeText={setBlockReason} maxLength={REASON_MAX} /> : null}
                  </>
                ) : null}
              </Card>
            ) : null}
            <TextField testID="review-note" label="Notiz (nur intern)" value={note} onChangeText={setNote} multiline maxLength={1000} />
            {error ? (
              <Text testID="review-error" style={{ fontSize: FS.sm, color: t.danger }}>
                {error}
              </Text>
            ) : null}
            <View style={{ alignSelf: 'flex-start' }}>
              <Button testID="review-submit" label={mode === 'dismiss' ? 'Meldung verwerfen' : 'Entscheiden'} disabled={!valid || busy} onPress={() => void submit()} />
            </View>
          </Section>
        ) : !open ? (
          <Section title="Entschieden">
            <Text testID="review-outcome" style={body}>
              {d.outcome && d.outcome in REPORT_OUTCOME_TEXT ? REPORT_OUTCOME_TEXT[d.outcome as ReportOutcome] : 'Entschieden'}
            </Text>
          </Section>
        ) : (
          <Muted>Du kannst diese Meldung ansehen, aber nicht entscheiden.</Muted>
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
