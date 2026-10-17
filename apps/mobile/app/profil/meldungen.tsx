/** Profil › Meine Meldungen (F-CHAT-08 AK7): eigene Meldungen mit Stand und Ergebnis, ohne Details zu Maßnahmen. */
import { dateLocale, fmtDay, reportStatusText } from '@clubforge/core';

import { useMyReports } from '../../src/data';
import { useI18n } from '../../src/i18n';
import { FS } from '../../src/ui/fonts';
import { Card, DetailScreen, EmptyState, Muted, StatusPill, Text } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

type Tr = ReturnType<typeof useI18n>['t'];

function reportTitle(tr: Tr, targetType: string, targetText: string | null): string {
  if (targetType === 'member_profile') return tr('profile.reports.profileOf', { name: targetText ?? tr('profile.reports.unknown') });
  if (targetText) return targetText;
  if (targetType === 'news_post') return tr('profile.reports.news');
  if (targetType === 'attachment') return tr('profile.reports.attachment');
  return tr('profile.reports.message');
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
                {tr(`moderation.reason.${r.reason}`, undefined, r.reason)} · {tr('profile.reports.on', { day: fmtDay(r.created_at, dl) })}
              </Muted>
              <StatusPill testID="my-report-status" label={reportStatusText(r.status, r.outcome, locale)} color={done ? t.going : t.maybe} />
            </Card>
          );
        })
      )}
    </DetailScreen>
  );
}
