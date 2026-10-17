/**
 * Verwaltung › Löschanfragen (SPEC-v2 § 3.7, SPEC.md § 10.4): Anfragen „Konto und Daten löschen“ aus der App. Die
 * Admins setzen sie in der Mitgliederverwaltung um (Austritt bzw. Löschung dort); 30 Tage nach dem Austritt anonymisiert
 * der Server. Hier: Liste, Stand der Mitgliedschaft und „erledigt“. Nur Vereins-Admins, nur online über REST.
 * Wird später Teil des Admin-Bereichs.
 */
import { type AdminDeletionRequest, dateLocale, DELETION_STATUS, fmtDay, type Locale } from '@clubforge/core';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';

import { useAllTerms } from '../../src/club-config';
import { useIsClubAdmin } from '../../src/data';
import { useErrorText, useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { FS } from '../../src/ui/fonts';
import { Button, DetailScreen, Group, Loading, Segmented, StatusPill, Text, TextField } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

type Tr = ReturnType<typeof useI18n>['t'];

function membershipLabel(r: Pick<AdminDeletionRequest, 'member_status' | 'anonymized_at' | 'anonymize_at'>, tr: Tr, locale: Locale): string {
  if (r.anonymized_at) return tr('admin.deletion.state.anonymized');
  if (r.member_status === 'active') return tr('admin.deletion.state.active');
  if (r.anonymize_at) return tr('admin.deletion.state.leftFrom', { day: fmtDay(r.anonymize_at, dateLocale(locale)) });
  return tr('admin.deletion.state.left');
}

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

  if (!admin) {
    return (
      <DetailScreen testID="deletion-admin" title={tr('admin.home.deletions')} back="/admin">
        <Text style={{ fontSize: FS.md, color: t.muted }}>{tr('admin.adminsOnly')}</Text>
      </DetailScreen>
    );
  }
  return (
    <DetailScreen testID="deletion-admin" title={tr('admin.home.deletions')} back="/admin">
      <View style={{ maxWidth: 820, gap: 16 }}>
        <Text style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>{tr('admin.deletion.intro', { members: M.other })}</Text>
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
          <Text testID="deletion-empty" style={{ fontSize: FS.sm, color: t.muted }}>
            {filter === 'open' ? tr('admin.deletion.emptyOpen') : tr('admin.deletion.empty')}
          </Text>
        ) : (
          <View testID="deletion-list" style={{ gap: 12 }}>
            {rows.map((r) => (
              <RequestCard key={r.id} r={r} onDone={load} />
            ))}
          </View>
        )}
      </View>
    </DetailScreen>
  );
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
  const requested = tr('admin.deletion.requested', { day: fmtDay(r.created_at, dl), state: membershipLabel(r, tr, locale) });
  return (
    <Group testID={`deletion-request-${r.id}`} style={{ padding: 14, gap: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text, flex: 1 }}>
          {r.name}
          {r.external_id ? <Text style={{ fontSize: FS.sm, color: t.muted }}> · {r.external_id}</Text> : null}
        </Text>
        <StatusPill label={tr(`admin.deletion.status.${r.status}`, undefined, DELETION_STATUS[r.status])} color={r.status === 'open' ? t.danger : t.muted} />
      </View>
      <Text style={{ fontSize: FS.sm, color: t.muted }}>
        {requested}
        {r.erase_messages ? tr('admin.deletion.erase') : ''}
      </Text>
      {r.note ? <Text style={{ fontSize: FS.md, color: t.text }}>„{r.note}“</Text> : null}
      {r.status === 'open' ? (
        <View style={{ gap: 8 }}>
          <TextField testID="deletion-note" label={tr('admin.deletion.note')} value={note} onChangeText={setNote} maxLength={1000} />
          <Button testID="deletion-done" label={tr('admin.deletion.done')} disabled={busy} onPress={() => void done()} />
        </View>
      ) : r.done_at ? (
        <Text style={{ fontSize: FS.sm, color: t.muted }}>
          {r.admin_note
            ? tr('admin.deletion.doneNote', { day: fmtDay(r.done_at, dl), note: r.admin_note })
            : tr('admin.deletion.doneAt', { day: fmtDay(r.done_at, dl) })}
        </Text>
      ) : null}
      {error ? <Text style={{ fontSize: FS.sm, color: t.danger }}>{error}</Text> : null}
    </Group>
  );
}
