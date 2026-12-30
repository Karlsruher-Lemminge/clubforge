/**
 * „Fehler melden“ (Entwurf Diagnose § 3.3). Der Bericht entsteht beim Öffnen einmal; Anzeige, Versand, Teilen und
 * Kopieren nehmen dasselbe Objekt (`final`), damit nur gesendet wird, was hier steht. Ohne Sitzung bleibt nur Teilen.
 */
import { type AccessToken, diag, finishReport, identify, type ProblemReport, REPORT_NOTE_MAX, reportLabelKey, reportRef, type ReportRow, reportRows, reportText, uuid7 } from '@clubforge/core';
import type { AbstractPowerSyncDatabase } from '@powersync/common';
import { Fragment, type ReactNode, useEffect, useMemo, useState } from 'react';
import { Platform, Pressable, Share, StyleSheet, View } from 'react-native';

import { ApiError, type AuthClient } from '../auth/types';
import { collectReport } from '../diagnostics';
import { useErrorText, useI18n } from '../i18n';
import type { ClubEntry } from '@clubforge/core';
import { forgetReportDropped, reportDropped, setReportDraft } from '../lost';
import { useLeaveGuard } from './back';
import { FAMILY, FS } from './fonts';
import { ChevronDown, ChevronUp } from './icons';
import { Button, Loading, SwitchRow, Text, TextField } from './kit';
import { focusRing, RADIUS, useTheme } from './theme';

const MONO = Platform.select({ web: 'ui-monospace, Menlo, monospace', ios: 'Menlo', default: 'monospace' });

export interface ReportSession {
  auth: AuthClient;
  db: AbstractPowerSyncDatabase;
  me: string;
  club: ClubEntry;
  /** Sitzung einer anderen Person übernehmen (Web: das Cookie gilt für alle Tabs) */
  signedIn: (t: AccessToken) => Promise<void>;
}

/** Kopieren im Web, Teilen in der App (wie in der Verwaltung › Integrationen). */
export async function copyText(text: string): Promise<void> {
  if (Platform.OS === 'web') await navigator.clipboard.writeText(text);
  else await Share.share({ message: text });
}

const canShare = () => Platform.OS !== 'web' || (typeof navigator !== 'undefined' && typeof navigator.share === 'function');

