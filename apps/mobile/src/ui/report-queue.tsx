/** Warteschlange der Meldungen (F-CHAT-08, F-ADM-06): Vereins-Admins sehen alles, Rudel-Admins nur ihr Rudel (das erzwingt der Server). Braucht eine Verbindung. */
import { REPORT_REASON_LABEL, REPORT_REASONS, type ReportTargetType } from '@clubforge/core';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { View } from 'react-native';

import { errorText } from '../online';
import { useSession } from '../session';
import { FS } from './fonts';
import { Card, Chip, EmptyState, Segmented, StatusPill, Text } from './kit';
import { useTheme } from './theme';

const TARGET_LABEL: Record<ReportTargetType, string> = { message: 'Nachricht', news_post: 'Neuigkeit', member_profile: 'Profil', attachment: 'Anhang' };

export interface ReportGroup {
  id: string;
  target_type: ReportTargetType;
  target_id: string;
  target_author_id: string | null;
  target_author_name: string | null;
  scope: 'rudel' | 'club';
  rudel_id: string | null;
  rudel_name: string | null;
  conversation_kind: 'channel' | 'topic' | 'event' | 'ride' | 'dm' | null;
  preview: string | null;
  count: number;
  reasons: Record<string, number>;
  status: 'escalated' | 'open' | 'actioned' | 'dismissed';
  outcome: string | null;
  waiting_since: string | null;
  decided_at: string | null;
}

type StatusFilter = 'pending' | 'escalated' | 'done' | 'all';

/** „seit 3 Std.“ – grob genug, damit man sieht, was lange liegt (F-ADM-06). */
export function waitingText(iso: string, now = Date.now()): string {
  const min = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60000));
  if (min < 60) return 'seit weniger als 1 Std.';
  const h = Math.floor(min / 60);
  if (h < 24) return `seit ${h} Std.`;
  const d = Math.floor(h / 24);
  return d === 1 ? 'seit 1 Tag' : `seit ${d} Tagen`;
}

export function ReportQueue({ rudelId }: { rudelId?: string }) {
  const t = useTheme();
  const { auth } = useSession();
  const [status, setStatus] = useState<StatusFilter>('pending');
  const [reason, setReason] = useState<string | null>(null);
  const [groups, setGroups] = useState<ReportGroup[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const q = new URLSearchParams({ status });
    if (rudelId) q.set('rudel_id', rudelId);
    if (reason) q.set('reason', reason);
    try {
      const res = await auth.apiGet<{ reports: ReportGroup[] }>(`/api/v1/reports?${q.toString()}`);
      setGroups(res.reports);
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }, [auth, status, rudelId, reason]);
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const badge = (r: ReportGroup): { label: string; color: string } =>
    r.status === 'escalated'
      ? { label: 'Eskaliert', color: t.declined }
      : r.status === 'open'
        ? { label: 'Offen', color: t.waitlist }
        : { label: r.status === 'dismissed' ? 'Kein Verstoß' : 'Erledigt', color: t.muted };

  return (
    <View testID="report-queue" style={{ gap: 12 }}>
      <Segmented
        value={status}
        onChange={setStatus}
        options={[
          { key: 'pending', label: 'Offen', testID: 'report-filter-pending' },
          { key: 'escalated', label: 'Eskaliert', testID: 'report-filter-escalated' },
          { key: 'done', label: 'Erledigt', testID: 'report-filter-done' },
          { key: 'all', label: 'Alle', testID: 'report-filter-all' },
        ]}
      />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <Chip testID="report-reason-all" label="Alle Gründe" selected={reason === null} onPress={() => setReason(null)} />
        {REPORT_REASONS.map((r) => (
          <Chip key={r.key} testID={`report-reason-${r.key}`} label={r.label} selected={reason === r.key} onPress={() => setReason(reason === r.key ? null : r.key)} />
        ))}
      </View>

      {error ? (
        <Text testID="report-queue-error" style={{ fontSize: FS.sm, color: t.danger }}>
          {error}
        </Text>
      ) : null}
      {groups === null ? (
        error ? null : <Text style={{ fontSize: FS.sm, color: t.muted }}>Lade …</Text>
      ) : groups.length === 0 ? (
        <EmptyState testID="report-queue-empty">{status === 'pending' ? 'Keine offenen Meldungen' : 'Keine Meldungen'}</EmptyState>
      ) : (
        groups.map((r) => {
          const b = badge(r);
          const open = r.status === 'open' || r.status === 'escalated';
          return (
            <Card key={r.id} testID={`report-item-${r.target_id}`} onPress={() => router.push(`/meldungen/${r.id}` as never)} style={{ gap: 6 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Text numberOfLines={3} style={{ flex: 1, fontSize: FS.md, fontWeight: '700', color: t.text }}>
                  {r.target_type === 'member_profile'
                    ? `Profil von ${r.target_author_name ?? 'Unbekannt'}`
                    : (r.preview ?? TARGET_LABEL[r.target_type])}
                </Text>
                <StatusPill label={b.label} color={b.color} />
              </View>
              <Text style={{ fontSize: FS.sm, color: t.text }}>
                {r.count === 1 ? '1 Meldung' : `${r.count} Meldungen`}: {Object.entries(r.reasons).map(([k, n]) => `${REPORT_REASON_LABEL[k] ?? k}${n > 1 ? ` (${n})` : ''}`).join(', ')}
              </Text>
              <Text style={{ fontSize: FS.sm, color: t.muted }}>
                {[
                  r.target_type !== 'member_profile' ? (r.target_author_name ?? 'Unbekannt') : null,
                  r.scope === 'club' ? 'vereinsweit' : (r.rudel_name ?? 'ohne Zuordnung'),
                  open && r.waiting_since ? `wartet ${waitingText(r.waiting_since)}` : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
            </Card>
          );
        })
      )}
    </View>
  );
}
