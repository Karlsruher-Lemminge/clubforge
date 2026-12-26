/**
 * Verwaltung › Löschanfragen (SPEC-v2 § 3.7, SPEC.md § 10.4): Anfragen „Konto und Daten löschen“ aus der App. Die
 * Admins setzen sie in der Mitgliederverwaltung um (Austritt bzw. Löschung dort); 30 Tage nach dem Austritt anonymisiert
 * der Server. Hier: Liste, Stand der Mitgliedschaft und „erledigt“. Nur Vereins-Admins, nur online über REST.
 * Wird später Teil des Admin-Bereichs.
 */
import { type AdminDeletionRequest, dateLocale, fmtDay, memberState } from '@clubforge/core';
import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { useAllTerms } from '../../src/club-config';
import { useIsClubAdmin } from '../../src/data';
import { useErrorText, useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { FAMILY, FS } from '../../src/ui/fonts';
import { AdminPage } from '../../src/ui/admin';
import { Avatar, Button, Loading, Segmented, Tag, Text, TextField } from '../../src/ui/kit';
import { CARD_RADIUS, useTheme } from '../../src/ui/theme';

export default function DeletionRequests() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const errorText = useErrorText();
  const M = useAllTerms().member;
  const admin = useIsClubAdmin();
  const { auth } = useSession();
  const [filter, setFilter] = useState<'open' | 'all'>('open');
  const [rows, setRows] = useState<AdminDeletionRequest[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    () =>
      auth
        .apiGet<{ requests: AdminDeletionRequest[] }>(`/api/v1/admin/deletion-requests?status=${filter}`)
        .then((r) => {
          setRows(r.requests);
          setError(null);
        })
        .catch((e) => {
          setRows([]);
          setError(errorText(e));
        }),
    [auth, filter, errorText],
  );
  useEffect(() => {
    if (admin) void load();
  }, [admin, load]);

  const steps = [tr('admin.deletion.steps.request'), tr('admin.deletion.steps.remove', { members: M.other }), tr('admin.deletion.steps.block'), tr('admin.deletion.steps.anonymize')];
  return (
    <AdminPage testID="deletion-admin" title={tr('admin.home.deletions')}>
      <Text style={{ fontSize: FS.md, color: t.muted, lineHeight: 23 }}>{tr('admin.deletion.intro', { members: M.other })}</Text>
      {/* Ablauf einer Löschung in vier Schritten (Entwurf „Startblock“): am Desktop nebeneinander, am Handy zu zweit */}
      <View accessibilityRole="list" accessibilityLabel={tr('admin.deletion.steps.label')} style={styles.steps}>
        {steps.map((s, i) => (
          <View key={i} accessibilityRole={'listitem' as never} style={[styles.step, { backgroundColor: t.surface, borderColor: t.divider, borderWidth: t.dark ? 0 : 1 }]}>
            <Text style={{ fontFamily: FAMILY.display, fontSize: FS.xl, lineHeight: 26, color: t.text }}>{i + 1}</Text>
            <Text style={{ fontSize: FS.sm + 1, color: t.text, lineHeight: 20 }}>{s}</Text>
          </View>
        ))}
      </View>
      <Segmented
        value={filter}
        onChange={setFilter}
        options={[
          { key: 'open', label: tr('admin.deletion.open'), testID: 'deletion-filter-open' },
          { key: 'all', label: tr('admin.deletion.all'), testID: 'deletion-filter-all' },
        ]}
      />
      {error ? (
        <Text accessibilityRole="alert" style={{ fontSize: FS.sm, color: t.danger }}>
          {error}
        </Text>
      ) : null}
      {rows === null ? (
        <Loading label={tr('common.loading')} />
      ) : !rows.length ? (
        <View style={[styles.empty, { borderColor: t.border }]}>
          <Text testID="deletion-empty" style={{ fontSize: FS.md, color: t.muted }}>
            {filter === 'open' ? tr('admin.deletion.emptyOpen') : tr('admin.deletion.empty')}
          </Text>
        </View>
      ) : (
        <View testID="deletion-list" style={{ gap: 10 }}>
          {rows.map((r) => (
            <RequestCard key={r.id} r={r} onDone={load} />
          ))}
        </View>
      )}
      <Text style={{ fontSize: FS.sm + 1, color: t.muted, lineHeight: 21 }}>{tr('admin.deletion.footer')}</Text>
      {admin ? <AppAccounts /> : null}
    </AdminPage>
  );
}