/** Meldet sich währenddessen jemand anderes an (Web: anderes Cookie), beginnt der Bericht mit deren Stand von vorn. */
export function ProblemReportForm({ session }: { session?: ReportSession }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  // Im Web lädt der Personenwechsel die Seite neu, dann sagt es nur noch der Merker
  const [restarted, setRestarted] = useState(() => !!session && reportDropped(session.me));
  useEffect(() => {
    if (session) forgetReportDropped(session.me);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <View style={{ gap: 14, alignSelf: 'stretch' }}>
      {restarted ? (
        <Text testID="report-restarted" accessibilityRole="alert" style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>
          {tr('diag.other_person')}
        </Text>
      ) : null}
      <Form key={session ? `${session.club.host}/${session.me}` : ''} session={session} onRestart={() => setRestarted(true)} />
    </View>
  );
}

function Form({ session, onRestart }: { session?: ReportSession; onRestart: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const errorText = useErrorText();
  const [base, setBase] = useState<ProblemReport | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [withLog, setWithLog] = useState(true);
  const [state, setState] = useState<'edit' | 'sending'>('edit');
  const [sent, setSent] = useState<ProblemReport | null>(null);
  /** Versuchte Fassungen und die Kennung für die nächste geänderte */
  const [tried, setTried] = useState<{ reports: ProblemReport[]; fresh: string }>(() => ({ reports: [], fresh: uuid7() }));
  const [error, setError] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(false);
  const db = session?.db;
  const me = session?.me;
  const club = session?.club;

  // Nur beim Öffnen: Ein später eintreffendes Ereignis darf nicht ungesehen in den Bericht rutschen
  useEffect(() => {
    let cancelled = false;
    void collectReport(session ? { db: session.db, host: session.club.host, me: session.me, manifest: session.club.manifest } : null)
      .catch(() => collectReport(session ? { db: null, host: session.club.host, me: session.me, manifest: session.club.manifest } : null)) // lieber ein Bericht ohne Sync als gar keiner
      .then((r) => !cancelled && setBase(r));
    // Der Name kommt erst mit dem ersten Sync: beobachten statt einmal lesen
    const stop = new AbortController();
    try {
      if (db && me)
        db.watch(
          'SELECT display_name FROM member WHERE id = ?',
          [me],
          { onResult: (r) => setName((r.rows?.item(0) as { display_name: string } | undefined)?.display_name ?? null), onError: () => undefined },
          { signal: stop.signal },
        );
    } catch {
      /* Datenbank geschlossen: der Bericht geht auch ohne den Namen in der Anzeige */
    }
    return () => {
      cancelled = true;
      stop.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const draft = !!session && !sent && (state === 'sending' || note.trim() !== '');
  useEffect(() => {
    setReportDraft(draft);
    return () => setReportDraft(false);
  }, [draft]);

  useLeaveGuard(!!session && !sent && note.trim() !== '');

  const final = useMemo(() => (base ? identify(finishReport(base, note, withLog), tried.reports, tried.fresh) : null), [base, note, withLog, tried]);
  if (!final) return <Loading label={tr('common.loading')} />;
  const rows = reportRows(final);
  const clubName = club ? (club.manifest?.club.name ?? club.host) : '';

  const send = async () => {
    if (!session) return;
    setState('sending');
    setError(null);
    setOffline(false);
    setTried((x) => ({ reports: [...x.reports.filter((r) => r.id !== final.id), final], fresh: uuid7() }));
    try {
      await session.auth.apiSend('POST', '/api/v1/problem-reports', final);
      if (final.crash) diag.clearCrash();
      diag.log('report.sent');
      setSent(final);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'report_wrong_member') {
        // Alter Tab: In einem anderen hat sich jemand anderes angemeldet. Nichts davon behalten, mit deren Stand neu beginnen
        const token = await session.auth.getToken().catch(() => null);
        if (token && token.member_id !== session.me) {
          onRestart();
          await session.signedIn(token);
          return;
        }
      }
      diag.log('report.failed', { status: e instanceof ApiError ? e.status : 0 });
      if (e instanceof ApiError && e.status > 0) setError(errorText(e));
      else setOffline(true);
      setState('edit');
    }
  };
  const share = () => {
    const text = reportText(final);
    // Abbrechen des Teilen-Dialogs ist kein Fehler
    if (Platform.OS === 'web') void navigator.share({ text }).catch(() => undefined);
    else void Share.share({ message: text }).catch(() => undefined);
  };
  const copy = () =>
    void copyText(reportText(final)).then(
      () => setCopied(true),
      () => setError(tr('diag.copy_failed')),
    );

  if (sent)
    return (
      <View testID="report-sent" accessibilityRole="alert" style={{ gap: 10 }}>
        <Text style={{ fontSize: FS.lg, fontWeight: '700', color: t.text }}>{tr('diag.sent_title')}</Text>
        <Text style={{ fontSize: FS.md, color: t.muted }}>{tr('diag.sent_ref')}</Text>
        <Text testID="report-ref" selectable style={{ fontFamily: FAMILY.display, fontSize: FS.xxl, color: t.text }}>
          {reportRef(sent.id)}
        </Text>
        <Text style={{ fontSize: FS.md, color: t.muted, lineHeight: 22 }}>{tr('diag.sent_hint')}</Text>
      </View>
    );

  // Offline und ohne Sitzung führen Teilen und Kopieren weiter, sonst das Senden
  const handOver = !session || offline;
  return (
    <View testID="problem-report" style={{ gap: 18, alignSelf: 'stretch' }}>
      <TextField
        testID="report-note"
        label={tr('diag.note')}
        help={tr('diag.note_hint')}
        placeholder={tr('diag.note_placeholder')}
        multiline
        value={note}
        onChangeText={setNote}
        maxLength={REPORT_NOTE_MAX}
        editable={state === 'edit'}
      />
      <SwitchRow testID="report-with-log" label={tr('diag.with_log')} help={tr('diag.with_log_hint')} value={withLog} onChange={setWithLog} />
      <View>
        <Pressable
          testID="report-contents-toggle"
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          aria-expanded={open}
          onPress={() => setOpen((o) => !o)}
          style={(st) => [styles.fold, { borderColor: t.divider }, (st as { focused?: boolean }).focused && focusRing(t), st.pressed && { opacity: 0.8 }]}
        >
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{session ? tr('diag.contents') : tr('diag.contents_share')}</Text>
            <Text testID="report-contents-short" style={{ fontSize: FS.sm + 1, color: t.muted }}>
              {tr('diag.contents_short', { version: final.app.version, os: final.app.os ?? final.app.platform, count: rows.length })}
            </Text>
          </View>
          {open ? <ChevronUp size={18} color={t.muted} strokeWidth={2.2} /> : <ChevronDown size={18} color={t.muted} strokeWidth={2.2} />}
        </Pressable>
        {open ? (
          <View testID="report-contents" style={{ gap: 6, paddingTop: 10 }}>
            <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('diag.contents_hint')}</Text>
            {session ? (
              <>
                <Line testID="report-from" label={tr('diag.from')} value={name ?? '–'} />
                <Line testID="report-to" label={tr('diag.to')} value={tr('diag.to_admins', { club: clubName })} />
              </>
            ) : null}
            <ReportRows rows={rows} />
          </View>
        ) : null}
      </View>
      <Text style={{ fontSize: FS.md, color: t.muted, lineHeight: 23 }}>{session ? tr('diag.intro', { club: clubName }) : tr('diag.intro_share')}</Text>
      {error ? (
        <Text testID="report-error" accessibilityRole="alert" style={{ fontSize: FS.md, color: t.danger }}>
          {error}
        </Text>
      ) : null}
      {offline ? (
        <Text testID="report-offline" accessibilityRole="alert" style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>
          {tr('diag.offline')}
        </Text>
      ) : null}
      <View style={{ gap: 10 }}>
        {session ? (
          <Button testID="report-send" label={state === 'sending' ? tr('diag.sending') : tr('diag.send')} disabled={state !== 'edit'} style={{ minHeight: 52 }} onPress={() => void send()} />
        ) : null}
        {handOver && canShare() ? <Button testID="report-share" kind="secondary" label={tr('diag.share')} onPress={share} /> : null}
        {handOver && Platform.OS === 'web' ? <Button testID="report-copy" kind="secondary" label={copied ? tr('diag.copied') : tr('diag.copy')} onPress={copy} /> : null}
      </View>
    </View>
  );
}

function Line({ label, value, testID }: { label: string; value: ReactNode; testID?: string }) {
  const t = useTheme();
  return (
    <View style={[styles.line, { borderBottomColor: t.divider }]}>
      <Text style={{ flexBasis: 200, flexGrow: 1, fontSize: FS.sm + 1, color: t.muted }}>{label}</Text>
      <Text testID={testID} selectable style={{ flexBasis: 200, flexGrow: 2, flexShrink: 1, fontSize: FS.sm + 1, color: t.text }}>
        {value}
      </Text>
    </View>
  );
}

/** Alle Werte des Berichts; Protokoll und Stacktrace als Text in fester Breite. Auch die Verwaltung zeigt ihn so. */
export function ReportRows({ rows }: { rows: ReportRow[] }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const mono = (path: string) => /^(log|crash\.stack)\.\d+$/.test(path);
  return (
    <>
      {rows.map((r, i) => {
        const value = typeof r.value === 'boolean' ? tr(r.value ? 'diag.yes' : 'diag.no') : r.path === 'sync.pending' && r.value === 'unknown' ? tr('diag.unknown') : String(r.value);
        const label = tr(reportLabelKey(r.path), undefined, r.path);
        // Module in einer Zeile statt einer je Modul
        const listed = (path?: string) => !!path && /^server\.modules\.\d+$/.test(path);
        if (listed(r.path)) {
          if (listed(rows[i - 1]?.path)) return null;
          return (
            <Line
              key={r.path}
              label={label}
              value={rows
                .filter((x) => listed(x.path))
                .map((x, n) => (
                  <Fragment key={x.path}>
                    {n ? ', ' : ''}
                    <Text testID={`report-row-${x.path}`}>{String(x.value)}</Text>
                  </Fragment>
                ))}
            />
          );
        }
        if (!mono(r.path)) return <Line key={r.path} testID={`report-row-${r.path}`} label={label} value={value} />;
        return (
          <View key={r.path} style={{ gap: 6 }}>
            {i && mono(rows[i - 1]!.path) && reportLabelKey(rows[i - 1]!.path) === reportLabelKey(r.path) ? null : (
              <Text style={{ fontSize: FS.sm + 1, color: t.muted, marginTop: 6 }}>{label}</Text>
            )}
            <Text testID={`report-row-${r.path}`} selectable style={{ fontFamily: MONO, fontSize: FS.sm - 1, lineHeight: 18, color: t.text, borderRadius: RADIUS }}>
              {value}
            </Text>
          </View>
        );
      })}
    </>
  );
}

const styles = StyleSheet.create({
  fold: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52, paddingVertical: 8, borderTopWidth: 1, borderBottomWidth: 1 },
  line: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 12, rowGap: 2, paddingVertical: 8, borderBottomWidth: 1 },
});
