/** Profil › Meine Meldungen (F-CHAT-08 AK7): eigene Meldungen mit Stand und Ergebnis, ohne Details zu Maßnahmen. */
import { dateLocale, fmtDay, REPORT_REASON_LABEL } from '@clubforge/core';

import { useMyReports } from '../../src/data';
import { useI18n } from '../../src/i18n';
import { FS } from '../../src/ui/fonts';
import { Card, DetailScreen, EmptyState, Muted, StatusPill, Text } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

type Tr = ReturnType<typeof useI18n>['t'];

function reasonLabel(tr: Tr, reason: string): string {
  return tr(`profile.reportReason.${reason}`, undefined, REPORT_REASON_LABEL[reason] ?? reason);
}

function reportTitle(tr: Tr, targetType: string, targetText: string | null): string {
  if (targetType === 'member_profile') return tr('profile.reports.profileOf', { name: targetText ?? tr('profile.reports.unknown') });
  if (targetText) return targetText;
  if (targetType === 'news_post') return tr('profile.reports.news');
  if (targetType === 'attachment') return tr('profile.reports.attachment');
  return tr('profile.reports.message');
}

/** Wie `reportStatusText`: Ergebnis, sonst entschieden oder noch in Prüfung. */
function statusLabel(tr: Tr, status: string, outcome: string | null): string {
  if (outcome === 'removed' || outcome === 'violation' || outcome === 'no_violation') return tr(`profile.reportOutcome.${outcome}`);
  if (status === 'dismissed' || status === 'actioned') return tr('profile.reportStatus.decided');
  return tr('profile.reportStatus.reviewing');
}

export default function MyReports() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const { data } = useMyReports();
  const dl = dateLocale(locale);
  return (
    <DetailScreen testID="my-reports" title={tr('profile.reportsOpen')} back="/profil">
      {data.length === 0 ? (
        <EmptyState>{tr('profile.reports.empty')}</EmptyState>
      ) : (
        data.map((r) => {
          const done = r.status === 'dismissed' || r.status === 'actioned';
          return (
            <Card key={r.id} testID={`my-report-${r.target_id}`} style={{ maxWidth: 720, gap: 6 }}>
              <Text numberOfLines={2} style={{ fontSize: FS.md, color: t.text }}>
                {reportTitle(tr, r.target_type, r.target_text)}
              </Text>
              <Muted>
                {reasonLabel(tr, r.reason)} · {tr('profile.reports.on', { day: fmtDay(r.created_at, dl) })}
              </Muted>
              <StatusPill testID="my-report-status" label={statusLabel(tr, r.status, r.outcome)} color={done ? t.going : t.maybe} />
            </Card>
          );
        })
      )}
    </DetailScreen>
  );
}
