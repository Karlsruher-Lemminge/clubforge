/** Warteschlange der Meldungen (F-CHAT-08, F-ADM-06): Vereins-Admins sehen alles, Rudel-Admins nur ihr Rudel (das erzwingt der Server). Braucht eine Verbindung. */
import { type Locale, REPORT_REASONS, type ReportTargetType, translate } from '@clubforge/core';
import { router, useFocusEffect } from 'expo-router';
import { type ReactNode, useCallback, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useCalm } from '../display';
import { useErrorText, useI18n } from '../i18n';
import { useSession } from '../session';
import { FAMILY, FS } from './fonts';
import { ImageIcon, type IconType, MessageCircle, Newspaper, User } from './icons';
import { Card, Chip, EmptyState, Segmented, StatusPill, Tag, Text } from './kit';
import { SelectLine } from './select-line';
import { CARD_RADIUS, focusRing, RADIUS, useTheme } from './theme';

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

/** Symbol der Art des gemeldeten Inhalts (Entwurf „Startblock“: Quadrat links). */
function targetIcon(type: ReportTargetType): IconType {
  if (type === 'news_post') return Newspaper;
  if (type === 'member_profile') return User;
  if (type === 'attachment') return ImageIcon;
  return MessageCircle;
}

/** Wer den Inhalt verfasst hat, mit der Art davor („Nachricht von …“). */
function targetTitle(r: ReportGroup, tr: Tr): string {
  const who = r.target_author_name ?? tr('moderation.unknown');
  switch (r.target_type) {
    case 'member_profile':
      return tr('moderation.profileOf', { name: who });
    case 'message':
    case 'news_post':
    case 'attachment':
      return tr(`admin.reports.by.${r.target_type}`, { name: who });
    default:
      return targetLabel(tr, r.target_type);
  }
}

function StatusMark({ r }: { r: ReportGroup }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  // Offen in voller Signalfarbe, eskaliert als Signal-Rahmen, entschieden ruhig
  if (r.status === 'open') return <StatusPill label={tr('moderation.status.open')} color={t.signal} />;
  if (r.status === 'escalated') return <Tag label={tr('moderation.status.escalated')} tone="signal" />;
  if (r.status === 'dismissed') return <Tag label={tr('moderation.status.dismissed')} tone="muted" />;
  return <Tag label={tr('moderation.status.done')} tone="chip" />;
}

/** Kurzform der Wartezeit für die Kennzahl: „3 Std.“, „2 Tg.“. */
function ageShort(iso: string, tr: Tr, now = Date.now()): string {
  const h = Math.floor(Math.max(0, now - new Date(iso).getTime()) / 3_600_000);
  if (h < 1) return tr('admin.reports.ageNow');
  if (h < 24) return tr('admin.reports.ageHours', { count: h });
  return tr('admin.reports.ageDays', { count: Math.floor(h / 24) });
}

function Stat({ value, label, color, testID }: { value: string; label: string; color: string; testID: string }) {
  const t = useTheme();
  return (
    <View testID={testID} style={[styles.stat, { backgroundColor: t.surface, borderColor: t.divider, borderWidth: t.dark ? 0 : 1 }]}>
      <Text style={{ fontFamily: FAMILY.display, fontSize: 40, lineHeight: 44, color, fontVariant: ['tabular-nums'] }}>{value}</Text>
      <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{label}</Text>
    </View>
  );
}

/** Kennzahlen über allem, was auf eine Entscheidung wartet, unabhängig vom gewählten Filter. */
function Summary({ rudelId }: { rudelId?: string }) {
  const t = useTheme();
  const calm = useCalm();
  const { t: tr } = useI18n();
  const { auth } = useSession();
  const [pending, setPending] = useState<ReportGroup[] | null>(null);
  useFocusEffect(
    useCallback(() => {
      const q = new URLSearchParams({ status: 'pending' });
      if (rudelId) q.set('rudel_id', rudelId);
      auth
        .apiGet<{ reports: ReportGroup[] }>(`/api/v1/reports?${q.toString()}`)
        .then((r) => setPending(r.reports))
        .catch(() => setPending(null));
    }, [auth, rudelId]),
  );
  if (!pending) return null;
  const escalated = pending.filter((r) => r.status === 'escalated').length;
  const oldest = pending
    .map((r) => r.waiting_since)
    .filter((x): x is string => !!x)
    .sort()[0];
  // „Minimalistisch“: eine leise Zeile statt drei Kacheln
  if (calm)
    return (
      <Text testID="report-summary" style={{ fontSize: FS.md, color: t.text }}>
        {[
          tr('admin.reports.statPendingLine', { count: pending.length }),
          tr('admin.reports.statEscalatedLine', { count: escalated }),
          oldest ? tr('admin.reports.statOldestLine', { age: ageShort(oldest, tr) }) : null,
        ]
          .filter(Boolean)
          .join(', ')}
      </Text>
    );
  return (
    <View testID="report-summary" style={styles.stats}>
      <Stat testID="report-summary-pending" value={String(pending.length)} label={tr('admin.reports.statPending', { count: pending.length })} color={calm ? t.text : t.text} />
      <Stat testID="report-summary-escalated" value={String(escalated)} label={tr('admin.reports.statEscalated', { count: escalated })} color={escalated && !calm ? t.signal : t.text} />
      <Stat testID="report-summary-oldest" value={oldest ? ageShort(oldest, tr) : '–'} label={tr('admin.reports.statOldest')} color={t.text} />
    </View>
  );
}

