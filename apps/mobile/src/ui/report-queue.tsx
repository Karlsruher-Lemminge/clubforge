/** Warteschlange der Meldungen (F-CHAT-08, F-ADM-06): Vereins-Admins sehen alles, Rudel-Admins nur ihr Rudel (das erzwingt der Server). Braucht eine Verbindung. */
import { type Locale, REPORT_REASONS, type ReportTargetType, translate } from '@clubforge/core';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { View } from 'react-native';

import { useErrorText, useI18n } from '../i18n';
import { useSession } from '../session';
import { FS } from './fonts';
import { Card, Chip, EmptyState, Segmented, StatusPill, Text } from './kit';
import { useTheme } from './theme';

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
type Tr = ReturnType<typeof useI18n>['t'];

/** „seit 3 Std.“ – grob genug, damit man sieht, was lange liegt (F-ADM-06). Ohne Sprache bleibt Deutsch. */
export function waitingText(iso: string, now = Date.now(), locale: Locale = 'de'): string {
  const min = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60000));
  if (min < 60) return translate(locale, 'moderation.sinceUnderHour');
  const h = Math.floor(min / 60);
  if (h < 24) return translate(locale, 'moderation.sinceHours', { count: h });
  const d = Math.floor(h / 24);
  return translate(locale, 'moderation.sinceDays', { count: d });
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

function targetLabel(tr: Tr, type: ReportTargetType): string {
  switch (type) {
    case 'message':
    case 'news_post':
    case 'member_profile':
    case 'attachment':
      return tr(`moderation.target.${type}`);
    default:
      return type;
  }
}

function badge(r: ReportGroup, tr: Tr, color: { declined: string; waitlist: string; muted: string }): { label: string; color: string } {
  if (r.status === 'escalated') return { label: tr('moderation.status.escalated'), color: color.declined };
  if (r.status === 'open') return { label: tr('moderation.status.open'), color: color.waitlist };
  if (r.status === 'dismissed') return { label: tr('moderation.status.dismissed'), color: color.muted };
  return { label: tr('moderation.status.done'), color: color.muted };
}

export function ReportQueue({ rudelId }: { rudelId?: string }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const errorText = useErrorText();
  const { auth } = useSession();
  const [status, setStatus] = useState<StatusFilter>('pending');
  const [reason, setReason] = useState<string | null>(null);
  const [groups, setGroups] = useState<ReportGroup[] | null>(null);
  const [problem, setProblem] = useState<unknown>(null);
  const error = problem ? errorText(problem) : null;

  const load = useCallback(async () => {
    const q = new URLSearchParams({ status });
    if (rudelId) q.set('rudel_id', rudelId);
    if (reason) q.set('reason', reason);
    try {
      const res = await auth.apiGet<{ reports: ReportGroup[] }>(`/api/v1/reports?${q.toString()}`);
      setGroups(res.reports);
      setProblem(null);
    } catch (e) {
      setProblem(e);
    }
  }, [auth, status, rudelId, reason]);
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  return (
    <View testID="report-queue" style={{ gap: 12 }}>
      <Segmented
        value={status}
        onChange={setStatus}
        options={[
          { key: 'pending', label: tr('moderation.status.open'), testID: 'report-filter-pending' },
          { key: 'escalated', label: tr('moderation.status.escalated'), testID: 'report-filter-escalated' },
          { key: 'done', label: tr('moderation.status.done'), testID: 'report-filter-done' },
          { key: 'all', label: tr('moderation.all'), testID: 'report-filter-all' },
        ]}
      />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <Chip testID="report-reason-all" label={tr('moderation.allReasons')} selected={reason === null} onPress={() => setReason(null)} />
        {REPORT_REASONS.map((r) => (
          <Chip key={r.key} testID={`report-reason-${r.key}`} label={tr(`moderation.reason.${r.key}`)} selected={reason === r.key} onPress={() => setReason(reason === r.key ? null : r.key)} />
        ))}
      </View>

      {error ? (
        <Text testID="report-queue-error" style={{ fontSize: FS.sm, color: t.danger }}>
          {error}
        </Text>
      ) : null}
      {groups === null ? (
        error ? null : <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('moderation.loading')}</Text>
      ) : groups.length === 0 ? (
        <EmptyState testID="report-queue-empty">{status === 'pending' ? tr('moderation.emptyOpen') : tr('moderation.empty')}</EmptyState>
      ) : (
        groups.map((r) => {
          const b = badge(r, tr, t);
          const open = r.status === 'open' || r.status === 'escalated';
          const who = r.target_author_name ?? tr('moderation.unknown');
          return (
            <Card key={r.id} testID={`report-item-${r.target_id}`} onPress={() => router.push(`/meldungen/${r.id}` as never)} style={{ gap: 6 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Text numberOfLines={3} style={{ flex: 1, fontSize: FS.md, fontWeight: '700', color: t.text }}>
                  {r.target_type === 'member_profile' ? tr('moderation.profileOf', { name: who }) : (r.preview ?? targetLabel(tr, r.target_type))}
                </Text>
                <StatusPill label={b.label} color={b.color} />
              </View>
              <Text style={{ fontSize: FS.sm, color: t.text }}>
                {tr('moderation.reportCount', { count: r.count })}: {Object.entries(r.reasons).map(([k, n]) => `${reasonLabel(tr, k)}${n > 1 ? ` (${n})` : ''}`).join(', ')}
              </Text>
              <Text style={{ fontSize: FS.sm, color: t.muted }}>
                {[
                  r.target_type !== 'member_profile' ? who : null,
                  r.scope === 'club' ? tr('moderation.clubWide') : (r.rudel_name ?? tr('moderation.unassigned')),
                  open && r.waiting_since ? tr('moderation.waitingFor', { since: waitingText(r.waiting_since, Date.now(), locale) }) : null,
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