/** Selbst gelöschte App-Konten (Migration 0050): nur Zahlen, und zurückholen mit einer Angabe der Person. */
function AppAccounts() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const errorText = useErrorText();
  const { auth } = useSession();
  const [n, setN] = useState<{ blocked: number; released: number; unreadable: number } | null>(null);
  const [identifier, setIdentifier] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
  const load = useCallback(() => auth.apiGet<NonNullable<typeof n>>('/api/v1/admin/app-accounts').then(setN), [auth]);
  useEffect(() => {
    load().catch((e) => setNote({ text: errorText(e), bad: true }));
  }, [load, errorText]);
  const send = async (path: string, body: object | undefined, done: string) => {
    setBusy(true);
    setNote(null);
    try {
      await auth.apiSend('POST', `/api/v1/admin/app-accounts/${path}`, body);
      setIdentifier('');
      setNote({ text: done, bad: false });
      await load();
    } catch (e) {
      setNote({ text: errorText(e), bad: true });
    } finally {
      setBusy(false);
    }
  };
  const small = { fontSize: FS.sm + 1, color: t.muted, lineHeight: 21 };
  return (
    <View testID="app-accounts" style={[styles.card, { backgroundColor: t.surface, borderColor: t.divider, borderWidth: t.dark ? 0 : 1 }]}>
      <Text accessibilityRole="header" style={{ fontSize: FS.lg, fontWeight: '700', color: t.text }}>
        {tr('appAccount.admin.title')}
      </Text>
      <Text style={small}>{tr('appAccount.admin.body')}</Text>
      {n ? (
        <Text testID="app-accounts-count" style={{ fontSize: FS.md, color: t.text }}>
          {tr('appAccount.admin.count', { count: n.blocked })}
        </Text>
      ) : null}
      {n?.released ? <Text style={{ fontSize: FS.md, color: t.text }}>{tr('appAccount.admin.released', { count: n.released })}</Text> : null}
      {n?.blocked ? (
        <View style={[styles.actions, { borderTopColor: t.divider }]}>
          <View style={{ flexGrow: 1, flexBasis: 260, minWidth: 0 }}>
            <TextField testID="app-accounts-identifier" label={tr('appAccount.admin.identifier')} value={identifier} onChangeText={setIdentifier} maxLength={320} autoCapitalize="none" />
          </View>
          <Button testID="app-accounts-release" label={tr('appAccount.admin.release')} disabled={busy || !identifier.trim()} onPress={() => void send('release', { identifier }, tr('appAccount.admin.releaseDone'))} />
          <Text style={[small, { flexBasis: '100%' }]}>{tr('appAccount.admin.identifierHelp')}</Text>
        </View>
      ) : null}
      {n?.unreadable ? (
        <View style={[styles.actions, { borderTopColor: t.divider }]}>
          <Text style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>{tr('appAccount.admin.unreadable', { count: n.unreadable })}</Text>
          <Button testID="app-accounts-discard" kind="secondary" label={tr('appAccount.admin.discard')} disabled={busy} onPress={() => void send('discard-unreadable', undefined, tr('appAccount.admin.discardDone'))} />
        </View>
      ) : null}
      {note ? (
        <Text testID="app-accounts-note" accessibilityRole="alert" style={{ fontSize: FS.sm, color: note.bad ? t.danger : t.text }}>
          {note.text}
        </Text>
      ) : null}
    </View>
  );
}

function stateTone(r: AdminDeletionRequest): 'chip' | 'muted' | 'outline' {
  if (r.anonymized_at) return 'chip';
  return r.member_status === 'active' ? 'muted' : 'outline';
}

function RequestCard({ r, onDone }: { r: AdminDeletionRequest; onDone: () => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const errorText = useErrorText();
  const { auth } = useSession();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dl = dateLocale(locale);
  const done = async () => {
    setBusy(true);
    try {
      await auth.apiSend('POST', `/api/v1/admin/deletion-requests/${r.id}/done`, { note: note.trim() || null });
      onDone();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const doneText = r.done_at
    ? r.admin_note
      ? tr('admin.deletion.doneNote', { day: fmtDay(r.done_at, dl), note: r.admin_note })
      : tr('admin.deletion.doneAt', { day: fmtDay(r.done_at, dl) })
    : null;
  return (
    <View testID={`deletion-request-${r.id}`} style={[styles.card, { backgroundColor: t.surface, borderColor: t.divider, borderWidth: t.dark ? 0 : 1 }]}>
      <View style={styles.head}>
        <Avatar name={r.name} size={44} />
        {/* minWidth: Hat eine Zeile nur ein Kind mit grow und shrink, rechnet Yoga mit flexBasis 0 und bricht nie um */}
        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 220, minWidth: '60%', gap: 2 }}>
          <Text style={{ fontSize: FS.lg, fontWeight: '700', color: t.text }}>
            {r.name}
            {r.external_id ? <Text style={{ fontSize: FS.sm, fontWeight: '400', color: t.muted }}> · {r.external_id}</Text> : null}
          </Text>
          <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{tr('admin.deletion.requestedOn', { day: fmtDay(r.created_at, dl) })}</Text>
          {r.erase_messages ? <Text style={{ fontSize: FS.sm + 1, color: t.text }}>{tr('admin.deletion.eraseWish')}</Text> : null}
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          <Tag label={memberState(r, locale)} tone={stateTone(r)} />
          <Tag label={tr(`admin.deletion.status.${r.status}`)} tone={r.status === 'open' ? 'signal' : r.status === 'done' ? 'chip' : 'muted'} />
        </View>
      </View>
      {r.note ? <Text style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>{tr('admin.deletion.quote', { note: r.note })}</Text> : null}
      {r.status === 'open' ? (
        <View style={[styles.actions, { borderTopColor: t.divider }]}>
          <View style={{ flexGrow: 1, flexBasis: 260, minWidth: 0 }}>
            <TextField testID="deletion-note" label={tr('admin.deletion.note')} value={note} onChangeText={setNote} maxLength={1000} />
          </View>
          <Button testID="deletion-done" label={tr('admin.deletion.done')} disabled={busy} onPress={() => void done()} />
        </View>
      ) : doneText ? (
        <View style={[styles.actions, { borderTopColor: t.divider }]}>
          <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{doneText}</Text>
        </View>
      ) : null}
      {error ? <Text style={{ fontSize: FS.sm, color: t.danger }}>{error}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  steps: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  step: { flexGrow: 1, flexShrink: 1, flexBasis: 150, minWidth: 130, padding: 12, borderRadius: CARD_RADIUS, gap: 4 },
  empty: { padding: 20, borderWidth: 1, borderStyle: 'dashed', borderRadius: CARD_RADIUS },
  card: { padding: 16, borderRadius: CARD_RADIUS, gap: 10 },
  head: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', gap: 12 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: 10, borderTopWidth: 1, paddingTop: 12 },
});