/** Eintrag der Warteschlange: Karte, in „Minimalistisch“ eine flache Zeile mit Trenner. */
function Item({ testID, onPress, children }: { testID: string; onPress: () => void; children: ReactNode }) {
  const t = useTheme();
  if (!useCalm())
    return (
      <Card testID={testID} onPress={onPress} style={styles.item}>
        {children}
      </Card>
    );
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      accessibilityRole="button"
      style={(s) => [styles.item, styles.itemCalm, { borderColor: t.divider }, (s as { focused?: boolean }).focused && focusRing(t), s.pressed && { opacity: 0.8 }]}
    >
      {children}
    </Pressable>
  );
}

export function ReportQueue({ rudelId, summary }: { rudelId?: string; /** Kennzahlen oben (Seite Verwaltung › Meldungen) */ summary?: boolean }) {
  const t = useTheme();
  const calm = useCalm();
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
    <View testID="report-queue" style={{ gap: 14 }}>
      {summary ? <Summary rudelId={rudelId} /> : null}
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
      {calm ? (
        // „Minimalistisch“: eine Zeile „Grund: alle ▾“ statt acht Chips
        <SelectLine
          testID="report-reason"
          label={tr('moderation.reasonLabel')}
          value={reason ?? ''}
          onChange={(k) => setReason(k || null)}
          options={[{ key: '', label: tr('moderation.reasonAll'), testID: 'report-reason-all' }, ...REPORT_REASONS.map((r) => ({ key: r, label: tr(`moderation.reason.${r}`), testID: `report-reason-${r}` }))]}
        />
      ) : (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          <Chip testID="report-reason-all" label={tr('moderation.allReasons')} selected={reason === null} onPress={() => setReason(null)} />
          {REPORT_REASONS.map((r) => (
            <Chip key={r} testID={`report-reason-${r}`} label={tr(`moderation.reason.${r}`)} selected={reason === r} onPress={() => setReason(reason === r ? null : r)} />
          ))}
        </View>
      )}

      {error ? (
        <Text testID="report-queue-error" style={{ fontSize: FS.sm, color: t.danger }}>
          {error}
        </Text>
      ) : null}
      {groups === null ? (
        error ? null : <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('moderation.loading')}</Text>
      ) : groups.length === 0 ? (
        <View style={[styles.empty, { borderColor: t.border }]}>
          <EmptyState testID="report-queue-empty">{status === 'pending' ? tr('moderation.emptyOpen') : tr('moderation.empty')}</EmptyState>
        </View>
      ) : (
        <View style={calm ? { borderTopWidth: 1, borderColor: t.divider } : { gap: 8 }}>
          {groups.map((r) => {
            const open = r.status === 'open' || r.status === 'escalated';
            const Icon = targetIcon(r.target_type);
            const where = r.scope === 'club' ? tr('moderation.clubWide') : (r.rudel_name ?? tr('moderation.unassigned'));
            const when = open && r.waiting_since ? waitingText(r.waiting_since, Date.now(), locale) : null;
            return (
              <Item key={r.id} testID={`report-item-${r.target_id}`} onPress={() => router.push(`/meldungen/${r.id}` as never)}>
                <View style={[styles.icon, calm ? styles.iconCalm : { backgroundColor: t.divider }]}>
                  <Icon size={22} color={calm ? t.muted : t.text} strokeWidth={2} />
                </View>
                <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 180, minWidth: 0, gap: 4 }}>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 8 }}>
                    <Text style={{ fontSize: FS.md + 1, fontWeight: '700', color: t.text }}>{targetTitle(r, tr)}</Text>
                    <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{where}</Text>
                  </View>
                  {r.preview ? (
                    <Text numberOfLines={3} style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>
                      {tr('admin.reports.quote', { text: r.preview })}
                    </Text>
                  ) : null}
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 2 }}>
                    {Object.entries(r.reasons).map(([k, n]) => (
                      <Tag key={k} tone="muted" label={`${reasonLabel(tr, k)}${n > 1 ? ` (${n})` : ''}`} />
                    ))}
                  </View>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 4, marginTop: 2 }}>
                    <StatusMark r={r} />
                    {when ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('moderation.waitingFor', { since: when })}</Text> : null}
                    <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('moderation.reportCount', { count: r.count })}</Text>
                  </View>
                </View>
              </Item>
            );
          })}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  stats: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  stat: { flexGrow: 1, flexShrink: 1, flexBasis: 150, paddingVertical: 14, paddingHorizontal: 16, borderRadius: CARD_RADIUS, gap: 2 },
  item: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', gap: 14, paddingVertical: 14, paddingHorizontal: 16 },
  itemCalm: { paddingHorizontal: 0, borderBottomWidth: 1 },
  iconCalm: { width: 28, alignItems: 'flex-start' },
  icon: { width: 44, height: 44, borderRadius: RADIUS, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  empty: { borderWidth: 1, borderStyle: 'dashed', borderRadius: CARD_RADIUS },
});
