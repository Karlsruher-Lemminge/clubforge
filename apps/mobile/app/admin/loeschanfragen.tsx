/**
 * Verwaltung › Löschanfragen (SPEC-v2 § 3.7, SPEC.md § 10.4): Anfragen „Konto und Daten löschen“ aus der App. Die
 * Admins setzen sie in der Mitgliederverwaltung um (Austritt bzw. Löschung dort); 30 Tage nach dem Austritt anonymisiert
 * der Server. Hier: Liste, Stand der Mitgliedschaft und „erledigt“. Nur Vereins-Admins, nur online über REST.
 * Wird später Teil des Admin-Bereichs.
 */
import { type AdminDeletionRequest, DELETION_STATUS, fmtDay, memberState } from '@clubforge/core';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';

import { useAllTerms } from '../../src/club-config';
import { useIsClubAdmin } from '../../src/data';
import { errorText } from '../../src/online';
import { useSession } from '../../src/session';
import { FS } from '../../src/ui/fonts';
import { Button, DetailScreen, Group, Loading, Segmented, StatusPill, Text, TextField } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

export default function DeletionRequests() {
  const t = useTheme();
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
    [auth, filter],
  );
  useEffect(() => {
    if (admin) void load();
  }, [admin, load]);

  if (!admin) {
    return (
      <DetailScreen testID="deletion-admin" title="Löschanfragen" back="/admin">
        <Text style={{ fontSize: FS.md, color: t.muted }}>Diese Seite ist nur für Vereins-Admins.</Text>
      </DetailScreen>
    );
  }
  return (
    <DetailScreen testID="deletion-admin" title="Löschanfragen" back="/admin">
      <View style={{ maxWidth: 820, gap: 16 }}>
        <Text style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>
          {M.other} bitten hier darum, Konto und Daten zu löschen. Tragt die Person in der Mitgliederverwaltung aus; der
          nächste Abgleich sperrt den Zugang, 30 Tage danach anonymisiert der Server. Mit „Nachrichten-Inhalte“ werden
          dabei auch die Texte der Person gelöscht. Danach die Anfrage als erledigt markieren.
        </Text>
        <Segmented
          value={filter}
          onChange={setFilter}
          options={[
            { key: 'open', label: 'Offen', testID: 'deletion-filter-open' },
            { key: 'all', label: 'Alle', testID: 'deletion-filter-all' },
          ]}
        />
        {error ? (
          <Text accessibilityRole="alert" style={{ fontSize: FS.sm, color: t.danger }}>
            {error}
          </Text>
        ) : null}
        {rows === null ? (
          <Loading />
        ) : !rows.length ? (
          <Text testID="deletion-empty" style={{ fontSize: FS.sm, color: t.muted }}>
            Keine {filter === 'open' ? 'offenen ' : ''}Löschanfragen.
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
  const { auth } = useSession();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
  return (
    <Group testID={`deletion-request-${r.id}`} style={{ padding: 14, gap: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text, flex: 1 }}>
          {r.name}
          {r.external_id ? <Text style={{ fontSize: FS.sm, color: t.muted }}> · {r.external_id}</Text> : null}
        </Text>
        <StatusPill label={DELETION_STATUS[r.status]} color={r.status === 'open' ? t.danger : t.muted} />
      </View>
      <Text style={{ fontSize: FS.sm, color: t.muted }}>
        Gestellt am {fmtDay(r.created_at)} · {memberState(r, fmtDay)}
        {r.erase_messages ? ' · auch Nachrichten-Inhalte löschen' : ''}
      </Text>
      {r.note ? <Text style={{ fontSize: FS.md, color: t.text }}>„{r.note}“</Text> : null}
      {r.status === 'open' ? (
        <View style={{ gap: 8 }}>
          <TextField testID="deletion-note" label="Notiz (optional)" value={note} onChangeText={setNote} maxLength={1000} />
          <Button testID="deletion-done" label="Als erledigt markieren" disabled={busy} onPress={() => void done()} />
        </View>
      ) : r.done_at ? (
        <Text style={{ fontSize: FS.sm, color: t.muted }}>
          Erledigt am {fmtDay(r.done_at)}
          {r.admin_note ? `: ${r.admin_note}` : ''}
        </Text>
      ) : null}
      {error ? <Text style={{ fontSize: FS.sm, color: t.danger }}>{error}</Text> : null}
    </Group>
  );
}
